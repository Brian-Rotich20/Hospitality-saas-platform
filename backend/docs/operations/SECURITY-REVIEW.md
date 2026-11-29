# LinkMart — Launch Security Review

Date: 2026-11-29. Scope: the API (this repository), the web app (frontend repository) and their dependencies, including the changes on branch `feature/profile-image-and-category-counts` (one vendor image, category listing counts, word search). Reviewed against the project checklist (`.claude/skills/security-review`), with tests.

## Verdict

**Ready to launch for request-to-book and free trials, once the items under "Before launch" are done.** No critical or high issue remains in LinkMart's own code. Subscription billing should stay held (no active price) until both payment adapters have been run against the provider sandboxes.

## Checked and in place

| Area | Status |
|---|---|
| Sessions | Better Auth HTTP-only cookies, `Secure` in production, origin checks on (also in tests), 7-day sessions; banned users resolve to no session |
| Privilege | Role changes only through onboarding and the `admin:promote` script; risky Better Auth admin endpoints (`set-role`, `create-user`, `remove-user`, `impersonate-user`, `stop-impersonating`, `set-user-password`, `update-user`) are blocked |
| Verification | Email OTP: CSPRNG, constant-time compare, attempt and resend limits; password reset revokes every session and sends no account-existence signal |
| Tenancy | Vendor identity from the session only; owned data filtered by tenant; another party's resource returns 404 |
| Data exposure | Explicit projections; payout details owner-only; contact details shared only after acceptance; private block reasons shown as "Unavailable"; drafts never public |
| Input | Zod bounds on every route; SQL only with bound parameters (injection attempts covered by tests) |
| Uploads | Type sniffed from bytes, re-encoded to WebP with metadata stripped, size and count limits, purpose restricted by role, ownership recorded |
| Payments | Paystack HMAC-SHA512 over the raw body + `/transaction/verify`; Daraja secret token + STK Query; deduplicated events; amount/currency mismatch never credits; no booking payments |
| Abuse | Per-route rate limits by account or client IP; `TRUST_PROXY=true` rejected at startup |
| Errors and logs | No stack traces or SQL in responses; cookies, auth headers, signatures and passwords redacted from logs |
| Config | All settings validated at startup; secrets have minimum lengths; only `.env.example` is tracked in git |
| API headers | `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`; CORS limited to `CORS_ORIGINS` with credentials |

## Fixed in this review

| Severity | Issue | Fix |
|---|---|---|
| Critical | Web app dependencies: `next` and `better-auth` had critical advisories; `axios`, `form-data` and others high | `npm audit fix` (non-breaking): Next 15.5.29, better-auth 1.7.29, axios 1.21.1 |
| High | Unused `@clerk/nextjs` dependency carried a high advisory (`@clerk/shared`) | Removed |
| Medium | Web pages had no anti-framing or security headers (only `/api/*` did): sign-in and account pages could be framed (clickjacking) | Headers on every route: `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`, `nosniff`, strict referrer and permissions policies, HSTS in production |
| Medium | Image URLs (logo, profile photo, listing and category images) accepted any URL, including `http:`, `javascript:` and `data:`; with one vendor image these are shown publicly | Shared `imageUrl` schema: HTTPS only (422 otherwise), tested |
| Medium | New word search: a query of only symbols returned every listing, and `x' OR '1'='1` matched descriptions containing "or" | Stop words ignored; text with no searchable words matches nothing (existing injection test passes) |

## Open items

| Priority | Item | Recommendation |
|---|---|---|
| Before launch | Migrations `0005` (vendor contact) and `0006` (one vendor image) are not yet applied to production | Back up, then `node dist/scripts/migrate.js` before deploying these branches |
| Before launch | The deployed API must have storage (Cloudinary) and email (Brevo) configured; without email nobody can verify an account | Check `STORAGE_PROVIDER`/Cloudinary keys and `MAIL_TRANSPORT=brevo` with a verified sender on the host; send one test OTP |
| Before launch | The worker process must run in production (emails, 24-hour expiries, reminders, subscription lifecycle) | Deploy `npm run start:worker`; confirm the heartbeat in `GET /api/admin/operations/health` |
| Before launch | `SWAGGER_ENABLED` must be false and `TRUST_PROXY` set to the host's proxy hop count or CIDRs | Check host environment |
| Before charging vendors | Paystack and Daraja adapters have never run against real sandboxes | Run both end to end in sandbox, then activate a price |
| Soon | Image URLs may point at any HTTPS host (not only LinkMart's storage) | Accept only URLs returned by `/api/upload` for the caller (look up `uploads.owner_user_id`) |
| Soon | Remaining web advisories need major upgrades: `zod` 3 (used only for browser-side form checks), `next` moderate (Next 16), `postcss` bundled in Next | Plan the Next 16 and Zod 4 upgrades |
| Soon | API: `drizzle-kit` (development tool) depends on an old `esbuild` with a dev-server advisory; not reachable in production | Move `drizzle-kit` to devDependencies; upgrade when available |
| Later | No full Content-Security-Policy for scripts (Next inline scripts need nonces) | Add a nonce-based CSP in `middleware.ts` |
| Later | Admin accounts use passwords only | Add two-factor authentication for administrators |

## How this was verified

- API: 190+ integration tests on fresh PostgreSQL 17 and Redis 7 (Testcontainers), including authorization (anonymous 401, wrong role 403, other tenant 404), SQL-injection attempts, upload validation, webhook signatures and rate limits.
- Web: browser suites against a local API (booking, messaging, availability, subscriptions, admin, uploads, dashboard).
- Dependencies: `npm audit --omit=dev` in both repositories.
