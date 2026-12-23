import { randomBytes } from 'node:crypto';

export function sessionSecretConfigured(value: string | undefined): value is string {
  return Boolean(value && value.length >= 32 && !/replace-with|local-development-secret/i.test(value));
}

export function sessionSecret(value: string | undefined, production: boolean) {
  if (sessionSecretConfigured(value)) return value;
  if (production) throw new Error('JWT_SECRET must contain at least 32 characters and cannot be a placeholder.');
  return randomBytes(32).toString('hex');
}

export function browserOriginAllowed(origin: string | undefined, host: string | undefined, allowed: string[], production: boolean) {
  if (!origin) return true; // Non-browser API and WebSocket clients have no Origin header.
  try {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) return false;
    return allowed.includes(origin) || (url.host === host && (!production || url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
  } catch { return false; }
}

export function validPushSubscription(value: unknown): value is { endpoint: string; keys: { p256dh: string; auth: string } } {
  if (!value || typeof value !== 'object') return false;
  const subscription = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof subscription.endpoint !== 'string' || subscription.endpoint.length > 2048) return false;
  try {
    const url = new URL(subscription.endpoint);
    const host = url.hostname;
    const provider = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(host)
      || host.endsWith('.notify.windows.com') || host.endsWith('.notify.live.net');
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port || !provider) return false;
    return ([['p256dh', 65], ['auth', 16]] as const).every(([key, length]) => {
      const raw = subscription.keys?.[key];
      return typeof raw === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(raw) && Buffer.from(raw, 'base64url').length === length;
    });
  } catch { return false; }
}
