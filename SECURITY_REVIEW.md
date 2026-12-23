# Security review — 2026-12-23

## Secrets and privacy

- No recognizable provider API tokens, AWS access IDs, private-key blocks, or credential-bearing service URLs were found in project source or the available unpublished Git commit history. This is a pattern-based review of this workspace, not a review of unavailable remote history or a guarantee that every possible credential format was detected.
- Local `data/` contains account emails, password hashes, backups, and a private VAPID push key. These files were preserved, excluded from Git/Docker/Vercel uploads, and restricted to owner-only access (`0700` directory / `0600` files).
- The real `.env` was created from the template with a generated JWT secret, restricted to `0600`, and opened in VS Code. Provider keys remain blank until configured. Secret values were not printed in the review.
- The unpublished publication commit uses a GitHub no-reply address instead of the operator's personal email. Earlier unpublished objects may remain in the local temporary Git checkout; they are not part of the branch being published.
- `.gitignore`, `.dockerignore`, and `.vercelignore` exclude environment files, local cloud credentials, certificate/private-key files, logs, build output, caches, and editor artifacts. `.env.example` contains placeholders only and is intentionally included.

## Fixes

- Public signup always creates a fan. Matching `ADMIN_EMAIL` no longer grants admin privileges. A trusted operator must verify account ownership and explicitly promote an existing account with `npm run account:admin -- owner@example.com`.
- Production requires a non-placeholder JWT secret of at least 32 characters. Local development no longer falls back to a known signing secret. JWT signing and verification explicitly select HS256.
- Authentication and AI-question routes have request limits, shared through Redis when configured. Authentication responses are marked `no-store`; the server does not expose its framework header.
- Browser HTTP and WebSocket origins must match the app or the explicit `APP_ORIGINS` allowlist. Public production same-origin requests use HTTPS; loopback HTTP remains available for local Docker testing.
- Push subscriptions require HTTPS endpoints on known browser push providers and correctly shaped key fields. Arbitrary/private-network destinations are rejected. Subscription replacement and deletion enforce user ownership atomically in Redis. Push sends reload authoritative subscriptions and ignore invalid legacy records.
- Local account snapshots and migration backups are written with private file permissions. Unreadable/corrupt existing stores fail startup instead of silently replacing account data.
- Error responses do not expose stack traces, and request-error logging avoids dumping raw request bodies, which can contain passwords.
- Vercel and Nginx set content-type, referrer, framing, and Content Security Policy headers. Notification clicks stay on this app's origin. The API Docker image runs as the unprivileged `node` user.
- Updated the PWA builder's transitive glob dependency with a scoped override. Initial npm audit: four moderate dependency findings. Audit after update: zero reported vulnerabilities. PWA production build passed with the patched dependency.
- Removed the duplicate Google Fonts CSS import; the existing HTML stylesheet link remains. Generated build/cache output is removable with `npm run clean`; runtime data and backups are preserved.

Dependency references: [glob advisory](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), [minimatch amplification advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249), [minimatch escaping advisory](https://github.com/advisories/GHSA-c859-jr93-m5j4).

## Remaining considerations before public production use

- The example fan password was intentionally shared in chat. Treat that account as public demo access; keep it a fan or remove it from production. No API-key rotation is indicated by this scan; rotate any credentials that were exposed elsewhere.
- Sessions remain bearer JWTs in browser localStorage, with a 14-day lifetime and no server-side logout revocation. A successful same-origin script injection could read them. For sensitive use, adopt HttpOnly cookies, CSRF protection, shorter sessions, and revocation. Existing admin roles should be reviewed because earlier versions granted them based only on signup email.
- Email ownership verification, password reset, MFA, and comprehensive account-abuse protection are not implemented. Operator promotion must verify the real owner's control of the registered email.
- Public WebSocket connections and full-history replay still need deployment-level connection quotas/rate limits. Ball history, predictions, commentary, and account storage need retention and capacity policies; large histories are currently read into memory. Apply edge limits and monitor AI-provider quotas/costs.
- Redis contains password hashes, emails, push subscriptions, and private push material. Use authenticated TLS connections, private access where available, durable backups, and a no-eviction policy. Keep production and preview databases separate. Serve public deployments over HTTPS.
- Google Fonts receives browser requests. Chat messages and questions are sent to Groq when an API key is configured. Set appropriate user-facing privacy disclosures and retention policies before collecting real user data.
- Docker/Nginx and Vercel security headers were configured in source; this environment could not validate them against an actual deployed service. Browser UI/voice/offline flows were not re-tested in a real browser during this security pass.

## Validation

- TypeScript checks, simulation/security unit tests, and PWA production build passed.
- Two Redis-backed Vercel-mode instances with filesystem persistence disabled passed cross-instance account/chat/prediction checks, admin denial, disallowed-origin rejection, unsafe-push rejection, subscription ownership protection, ordered WebSocket replay, score reconciliation, and simulator failover.
- The 50-client run's slowest delivery was 93 ms in this local test. This does not establish performance on the public internet.
