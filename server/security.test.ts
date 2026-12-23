import assert from 'node:assert/strict';
import test from 'node:test';
import { browserOriginAllowed, sessionSecret, validPushSubscription } from './security.js';

test('production requires an explicit strong session secret', () => {
  assert.throws(() => sessionSecret(undefined, true));
  assert.throws(() => sessionSecret('replace-with-at-least-32-random-characters', true));
  assert.throws(() => sessionSecret('short', true));
  assert.equal(sessionSecret('a'.repeat(64), true), 'a'.repeat(64));
  assert.notEqual(sessionSecret(undefined, false), sessionSecret(undefined, false));
});
test('browser origins are restricted to the application or an explicit allowlist', () => {
  assert.equal(browserOriginAllowed('https://app.example.com', 'app.example.com', [], true), true);
  assert.equal(browserOriginAllowed('https://evil.example', 'app.example.com', [], true), false);
  assert.equal(browserOriginAllowed('null', 'app.example.com', [], true), false);
  assert.equal(browserOriginAllowed('http://app.example.com', 'app.example.com', [], true), false);
  assert.equal(browserOriginAllowed('https://frontend.example.com', 'api.example.com', ['https://frontend.example.com'], true), true);
  assert.equal(browserOriginAllowed(undefined, 'api.example.com', [], true), true);
  assert.equal(browserOriginAllowed('http://localhost:8080', 'localhost:8080', [], true), true);
});
test('push subscriptions cannot point at arbitrary or private-network URLs', () => {
  const keys = { p256dh: Buffer.alloc(65).toString('base64url'), auth: Buffer.alloc(16).toString('base64url') };
  assert.equal(validPushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/example', keys }), true);
  for (const endpoint of ['http://127.0.0.1/admin', 'https://169.254.169.254/latest', 'https://fcm.googleapis.com.evil.example/push', 'https://user:password@fcm.googleapis.com/push', 'https://fcm.googleapis.com:444/push']) {
    assert.equal(validPushSubscription({ endpoint, keys }), false);
  }
  assert.equal(validPushSubscription({ endpoint: 'https://fcm.googleapis.com/push', keys: { auth: 'bad', p256dh: 'bad' } }), false);
});
