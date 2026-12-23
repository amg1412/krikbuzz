import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const port = Number(process.env.TEST_STARTUP_PORT ?? 13011);
async function check(env, expectedCode, expectedIssues) {
  const args = process.env.TEST_FUNCTION_ENTRY ? ['scripts/vercel-test-server.mjs'] : ['--import', 'tsx', 'scripts/vercel-test-server.mjs'];
  const child = spawn(process.execPath, args, { env: { ...process.env, VERCEL: '1', PORT: String(port), JWT_SECRET: '', ...env }, stdio: 'ignore' });
  try {
    let response;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) }); break; } catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    assert.ok(response, 'Vercel entry point must load even when the backend cannot start');
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.equal(result.code, expectedCode);
    if (expectedIssues) assert.deepEqual(result.configurationIssues, expectedIssues);
    assert.ok(!JSON.stringify(result).includes('test-secret-only-at-least-32-characters'));
    const retry = await fetch(`http://127.0.0.1:${port}/api/matches`);
    assert.equal(retry.status, 503, 'a failed startup must not terminate the function');
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  }
}
await check({}, 'BACKEND_NOT_CONFIGURED', ['JWT_SECRET']);
await check({ JWT_SECRET: 'replace-with-at-least-32-random-characters' }, 'BACKEND_NOT_CONFIGURED', ['JWT_SECRET']);
console.log('Missing or invalid JWT secrets return safe errors without terminating the function: passed');
