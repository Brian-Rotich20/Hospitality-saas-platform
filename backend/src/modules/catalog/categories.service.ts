import { asc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../../platform/database/client.js';
import { categories } from '../../platform/database/schema/categories.js';
import { listings } from '../../platform/database/schema/listings.js';
import { cache } from '../../platform/cache/redis.js';
import { ConflictError, NotFoundError, ValidationError } from '../../app/errors.js';
import { vendorEntitledSql } from '../subscriptions/service.js';

export type CategoryRow = typeof categories.$inferSelect;
type Tree = CategoryRow & { children: Tree[] };

const slugify = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const key = async (suffix: string) => `categories:${await cache.version('categories')}:${suffix}`;

async function cached<T>(suffix: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const k = await key(suffix);
  const hit = await cache.get<T>(k);
  if (hit) return hit;
  const value = await load();
  await cache.set(k, value, ttl);
  return value;
}

/**
 * Publicly visible listings per category, including every subcategory below it. Uses the
 * same visibility rule as the catalogue (listing active, vendor approved and entitled).
 * Cached against the catalogue version, which every listing/vendor/subscription change bumps,
 * with a short TTL as a backstop.
 */
async function publicCounts(): Promise<Record<string, number>> {
  const k = `catalog:${await cache.version('catalog')}:category-counts`;
  const hit = await cache.get<Record<string, number>>(k);
  if (hit) return hit;
  const [direct, all] = await Promise.all([
    db.execute(sql`
      SELECT l.category_id AS id, count(*)::int AS n
      FROM listings l JOIN vendors v ON v.id = l.vendor_id
      WHERE l.status = 'active' AND v.status = 'approved' AND ${vendorEntitledSql('v.id')}
      GROUP BY l.category_id`),
    db.query.categories.findMany({ columns: { id: true, parentId: true } }),
  ]);
  const own = new Map<string, number>();
  for (const r of direct as unknown as { id: string | null; n: number }[]) if (r.id) own.set(r.id, Number(r.n));
  const parentOf = new Map(all.map((c) => [c.id, c.parentId]));
  const totals: Record<string, number> = Object.fromEntries(all.map((c) => [c.id, 0]));
  // Add each category's own count to itself and every ancestor (guarding against cycles).
  for (const [id, n] of own) {
    const seen = new Set<string>();
    for (let cur: string | null | undefined = id; cur && !seen.has(cur); cur = parentOf.get(cur)) {
      seen.add(cur);
      if (cur in totals) totals[cur] = (totals[cur] ?? 0) + n;
    }
  }
  await cache.set(k, totals, 300);
  return totals;
}

function withCounts<T extends { id: string; children?: unknown[] }>(rows: T[], counts: Record<string, number>): (T & { listingCount: number })[] {
  return rows.map((r) => ({
    ...r,
    listingCount: counts[r.id] ?? 0,
    ...(Array.isArray(r.children) ? { children: withCounts(r.children as T[], counts) } : {}),
  }));
}

async function invalidate() {
  await cache.bump('categories');
  await cache.bump('catalog');
}

export const categoriesService = {
  /** Top-level categories with `listingCount` (public listings, subcategories included). */
  async topLevel() {
    const [rows, counts] = await Promise.all([
      cached('top', 3600, () => db.query.categories.findMany({ where: isNull(categories.parentId), orderBy: [asc(categories.name)] })),
      publicCounts(),
    ]);
    return withCounts(rows, counts);
  },

  async tree() {
    const [roots, counts] = await Promise.all([treeRows(), publicCounts()]);
    return withCounts(roots, counts);
  },

  async children(parentId: string) {
    const [rows, counts] = await Promise.all([childRows(parentId), publicCounts()]);
    return withCounts(rows, counts);
  },

  async byId(id: string) {
    const row = await db.query.categories.findFirst({ where: eq(categories.id, id), with: { children: true } });
    if (!row) throw new NotFoundError('Category');
    return row;
  },

  bySlug: (slug: string) => cached(`slug:${slug}`, 3600, async () => {
    const row = await db.query.categories.findFirst({ where: eq(categories.slug, slug), with: { children: true } });
    if (!row) throw new NotFoundError('Category');
    return row;
  }),

  async create(input: { name: string; slug?: string | undefined; icon?: string | undefined; imageUrl?: string | undefined; parentId?: string | undefined }) {
    const slug = input.slug ?? slugify(input.name);
    if (!slug) throw new ValidationError('Could not derive a slug from the name; provide one');
    if (await db.query.categories.findFirst({ where: eq(categories.slug, slug), columns: { id: true } })) {
      throw new ConflictError(`Slug '${slug}' is already taken`, 'SLUG_TAKEN');
    }
    if (input.parentId && !(await db.query.categories.findFirst({ where: eq(categories.id, input.parentId), columns: { id: true } }))) {
      throw new ValidationError('Parent category not found');
    }
    const [row] = await db.insert(categories).values({ name: input.name, slug, icon: input.icon, imageUrl: input.imageUrl, parentId: input.parentId }).returning();
    await invalidate();
    return row;
  },

  async update(id: string, input: { name?: string | undefined; slug?: string | undefined; icon?: string | undefined; imageUrl?: string | undefined; parentId?: string | null | undefined }) {
    const current = await db.query.categories.findFirst({ where: eq(categories.id, id) });
    if (!current) throw new NotFoundError('Category');
    if (input.parentId) {
      if (input.parentId === id) throw new ValidationError('A category cannot be its own parent');
      // Reject cycles: the new parent must not be a descendant of this category.
      const rows = await db.execute(sql`
        WITH RECURSIVE up(id, parent_id) AS (
          SELECT id, parent_id FROM categories WHERE id = ${input.parentId}
          UNION ALL SELECT c.id, c.parent_id FROM categories c JOIN up ON c.id = up.parent_id
        ) SELECT 1 FROM up WHERE id = ${id} LIMIT 1`) as unknown[];
      if (rows.length > 0) throw new ValidationError('That parent would create a cycle');
    }
    const slug = input.slug ?? (input.name ? slugify(input.name) : undefined);
    const [row] = await db.update(categories).set({
      ...(input.name !== undefined && { name: input.name }),
      ...(slug !== undefined && { slug }),
      ...(input.icon !== undefined && { icon: input.icon }),
      ...(input.imageUrl !== undefined && { imageUrl: input.imageUrl }),
      ...(input.parentId !== undefined && { parentId: input.parentId }),
      updatedAt: new Date(),
    }).where(eq(categories.id, id)).returning();
    await invalidate();
    return row;
  },

  async remove(id: string) {
    const kids = await db.query.categories.findMany({ where: eq(categories.parentId, id), columns: { id: true } });
    if (kids.length) throw new ConflictError(`This category has ${kids.length} subcategories. Delete or reassign them first.`, 'CATEGORY_HAS_CHILDREN');
    const used = await db.query.listings.findFirst({ where: eq(listings.categoryId, id), columns: { id: true } });
    if (used) throw new ConflictError('Listings use this category. Reassign them first.', 'CATEGORY_IN_USE');
    const [row] = await db.delete(categories).where(eq(categories.id, id)).returning();
    if (!row) throw new NotFoundError('Category');
    await invalidate();
  },
};

/** Category tree (no counts), cached until categories change. */
const treeRows = () => cached('tree', 3600, async () => {
  const all = await db.query.categories.findMany({ orderBy: [asc(categories.name)] });
  const byId = new Map<string, Tree>(all.map((c) => [c.id, { ...c, children: [] }]));
  const roots: Tree[] = [];
  for (const c of all) {
    const node = byId.get(c.id)!;
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
});

const childRows = (parentId: string) => cached(`children:${parentId}`, 3600, () =>
  db.query.categories.findMany({ where: eq(categories.parentId, parentId), orderBy: [asc(categories.name)] }));
