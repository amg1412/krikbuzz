import assert from 'node:assert/strict';
import test from 'node:test';
import { type Ball, simulateDelivery, scoreInnings, inningsComplete, teams } from './cricket.js';

test('100 simulated T20 innings obey player, bowling, and scoring invariants', () => {
  let seed = 42;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const totals: number[] = [];
  let chases = 0;
  for (let match = 0; match < 50; match++) {
    const balls: Ball[] = [];
    for (let innings = 1; innings <= 2; innings++) {
      const dismissed = new Set<string>();
      const overBowlers = new Map<number, string>();
      while (!inningsComplete(balls, innings)) {
        const ball = simulateDelivery(balls, innings, balls.length + 1, random);
        assert.ok(teams[innings - 1].includes(ball.batsman));
        assert.ok(teams[innings % 2].includes(ball.bowler));
        assert.ok(!dismissed.has(ball.batsman));
        if (ball.isWicket) dismissed.add(ball.batsman);
        if (overBowlers.has(ball.over)) assert.equal(ball.bowler, overBowlers.get(ball.over));
        else {
          assert.notEqual(ball.bowler, overBowlers.get(ball.over - 1));
          overBowlers.set(ball.over, ball.bowler);
        }
        balls.push(ball);
        assert.ok(balls.length < 300);
      }
      const score = scoreInnings(balls, innings);
      assert.ok(score.legal <= 120);
      assert.ok(score.wickets <= 10);
      assert.equal(score.runs, score.batters.reduce((sum, [, batter]) => sum + batter.runs, score.extras));
      assert.equal(score.runs, score.bowlers.reduce((sum, [, bowler]) => sum + bowler.runs, 0));
      assert.equal(score.legal, score.bowlers.reduce((sum, [, bowler]) => sum + bowler.legal, 0));
      for (const [, bowler] of score.bowlers) assert.ok(bowler.legal <= 24);
      if (innings === 2 && score.runs > scoreInnings(balls, 1).runs) chases++;
      totals.push(score.runs);
    }
  }
  const average = totals.reduce((sum, runs) => sum + runs, 0) / totals.length;
  assert.ok(average > 125 && average < 200, `Average T20 total: ${average}`);
  assert.ok(chases > 0);
});

test('singles and completed overs rotate strike; wides do not count as balls faced', () => {
  const first = simulateDelivery([], 1, 1, () => 0.4);
  assert.equal(first.runs, 1);
  const second = simulateDelivery([first], 1, 2, () => 0.4);
  assert.equal(second.batsman, teams[0][1]);
  const wide = simulateDelivery([], 1, 1, () => 0.01);
  const noBall = simulateDelivery([wide], 1, 2, () => 0.03);
  const freeHit = simulateDelivery([wide, noBall], 1, 3, () => 0.05);
  assert.equal(freeHit.isWicket, false);
  assert.equal(freeHit.ball, 1);
  const score = scoreInnings([wide, noBall, freeHit], 1);
  assert.equal(score.legal, 1);
  assert.equal(score.batters[0][1].balls, 2);
  assert.equal(score.extras, 2);
});
