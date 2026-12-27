import { describe, expect, it } from 'vitest';
import {
  calculateRunRate,
  computeDeliveryOutcome,
  formatBallOverLabel,
  formatOvers,
  getOverBucket,
  type MatchScoringState,
} from '../src/domain/cricket.js';

function makeState(overrides: Partial<MatchScoringState> = {}): MatchScoringState {
  return {
    currentInnings: 1,
    totalRuns: 0,
    wickets: 0,
    legalBalls: 0,
    maxOvers: 20,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'M. Starc',
    status: 'live',
    ...overrides,
  };
}

describe('Phase 3 - Cricket Scoring Engine', () => {
  it('formats overs in cricket notation (not decimal)', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(76)).toBe('12.4');
    expect(formatBallOverLabel(1, 1)).toBe('0.1');
    expect(formatBallOverLabel(2, 1)).toBe('1.1');
  });

  it('calculates run rate using legal_balls / 6', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    // 76 legal balls = 12.6667 overs; 100 / (76/6) = 7.89
    expect(calculateRunRate(100, 76)).toBe(7.89);
    // 60 runs in 6.0 overs = 10.00
    expect(calculateRunRate(60, 36)).toBe(10);
  });

  it('advances legal_balls on a legal delivery and rotates strike on odd runs', () => {
    const res = computeDeliveryOutcome(makeState(), { batterRuns: 1 });
    expect(res.isLegal).toBe(true);
    expect(res.overNumber).toBe(1);
    expect(res.ballInOver).toBe(1);
    expect(res.totalRuns).toBe(1);
    expect(res.nextState.legalBalls).toBe(1);
    expect(res.nextState.striker).toBe('V. Kohli');
    expect(res.nextState.nonStriker).toBe('R. Sharma');
  });

  it('does not advance legal_balls on a wide or no-ball', () => {
    const wide = computeDeliveryOutcome(makeState({ legalBalls: 2 }), { wideRuns: 1, batterRuns: 0 });
    expect(wide.isLegal).toBe(false);
    expect(wide.totalRuns).toBe(1);
    expect(wide.nextState.legalBalls).toBe(2);

    const noball = computeDeliveryOutcome(makeState({ legalBalls: 2 }), {
      noballRuns: 1,
      batterRuns: 4,
    });
    expect(noball.isLegal).toBe(false);
    expect(noball.totalRuns).toBe(5);
    expect(noball.nextState.legalBalls).toBe(2);
  });

  it('handles byes, leg-byes, and penalty runs as legal deliveries', () => {
    const bye = computeDeliveryOutcome(makeState(), { byeRuns: 2 });
    expect(bye.isLegal).toBe(true);
    expect(bye.byeRuns).toBe(2);
    expect(bye.totalRuns).toBe(2);

    const legbye = computeDeliveryOutcome(makeState(), { legbyeRuns: 1 });
    expect(legbye.isLegal).toBe(true);
    expect(legbye.legbyeRuns).toBe(1);

    const penalty = computeDeliveryOutcome(makeState(), { penaltyRuns: 5 });
    expect(penalty.isLegal).toBe(true);
    expect(penalty.totalRuns).toBe(5);
  });

  it('replaces dismissed batter on wicket and rotates bowler on over rollover', () => {
    const state = makeState({
      legalBalls: 5,
      wickets: 0,
      totalRuns: 45,
      striker: 'V. Kohli',
      nonStriker: 'R. Sharma',
      bowler: 'M. Starc',
    });
    const res = computeDeliveryOutcome(state, { isWicket: true, wicketType: 'bowled' });
    expect(res.overCompleted).toBe(true);
    expect(res.isWicket).toBe(true);
    expect(res.dismissedBatter).toBe('V. Kohli');
    expect(res.nextState.legalBalls).toBe(6);
    expect(res.nextState.wickets).toBe(1);
    // V. Kohli is out and must NOT remain at the crease; S. Gill comes in, and over-end swaps ends
    expect(res.nextState.striker).not.toBe('V. Kohli');
    expect(res.nextState.nonStriker).not.toBe('V. Kohli');
    expect([res.nextState.striker, res.nextState.nonStriker]).toContain('S. Gill');
    expect([res.nextState.striker, res.nextState.nonStriker]).toContain('R. Sharma');
    // Bowler rotates at end of over
    expect(res.nextState.bowler).not.toBe('M. Starc');
  });

  it('transitions from innings 1 to innings 2 on 10th wicket or maxOvers', () => {
    const allOut = computeDeliveryOutcome(makeState({ wickets: 9, totalRuns: 150, legalBalls: 90 }), {
      isWicket: true,
    });
    expect(allOut.inningsCompleted).toBe(true);
    expect(allOut.nextState.currentInnings).toBe(2);
    expect(allOut.nextState.totalRuns).toBe(0);
    expect(allOut.nextState.wickets).toBe(0);
    expect(allOut.nextState.legalBalls).toBe(0);
    expect(allOut.nextState.battingTeam).toBe('AUS');
    expect(allOut.nextState.bowlingTeam).toBe('IND');
    expect(allOut.nextState.status).toBe('live');

    const secondInningsEnd = computeDeliveryOutcome(
      makeState({ currentInnings: 2, wickets: 9, totalRuns: 140, legalBalls: 110 }),
      { isWicket: true },
    );
    expect(secondInningsEnd.inningsCompleted).toBe(true);
    expect(secondInningsEnd.nextState.status).toBe('completed');
  });

  it('maps over runs to prediction buckets correctly', () => {
    expect(getOverBucket(0)).toBe('0-5');
    expect(getOverBucket(5)).toBe('0-5');
    expect(getOverBucket(6)).toBe('6-10');
    expect(getOverBucket(10)).toBe('6-10');
    expect(getOverBucket(11)).toBe('11+');
  });
});
