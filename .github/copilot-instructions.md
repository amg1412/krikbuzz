# Krikbuzz Live project notes

- This workspace uses a React + Vite TypeScript PWA client and an Express + ws TypeScript server.
- Run both services with `npm run dev`; data persists to `data/store.json`.
- Keep ball sequence numbers monotonic and ensure WebSocket reconnect replay is ordered before buffered live subscriptions; use the shared Redis stream/pub-sub when `REDIS_URL` is configured.
- Keep Ask-the-match responses grounded in stored delivery data; do not generate unsupported statistics.
- Public signup always creates fans. Grant admin only through the trusted account:admin operator command; protected routes must enforce roles.
- Keep VAPID private keys out of tracked files; use the same configured keys across instances and send pushes only after wickets.
- Preserve the generated PWA service worker and its offline scorecard cache when changing Vite config.
