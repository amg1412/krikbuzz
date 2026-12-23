# Krikbuzz Live

A cricket match centre with simulated live scores, scorecards, wicket alerts, match recaps, predictions, and fan chat.

Use **Register** to create an account, or **Sign in** to join the action.

## Run locally

Requires Node.js 22.

```sh
npm install
cp -n .env.example .env
npm run dev
```

Configure `.env` before starting, then open <http://localhost:5173>.

Public scores work without configuration. Set `JWT_SECRET` (at least 32 random characters) on Vercel to enable accounts. Demo accounts and chat are temporary there.
