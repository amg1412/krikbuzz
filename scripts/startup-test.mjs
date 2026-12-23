import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';

const port = Number(process.env.TEST_STARTUP_PORT ?? 13011);
async function check(secret, enabled) {
  const args = process.env.TEST_FUNCTION_ENTRY ? ['scripts/vercel-test-server.mjs'] : ['--import', 'tsx', 'scripts/vercel-test-server.mjs'];
  const child = spawn(process.execPath, args, { env: { ...process.env, VERCEL: '1', PORT: String(port), DATA_DIR: '/proc/krikbuzz-no-files', JWT_SECRET: secret, VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', GROQ_API_KEY: '' }, stdio: 'ignore' });
  let socket;
  try {
    let response;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) }); break; } catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    assert.ok(response, 'public startup must work independently of account configuration');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const health = await response.json();
    assert.equal(health.authentication, enabled ? 'enabled' : 'unavailable');
    if (!enabled) assert.deepEqual(health.configurationIssues, ['JWT_SECRET']);
    const matchResponse = await fetch(`http://127.0.0.1:${port}/api/matches`);
    assert.equal(matchResponse.status, 200);
    const { matches } = await matchResponse.json();
    assert.equal(matches[0].authenticationEnabled, enabled);
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Public WebSocket did not connect')), 5000);
      socket.on('message', (raw) => { if (JSON.parse(raw.toString()).type === 'connected') { clearTimeout(timer); resolve(); } });
      socket.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    if (!enabled) {
      for (const path of ['/api/auth/signup', '/api/auth/login', '/api/matches/demo/chat', '/api/matches/demo/predictions']) {
        const denied = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(denied.status, 503, path);
        const result = await denied.json();
        assert.equal(result.code, 'AUTH_NOT_CONFIGURED');
        assert.ok(!JSON.stringify(result).includes('test-secret-only-at-least-32-characters'));
      }
    } else {
      const signup = await fetch(`http://127.0.0.1:${port}/api/auth/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'startup-test@example.com', password: 'test-password-2026', name: 'Test Fan' }) });
      assert.equal(signup.status, 201);
    }
  } finally {
    socket?.terminate();
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  }
}
await check('', false);
await check('replace-with-at-least-32-random-characters', false);
await check('too-short', false);
await check('test-secret-only-at-least-32-characters', true);
console.log('Public HTTP/WebSocket startup without secrets, fail-closed account routes, and configured signup: passed');
