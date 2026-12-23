# Krikbuzz Live Architecture

## Overview

Krikbuzz Live is a simulated cricket match centre with live scores, scorecards, commentary, predictions, chat, match questions, and an installable PWA.

The current architecture has no Redis dependency or external database requirement. Vercel uses a deterministic public match feed and temporary application state. Standalone development persists state to a local JSON file.

## System diagram

```mermaid
flowchart TD
    Browser["Browser: React PWA"] --> Assets["Static assets: Vite build"]
    Browser -->|HTTP API and WebSocket| Gateway["Vercel entry point: api/server.ts"]
    Gateway --> Backend["Express API and ws hub: server/index.ts"]
    Backend --> Rules["Cricket simulation and scoring: server/cricket.ts"]
    Browser --> Rules
    Clock["UTC schedule: server/demo-feed.ts"] --> Backend
    Backend --> Memory["Per-instance memory on Vercel"]
    Backend -.->|Standalone only| File["data/store.json"]
    Backend -.->|Optional| Groq["Groq API"]
    Backend -.->|Optional| Push["Browser push providers"]
    Browser --> Cache["Service worker cache and localStorage"]
```

## Components

| Component | Location | Responsibility |
| --- | --- | --- |
| Web client | `src/App.tsx`, `src/styles.css` | Match UI, account forms, predictions, chat, voice input, and live connection state. |
| Shared cricket rules | `server/cricket.ts` | Delivery simulation, innings completion, batting figures, bowling figures, and totals. Imported by both the client and server. |
| Scheduled demo feed | `server/demo-feed.ts` | Reconstructs the same public match deliveries across Vercel instances and cold starts. |
| Backend | `server/index.ts` | HTTP routes, authentication, WebSocket delivery, local state, commentary, recaps, and push notifications. |
| Vercel gateway | `api/server.ts` | Lazily loads the backend, forwards requests and upgrades, and returns safe startup errors. |
| Security helpers | `server/security.ts` | JWT-secret validation, browser-origin checks, and push-subscription validation. |
| PWA configuration | `vite.config.ts`, `public/push-sw.js` | App installation, offline caching, and notification handling. |
| Deployment configuration | `vercel.json` | Build output, API/WebSocket routing, function duration, and response security headers. |

## Runtime modes

| Behaviour | Standalone development | Vercel |
| --- | --- | --- |
| Frontend | Vite development server, normally port 5173 | Static files built into `dist/` |
| Backend | Node HTTP server, normally port 3001 | Exported HTTP server behind `api/server.ts` |
| Match generation | Generates a delivery on each simulator tick | Reconstructs deliveries from the UTC schedule |
| Application storage | Memory plus `data/store.json` | Per-instance memory; local store files are not read or written |
| Required deployment secret | Configure `JWT_SECRET` for stable sessions | `JWT_SECRET` of at least 32 characters to enable account features; public scores need no secret |
| Push keys | Configured keys or a locally persisted generated pair | Both VAPID keys must be configured; otherwise push is disabled |

The development server proxies `/api` and `/ws` to the backend. On Vercel, both paths are routed to the gateway. The configured function duration is 300 seconds; the client reconnects when its WebSocket closes.

## Match and score flow

1. The client requests match metadata and then delivery history. Leaderboard, chat, and recap requests load separately so their failure does not block the scorecard.
2. The client connects to `/ws?matchId=demo&since=<last-sequence>`.
3. The hub sends retained deliveries after that sequence, in order, followed by a `connected` frame. Connection state also supports buffering live events during replay.
4. Live `ball` frames update the delivery collection. The client sorts and deduplicates deliveries by sequence.
5. Both the live scoreboard and scorecard use `scoreInnings` from the shared cricket module. Batter runs plus extras reconcile with the team total.
6. Commentary, innings changes, recaps, chat, and leaderboard updates are separate event types.

The simulator models batting orders, strike rotation, legal deliveries, extras, free hits, wickets, bowling changes, and chase completion. All match results are fictional.

### Public feed without shared storage

On Vercel, each instance uses the same UTC round and seeded simulation to generate a complete two-innings game. Deliveries become visible according to their scheduled timestamps. A round lasts `256 × SIMULATION_INTERVAL_MS`; the default is 10 minutes 40 seconds, with delivery spacing adjusted to the generated game's length.

Replay retains the previous game and the visible portion of the current game. Sequence numbers increase over time, with reserved gaps between games. Consumers must use actual delivery sequences rather than assume every integer corresponds to a ball.

This makes public scores reproducible across instances. It does **not** replicate accounts, chat, predictions, subscriptions, or AI-generated text. Instances must use the same simulator configuration and reasonably aligned clocks.

## State and persistence

The backend store contains users, deliveries, predictions, chat messages, push subscriptions, innings summaries, and sequence/innings metadata.

In standalone mode, writes are queued and use a temporary file followed by rename. Passwords are stored as bcrypt hashes. Local account snapshots and push keys use owner-only file permissions.

On Vercel, account records, password hashes, chat, predictions, rate-limit counters, recaps, and subscriptions exist only in each running instance. They are neither durable nor shared. A newly started instance can reconstruct public scores, but it cannot recover an account's password record or another instance's chat history. Signing in again therefore depends on the account record still being available on the instance handling the request.

## Authentication and authorization

Public signup creates a fan account. Login and signup issue signed JWTs with a 14-day lifetime. Protected HTTP routes accept a bearer token; admin routes additionally check the role.

Vercel-issued tokens include a signed fan profile. A valid fan session can continue across instances with the same `JWT_SECRET`, even when the receiving instance lacks the original account record. This fallback accepts fan profiles only and does not restore password records or grant admin privileges.

Standalone admin promotion is an explicit operator command against the local store. JWTs and the displayed user profile are kept in browser localStorage. Logout removes the local session; there is no server-side token revocation.

## AI, voice, and push

- **Commentary:** Groq can generate a short line from delivery facts. Without a key or on provider failure, the backend uses factual templates.
- **Match questions:** Groq optionally classifies the question into a supported intent. The final answer is rendered from delivery aggregates rather than unrestricted generated statistics.
- **Innings recap:** The backend computes three highlights from deliveries and optionally asks Groq for the summary sentence.
- **Voice:** Browser speech recognition supplies question text. Speech synthesis optionally reads the answer aloud. Availability depends on browser support.
- **Wicket alerts:** Authenticated users can register validated browser push subscriptions. Push requires configured VAPID keys on Vercel. Subscriptions remain temporary and instance-local there; delivery while the app is idle is not guaranteed.

## Offline behaviour and failures

The generated service worker caches the app shell and recent match/ball API responses. The client also saves match data in localStorage for offline reading. Offline mode does not create new server-side questions or synchronize fan activity.

Missing or invalid JWT configuration disables account operations with a JSON `503` response and `AUTH_NOT_CONFIGURED`. Public match reads and WebSocket connections remain available. Health reports account configuration separately. Backend startup failures produce `BACKEND_STARTUP_FAILED`. Startup logging redacts configured secrets and service URLs. The client displays an error and retry control when the initial match request fails.

Security controls include restricted browser origins, authentication and question request limits, chat throttling, request-size limits, subscription ownership checks, known push-provider validation, and deployment response headers. In-memory limits apply separately to each instance.

## Validation and limits

| Command | Coverage |
| --- | --- |
| `npm run build` | TypeScript checks and the production PWA build |
| `npm test` | Cricket invariants, deterministic feed reconstruction, round transitions, and security helpers |
| `npm run test:startup` | Public startup without JWT configuration and rejection of unconfigured account operations |
| `npm run test:vercel` | JWT-only startup, independent instances, cold starts, score reconciliation, fan sessions, 50 clients, and reconnect replay |
| `npm run test:live` | Delivery latency and ordered replay against a running backend |

The current Vercel deployment is a demo architecture. Durable accounts, shared fan activity, reliable background notifications, and global abuse controls require persistent infrastructure. Public feed reconstruction replaces the need for shared match storage; it does not replace a database for user data.
