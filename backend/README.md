# LinkMart API

The backend for **LinkMart**, a marketplace that connects customers in Kenya with hospitality vendors (venues, caterers, photographers, decor, transport and other event services) through **request-to-book**.

- Customers browse listings, send a booking request for dates, and follow its status.
- Vendors accept or decline within **24 hours**; unanswered requests expire automatically.
- Once a booking is accepted the two parties see each other's contact details and can message.
- **Customers pay vendors directly.** LinkMart never prices, charges, holds or settles booking money.
- LinkMart's only revenue is a flat **vendor subscription** (one-month free trial), paid by card (Paystack) or M-Pesa STK Push (Daraja).

The web app lives in the separate `frontend` repository (Next.js). It calls this API through a same-origin `/api` proxy.

---

## Stack

| Area | Tools |
|---|---|
| Runtime | Node.js 20+, TypeScript (ESM, strict) |
| HTTP | Fastify 5, Zod 4 schemas on every route, OpenAPI export |
| Data | PostgreSQL 15+ (17 in CI), Drizzle ORM, hand-reviewed SQL migrations |
| Auth | Better Auth (email + password, email OTP verification, Google sign-in, password reset) |
| Jobs | Redis 7, BullMQ (expiries, reminders, subscription lifecycle), transactional outbox for email |
| Email | Brevo (production), `memory`/`log` transports for tests and local dev |
| Storage | Cloudinary or S3; images are re-encoded to WebP with metadata stripped |
| Payments | Paystack (card), Safaricom Daraja STK Push (M-Pesa) — vendor subscriptions only |
| Tests | Vitest + Testcontainers (real PostgreSQL and Redis per run), Fastify `inject` |

## Quick start

```bash
cp .env.example .env          # fill in values; the process refuses to start if one is missing or malformed
npm install
docker compose up -d postgres redis   # or point DATABASE_URL / REDIS_URL at your own
npm run build && node dist/scripts/migrate.js
npm run dev                   # API on PORT (src/server.ts)
npm run dev:worker            # worker: expiries, reminders, emails (src/worker.ts)
```

Or run everything (Postgres, Redis, migrate, API, worker) with `docker compose up --build`.

Promote an account to administrator: `npm run admin:promote`.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` / `npm run dev:worker` | API / worker with watch mode |
| `npm run build` | Compile to `dist/` |
| `npm start` / `npm run start:worker` | Run the compiled API / worker |
| `npm run typecheck` / `npm run lint` | `tsc --noEmit` / ESLint with type-checked rules |
| `npm test` | All tests (Docker must be running) |
| `npm run test:unit` / `npm run test:integration` | One suite |
| `npm run db:generate` / `npm run db:check` | Generate a migration from the schema / check migrations are consistent |
| `npm run db:migrate:release` | Apply migrations in production (`node dist/scripts/migrate.js`) |
| `npm run openapi:export` | Regenerate `docs/api/openapi.json` (run with `SWAGGER_ENABLED=true`) |

> **Never use `drizzle-kit push`.** Migrations in `src/platform/database/migrations/` are the only way to change the schema. They are expand-only: nothing is dropped without its own reviewed migration.

On Windows, start Vitest from a shell whose working directory uses an upper-case drive letter (`D:\…`, e.g. PowerShell).

## Architecture

Two processes are built from one image:

- **API** — `src/server.ts` → `src/app/build-app.ts` registers plugins and mounts each module under `/api/...` (admin routes under `/api/admin/...`).
- **Worker** — `src/worker.ts` runs BullMQ consumers, repeatable schedules, the outbox email dispatcher and a liveness heartbeat.

Both shut down gracefully on `SIGTERM`.

```
src/
  app/          HTTP assembly only: guards and policies, error handler, shared Zod pieces, audit log
  platform/     infrastructure: env config, database, cache, queue, mailer, storage, logger, time
  modules/      one folder per domain: routes.ts (Fastify + Zod) and service.ts (business logic)
    identity  users  vendors  catalog (listings, categories)  availability  bookings
    messaging  reviews  subscriptions  payments  notifications  uploads  admin  operations
  jobs/         processors and the worker runtime
  scripts/      migrate, promote-admin, export-openapi
```

Conventions that hold everywhere:

- **Authorization** — every route declares a guard (`user`, `verifiedUser`, `customer`, `vendor`, `activeVendor`, `entitledVendor`, `admin`). Services re-check critical rules. A vendor's identity always comes from the session, never from client input; another party's resource returns **404**, not 403.
- **State changes** run in transactions with row locks. Notifications are written to the `outbox` table in the same transaction and delivered by the worker (deduplicated, retried, dead-lettered after 8 attempts).
- **Append-only history** — `audit_log`, `booking_events` and `revenue_entries` reject UPDATE/DELETE at the database level.
- **No double booking** — a PostgreSQL exclusion constraint prevents overlapping accepted bookings on a listing.
- **Errors** — `{ success: false, error, code, details?, requestId }`; validation errors are 422; clients branch on `code`.

## Key behaviour

- **Booking lifecycle:** `requested → accepted | declined | expired | cancelled`, then `accepted → completed`. The 24-hour deadline is enforced in the service, by a delayed job and by a sweeper.
- **Subscriptions:** `trialing → active ⇄ past_due → suspended → expired`, plus `cancelled`. Unentitled vendors' listings are hidden, and they can't publish or accept. Prices come from admin-created plans; with no active plan, billing is held and vendors stay entitled.
- **Payments:** an attempt is recorded before calling the provider (with `Idempotency-Key`); credit happens only after server-side verification (Paystack verify after an HMAC-checked webhook; Daraja STK Query after a secret-token callback).
- **Vendor profile image:** a vendor has **one** image. The business logo and the account photo are the same value, kept in sync whichever page changes it, and an existing photo becomes the logo on onboarding (migration `0006` unified existing accounts).
- **Search:** `GET /api/listings?search=` matches every word (stop words ignored) against the title, description, area, county, category and business name.
- **Categories:** `GET /api/categories` and `/tree` include `listingCount`, the number of publicly visible listings in the category and its subcategories.
- **Contact rule:** a vendor needs a business email, phone and WhatsApp number before publishing.

## Security

Summary (details in [`docs/operations/SECURITY-REVIEW.md`](docs/operations/SECURITY-REVIEW.md)):

- Better Auth sessions in secure, HTTP-only cookies; origin checks on; risky Better Auth admin endpoints are blocked.
- Email verification by OTP (CSPRNG, constant-time compare, attempt and resend limits). Password reset revokes every session.
- Per-route rate limits keyed by account (signed in) or client IP; `TRUST_PROXY` never trusts arbitrary proxies.
- Strict Zod validation, bound SQL parameters only, HTTPS-only image URLs, uploads sniffed by content and re-encoded.
- Payment webhooks verified (HMAC / secret token) and confirmed with the provider before any credit; amounts and currency must match.
- Logs redact cookies, authorization headers, signatures and passwords. 5xx responses never include internals.
- Configuration is validated at startup (`src/platform/config/env.ts` is the only place that reads `process.env`).

## Documentation

| Document | For |
|---|---|
| [`docs/api/API-REFERENCE.md`](docs/api/API-REFERENCE.md) | Every endpoint, request and response |
| [`docs/api/FRONTEND-INTEGRATION-GUIDE.md`](docs/api/FRONTEND-INTEGRATION-GUIDE.md) | How the web app should call the API |
| [`docs/api/openapi.json`](docs/api/openapi.json) | Generated OpenAPI spec (a test fails if it drifts) |
| [`docs/operations/RUNBOOK.md`](docs/operations/RUNBOOK.md) | Deploying, migrating, monitoring and incident procedures |
| [`docs/operations/SECURITY-REVIEW.md`](docs/operations/SECURITY-REVIEW.md) | Launch-readiness security review and open items |
| [`docs/refactor/`](docs/refactor/) | Background and decisions from the platform refactor |

## Deployment checklist

1. Back up the production database.
2. `npm ci && npm run build`, then `node dist/scripts/migrate.js` against production.
3. Deploy the API and the worker (both are required: without the worker, emails, expiries and reminders stop).
4. Check `GET /health` and `GET /api/admin/operations/health` (database, Redis, worker heartbeat, outbox).

See the RUNBOOK for environment variables per environment, proxy settings and rollback.
