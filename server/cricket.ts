export type Ball = { seq: number; matchId: string; innings: number; over: number; ball: number; batsman: string; bowler: string; runs: number; totalRuns: number; isWicket: boolean; isLegal: boolean; extra?: 'wide' | 'no-ball'; dismissal?: string; commentary?: string; createdAt: string };
export const teams = [
  ['R. Sharma', 'S. Gill', 'V. Kohli', 'S. Yadav', 'H. Pandya', 'R. Pant', 'R. Jadeja', 'A. Patel', 'K. Yadav', 'J. Bumrah', 'A. Singh'],
  ['T. Head', 'M. Marsh', 'J. Inglis', 'G. Maxwell', 'M. Stoinis', 'T. David', 'M. Wade', 'P. Cummins', 'M. Starc', 'A. Zampa', 'J. Hazlewood'],
];
const bowlingOrders = [
  ['J. Bumrah', 'A. Singh', 'J. Bumrah', 'A. Singh', 'H. Pandya', 'R. Jadeja', 'K. Yadav', 'A. Patel', 'K. Yadav', 'R. Jadeja', 'A. Patel', 'H. Pandya', 'K. Yadav', 'R. Jadeja', 'A. Patel', 'H. Pandya', 'J. Bumrah', 'A. Singh', 'J. Bumrah', 'A. Singh'],
  ['M. Starc', 'J. Hazlewood', 'M. Starc', 'J. Hazlewood', 'P. Cummins', 'G. Maxwell', 'A. Zampa', 'P. Cummins', 'A. Zampa', 'G. Maxwell', 'M. Stoinis', 'A. Zampa', 'P. Cummins', 'M. Stoinis', 'A. Zampa', 'J. Hazlewood', 'M. Starc', 'P. Cummins', 'J. Hazlewood', 'M. Starc'],
];
export function scoreInnings(balls: Ball[], innings: number) {
  const deliveries = balls.filter((ball) => ball.innings === innings);
  const batters = new Map<string, { runs: number; balls: number; fours: number; sixes: number; dismissal?: string }>();
  const bowlers = new Map<string, { runs: number; legal: number; wickets: number }>();
  let legal = 0, runs = 0, wickets = 0, extras = 0;
  for (const ball of deliveries) {
    legal += Number(ball.isLegal); runs += ball.totalRuns; wickets += Number(ball.isWicket); extras += ball.totalRuns - ball.runs;
    const batter = batters.get(ball.batsman) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
    batter.runs += ball.runs;
    batter.balls += Number(ball.extra !== 'wide');
    batter.fours += Number(ball.runs === 4); batter.sixes += Number(ball.runs === 6);
    if (ball.isWicket) batter.dismissal = ball.dismissal ?? 'out';
    batters.set(ball.batsman, batter);
    const bowler = bowlers.get(ball.bowler) ?? { runs: 0, legal: 0, wickets: 0 };
    bowler.runs += ball.totalRuns; bowler.legal += Number(ball.isLegal); bowler.wickets += Number(ball.isWicket);
    bowlers.set(ball.bowler, bowler);
  }
  return { legal, runs, wickets, extras, overs: `${Math.floor(legal / 6)}.${legal % 6}`, rate: legal ? (runs * 6 / legal).toFixed(2) : '0.00', batters: [...batters.entries()], bowlers: [...bowlers.entries()] };
}
export function inningsComplete(balls: Ball[], innings: number) {
  const score = scoreInnings(balls, innings);
  return score.legal >= 120 || score.wickets >= 10 || (innings % 2 === 0 && score.runs > scoreInnings(balls, innings - 1).runs);
}
export function simulateDelivery(balls: Ball[], innings: number, seq: number, random = Math.random): Ball {
  const lineup = teams[(innings - 1) % 2];
  let striker = 0, nonStriker = 1, nextBatter = 2, legal = 0;
  const deliveries = balls.filter((ball) => ball.innings === innings);
  for (const ball of deliveries) {
    if (ball.isWicket) striker = nextBatter++;
    if (ball.runs % 2) [striker, nonStriker] = [nonStriker, striker];
    if (ball.isLegal && ++legal % 6 === 0) [striker, nonStriker] = [nonStriker, striker];
  }
  const over = Math.floor(legal / 6);
  const roll = random();
  const extra = roll < 0.025 ? 'wide' : roll < 0.035 ? 'no-ball' : undefined;
  const previous = deliveries.at(-1);
  // A free hit survives a wide and forbids the modeled bowler dismissals.
  let freeHit = false;
  for (const ball of deliveries) { if (ball.extra === 'no-ball') freeHit = true; else if (ball.isLegal) freeHit = false; }
  const isWicket = !extra && !freeHit && roll < 0.085;
  const runRoll = random();
  // More boundaries in the powerplay and at the death; singles dominate the middle overs.
  const boundary = over < 6 || over >= 16 ? 0.20 : 0.14;
  const runs = isWicket || extra === 'wide' ? 0 : runRoll < 0.30 ? 0 : runRoll < 0.86 - boundary ? 1 : runRoll < 0.94 - boundary ? 2 : runRoll < 0.95 - boundary ? 3 : runRoll < 0.95 ? 4 : 6;
  const bowler = previous && previous.over === over ? previous.bowler : bowlingOrders[innings % 2][over];
  const dismissal = isWicket ? (random() < 0.3 ? 'bowled' : random() < 0.3 ? 'lbw' : 'caught') : undefined;
  return { seq, matchId: 'demo', innings, over, ball: legal % 6 + 1, batsman: lineup[striker], bowler, runs, totalRuns: runs + Number(Boolean(extra)), isWicket, isLegal: !extra, ...(extra ? { extra } : {}), ...(dismissal ? { dismissal } : {}), createdAt: new Date().toISOString() };
}
