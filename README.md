# LinkMart

A marketplace that connects customers in Kenya with hospitality vendors (venues, caterers, photographers, decor, transport and other event services) through **request-to-book**.

- **Customers** find a vendor, send a booking request for their dates, and get an answer within 24 hours.
- **Vendors** publish listings, accept or decline requests, block dates, and message customers they accepted.
- **Payment for bookings happens directly between customer and vendor.** LinkMart's only revenue is a flat vendor subscription (one-month free trial), paid by card (Paystack) or M-Pesa.

## Repositories

| Part | Where | Stack |
|---|---|---|
| API and worker | [`backend/`](backend/README.md) (this repository) | Fastify 5, TypeScript, PostgreSQL + Drizzle, Redis + BullMQ, Better Auth |
| Web app | `frontend` (separate repository) | Next.js 15, React, Tailwind CSS v4 |

## Start here

- [`backend/README.md`](backend/README.md) — setup, scripts, architecture, deployment
- [`backend/docs/api/API-REFERENCE.md`](backend/docs/api/API-REFERENCE.md) — every endpoint
- [`backend/docs/operations/RUNBOOK.md`](backend/docs/operations/RUNBOOK.md) — operating the platform
- [`backend/docs/operations/SECURITY-REVIEW.md`](backend/docs/operations/SECURITY-REVIEW.md) — launch security review
