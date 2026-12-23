import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoFeed } from './demo-feed.js';
import { inningsComplete, scoreInnings } from './cricket.js';

test('independent instances and cold starts produce identical scheduled deliveries', () => {
  const first = createDemoFeed(100);
  const second = createDemoFeed(100);
  for (const now of [1234567800000, 1234567801250, 1234567830000]) {
    assert.deepEqual(first(now), second(now));
    assert.deepEqual(first(now), createDemoFeed(100)(now));
  }
});
test('round transitions preserve complete innings and monotonic replay sequences', () => {
  const feed = createDemoFeed(100);
  const duration = 25600;
  for (const round of [10, 100, 1000]) {
    const snapshot = feed(round * duration);
    assert.equal(snapshot.currentInnings, round * 2 + 1);
    for (const innings of [(round - 1) * 2 + 1, (round - 1) * 2 + 2]) {
      assert.equal(inningsComplete(snapshot.balls, innings), true);
      const score = scoreInnings(snapshot.balls, innings);
      assert.ok(score.legal <= 120);
      assert.equal(score.runs, score.batters.reduce((sum, [, batter]) => sum + batter.runs, score.extras));
    }
    for (let index = 1; index < snapshot.balls.length; index++) assert.ok(snapshot.balls[index].seq > snapshot.balls[index - 1].seq);
    assert.ok(snapshot.balls.every((ball) => Date.parse(ball.createdAt) <= round * duration));
    const after = feed(round * duration + 2000);
    assert.ok(after.balls.at(-1)!.seq > snapshot.balls.at(-1)!.seq);
  }
});
