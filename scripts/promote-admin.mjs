import 'dotenv/config';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { createClient } from 'redis';
import path from 'node:path';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) throw new Error('Usage: npm run account:admin -- verified-owner@example.com');
// Run only from a trusted operator console, after confirming the account belongs to its intended owner.
if (process.env.REDIS_URL) {
  const client = createClient({ url: process.env.REDIS_URL });
  client.on('error', () => console.error('Redis connection failed. Check REDIS_URL.'));
  await client.connect();
  try {
    const updated = await client.eval(`
      local raw = redis.call('HGET', KEYS[1], ARGV[1])
      if not raw then return 0 end
      local user = cjson.decode(raw); user.role = 'admin'
      redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(user)); return 1`, {
      keys: ['krikbuzz:v2:users'], arguments: [email],
    });
    if (!Number(updated)) throw new Error('Register this account before promoting it.');
  } finally { await client.quit(); }
} else {
  // Stop the local API before running this command so it cannot overwrite the store snapshot.
  const filename = path.resolve(process.env.DATA_DIR ?? './data', 'store.json');
  const store = JSON.parse(await readFile(filename, 'utf8'));
  const user = store.users.find((item) => item.email === email);
  if (!user) throw new Error('Register this account before promoting it.');
  user.role = 'admin';
  const temporary = `${filename}.admin.tmp`;
  await writeFile(temporary, JSON.stringify(store, null, 2), { mode: 0o600 });
  await rename(temporary, filename);
}
console.log('Existing account promoted to admin. Sign in again to refresh the displayed role.');
