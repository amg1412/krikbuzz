import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient } from 'redis';
import WebSocket from 'ws';

const root = await mkdtemp(path.join(tmpdir(), 'krikbuzz-cluster-'));
const redisPort = Number(process.env.TEST_REDIS_PORT ?? 16379);
const ports = [Number(process.env.TEST_API_PORT ?? 13001), Number(process.env.TEST_API_PORT ?? 13001) + 1];
const children = [];
const observers = [];
const vercelMode = process.env.TEST_VERCEL === '1';
let logs = '';
function run(command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  child.on('error', (error) => { logs += error.message; });
  children.push(child);
  return child;
}
async function waitFor(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const result = await check(); if (result) return result; } catch { /* Wait for startup. */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out: ${label}`);
}
const redis = createClient({ url: `redis://127.0.0.1:${redisPort}`, socket: { reconnectStrategy: false } });
redis.on('error', () => {});
try {
  run(process.env.REDIS_SERVER_BIN ?? 'redis-server', ['--bind', '127.0.0.1', '--port', String(redisPort), '--save', '', '--appendonly', 'no', '--dir', root]);
  await waitFor(async () => { if (!redis.isOpen) await redis.connect(); return redis.isReady; }, 'Redis startup');
  const serverArgs = vercelMode && process.env.TEST_FUNCTION_ENTRY ? ['scripts/vercel-test-server.mjs'] : ['--import', 'tsx', vercelMode ? 'scripts/vercel-test-server.mjs' : 'server/index.ts'];
  const servers = ports.map((port) => run(process.execPath, serverArgs, {
    VERCEL: vercelMode ? '1' : '', JWT_SECRET: 'cluster-test-secret-only-at-least-32-characters', PORT: String(port), REDIS_URL: `redis://127.0.0.1:${redisPort}`, DATA_DIR: vercelMode ? '/proc/krikbuzz-no-files' : path.join(root, String(port)),
    ADMIN_EMAIL: 'cluster@example.com', SIMULATION_INTERVAL_MS: '25', GROQ_API_KEY: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '',
  }));
  const health = await Promise.all(ports.map((port) => waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    return response.ok ? response.json() : null;
  }, `API :${port}`)));
  assert.ok(health.every((value) => value.hub === 'redis'));
  if (vercelMode) await redis.set('krikbuzz:v2:simulator:leader', 'test-registration', { PX: 10000 });
  for (const port of ports) observers.push(new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`));
  const [firstApi, secondApi] = ports.map((port) => `http://127.0.0.1:${port}`);
  const credentials = { email: 'cluster@example.com', password: 'cluster-password-2026', name: 'Cluster Fan' };
  const headers = { 'Content-Type': 'application/json' };
  const registrations = await Promise.all([firstApi, secondApi].map((api) => fetch(`${api}/api/auth/signup`, { method: 'POST', headers, body: JSON.stringify(credentials) })));
  assert.deepEqual(registrations.map((response) => response.status).sort(), [201, 409], 'concurrent signup must create exactly one account');
  const createdResponse = registrations.find((response) => response.status === 201);
  assert.equal((await createdResponse.json()).user.role, 'fan', 'an ADMIN_EMAIL match must not grant admin rights');
  const forbiddenOrigin = await fetch(`${firstApi}/api/matches`, { headers: { Origin: 'https://untrusted.example' } });
  assert.equal(forbiddenOrigin.status, 403);
  const login = await fetch(`${secondApi}/api/auth/login`, { method: 'POST', headers, body: JSON.stringify(credentials) });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const authHeaders = { ...headers, Authorization: `Bearer ${token}` };
  const session = await fetch(`${firstApi}/api/auth/me`, { headers: authHeaders });
  assert.equal(session.status, 200, 'session must work on the other instance');
  assert.equal(session.headers.get('cache-control'), 'no-store');
  const adminRoute = await fetch(`${firstApi}/api/matches/demo/simulate`, { method: 'POST', headers: authHeaders });
  assert.equal(adminRoute.status, 403);
  const invalidPush = await fetch(`${firstApi}/api/push/subscribe`, { method: 'POST', headers: authHeaders, body: JSON.stringify({ subscription: { endpoint: 'http://127.0.0.1/internal', keys: { auth: 'bad', p256dh: 'bad' } } }) });
  assert.equal(invalidPush.status, 400);
  const chat = await fetch(`${firstApi}/api/matches/demo/chat`, { method: 'POST', headers: authHeaders, body: JSON.stringify({ text: 'Great match!' }) });
  assert.equal(chat.status, 201);
  const chatHistory = await (await fetch(`${secondApi}/api/matches/demo/chat`)).json();
  assert.equal(chatHistory.messages.at(-1).text, 'Great match!');
  const pushKeys = await Promise.all([firstApi, secondApi].map(async (api) => (await (await fetch(`${api}/api/push/vapid-public-key`)).json()).publicKey));
  assert.ok(pushKeys[0]);
  assert.equal(pushKeys[0], pushKeys[1], 'VAPID keys must survive replica changes');
  if (vercelMode) {
    const predictionBody = JSON.stringify({ innings: 1, over: 0, bucket: '6-10' });
    const prediction = await fetch(`${firstApi}/api/matches/demo/predictions`, { method: 'POST', headers: authHeaders, body: predictionBody });
    assert.equal(prediction.status, 201);
    const duplicate = await fetch(`${secondApi}/api/matches/demo/predictions`, { method: 'POST', headers: authHeaders, body: predictionBody });
    assert.equal(duplicate.status, 409, 'predictions are unique across replicas');
    const foreignEndpoint = 'https://fcm.googleapis.com/fcm/send/foreign-subscription';
    await redis.hSet('krikbuzz:push:subscriptions', foreignEndpoint, JSON.stringify({ userId: 'another-user', subscription: { endpoint: foreignEndpoint } }));
    const unsubscribed = await fetch(`${firstApi}/api/push/subscribe`, { method: 'DELETE', headers: authHeaders, body: JSON.stringify({ endpoint: foreignEndpoint }) });
    assert.equal(unsubscribed.status, 200);
    assert.ok(await redis.hGet('krikbuzz:push:subscriptions', foreignEndpoint), 'one user cannot delete another user subscription');
    await redis.hDel('krikbuzz:push:subscriptions', foreignEndpoint);
    await redis.del('krikbuzz:v2:simulator:leader');
  }
  const load = run(process.execPath, ['scripts/live-load-test.mjs'], {
    LIVE_API_URL: `http://127.0.0.1:${ports[0]}`, LIVE_WS_URLS: ports.map((port) => `ws://127.0.0.1:${port}`).join(','),
  });
  assert.equal(await new Promise((resolve) => load.once('exit', resolve)), 0, '50-client cross-instance test');
  await waitFor(async () => Number(await redis.get('krikbuzz:v2:seq:demo')) >= 260, 'multiple complete innings');
  const owner = await redis.get('krikbuzz:v2:simulator:leader');
  await redis.set('krikbuzz:v2:simulator:leader', 'test-snapshot', { PX: 6000 });
  const lastSeq = Number(await redis.get('krikbuzz:v2:seq:demo'));
  await waitFor(async () => {
    for (const port of ports) {
      const { balls } = await (await fetch(`http://127.0.0.1:${port}/api/matches/demo/balls?since=0`)).json();
      if (balls.at(-1)?.seq !== lastSeq) return false;
      const { matches } = await (await fetch(`http://127.0.0.1:${port}/api/matches`)).json();
      const match = matches[0];
      const inningsBalls = balls.filter((ball) => ball.innings === match.innings);
      assert.equal(match.runs, inningsBalls.reduce((sum, ball) => sum + ball.totalRuns, 0));
      assert.equal(match.wickets, inningsBalls.filter((ball) => ball.isWicket).length);
      assert.equal(match.legalBalls, inningsBalls.filter((ball) => ball.isLegal).length);
      assert.ok(match.innings >= 3);
    }
    return true;
  }, 'both replicas reconcile live totals after innings transitions');
  await redis.set('krikbuzz:v2:simulator:leader', owner, { PX: 6000 });
  const leader = health.findIndex((value) => value.instanceId === owner);
  assert.ok(leader >= 0);
  servers[leader].kill('SIGTERM');
  const survivor = ports[1 - leader];
  const survivingSession = await fetch(`http://127.0.0.1:${survivor}/api/auth/me`, { headers: authHeaders });
  assert.equal(survivingSession.status, 200, 'account survives simulator instance shutdown');
  const baseline = Number(await redis.get('krikbuzz:v2:seq:demo'));
  await waitFor(async () => Number(await redis.get('krikbuzz:v2:seq:demo')) > baseline + 2, 'simulator failover');
  const response = await fetch(`http://127.0.0.1:${survivor}/api/matches/demo/balls?since=0`);
  const { balls } = await response.json();
  assert.deepEqual(balls.map((ball) => ball.seq), Array.from({ length: balls.length }, (_, i) => i + 1));
  console.log(logs.match(/\{\s*"clients"[\s\S]*?"status": "passed"\s*\}/)?.[0] ?? logs);
  console.log('Multiple innings, API scores, cross-instance signup/login/chat, shared push keys, simulator failover, and contiguous history: passed');
  if (vercelMode) console.log('Vercel exported HTTP server with filesystem disabled: passed');
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  for (const observer of observers) observer.terminate();
  if (redis.isOpen) await redis.quit().catch(() => {});
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  await Promise.all(children.map((child) => child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve))));
  await rm(root, { recursive: true, force: true });
}
