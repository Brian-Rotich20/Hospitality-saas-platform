// One image per vendor (the business logo is the account photo, kept in sync from either
// side, carried over on onboarding) and public listing counts on the category endpoints.
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { call, db, json, makeAdmin, makeCustomer, makeListing, makeVendor, signUp } from '../helpers/app.js';
import { users } from '../../src/platform/database/schema/users.js';
import { vendors } from '../../src/platform/database/schema/vendors.js';
import { searchWords } from '../../src/modules/catalog/listings.service.js';

async function imageOf(userId: string) {
  const u = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { avatarUrl: true } });
  const v = await db.query.vendors.findFirst({ where: eq(vendors.userId, userId), columns: { logo: true } });
  return { avatar: u?.avatarUrl ?? null, logo: v?.logo ?? null };
}

describe('one profile image per vendor', () => {
  it('a new logo (business profile) becomes the account photo', async () => {
    const v = await makeVendor('Logo Sync Co');
    const res = await call('PUT', '/api/vendors/me', { actor: v, body: { logo: 'https://img.test/logo-1.webp' } });
    expect(res.statusCode).toBe(200);
    expect(await imageOf(v.userId)).toEqual({ avatar: 'https://img.test/logo-1.webp', logo: 'https://img.test/logo-1.webp' });
    expect(json(await call('GET', '/api/users/me', { actor: v })).data.avatarUrl).toBe('https://img.test/logo-1.webp');
  });

  it('a new account photo (account page) becomes the business logo, also on listings', async () => {
    const v = await makeVendor('Avatar Sync Co');
    const listingId = await makeListing(v);
    const res = await call('PATCH', '/api/users/me', { actor: v, body: { avatarUrl: 'https://img.test/photo-2.webp' } });
    expect(res.statusCode).toBe(200);
    expect(await imageOf(v.userId)).toEqual({ avatar: 'https://img.test/photo-2.webp', logo: 'https://img.test/photo-2.webp' });
    expect(json(await call('GET', '/api/vendors/me', { actor: v })).data.logo).toBe('https://img.test/photo-2.webp');
    // Public views are cached; the update must invalidate them.
    expect(json(await call('GET', `/api/vendors/${v.vendorId}`)).data.logo).toBe('https://img.test/photo-2.webp');
    expect(json(await call('GET', `/api/listings/${listingId}`)).data.vendor.logo).toBe('https://img.test/photo-2.webp');
  });

  it('a customer photo change touches no vendor', async () => {
    const c = await makeCustomer();
    const res = await call('PATCH', '/api/users/me', { actor: c, body: { avatarUrl: 'https://img.test/customer.webp' } });
    expect(res.statusCode).toBe(200);
    expect(await imageOf(c.userId)).toEqual({ avatar: 'https://img.test/customer.webp', logo: null });
  });

  it('onboarding carries an existing profile photo over as the logo', async () => {
    const c = await makeCustomer();
    await call('PATCH', '/api/users/me', { actor: c, body: { avatarUrl: 'https://img.test/before-vendor.webp' } });
    const res = await call('POST', '/api/vendors/become', { actor: c, body: { businessName: 'Photo First Ltd' } });
    expect(res.statusCode).toBe(201);
    expect(json(res).data.logo).toBe('https://img.test/before-vendor.webp');
  });

  it('a name-only profile update leaves the image alone', async () => {
    const v = await makeVendor('Name Only Co');
    await call('PUT', '/api/vendors/me', { actor: v, body: { logo: 'https://img.test/keep.webp' } });
    await call('PUT', '/api/vendors/me', { actor: v, body: { businessName: 'Name Only Company' } });
    await call('PATCH', '/api/users/me', { actor: v, body: { fullName: 'Renamed Person' } });
    expect(await imageOf(v.userId)).toEqual({ avatar: 'https://img.test/keep.webp', logo: 'https://img.test/keep.webp' });
  });
});

describe('category listing counts', () => {
  it('counts public listings, including subcategories, and follows publish/pause', async () => {
    const admin = await makeAdmin();
    const parent = json(await call('POST', '/api/categories', { actor: admin, body: { name: `Counted ${Date.now()}` } })).data.id as string;
    const child = json(await call('POST', '/api/categories', { actor: admin, body: { name: `Counted child ${Date.now()}`, parentId: parent } })).data.id as string;
    const count = async (id: string) => {
      const top = json(await call('GET', '/api/categories')).data as { id: string; listingCount: number }[];
      const tree = json(await call('GET', '/api/categories/tree')).data as { id: string; listingCount: number; children: { id: string; listingCount: number }[] }[];
      const node = tree.find((t) => t.id === id) ?? tree.flatMap((t) => t.children).find((t) => t.id === id);
      const topCount = top.find((t) => t.id === id)?.listingCount;
      return { top: topCount, tree: node?.listingCount };
    };
    expect(await count(parent)).toEqual({ top: 0, tree: 0 });

    const v = await makeVendor('Counter Co');
    const created = await call('POST', '/api/listings', {
      actor: v,
      body: {
        categoryId: child, title: 'Counted Hall', description: 'A hall used to check category listing counts.',
        location: { county: 'Nairobi', area: 'Karen' }, pricingType: 'per_day', price: 1000,
        photos: ['https://img.test/1.jpg', 'https://img.test/2.jpg', 'https://img.test/3.jpg'],
      },
    });
    const id = json(created).data.id as string;
    expect(await count(parent)).toEqual({ top: 0, tree: 0 }); // drafts are not public

    await call('PATCH', `/api/listings/${id}/status`, { actor: v, body: { status: 'active' } });
    expect(await count(parent)).toEqual({ top: 1, tree: 1 });
    expect((await count(child)).tree).toBe(1);
    const kids = json(await call('GET', `/api/categories/${parent}/subcategories`)).data as { id: string; listingCount: number }[];
    expect(kids.find((k) => k.id === child)?.listingCount).toBe(1);

    await call('PATCH', `/api/listings/${id}/status`, { actor: v, body: { status: 'paused' } });
    expect(await count(parent)).toEqual({ top: 0, tree: 0 });
  });

  it('a fresh signup can read counts without signing in', async () => {
    await signUp({ name: 'Anyone' });
    const res = await call('GET', '/api/categories');
    expect(res.statusCode).toBe(200);
    for (const c of json(res).data as { listingCount: unknown }[]) expect(typeof c.listingCount).toBe('number');
  });
});

describe('listing search', () => {
  it('splits text into searchable words', () => {
    expect(searchWords('garden wedding karen')).toEqual(['garden', 'wedding', 'karen']);
    expect(searchWords("x' OR '1'='1")).toEqual([]); // symbols split words; "or" is a stop word
    expect(searchWords("'; DROP TABLE listings; --")).toEqual(['drop', 'table', 'listings']);
    expect(searchWords('%_%\\')).toEqual([]);
    expect(searchWords('100%_garden')).toEqual(['100', 'garden']);
    expect(searchWords('Lakeside & Co')).toEqual(['lakeside', 'co']);
  });

  it('matches every word across title, place, category and business name', async () => {
    const v = await makeVendor(`Searchable Caterers ${Date.now()}`);
    const id = await makeListing(v); // "Garden Wedding Venue", Karen, Nairobi
    const find = async (q: string) => (json(await call('GET', `/api/listings?search=${encodeURIComponent(q)}&limit=100`)).data as { id: string }[]).some((l) => l.id === id);
    expect(await find('garden wedding karen')).toBe(true); // words, not one phrase
    expect(await find('Searchable caterers')).toBe(true); // business name
    expect(await find('venue nairobi')).toBe(true);
    expect(await find('garden mombasa')).toBe(false); // every word must match
    // Wildcards are not special: "%" alone is ignored rather than matching everything oddly.
    const res = await call('GET', `/api/listings?search=${encodeURIComponent('100%_garden')}`);
    expect(res.statusCode).toBe(200);
  });
});

describe('image URLs', () => {
  it('only https image URLs are stored (logo, profile photo, listing photos)', async () => {
    const v = await makeVendor('Https Only Co');
    for (const bad of ['http://img.test/a.webp', 'javascript:alert(1)', 'data:image/png;base64,AAAA']) {
      expect((await call('PUT', '/api/vendors/me', { actor: v, body: { logo: bad } })).statusCode).toBe(422);
      expect((await call('PATCH', '/api/users/me', { actor: v, body: { avatarUrl: bad } })).statusCode).toBe(422);
    }
    expect((await call('PUT', '/api/vendors/me', { actor: v, body: { logo: 'https://img.test/ok.webp' } })).statusCode).toBe(200);
  });
});
