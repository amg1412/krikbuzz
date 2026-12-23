import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const ports = [13001, 13002, 13003];
const children = [];
let logs = '';
function run(args, env = {}) {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  child.on('error', (error) => { logs += error.message; });
  children.push(child);
  return child;
}
async function start(port) {
  const args = process.env.TEST_FUNCTION_ENTRY ? ['scripts/vercel-test-server.mjs'] : ['--import', 'tsx', 'scripts/vercel-test-server.mjs'];
  run(args, { PORT: String(port), VERCEL: '1', JWT_SECRET: 'temporary-demo-test-secret-at-least-32-characters', DATA_DIR: '/proc/krikbuzz-no-files', SIMULATION_INTERVAL_MS: process.env.TEST_SIMULATION_INTERVAL_MS ?? '35', GROQ_API_KEY: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' });
  const api = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      const response = await fetch(`${api}/api/health`);
      if (response.ok) {
        const health = await response.json();
        assert.equal(health.storage, 'temporary');
        return api;
      }
    } catch { /* Wait for process startup. */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`API startup failed on ${port}`);
}
const facts = (balls) => balls.map(({ commentary, ...ball }) => ball);
async function reconcile(api) {
  const { matches } = await (await fetch(`${api}/api/matches`)).json();
  const match = matches[0];
  const { balls } = await (await fetch(`${api}/api/matches/demo/balls?since=0`)).json();
  const deliveries = balls.filter((ball) => ball.innings === match.innings && ball.seq <= (match.lastBall?.seq ?? 0));
  assert.equal(match.runs, deliveries.reduce((sum, ball) => sum + ball.totalRuns, 0));
  assert.equal(match.wickets, deliveries.filter((ball) => ball.isWicket).length);
  assert.equal(match.legalBalls, deliveries.filter((ball) => ball.isLegal).length);
  return balls;
}
try {
  const [firstApi, secondApi] = await Promise.all(ports.slice(0, 2).map(start));
  const headers = { 'Content-Type': 'application/json' };
  const credentials = { email: 'demo-test@example.com', password: 'test-password-2026', name: 'Demo Fan' };
  const signup = await fetch(`${firstApi}/api/auth/signup`, { method: 'POST', headers, body: JSON.stringify(credentials) });
  assert.equal(signup.status, 201);
  const { token, user } = await signup.json();
  assert.equal(user.role, 'fan');
  const authHeaders = { ...headers, Authorization: `Bearer ${token}` };
  assert.equal((await fetch(`${secondApi}/api/auth/me`, { headers: authHeaders })).status, 200, 'signed fan sessions must work across instances');
  const login = await fetch(`${firstApi}/api/auth/login`, { method: 'POST', headers, body: JSON.stringify(credentials) });
  assert.equal(login.status, 200);
  assert.equal((await fetch(`${firstApi}/api/matches`, { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await fetch(`${firstApi}/api/matches/demo/simulate`, { method: 'POST', headers: authHeaders })).status, 403);
  assert.equal((await fetch(`${firstApi}/api/push/subscribe`, { method: 'POST', headers: authHeaders, body: JSON.stringify({ subscription: { endpoint: 'http://127.0.0.1/internal', keys: { auth: 'bad', p256dh: 'bad' } } }) })).status, 400);
  const push = await (await fetch(`${firstApi}/api/push/vapid-public-key`)).json();
  assert.equal(push.enabled, false, 'missing optional push keys must not prevent startup');
  assert.equal((await fetch(`${firstApi}/api/matches/demo/chat`, { method: 'POST', headers: authHeaders, body: JSON.stringify({ text: 'Great match!' }) })).status, 201);
  const firstBalls = await reconcile(firstApi);
  const secondBalls = await reconcile(secondApi);
  const common = new Set(firstBalls.map((ball) => ball.seq));
  assert.deepEqual(facts(secondBalls.filter((ball) => common.has(ball.seq))), facts(firstBalls.filter((ball) => secondBalls.some((other) => other.seq === ball.seq))));
  const load = run(['scripts/live-load-test.mjs'], { LIVE_API_URL: firstApi, LIVE_WS_URLS: ports.slice(0, 2).map((port) => `ws://127.0.0.1:${port}`).join(',') });
  assert.equal(await new Promise((resolve) => load.once('exit', resolve)), 0, '50-client delivery and reconnect replay');
  const freshApi = await start(ports[2]);
  assert.equal((await fetch(`${freshApi}/api/auth/me`, { headers: authHeaders })).status, 200, 'existing signed fan sessions survive a cold start');
  const freshBalls = await reconcile(freshApi);
  const existingBalls = await reconcile(secondApi);
  const ids = new Set(freshBalls.map((ball) => ball.seq));
  assert.deepEqual(facts(existingBalls.filter((ball) => ids.has(ball.seq))), facts(freshBalls.filter((ball) => existingBalls.some((other) => other.seq === ball.seq))));
  console.log(logs.match(/\{\s*"clients"[\s\S]*?"status": "passed"\s*\}/)?.[0] ?? logs);
  console.log('JWT-only startup, scorecard totals, identical public deliveries across instances/cold starts, fan sessions, and optional push configuration: passed');
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
}
