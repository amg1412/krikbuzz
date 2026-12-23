import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { createClient } from 'redis';
import * as webpush from 'web-push';
import type { PushSubscription as WebPushSubscription } from 'web-push';

import { type Ball, scoreInnings, inningsComplete, simulateDelivery } from './cricket.js';
import { sessionSecret, browserOriginAllowed, validPushSubscription } from './security.js';

type Role = 'fan' | 'admin';
type User = { id: string; email: string; name: string; passwordHash: string; role: Role };

type Prediction = { userId: string; matchId: string; innings: number; over: number; bucket: '0-5' | '6-10' | '11+'; points: number; settled: boolean };
type ChatMessage = { id: string; userId: string; userName: string; matchId: string; text: string; createdAt: string };
type PushSubscriptionRecord = { userId: string; subscription: WebPushSubscription };
type InningsSummary = { innings: number; summary: string; highlights: string[]; createdAt: string };
type Store = { users: User[]; balls: Ball[]; predictions: Prediction[]; chat: ChatMessage[]; subscriptions: PushSubscriptionRecord[]; summaries: InningsSummary[]; nextSeq: number; currentInnings: number; simulationVersion?: number };
type AuthedRequest = Request & { user?: Omit<User, 'passwordHash'> };
function asyncRoute(handler: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => { void handler(req, res, next).catch(next); };
}
const usersKey = 'krikbuzz:v2:users';
const predictionsKey = 'krikbuzz:v2:predictions';
const chatKey = 'krikbuzz:v2:chat';
const commentaryKey = 'krikbuzz:v2:commentary';
function predictionKey(prediction: Pick<Prediction, 'userId' | 'innings' | 'over'>) {
  return `${prediction.userId}:${prediction.innings}:${prediction.over}`;
}


const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 16 * 1024 });
const clients = new Map<string, Set<WebSocket>>();
const socketStates = new Map<WebSocket, { replaying: boolean; pending: unknown[] }>();
const chatRates = new Map<string, number[]>();
const port = Number(process.env.PORT ?? 3001);
const isVercel = process.env.VERCEL === '1';
if (isVercel && (!process.env.REDIS_URL || !process.env.JWT_SECRET)) {
  throw new Error('Vercel requires REDIS_URL and JWT_SECRET environment variables.');
}
const production = isVercel || process.env.NODE_ENV === 'production';
const jwtSecret = sessionSecret(process.env.JWT_SECRET, production);
const allowedOrigins = (process.env.APP_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
const dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR ?? path.resolve(dirname, '../data'));
const dataPath = path.join(dataDir, 'store.json');
const matchId = 'demo';
const instanceId = crypto.randomUUID();
const redisUrl = process.env.REDIS_URL;
const redisPublisher = redisUrl ? createClient({ url: redisUrl, socket: { connectTimeout: 2000, reconnectStrategy: false } }) : null;
const redisSubscriber = redisPublisher?.duplicate() ?? null;
const redisEventsChannel = 'krikbuzz:v2:events:demo';
const redisBallStream = 'krikbuzz:v2:balls:demo';
const redisSequenceKey = 'krikbuzz:v2:seq:demo';
const redisInningsKey = 'krikbuzz:v2:innings:demo';
const redisLeaderKey = 'krikbuzz:v2:simulator:leader';
let vapidPublicKey = '';
const match = { id: matchId, title: 'India vs Australia', format: 'T20 International', venue: 'Narendra Modi Stadium, Ahmedabad', status: 'LIVE', startTime: new Date().toISOString(), teams: [{ name: 'India', short: 'IND', flag: '🇮🇳', color: '#13885f' }, { name: 'Australia', short: 'AUS', flag: '🇦🇺', color: '#e8b838' }] };
let store: Store = { users: [], balls: [], predictions: [], chat: [], subscriptions: [], summaries: [], nextSeq: 1, currentInnings: 1, simulationVersion: 2 };
let saveQueue = Promise.resolve();

app.disable('x-powered-by');
if (isVercel) app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!browserOriginAllowed(req.headers.origin, req.headers.host, allowedOrigins, production)) return res.status(403).json({ error: 'Origin is not allowed.' });
  if (req.headers.origin) { res.setHeader('Access-Control-Allow-Origin', req.headers.origin); res.vary('Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '32kb' }));
const requestRates = new Map<string, { count: number; expires: number }>();
function limited(category: string, limit: number, windowMs: number) {
  return asyncRoute(async (req, res, next) => {
    const key = `krikbuzz:v2:rate:${category}:${req.ip ?? 'unknown'}`;
    let count: number;
    if (redisPublisher) {
      count = Number(await redisPublisher.eval(`
        local n = redis.call('INCR', KEYS[1])
        if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
        return n`, { keys: [key], arguments: [String(windowMs)] }));
    } else {
      const now = Date.now();
      for (const [id, item] of requestRates) if (item.expires <= now) requestRates.delete(id);
      const item = requestRates.get(key) ?? { count: 0, expires: now + windowMs };
      count = ++item.count; requestRates.set(key, item);
    }
    if (count > limit) { res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000))); return res.status(429).json({ error: 'Too many requests. Please try again later.' }); }
    next();
  });
}
app.use('/api/auth', limited('auth', 20, 10 * 60 * 1000));
app.use('/api/matches/:id/ask', limited('ask', 30, 60 * 1000));

async function persist() {
  if (isVercel) return;
  const snapshot = JSON.stringify(store, null, 2);
  saveQueue = saveQueue.then(async () => {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const tempPath = `${dataPath}.tmp`;
    await writeFile(tempPath, snapshot, { encoding: 'utf8', mode: 0o600 });
    await rename(tempPath, dataPath);
  }).catch((error: unknown) => console.error('Could not persist store:', error));
  return saveQueue;
}

async function loadStore() {
  if (isVercel) return;
  try {
    const saved = JSON.parse(await readFile(dataPath, 'utf8')) as Store;
    store = { users: saved.users ?? [], balls: saved.balls ?? [], predictions: saved.predictions ?? [], chat: saved.chat ?? [], subscriptions: saved.subscriptions ?? [], summaries: saved.summaries ?? [], nextSeq: saved.nextSeq ?? 1, currentInnings: saved.currentInnings ?? Math.max(1, ...saved.balls.map((ball) => ball.innings)) };
    if (saved.simulationVersion !== 2 && store.balls.length) {
      await writeFile(path.join(dataDir, `store-before-scoring-v2-${Date.now()}.json`), JSON.stringify(saved), { mode: 0o600 });
      const legacy = store.balls.sort((a, b) => a.seq - b.seq);
      store.balls = []; store.currentInnings = 1; store.summaries = [];
      let seed = 314159;
      const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
      for (const old of legacy) {
        if (inningsComplete(store.balls, store.currentInnings)) store.currentInnings++;
        store.balls.push({ ...simulateDelivery(store.balls, store.currentInnings, old.seq, random), createdAt: old.createdAt });
      }
      store.predictions = [];
    }
    store.simulationVersion = 2;
    store.nextSeq = Math.max(store.nextSeq, ...store.balls.map((ball) => ball.seq + 1), 1);
    await persist();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await persist();
  }
}

function publicUser(user: User) {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}
function signToken(user: User) {
  return jwt.sign({ sub: user.id }, jwtSecret, { algorithm: 'HS256', expiresIn: '14d' });
}
function authenticate(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in to continue.' });
  try {
    const payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    const user = store.users.find((item) => item.id === payload.sub);
    if (!user) return res.status(401).json({ error: 'Your session is no longer valid.' });
    req.user = publicUser(user);
    next();
  } catch {
    return res.status(401).json({ error: 'Your session is invalid or expired.' });
  }
}
function adminOnly(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
  next();
}
function matchExists(id: string, res: Response) {
  if (id !== matchId) {
    res.status(404).json({ error: 'Match not found.' });
    return false;
  }
  return true;
}
function sendToLocalMatch(id: string, message: unknown) {
  const sockets = clients.get(id);
  if (!sockets) return;
  const payload = JSON.stringify(message);
  for (const socket of sockets) {
    if (socket.readyState !== WebSocket.OPEN) continue;
    if (socket.bufferedAmount > 1024 * 1024) { socket.terminate(); continue; }
    const state = socketStates.get(socket);
    if (state?.replaying) state.pending.push(message);
    else socket.send(payload);
  }
}
function sendToMatch(id: string, message: unknown) {
  sendToLocalMatch(id, message);
  if (!redisPublisher?.isReady) return;
  void redisPublisher.publish(redisEventsChannel, JSON.stringify({ origin: instanceId, matchId: id, message })).catch((error: unknown) => console.error('Redis publish failed:', error));
}
function mergeBall(ball: Ball) {
  const existing = store.balls.findIndex((item) => item.seq === ball.seq);
  if (existing < 0) store.balls.push(ball);
  else store.balls[existing] = { ...store.balls[existing], ...ball };
  store.balls.sort((a, b) => a.seq - b.seq);
  store.nextSeq = Math.max(store.nextSeq, ball.seq + 1);
}
async function initializeRedis() {
  if (!redisPublisher || !redisSubscriber) return;
  redisPublisher.on('error', (error) => console.error('Redis publisher error:', error.message));
  redisSubscriber.on('error', (error) => console.error('Redis subscriber error:', error.message));
  try {
    await redisPublisher.connect();
    await redisSubscriber.connect();
    // Bootstrap once. Redis is authoritative for every later instance.
    await redisPublisher.eval(`
      if redis.call('EXISTS', KEYS[1]) == 0 then
        local balls = cjson.decode(ARGV[1])
        for _, ball in ipairs(balls) do
          redis.call('XADD', KEYS[2], tostring(ball.seq)..'-0', 'data', cjson.encode(ball))
        end
        redis.call('SET', KEYS[1], ARGV[2])
        redis.call('HSET', KEYS[3], 'current', ARGV[3])
      end
      return 1`, { keys: [redisSequenceKey, redisBallStream, redisInningsKey], arguments: [JSON.stringify(store.balls), String(store.nextSeq - 1), String(store.currentInnings)] });
    for (const user of store.users) await redisPublisher.hSetNX(usersKey, user.email, JSON.stringify(user));
    for (const prediction of store.predictions) await redisPublisher.hSetNX(predictionsKey, predictionKey(prediction), JSON.stringify(prediction));
    store.balls = [];
    store.nextSeq = 1;
    store.currentInnings = 1;
    store.summaries = [];
    const sharedSubscriptions = await redisPublisher.hGetAll('krikbuzz:push:subscriptions');
    for (const value of Object.values(sharedSubscriptions)) {
      try {
        const record = JSON.parse(value) as PushSubscriptionRecord;
        store.subscriptions = [...store.subscriptions.filter((item) => item.subscription.endpoint !== record.subscription.endpoint), record];
      } catch { /* Ignore malformed subscription records. */ }
    }
    const sharedSummaries = await redisPublisher.hGetAll('krikbuzz:v2:innings:summaries');
    for (const value of Object.values(sharedSummaries)) {
      try {
        const summary = JSON.parse(value) as InningsSummary;
        store.summaries = [...store.summaries.filter((item) => item.innings !== summary.innings), summary];
      } catch { /* Ignore malformed summary records. */ }
    }
    await redisSubscriber.subscribe(redisEventsChannel, (raw) => {
      try {
        const event = JSON.parse(raw) as { origin: string; matchId: string; message: Record<string, unknown> };
        if (event.origin === instanceId || event.matchId !== matchId) return;
        if (event.message.type === 'ball') {
          mergeBall(event.message as unknown as Ball);
          store.currentInnings = Math.max(store.currentInnings, Number(event.message.innings));
          void persist();
        } else if (event.message.type === 'innings') {
          store.currentInnings = Number(event.message.innings);
          void persist();
        } else if (event.message.type === 'commentary') {
          const ball = store.balls.find((item) => item.seq === Number(event.message.seq));
          if (ball) ball.commentary = String(event.message.commentary);
        } else if (event.message.type === 'innings-summary') {
          const summary = event.message.summary as InningsSummary;
          store.summaries = [...store.summaries.filter((item) => item.innings !== summary.innings), summary];
        }
        sendToLocalMatch(event.matchId, event.message);
      } catch (error) { console.error('Could not process Redis event:', error); }
    });
    await syncRedisHistory();
    await syncSharedFans();
    console.log('Redis pub/sub and replay stream connected.');
  } catch (error) {
    console.error('Configured Redis is unavailable:', error);
    if (redisSubscriber.isOpen) await redisSubscriber.quit().catch(() => undefined);
    if (redisPublisher.isOpen) await redisPublisher.quit().catch(() => undefined);
    throw error;
  }
}
async function syncRedisHistory() {
  if (!redisPublisher) return;
  const entries = await redisPublisher.xRange(redisBallStream, '-', '+') ?? [];
  for (const entry of entries) mergeBall(JSON.parse(entry.message.data) as Ball);
  store.currentInnings = Math.max(store.currentInnings, Number(await redisPublisher.hGet(redisInningsKey, 'current') ?? 1));
}
async function syncSharedFans() {
  if (!redisPublisher) return;
  const [users, predictions, chat, summaries, commentary] = await Promise.all([
    redisPublisher.hGetAll(usersKey), redisPublisher.hGetAll(predictionsKey),
    redisPublisher.lRange(chatKey, -1000, -1), redisPublisher.hGetAll('krikbuzz:v2:innings:summaries'),
    redisPublisher.hGetAll(commentaryKey),
  ]);
  store.users = Object.values(users).map((raw) => JSON.parse(raw) as User);
  store.predictions = Object.values(predictions).map((raw) => JSON.parse(raw) as Prediction);
  store.chat = chat.map((raw) => JSON.parse(raw) as ChatMessage);
  store.summaries = Object.values(summaries).map((raw) => JSON.parse(raw) as InningsSummary).sort((a, b) => a.innings - b.innings);
  for (const ball of store.balls) if (commentary[ball.seq]) ball.commentary = commentary[ball.seq];
}
async function ownsSimulatorLease() {
  if (!redisPublisher) return true;
  if (!redisPublisher.isReady) return false;
  return Number(await redisPublisher.eval(`
    if redis.call('GET', KEYS[1]) == ARGV[1] then
      redis.call('PEXPIRE', KEYS[1], 6000); return 1
    end
    if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', 6000) then return 1 end
    return 0`, { keys: [redisLeaderKey], arguments: [instanceId] })) === 1;
}
async function configurePush() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? 'mailto:admin@example.com', vapidPublicKey, process.env.VAPID_PRIVATE_KEY);
    return;
  }
  if (redisPublisher) {
    const key = 'krikbuzz:v2:vapid';
    await redisPublisher.set(key, JSON.stringify(webpush.generateVAPIDKeys()), { NX: true });
    const keys = JSON.parse((await redisPublisher.get(key))!) as { publicKey: string; privateKey: string };
    vapidPublicKey = keys.publicKey;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? 'mailto:admin@example.com', keys.publicKey, keys.privateKey);
    return;
  }
  const vapidPath = path.join(dataDir, 'vapid.json');
  try {
    const saved = JSON.parse(await readFile(vapidPath, 'utf8')) as { publicKey: string; privateKey: string };
    vapidPublicKey = saved.publicKey;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? 'mailto:admin@example.com', saved.publicKey, saved.privateKey);
  } catch {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const keys = webpush.generateVAPIDKeys();
    await writeFile(vapidPath, JSON.stringify(keys), { encoding: 'utf8', mode: 0o600 });
    vapidPublicKey = keys.publicKey;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? 'mailto:admin@example.com', keys.publicKey, keys.privateKey);
  }
}
async function sendWicketPush(ball: Ball) {
  if (redisPublisher) {
    const shared = await redisPublisher.hGetAll('krikbuzz:push:subscriptions');
    store.subscriptions = Object.values(shared).map((raw) => JSON.parse(raw) as PushSubscriptionRecord);
  }
  const subscriptions = store.subscriptions.filter((record) => validPushSubscription(record.subscription));
  const wicketInningsBalls = getInningsBalls(ball.innings).filter((delivery) => delivery.seq <= ball.seq);
  const runs = wicketInningsBalls.reduce((total, delivery) => total + delivery.totalRuns, 0);
  const wickets = wicketInningsBalls.filter((delivery) => delivery.isWicket).length;
  const legal = wicketInningsBalls.filter((delivery) => delivery.isLegal).length;
  const overs = `${Math.floor(legal / 6)}.${legal % 6}`;
  const payload = JSON.stringify({
    title: 'Wicket! The match just turned.',
    body: `${ball.batsman} is out — ${match.teams[(ball.innings - 1) % match.teams.length].short} ${runs}/${wickets} (${overs} ov).`,
    tag: `krikbuzz-wicket-${ball.seq}`,
    url: '/?match=demo',
  });
  const results = await Promise.allSettled(subscriptions.map(({ subscription }) => webpush.sendNotification(subscription, payload, { TTL: 90 })));
  const expired = new Set<string>();
  results.forEach((result, index) => {
    if (result.status === 'rejected' && (result.reason?.statusCode === 404 || result.reason?.statusCode === 410)) expired.add(subscriptions[index].subscription.endpoint);
    else if (result.status === 'rejected') console.error('Wicket push failed:', result.reason?.message ?? result.reason);
  });
  if (expired.size) {
    store.subscriptions = store.subscriptions.filter((item) => !expired.has(item.subscription.endpoint));
    if (redisPublisher?.isReady) await Promise.all([...expired].map((endpoint) => redisPublisher.hDel('krikbuzz:push:subscriptions', endpoint)));
    await persist();
  }
}
function getInningsBalls(innings: number) {
  return store.balls.filter((ball) => ball.matchId === matchId && ball.innings === innings);
}
function scoreboard() {
  const innings = store.currentInnings;
  const score = scoreInnings(store.balls, innings);
  return { innings, runs: score.runs, wickets: score.wickets, legalBalls: score.legal, overs: score.overs, runRate: score.rate, lastBall: getInningsBalls(innings).at(-1) ?? null };
}
function bucketFor(runs: number): Prediction['bucket'] {
  return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
}
function bucketIndex(bucket: Prediction['bucket']) {
  return bucket === '0-5' ? 0 : bucket === '6-10' ? 1 : 2;
}
async function settlePredictions() {
  await syncSharedFans();
  await persist();
  sendToMatch(matchId, { type: 'leaderboard', leaderboard: leaderboard() });
}
function leaderboard() {
  const scores = new Map<string, number>();
  for (const prediction of store.predictions) {
    const balls = getInningsBalls(prediction.innings).filter((ball) => ball.over === prediction.over);
    const complete = balls.filter((ball) => ball.isLegal).length === 6 || (inningsComplete(store.balls, prediction.innings) && balls.length > 0);
    const distance = Math.abs(bucketIndex(prediction.bucket) - bucketIndex(bucketFor(balls.reduce((sum, ball) => sum + ball.totalRuns, 0))));
    const points = complete ? distance === 0 ? 10 : distance === 1 ? 3 : 0 : 0;
    scores.set(prediction.userId, (scores.get(prediction.userId) ?? 0) + points);
  }
  return [...scores.entries()].map(([userId, points]) => {
    const user = store.users.find((item) => item.id === userId);
    return { userId, name: user?.name ?? 'Fan', points };
  }).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name)).slice(0, 20);
}
async function callGroq(system: string, prompt: string, temperature = 0.2): Promise<string | null> {
  const key = process.env.GROQ_API_KEY;
  if (!key) return null;
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile', temperature, max_tokens: 110, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }),
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return null;
    const result = await response.json() as { choices?: { message?: { content?: string } }[] };
    return result.choices?.[0]?.message?.content?.trim().slice(0, 280) ?? null;
  } catch {
    return null;
  }
}
function fallbackCommentary(ball: Ball) {
  if (ball.isWicket) return `Gone! ${ball.dismissal ?? 'A wicket falls'} — ${ball.runs} run${ball.runs === 1 ? '' : 's'} from the delivery.`;
  if (ball.runs === 6) return `Into the stands! ${ball.batsman} clears the ropes for six.`;
  if (ball.runs === 4) return `Timed beautifully — ${ball.batsman} finds the boundary for four.`;
  if (ball.extra) return `Extra runs: a ${ball.extra.replace('-', ' ')} adds ${ball.totalRuns} to the total.`;
  if (ball.runs === 0) return `Dot ball. ${ball.bowler} keeps ${ball.batsman} quiet.`;
  return `${ball.runs} run${ball.runs === 1 ? '' : 's'} taken; ${ball.batsman} keeps the scoreboard moving.`;
}
async function addCommentary(ball: Ball) {
  const ai = await callGroq('Write one brief, vivid cricket commentary line based only on the supplied delivery facts. Never add a statistic, event, or detail that is not present. Return only the line.', JSON.stringify({ batsman: ball.batsman, bowler: ball.bowler, runs: ball.runs, totalRuns: ball.totalRuns, wicket: ball.isWicket, extra: ball.extra ?? null, dismissal: ball.dismissal ?? null }));
  const target = store.balls.find((item) => item.seq === ball.seq);
  if (!target) return;
  target.commentary = ai || fallbackCommentary(ball);
  if (redisPublisher) await redisPublisher.hSet(commentaryKey, String(ball.seq), target.commentary);
  await persist();
  sendToMatch(matchId, { type: 'commentary', seq: ball.seq, commentary: target.commentary });
}
async function createInningsSummary(innings: number) {
  const balls = getInningsBalls(innings);
  const runs = balls.reduce((total, ball) => total + ball.totalRuns, 0);
  const wickets = balls.filter((ball) => ball.isWicket).length;
  const batters = new Map<string, number>();
  const bowlers = new Map<string, { wickets: number; conceded: number }>();
  const overs = new Map<number, number>();
  for (const ball of balls) {
    batters.set(ball.batsman, (batters.get(ball.batsman) ?? 0) + ball.runs);
    const bowler = bowlers.get(ball.bowler) ?? { wickets: 0, conceded: 0 };
    bowler.wickets += ball.isWicket ? 1 : 0;
    bowler.conceded += ball.totalRuns;
    bowlers.set(ball.bowler, bowler);
    overs.set(ball.over, (overs.get(ball.over) ?? 0) + ball.totalRuns);
  }
  const topBatter = [...batters.entries()].sort((a, b) => b[1] - a[1])[0];
  const topBowler = [...bowlers.entries()].sort((a, b) => b[1].wickets - a[1].wickets || a[1].conceded - b[1].conceded)[0];
  const biggestOver = [...overs.entries()].sort((a, b) => b[1] - a[1])[0];
  const team = match.teams[(innings - 1) % match.teams.length].short;
  const highlights = [
    topBatter ? `${topBatter[0]} led the scoring with ${topBatter[1]} runs.` : 'No batter registered a run in this innings.',
    topBowler?.[1].wickets ? `${topBowler[0]} took ${topBowler[1].wickets} wicket${topBowler[1].wickets === 1 ? '' : 's'}.` : 'No wickets were recorded in the innings.',
    biggestOver ? `Over ${biggestOver[0] + 1} was the most productive, adding ${biggestOver[1]} runs.` : `${team} finished on ${runs}/${wickets}.`,
  ];
  const fallback = `${team} closed the innings on ${runs}/${wickets} after ${Math.floor(balls.filter((ball) => ball.isLegal).length / 6)}.${balls.filter((ball) => ball.isLegal).length % 6} overs.`;
  const aiSummary = await callGroq('Write one concise innings wrap-up using only the supplied facts. Do not invent player actions, numbers, records, or outcomes. Return a single sentence.', JSON.stringify({ team, runs, wickets, topBatter: topBatter ?? null, leadingBowler: topBowler ?? null, bestOver: biggestOver ?? null, legalBalls: balls.filter((ball) => ball.isLegal).length }));
  const summary: InningsSummary = { innings, summary: aiSummary || fallback, highlights, createdAt: new Date().toISOString() };
  store.summaries = [...store.summaries.filter((item) => item.innings !== innings), summary].slice(-20);
  await persist();
  if (redisPublisher) await redisPublisher.hSet('krikbuzz:v2:innings:summaries', String(innings), JSON.stringify(summary));
  sendToMatch(matchId, { type: 'innings-summary', summary });
}
const localAbusePatterns = [/\b(?:fuck|shit|bitch|asshole|cunt|bastard)\b/i, /\b(?:kill yourself|go die)\b/i, /\b(?:chutiya|madarchod|bhenchod)\b/i];
async function isAbusive(text: string) {
  if (localAbusePatterns.some((pattern) => pattern.test(text))) return true;
  const decision = await callGroq('You are a strict fan-chat safety classifier. Reply with exactly BLOCK for targeted harassment, slurs, threats, or explicit abuse. Reply exactly ALLOW for ordinary sports banter, criticism, or neutral text.', text, 0);
  return decision?.toUpperCase().startsWith('BLOCK') ?? false;
}

app.use((req, _res, next) => {
  if (!redisPublisher || req.path === '/api/health') return next();
  void (async () => { await syncRedisHistory(); await syncSharedFans(); })().then(() => next()).catch(next);
});

app.get('/api/health', (_req, res) => res.status(redisPublisher && (!redisPublisher.isReady || !redisSubscriber?.isReady) ? 503 : 200).json({ status: redisPublisher && (!redisPublisher.isReady || !redisSubscriber?.isReady) ? 'degraded' : 'ok', instanceId, hub: redisPublisher ? 'redis' : 'local' }));
app.post('/api/auth/signup', asyncRoute(async (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string' || typeof name !== 'string' || !/^\S+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.length > 254 || password.length < 8 || Buffer.byteLength(password) > 72 || name.trim().length < 1) {
    return res.status(400).json({ error: 'Enter a valid email, a name, and a password of at least 8 characters.' });
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (store.users.some((user) => user.email === normalizedEmail)) return res.status(409).json({ error: 'An account with that email already exists.' });
  const user: User = { id: crypto.randomUUID(), email: normalizedEmail, name: name.trim().slice(0, 48), passwordHash: await bcrypt.hash(password, 10), role: 'fan' };
  if (redisPublisher && !await redisPublisher.hSetNX(usersKey, normalizedEmail, JSON.stringify(user))) {
    return res.status(409).json({ error: 'An account with that email already exists.' });
  }
  store.users.push(user);
  await persist();
  return res.status(201).json({ token: signToken(user), user: publicUser(user) });
}));
app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const { email, password } = req.body ?? {};
  const user = store.users.find((item) => item.email === String(email ?? '').trim().toLowerCase());
  if (!user || typeof password !== 'string' || Buffer.byteLength(password) > 72 || !await bcrypt.compare(password, user.passwordHash)) return res.status(401).json({ error: 'Email or password is incorrect.' });
  return res.json({ token: signToken(user), user: publicUser(user) });
}));
app.get('/api/auth/me', authenticate, (req: AuthedRequest, res) => res.json({ user: req.user }));
app.get('/api/push/vapid-public-key', (_req, res) => res.json({ enabled: Boolean(vapidPublicKey), publicKey: vapidPublicKey || null }));
app.get('/api/matches', (_req, res) => res.json({ matches: [{ ...match, ...scoreboard() }] }));
app.get('/api/matches/:id/balls', (req, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  const since = Math.max(0, Number.parseInt(String(req.query.since ?? '0'), 10) || 0);
  res.json({ balls: store.balls.filter((ball) => ball.matchId === matchId && ball.seq > since).sort((a, b) => a.seq - b.seq) });
});
app.get('/api/matches/:id/leaderboard', (req, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  res.json({ leaderboard: leaderboard() });
});
app.get('/api/matches/:id/summary', (req, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  return res.json({ summary: store.summaries.at(-1) ?? null });
});
app.post('/api/push/subscribe', authenticate, asyncRoute(async (req: AuthedRequest, res) => {
  const subscription = req.body?.subscription as WebPushSubscription | undefined;
  if (!validPushSubscription(subscription)) return res.status(400).json({ error: 'A valid browser push subscription is required.' });
  const record: PushSubscriptionRecord = { userId: req.user!.id, subscription };
  if (redisPublisher) {
    const accepted = await redisPublisher.eval(`
      local raw = redis.call('HGET', KEYS[1], ARGV[1])
      if raw and cjson.decode(raw).userId ~= ARGV[2] then return 0 end
      redis.call('HSET', KEYS[1], ARGV[1], ARGV[3]); return 1`, {
      keys: ['krikbuzz:push:subscriptions'], arguments: [subscription.endpoint, req.user!.id, JSON.stringify(record)],
    });
    if (!Number(accepted)) return res.status(409).json({ error: 'This subscription is already associated with another account.' });
  } else if (store.subscriptions.some((item) => item.subscription.endpoint === subscription.endpoint && item.userId !== req.user!.id)) {
    return res.status(409).json({ error: 'This subscription is already associated with another account.' });
  }
  store.subscriptions = [...store.subscriptions.filter((item) => item.subscription.endpoint !== subscription.endpoint), record];
  await persist();
  return res.status(201).json({ enabled: true });
}));
app.delete('/api/push/subscribe', authenticate, asyncRoute(async (req: AuthedRequest, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
  if (endpoint && redisPublisher) {
    await redisPublisher.eval(`
      local raw = redis.call('HGET', KEYS[1], ARGV[1])
      if raw and cjson.decode(raw).userId == ARGV[2] then return redis.call('HDEL', KEYS[1], ARGV[1]) end
      return 0`, { keys: ['krikbuzz:push:subscriptions'], arguments: [endpoint, req.user!.id] });
  }
  store.subscriptions = store.subscriptions.filter((item) => item.subscription.endpoint !== endpoint || item.userId !== req.user!.id);
  await persist();
  return res.json({ enabled: false });
}));
app.post('/api/matches/:id/predictions', authenticate, asyncRoute(async (req: AuthedRequest, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  const { innings, over, bucket } = req.body ?? {};
  if (!Number.isInteger(innings) || !Number.isInteger(over) || !['0-5', '6-10', '11+'].includes(bucket)) return res.status(400).json({ error: 'Choose a valid innings, over, and runs bucket.' });
  const state = scoreboard();
  const legal = state.legalBalls;
  const upcomingOver = Math.floor(legal / 6);
  if (innings !== state.innings || over !== upcomingOver || legal % 6 !== 0 || state.lastBall?.over === upcomingOver || inningsComplete(store.balls, innings)) return res.status(409).json({ error: 'Predictions lock when the over starts. Try again before the next over.' });
  if (store.predictions.some((item) => item.userId === req.user!.id && item.matchId === matchId && item.innings === innings && item.over === over)) return res.status(409).json({ error: 'You already predicted this over.' });
  const prediction: Prediction = { userId: req.user!.id, matchId, innings, over, bucket, points: 0, settled: false };
  if (redisPublisher) {
    const accepted = await redisPublisher.eval(`
      if tonumber(redis.call('GET', KEYS[1]) or '0') ~= tonumber(ARGV[1]) then return 0 end
      return redis.call('HSETNX', KEYS[2], ARGV[2], ARGV[3])`, {
      keys: [redisSequenceKey, predictionsKey], arguments: [String(store.nextSeq - 1), predictionKey(prediction), JSON.stringify(prediction)],
    });
    if (!Number(accepted)) return res.status(409).json({ error: 'This prediction is already recorded or the over has started.' });
  }
  store.predictions.push(prediction);
  void persist();
  return res.status(201).json({ prediction: { innings, over, bucket } });
}));
app.post('/api/matches/:id/chat', authenticate, asyncRoute(async (req: AuthedRequest, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 280) return res.status(400).json({ error: 'Messages must be between 1 and 280 characters.' });
  const now = Date.now();
  let allowed: boolean;
  if (redisPublisher) {
    allowed = Number(await redisPublisher.eval(`
      redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
      if redis.call('ZCARD', KEYS[1]) >= 5 then return 0 end
      redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3]); redis.call('PEXPIRE', KEYS[1], 10000); return 1`, {
      keys: [`krikbuzz:v2:chat-rate:${req.user!.id}`], arguments: [String(now - 10000), String(now), crypto.randomUUID()],
    })) === 1;
  } else {
    const recent = (chatRates.get(req.user!.id) ?? []).filter((stamp) => now - stamp < 10_000);
    allowed = recent.length < 5;
    if (allowed) { recent.push(now); chatRates.set(req.user!.id, recent); }
  }
  if (!allowed) return res.status(429).json({ error: 'Slow down — you can send 5 messages every 10 seconds.' });
  if (await isAbusive(text)) return res.status(422).json({ error: 'That message was blocked by our chat safety filter.' });
  const message: ChatMessage = { id: crypto.randomUUID(), userId: req.user!.id, userName: req.user!.name, matchId, text, createdAt: new Date().toISOString() };
  if (redisPublisher) await redisPublisher.multi().rPush(chatKey, JSON.stringify(message)).lTrim(chatKey, -1000, -1).exec();
  store.chat.push(message);
  if (store.chat.length > 1000) store.chat.splice(0, store.chat.length - 1000);
  await persist();
  sendToMatch(matchId, { type: 'chat', message });
  return res.status(201).json({ message });
}));
app.get('/api/matches/:id/chat', (req, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  return res.json({ messages: store.chat.filter((message) => message.matchId === matchId).slice(-60) });
});
app.post('/api/matches/:id/ask', asyncRoute(async (req, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  const question = typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 240) : '';
  if (!question) return res.status(400).json({ error: 'Ask a question about this match.' });
  const balls = getInningsBalls(scoreboard().innings);
  const current = scoreboard();
  const batters = new Map<string, { runs: number; balls: number; fours: number; sixes: number }>();
  const bowlers = new Map<string, { wickets: number; conceded: number; legal: number }>();
  for (const ball of balls) {
    const batter = batters.get(ball.batsman) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
    batter.runs += ball.runs;
    if (ball.extra !== 'wide') batter.balls += 1;
    if (ball.runs === 4) batter.fours += 1;
    if (ball.runs === 6) batter.sixes += 1;
    batters.set(ball.batsman, batter);
    const bowler = bowlers.get(ball.bowler) ?? { wickets: 0, conceded: 0, legal: 0 };
    bowler.wickets += ball.isWicket ? 1 : 0;
    bowler.conceded += ball.totalRuns;
    bowler.legal += ball.isLegal ? 1 : 0;
    bowlers.set(ball.bowler, bowler);
  }
  const topBatter = [...batters.entries()].sort((a, b) => b[1].runs - a[1].runs)[0];
  const topBowler = [...bowlers.entries()].sort((a, b) => b[1].wickets - a[1].wickets || a[1].conceded - b[1].conceded)[0];
  const q = question.toLowerCase();
  const knownIntents = ['top_scorer', 'top_bowler', 'run_rate', 'score', 'last_over', 'unsupported'] as const;
  type AskIntent = typeof knownIntents[number];
  const fallbackIntent: AskIntent = /top scorer|most runs|highest run/.test(q) ? 'top_scorer'
    : /top wicket|most wicket|best bowler|leading bowler/.test(q) ? 'top_bowler'
      : /run rate|scoring rate/.test(q) ? 'run_rate'
        : /score|how many runs|wickets|overs|innings/.test(q) ? 'score'
          : /last over|previous over/.test(q) ? 'last_over' : 'unsupported';
  const aiIntent = await callGroq('Classify the cricket question into exactly one intent: top_scorer, top_bowler, run_rate, score, last_over, unsupported. Choose unsupported unless it clearly asks about one of those match facts. Reply with only the intent.', question, 0);
  const intent: AskIntent = knownIntents.includes(aiIntent?.toLowerCase() as AskIntent) ? aiIntent!.toLowerCase() as AskIntent : fallbackIntent;
  let answer = '';
  if (intent === 'top_scorer') answer = topBatter ? `${topBatter[0]} is the top scorer with ${topBatter[1].runs} runs from ${topBatter[1].balls} balls.` : 'No batter has faced a delivery in this innings yet, so there is no top scorer to report.';
  else if (intent === 'top_bowler') answer = topBowler ? `${topBowler[0]} has the most wickets with ${topBowler[1].wickets}.` : 'No wickets have fallen in this innings yet, so there is no leading wicket-taker to report.';
  else if (intent === 'run_rate') answer = `The current run rate is ${current.runRate} runs per over.`;
  else if (intent === 'score') answer = `${match.teams[(current.innings - 1) % match.teams.length].short} are ${current.runs}/${current.wickets} after ${current.overs} overs (run rate ${current.runRate}).`;
  else if (intent === 'last_over') {
    const completed = Math.floor(current.legalBalls / 6) - (current.legalBalls % 6 === 0 ? 1 : 0);
    if (completed < 0) answer = 'No over has been completed in this innings yet.';
    else {
      const overBalls = balls.filter((ball) => ball.over === completed);
      const total = overBalls.reduce((sum, ball) => sum + ball.totalRuns, 0);
      answer = `Over ${completed + 1} added ${total} run${total === 1 ? '' : 's'}${overBalls.some((ball) => ball.isWicket) ? ' and included a wicket' : ''}.`;
    }
  } else answer = 'I can only answer from the match data currently available. Try asking about the score, top scorer, leading wicket-taker, run rate, or last over.';
  return res.json({ answer });
}));
app.post('/api/matches/:id/simulate', authenticate, adminOnly, asyncRoute(async (req, res) => {
  if (!matchExists(String(req.params.id), res)) return;
  const ball = await createBall();
  return res.status(ball ? 202 : 409).json(ball ? { status: 'simulated', ball } : { error: 'The simulator is busy or owned by another instance.' });
}));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status = (error as { status?: number })?.status;
  console.error('Request failed:', error instanceof Error ? error.name : 'Unknown error');
  res.status(status === 400 || status === 413 ? status : 500).json({ error: status === 413 ? 'Request is too large.' : status === 400 ? 'Invalid request body.' : 'Something went wrong.' });
});

let creatingBall = false;
async function createBall(): Promise<Ball | null> {
  if (creatingBall) return null;
  creatingBall = true;
  try {
    if (!await ownsSimulatorLease()) return null;
    if (redisPublisher) await syncRedisHistory();
    const state = scoreboard();
    const innings = inningsComplete(store.balls, state.innings) ? state.innings + 1 : state.innings;
    const ball = simulateDelivery(store.balls, innings, store.nextSeq);
    if (redisPublisher) {
      const committed = await redisPublisher.eval(`
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return nil end
        local ball = cjson.decode(ARGV[2])
        ball.seq = redis.call('INCR', KEYS[2])
        local data = cjson.encode(ball)
        redis.call('XADD', KEYS[3], tostring(ball.seq)..'-0', 'data', data)
        redis.call('HSET', KEYS[4], 'current', tostring(ball.innings))
        redis.call('PUBLISH', KEYS[5], cjson.encode({origin=ARGV[1], matchId='demo', message=cjson.decode(data)}))
        return data`, { keys: [redisLeaderKey, redisSequenceKey, redisBallStream, redisInningsKey, redisEventsChannel], arguments: [instanceId, JSON.stringify({ ...ball, type: 'ball' })] });
      if (!committed) return null;
      Object.assign(ball, JSON.parse(String(committed)));
    }
    if (innings !== state.innings) {
      void createInningsSummary(state.innings).catch(console.error);
      store.currentInnings = innings;
      sendToMatch(matchId, { type: 'innings', innings });
    }
    mergeBall(ball);
    void persist();
    // Redis commit already published the ball atomically with its stream entry.
    sendToLocalMatch(matchId, { type: 'ball', ...ball });
    if (ball.isWicket) void sendWicketPush(ball).catch(console.error);
    if (ball.isLegal && ball.ball === 6) void settlePredictions().catch(console.error);
    void addCommentary(ball).catch(console.error);
    return ball;
  } finally { creatingBall = false; }
}

server.on('upgrade', (request, socket, head) => {
  if (!browserOriginAllowed(request.headers.origin, request.headers.host, allowedOrigins, production)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
  if (url.pathname !== '/ws' && url.pathname !== '/api/server') return socket.destroy();
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
});
async function handleSocketConnection(ws: WebSocket, request: import('node:http').IncomingMessage) {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
  const requestedMatch = url.searchParams.get('matchId') ?? matchId;
  if (requestedMatch !== matchId) {
    ws.send(JSON.stringify({ type: 'error', error: 'Match not found.' }));
    ws.close(1008, 'Match not found');
    return;
  }
  const since = Math.max(0, Number.parseInt(url.searchParams.get('since') ?? '0', 10) || 0);
  const peers = clients.get(requestedMatch) ?? new Set<WebSocket>();
  peers.add(ws);
  clients.set(requestedMatch, peers);
  const state = { replaying: true, pending: [] as unknown[] };
  socketStates.set(ws, state);
  ws.on('close', () => { peers.delete(ws); socketStates.delete(ws); });
  ws.on('error', () => { peers.delete(ws); socketStates.delete(ws); });
  if (redisPublisher) { await syncRedisHistory(); await syncSharedFans(); }
  const replay = new Map<number, Ball>();
  for (const ball of store.balls) if (ball.matchId === requestedMatch && ball.seq > since) replay.set(ball.seq, ball);
  if (redisPublisher?.isReady) {
    try {
      const entries = (await redisPublisher.xRange(redisBallStream, `${since + 1}-0`, '+')) ?? [];
      for (const entry of entries) {
        try {
          const ball = JSON.parse(entry.message.data) as Ball;
          if (ball.seq > since) replay.set(ball.seq, ball);
        } catch { /* Ignore malformed stream entries without breaking reconnect. */ }
      }
    } catch (error) { console.error('Redis replay failed; using local delivery history:', error); }
  }
  let latestSent = since;
  for (const ball of [...replay.values()].sort((a, b) => a.seq - b.seq)) {
    if (ws.readyState !== WebSocket.OPEN) break;
    ws.send(JSON.stringify({ type: 'ball', ...ball }));
    latestSent = Math.max(latestSent, ball.seq);
  }
  for (const message of state.pending) {
    const event = message as { type?: string; seq?: number };
    if (event.type === 'ball' && Number(event.seq) <= latestSent) continue;
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    if (event.type === 'ball') latestSent = Math.max(latestSent, Number(event.seq));
  }
  state.pending.length = 0;
  state.replaying = false;
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'connected', latestSeq: latestSent, currentInnings: store.currentInnings }));
}
wss.on('connection', (ws: WebSocket, request) => { void handleSocketConnection(ws, request).catch((error) => { console.error(error); ws.close(1011, 'Replay failed'); }); });

await loadStore();
await initializeRedis();
await configurePush();
if (!isVercel) server.listen(port, '0.0.0.0', () => console.log(`Krikbuzz API + WebSocket listening on :${port}`));
export default server;
let simulationTickActive = false;
setInterval(() => {
  if (simulationTickActive || (isVercel && socketStates.size === 0)) return;
  simulationTickActive = true;
  void (async () => {
    try { await createBall(); }
    catch (error) { console.error('Simulator tick failed:', error); }
    finally { simulationTickActive = false; }
  })();
}, Number(process.env.SIMULATION_INTERVAL_MS ?? 2500));
