import WebSocket from 'ws';

const apiUrl = process.env.LIVE_API_URL ?? 'http://localhost:3001';
const wsBase = process.env.LIVE_WS_URL ?? 'ws://localhost:3001';
const wsBases = (process.env.LIVE_WS_URLS ?? wsBase).split(',');
const clientCount = Number(process.env.LIVE_CLIENTS ?? 50);
const timeoutMs = 15_000;
const sockets = new Set();

async function getLatestSeq() {
  const response = await fetch(`${apiUrl}/api/matches/demo/balls?since=0`);
  if (!response.ok) throw new Error(`Could not read ball history: HTTP ${response.status}`);
  const { balls } = await response.json();
  return balls.at(-1)?.seq ?? 0;
}
function connect(since, origin = wsBases[0]) {
  const socket = new WebSocket(`${origin}/ws?matchId=demo&since=${since}`, { perMessageDeflate: false });
  sockets.add(socket);
  const ballTimes = new Map();
  let connectedResolve;
  const connected = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket handshake timed out')), timeoutMs);
    connectedResolve = (message) => { clearTimeout(timer); resolve(message); };
    socket.once('error', (error) => { clearTimeout(timer); reject(error); });
  });
  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === 'connected') connectedResolve(message);
    if (message.type === 'ball') ballTimes.set(message.seq, { receivedAt: Date.now(), createdAt: Date.parse(message.createdAt) });
  });
  return { socket, connected, ballTimes };
}
function waitFor(check, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const value = check();
      if (value) { clearInterval(timer); resolve(value); }
      else if (Date.now() - started > timeoutMs) { clearInterval(timer); reject(new Error(`Timed out waiting for ${label}`)); }
    }, 20);
  });
}

const baseline = await getLatestSeq();
const clients = Array.from({ length: clientCount }, (_, index) => connect(baseline, wsBases[index % wsBases.length]));
try {
  await Promise.all(clients.map(({ connected }) => connected));
  const firstLiveBall = await waitFor(() => {
    for (const client of clients) for (const [seq, timing] of client.ballTimes) if (seq > baseline) return { seq, createdAt: timing.createdAt };
    return null;
  }, 'the next live ball');
  await waitFor(() => clients.every((client) => client.ballTimes.has(firstLiveBall.seq)), `delivery ${firstLiveBall.seq} on all ${clientCount} clients`);
  const deliveries = clients.map((client) => client.ballTimes.get(firstLiveBall.seq).receivedAt);
  const fanoutMs = Math.max(...deliveries) - firstLiveBall.createdAt;
  if (fanoutMs >= 1000) throw new Error(`Ball reached the slowest client in ${fanoutMs}ms (must be under 1000ms)`);

  const replayBaseline = Math.max(...clients.flatMap((client) => [...client.ballTimes.keys()]));
  clients[0].socket.close();
  await waitFor(() => [...clients[1].ballTimes.keys()].filter((seq) => seq >= replayBaseline + 2).length >= 1, 'two balls after disconnect');
  const reconnecting = connect(replayBaseline, wsBases.at(-1));
  const connectedInfo = await reconnecting.connected;
  const historyResponse = await fetch(`${apiUrl}/api/matches/demo/balls?since=${replayBaseline}`);
  if (!historyResponse.ok) throw new Error('Could not read replay history');
  const { balls: replayHistory } = await historyResponse.json();
  const expected = replayHistory.map((ball) => ball.seq).filter((seq) => seq <= connectedInfo.latestSeq);
  const replayed = await waitFor(() => {
    const seqs = [...reconnecting.ballTimes.keys()].filter((seq) => seq > replayBaseline && seq <= connectedInfo.latestSeq);
    return seqs.length >= expected.length ? seqs : null;
  }, 'ordered reconnect replay');
  if (JSON.stringify(replayed) !== JSON.stringify(expected)) throw new Error(`Replay differs from delivery history: got ${replayed.join(',')}, expected ${expected.join(',')}`);
  reconnecting.socket.close();

  console.log(JSON.stringify({ clients: clientCount, instances: wsBases.length, deliveredSeq: firstLiveBall.seq, fanoutMs, replayBaseline, replayedSeqs: replayed, status: 'passed' }, null, 2));
} finally {
  for (const socket of sockets) socket.close();
}
