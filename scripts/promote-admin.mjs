import 'dotenv/config';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) throw new Error('Usage: npm run account:admin -- verified-owner@example.com');
if (process.env.VERCEL === '1') throw new Error('Admin promotion requires a persistent local store.');
// Run from a trusted console after verifying ownership, with the local API stopped.
const filename = path.resolve(process.env.DATA_DIR ?? './data', 'store.json');
const store = JSON.parse(await readFile(filename, 'utf8'));
const user = store.users.find((item) => item.email === email);
if (!user) throw new Error('Register this account before promoting it.');
user.role = 'admin';
const temporary = `${filename}.admin.tmp`;
await writeFile(temporary, JSON.stringify(store, null, 2), { mode: 0o600 });
await rename(temporary, filename);
console.log('Existing account promoted to admin. Restart the API and sign in again.');
