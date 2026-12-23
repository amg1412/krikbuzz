import { type Ball, inningsComplete, simulateDelivery } from './cricket.js';

// Every replica derives the public demo from the same UTC schedule. No shared service is needed.
const sequenceStride = 1024;
export function createDemoFeed(intervalMs = 2500) {
  const duration = intervalMs * 256;
  const games = new Map<number, Ball[]>();
  let cachedTick = -1;
  let cached: { balls: Ball[]; currentInnings: number };
  function game(round: number) {
    const existing = games.get(round);
    if (existing) return existing;
    let seed = (round + 314159) >>> 0;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const balls: Ball[] = [];
    const firstInnings = round * 2 + 1;
    let innings = firstInnings;
    let illegal = 0;
    while (innings <= firstInnings + 1) {
      if (inningsComplete(balls, innings)) { innings++; illegal = 0; continue; }
      // Bound consecutive extras so an entire game always fits within its sequence allocation.
      const outcome = () => illegal >= 2 ? Math.max(0.035, random()) : random();
      const ball = simulateDelivery(balls, innings, round * sequenceStride + balls.length + 1, outcome);
      balls.push(ball);
      illegal = ball.isLegal ? 0 : illegal + 1;
    }
    balls.forEach((ball, index) => { ball.createdAt = new Date(round * duration + Math.floor((index + 1) * duration / balls.length)).toISOString(); });
    games.set(round, balls);
    for (const key of games.keys()) if (key < round - 1) games.delete(key);
    return balls;
  }
  return (now = Date.now()) => {
    if (now === cachedTick) return cached;
    cachedTick = now;
    const round = Math.floor(now / duration);
    const previous = round > 0 ? game(round - 1) : [];
    const current = game(round).filter((ball) => Date.parse(ball.createdAt) <= now);
    cached = { balls: [...previous, ...current], currentInnings: current.at(-1)?.innings ?? round * 2 + 1 };
    return cached;
  };
}
