export type OverBucket = '0-5' | '6-10' | '11+';

export interface DeliveryInput {
  batterRuns?: number;
  wideRuns?: number;
  noballRuns?: number;
  byeRuns?: number;
  legbyeRuns?: number;
  penaltyRuns?: number;
  isWicket?: boolean;
  wicketType?: string | null;
  dismissedBatter?: string | null;
  striker?: string;
  nonStriker?: string;
  bowler?: string;
}

export interface MatchScoringState {
  currentInnings: 1 | 2;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  maxOvers?: number;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  status: 'upcoming' | 'live' | 'completed';
}

export interface ComputedDelivery {
  innings: 1 | 2;
  overNumber: number;
  ballInOver: number;
  striker: string;
  nonStriker: string;
  bowler: string;
  batterRuns: number;
  wideRuns: number;
  noballRuns: number;
  byeRuns: number;
  legbyeRuns: number;
  penaltyRuns: number;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  overCompleted: boolean;
  inningsCompleted: boolean;
  nextState: MatchScoringState;
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const overs = Math.floor(safeBalls / 6);
  const balls = safeBalls % 6;
  return `${overs}.${balls}`;
}

/** Formats 1-based (overNumber, ballInOver) into broadcast notation (e.g. Over 1, Ball 1 -> "0.1"). */
export function formatBallOverLabel(overNumber: number, ballInOver: number): string {
  return `${Math.max(0, overNumber - 1)}.${ballInOver}`;
}

const TEAM_LINEUPS: Record<string, { batters: string[]; bowlers: string[] }> = {
  IND: {
    batters: [
      'R. Sharma',
      'V. Kohli',
      'S. Gill',
      'S. Yadav',
      'R. Pant',
      'H. Pandya',
      'R. Jadeja',
      'A. Patel',
      'J. Bumrah',
      'M. Siraj',
      'A. Singh',
    ],
    bowlers: ['J. Bumrah', 'M. Siraj', 'A. Singh', 'H. Pandya', 'R. Jadeja', 'A. Patel'],
  },
  AUS: {
    batters: [
      'T. Head',
      'M. Marsh',
      'S. Smith',
      'G. Maxwell',
      'M. Stoinis',
      'J. Inglis',
      'P. Cummins',
      'M. Starc',
      'A. Zampa',
      'J. Hazlewood',
      'N. Ellis',
    ],
    bowlers: ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell', 'N. Ellis'],
  },
};

function pickNextBatter(team: string, wicketsLost: number, otherBatter: string): string {
  const lineup = TEAM_LINEUPS[team]?.batters;
  if (lineup && wicketsLost + 1 < lineup.length) {
    const candidate = lineup[wicketsLost + 1];
    if (candidate !== otherBatter) return candidate;
  }
  return `${team} Batter ${wicketsLost + 2}`;
}

function pickNextBowler(team: string, currentBowler: string, completedOvers: number): string {
  const bowlers = TEAM_LINEUPS[team]?.bowlers;
  if (bowlers && bowlers.length > 0) {
    const candidate = bowlers[completedOvers % bowlers.length];
    if (candidate !== currentBowler) return candidate;
    return bowlers[(completedOvers + 1) % bowlers.length];
  }
  return `${team} Bowler ${(completedOvers % 5) + 1}`;
}

export function calculateRunRate(totalRuns: number, legalBalls: number): number {
  if (legalBalls <= 0) {
    return 0;
  }
  const overs = legalBalls / 6;
  return Math.round((totalRuns / overs) * 100) / 100;
}

export function getOverBucket(runsInOver: number): OverBucket {
  if (runsInOver <= 5) {
    return '0-5';
  }
  if (runsInOver <= 10) {
    return '6-10';
  }
  return '11+';
}

const BUCKET_ORDER: Record<OverBucket, number> = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

export function calculatePredictionPoints(predicted: OverBucket, actual: OverBucket): number {
  const distance = Math.abs(BUCKET_ORDER[predicted] - BUCKET_ORDER[actual]);
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

function assertNonNegativeInt(value: number | undefined, field: string): number {
  const n = value ?? 0;
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${field} must be a non-negative integer`);
  }
  return n;
}

export function computeDeliveryOutcome(
  state: MatchScoringState,
  input: DeliveryInput,
): ComputedDelivery {
  if (state.status === 'completed') {
    throw new Error('Cannot record delivery on a completed match');
  }

  const maxOvers = state.maxOvers ?? 20;
  const batterRuns = assertNonNegativeInt(input.batterRuns, 'batterRuns');
  const wideRuns = assertNonNegativeInt(input.wideRuns, 'wideRuns');
  const noballRuns = assertNonNegativeInt(input.noballRuns, 'noballRuns');
  const byeRuns = assertNonNegativeInt(input.byeRuns, 'byeRuns');
  const legbyeRuns = assertNonNegativeInt(input.legbyeRuns, 'legbyeRuns');
  const penaltyRuns = assertNonNegativeInt(input.penaltyRuns, 'penaltyRuns');

  if (wideRuns > 0 && noballRuns > 0) {
    throw new Error('A delivery cannot be both a wide and a no-ball');
  }

  const isLegal = wideRuns === 0 && noballRuns === 0;
  const isWicket = Boolean(input.isWicket);
  const striker = input.striker ?? state.striker;
  const nonStriker = input.nonStriker ?? state.nonStriker;
  const bowler = input.bowler ?? state.bowler;

  const overNumber = Math.floor(state.legalBalls / 6) + 1;
  const ballInOver = (state.legalBalls % 6) + 1;
  const totalRuns = batterRuns + wideRuns + noballRuns + byeRuns + legbyeRuns + penaltyRuns;

  const updatedRuns = state.totalRuns + totalRuns;
  const updatedWickets = Math.min(10, state.wickets + (isWicket ? 1 : 0));
  const updatedLegalBalls = state.legalBalls + (isLegal ? 1 : 0);

  const overCompleted = isLegal && updatedLegalBalls % 6 === 0;
  const inningsCompleted = updatedWickets >= 10 || updatedLegalBalls >= maxOvers * 6;

  let nextStriker = striker;
  let nextNonStriker = nonStriker;
  let nextBowler = bowler;
  const dismissedBatter = isWicket ? (input.dismissedBatter ?? striker) : null;

  if (isWicket && updatedWickets < 10) {
    if (dismissedBatter === nonStriker) {
      nextNonStriker = pickNextBatter(state.battingTeam, updatedWickets, nextStriker);
    } else {
      nextStriker = pickNextBatter(state.battingTeam, updatedWickets, nextNonStriker);
    }
  }

  const runningRuns = batterRuns + byeRuns + legbyeRuns;
  if (runningRuns % 2 === 1) {
    [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
  }
  if (overCompleted) {
    [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
    nextBowler = pickNextBowler(state.bowlingTeam, bowler, Math.floor(updatedLegalBalls / 6));
  }

  let nextState: MatchScoringState;
  if (inningsCompleted && state.currentInnings === 1) {
    const nextBatLineup = TEAM_LINEUPS[state.bowlingTeam]?.batters;
    const nextBowlLineup = TEAM_LINEUPS[state.battingTeam]?.bowlers;
    nextState = {
      currentInnings: 2,
      totalRuns: 0,
      wickets: 0,
      legalBalls: 0,
      maxOvers,
      battingTeam: state.bowlingTeam,
      bowlingTeam: state.battingTeam,
      striker: nextBatLineup?.[0] ?? `${state.bowlingTeam} Opener 1`,
      nonStriker: nextBatLineup?.[1] ?? `${state.bowlingTeam} Opener 2`,
      bowler: nextBowlLineup?.[0] ?? `${state.battingTeam} Bowler 1`,
      status: 'live',
    };
  } else if (inningsCompleted && state.currentInnings === 2) {
    nextState = {
      currentInnings: 2,
      totalRuns: updatedRuns,
      wickets: updatedWickets,
      legalBalls: updatedLegalBalls,
      maxOvers,
      battingTeam: state.battingTeam,
      bowlingTeam: state.bowlingTeam,
      striker: nextStriker,
      nonStriker: nextNonStriker,
      bowler: nextBowler,
      status: 'completed',
    };
  } else {
    nextState = {
      currentInnings: state.currentInnings,
      totalRuns: updatedRuns,
      wickets: updatedWickets,
      legalBalls: updatedLegalBalls,
      maxOvers,
      battingTeam: state.battingTeam,
      bowlingTeam: state.bowlingTeam,
      striker: nextStriker,
      nonStriker: nextNonStriker,
      bowler: nextBowler,
      status: 'live',
    };
  }

  return {
    innings: state.currentInnings,
    overNumber,
    ballInOver,
    striker,
    nonStriker,
    bowler,
    batterRuns,
    wideRuns,
    noballRuns,
    byeRuns,
    legbyeRuns,
    penaltyRuns,
    totalRuns,
    isLegal,
    isWicket,
    wicketType: isWicket ? (input.wicketType ?? 'caught') : null,
    dismissedBatter,
    overCompleted,
    inningsCompleted,
    nextState,
  };
}
