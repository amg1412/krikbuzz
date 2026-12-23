# Krikbuzz Live

A mobile-first live cricket match centre with a simulated always-on T20, ball-by-ball WebSocket delivery, fan predictions, leaderboard, moderated chat, and grounded match Q&A.

## Run locally

1. Install Node.js 22 and npm.
2. Install dependencies with `npm install`.
3. Copy `.env.example` to `.env`. Set a long random `JWT_SECRET`. Add your Groq API key for commentary, moderation, question routing and innings recaps. New registrations always receive the fan role; promote a verified account through the operator command below. For a two-instance hub, point `REDIS_URL` at a shared Redis service. For consistent push subscriptions across replicas, set the same `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` on both instances; without them, a VAPID key pair is generated and saved in Redis when configured, or under `data/` in local mode.
4. Start the API and web app with `npm run dev`.
5. Open the Vite URL shown in the terminal (normally `http://localhost:5173`). The API and WebSocket hub run on port 3001.

The demo match is available at `GET /api/matches` with id `demo`; its simulator emits a delivery every 2.5 seconds and continuously runs paired T20 innings. Each chase ends when the target is reached, ten wickets fall, or 20 legal overs are completed; the next pair then starts a new demo game. Without Redis, data is persisted in `data/store.json`; with Redis, the shared service is authoritative. The installable PWA caches the app shell and recent scorecard responses for offline reading. Voice input uses the browser SpeechRecognition API where available; responses can be read aloud with SpeechSynthesis. Sign in, then tap the bell to enable wicket alerts.

## Run two hub instances with Redis

Set `JWT_SECRET` in `.env`, then run `docker compose up --build`. Open <http://localhost:8080>. Nginx serves the PWA and routes API/WebSocket requests to `hub1` and `hub2`; both use the same durable Redis service. Direct API ports 3001 and 3002 are bound to localhost for testing. Set the same VAPID key pair for push on both replicas. Configured Redis must be available at startup; a replica stops producing deliveries if it loses Redis rather than starting a separate local feed.

```sh
LIVE_WS_URLS=ws://localhost:3001,ws://localhost:3002 npm run test:live
```

This distributes 50 clients across both instances and reconnects a client through the other hub. `npm run test:cluster` starts an isolated Redis process and two APIs, runs that test, kills the simulator leader, and verifies failover and contiguous history. It requires `redis-server` on PATH (or `REDIS_SERVER_BIN=/path/to/redis-server`). Temporary data and processes are removed afterward.

Redis shares accounts, predictions, chat history and rate limits, the ball feed and replay, innings state, recaps, commentary, and push configuration. Signup uses an atomic email check, predictions lock against the committed delivery sequence, and leaderboard points are derived from committed deliveries. Sessions work across replicas when they share the same `JWT_SECRET`. Local JSON snapshots remain available for standalone development.

## Deploy to Vercel

Import `amg1412/krikbuzz` into Vercel with the **Vite** framework preset. The checked-in `vercel.json` builds the PWA and routes `/api/*` and `/ws` to the exported HTTP server in `api/server.ts`. Fluid compute is enabled for native WebSocket connections. No separate backend host is required.

Set these server-only project environment variables before deploying:

- `REDIS_URL`: a reachable Redis TCP/TLS connection URL (`rediss://…` for TLS), with Streams, Pub/Sub, and Lua support. Use durable storage and a no-eviction policy. Production and preview deployments should use separate Redis databases.
- `JWT_SECRET`: a long random value shared by all function instances.
- `GROQ_API_KEY`: optional, enables AI commentary and recaps.
- `VAPID_SUBJECT`: your contact email in `mailto:…` form. Optionally set both `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`; otherwise the app generates a shared pair and persists it in Redis.

Vercel mode requires Redis and a JWT secret and never reads or writes local data files. Accounts are created through the **Register** button. Existing development accounts in ignored `data/` files are not uploaded to GitHub or Vercel. To create the example fan account on a deployment, set `API_URL` to its HTTPS URL and `DEMO_PASSWORD` in your shell, then run `npm run account:demo`; this verifies login without printing a session token.

WebSocket clients replay from their last sequence when the function reaches its duration limit and reconnects. The demo simulator runs while at least one viewer is connected and pauses while the deployment is idle; it resumes from Redis when a viewer returns. Redis elects one active simulator across instances. This is a viewer-driven simulation, not an always-on scheduled data producer.

`npm run test:vercel` exercises the exported HTTP server across two instances with local filesystem persistence disabled, including cross-instance signup/login/chat, shared VAPID keys, 50 WebSocket clients, ordered replay, score reconciliation, and simulator failover. Like `test:cluster`, it needs `redis-server` on PATH or `REDIS_SERVER_BIN`.

Vercel references: [WebSocket support](https://vercel.com/docs/functions/websockets), [Node.js functions](https://vercel.com/docs/functions/runtimes/node-js).

## Simulation and scorecard

The simulator uses separate eleven-player batting orders, rotates strike after odd runs and at over ends, replaces dismissed batters, keeps a bowler throughout each over, and limits bowlers to four overs. Weighted outcomes vary by innings phase; wides/no-balls add extras and do not advance the over, and no-balls protect the subsequent free hit from the modeled dismissals. These are fictional deliveries, not real match results.

The server and browser use the same scoring function. Team totals equal batter runs plus extras; the scorecard includes dismissals and bowling figures. Complete delivery history is fetched after reload/reconnect, and the browser retains it for offline scoring rather than truncating an innings. The previous innings total stays visible during a chase.

Existing legacy simulation data is backed up under `data/store-before-scoring-v2-*.json` and regenerated with valid player/strike progression on first startup. Legacy recaps and predictions are cleared because they refer to the old deliveries. Redis uses a separate `krikbuzz:v2:*` feed namespace so old inaccurate stream records are preserved separately.

## API contract

- `GET /api/health`
- `POST /api/auth/signup` (`email`, `password`, `name`) / `POST /api/auth/login` (`email`, `password`)
- `GET /api/matches` / `GET /api/matches/:id/balls?since=<seq>`
- `GET /api/matches/:id/summary` returns the latest completed innings recap with three data-derived highlights.
- WebSocket `/ws?matchId=demo&since=<seq>` emits ordered `ball` messages, then asynchronous `commentary` messages.
- `GET /api/push/vapid-public-key`; authenticated `POST` / `DELETE /api/push/subscribe` manage wicket notification subscriptions.
- `POST /api/matches/:id/predictions` (`innings`, `over`, `bucket`)
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` (`text`) / `POST /api/matches/:id/ask` (`question`)
- `POST /api/matches/:id/simulate` (admin only)

Fan routes require `Authorization: Bearer <token>`. To grant admin access, first register and verify ownership of the account, then run `npm run account:admin -- owner@example.com` from a trusted operator console with the correct `.env`. Stop the standalone API before editing its local store, then restart it; Redis-backed instances read the updated role on the next request. `ADMIN_EMAIL` no longer grants privileges during signup. Production requires a non-placeholder JWT secret of at least 32 characters.

## Implementation notes

Reconnects send the last processed sequence in `since`. With Redis configured, each ball is written to a shared Redis Stream under a Redis-generated monotonic sequence and broadcast via Redis Pub/Sub to sockets connected to either instance. New sockets are added to a local live queue while stream history is read; live frames are buffered and sequence-deduplicated against the ordered replay before the connection becomes live. One Redis lease elects a simulator instance. Lease renewal checks ownership atomically; each delivery commit checks the lease and atomically allocates its sequence, appends to the replay stream, updates innings state, and publishes the event. The next owner reloads shared history before generating a delivery.

Ask-the-match answers are generated from the stored active-innings deliveries and supported question intents only; with Groq configured, the LLM routes natural-language questions into a controlled intent list, while deterministic templates render the final answer from stored facts. Unsupported questions receive an explicit limitation instead of an invented statistic. Groq commentary is generated after the ball is stored and broadcast. At innings end, Groq summarizes supplied aggregates and the server independently builds three highlights from delivery data. Wicket notifications are sent after the live feed event, and expired browser subscriptions are pruned. Without a provider key, the app uses a deterministic delivery-only commentary fallback, keyword abuse checks, and question-intent matching.

## 50-client live fan-out test

With the server running, execute `npm run test:live`. The check connects 50 WebSocket clients, measures time from the ball's server timestamp until the slowest client receives it (must be under one second), disconnects a client, then verifies that its reconnect replay is contiguous and in sequence order. For a hosted deployment, set `LIVE_API_URL` and `LIVE_WS_URL` to that environment's public API and WebSocket origins before running the same test. A Redis service is needed to exercise cross-instance fan-out.

The local JSON store is appropriate for a single-instance demo, not 100,000 concurrent fans. Redis now shares hub and fan state across instances; a larger deployment should move long-term account and prediction history to a transactional database and add retention to the delivery stream. At 100,000 fans, first watch socket gateway egress/buffer growth and simulator/API CPU; use a load balancer with sticky WebSocket support, multiple gateways, Redis pub/sub or a managed realtime broker, Postgres, and CDN/edge delivery for static assets. Run the 50-client test against the actual public link and repeat at the target concurrency; localhost is not proof of public network performance.

See [SECURITY_REVIEW.md](SECURITY_REVIEW.md) for the security review, fixes, and remaining deployment considerations.
