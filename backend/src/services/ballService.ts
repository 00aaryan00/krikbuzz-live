import {
  calculateRunRate,
  computeDeliveryOutcome,
  formatOvers,
  type DeliveryInput,
  type MatchScoringState,
} from '../domain/cricket.js';
import { withTransaction } from '../db/pool.js';
import { AppError } from '../middleware/errorHandler.js';
import { lockOverPredictions, scoreCompletedOver } from './predictionService.js';

export interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  batting_team: string;
  bowling_team: string;
  status: 'upcoming' | 'live' | 'completed';
  current_innings: 1 | 2;
  total_runs: number;
  wickets: number;
  legal_balls: number;
  last_seq: number;
  loop_number: number;
  striker: string;
  non_striker: string;
  bowler: string;
}

export interface BallRow {
  id: string;
  match_id: string;
  seq: number;
  innings: 1 | 2;
  over_number: number;
  ball_in_over: number;
  striker: string;
  non_striker: string;
  bowler: string;
  batter_runs: number;
  wide_runs: number;
  noball_runs: number;
  bye_runs: number;
  legbye_runs: number;
  penalty_runs: number;
  total_runs: number;
  is_legal: boolean;
  is_wicket: boolean;
  wicket_type: string | null;
  dismissed_batter: string | null;
  commentary_text: string | null;
  commentary_status: 'pending' | 'ready' | 'failed';
  commentary_source: 'none' | 'llm' | 'fallback';
  created_at: Date;
}

export interface RecordedBallResult {
  ball: BallRow;
  match: MatchRow & { overs: string; runRate: number };
  overCompleted: boolean;
  inningsCompleted: boolean;
}

export async function recordBall(
  matchId: string,
  input: DeliveryInput,
  maxOvers = 20,
): Promise<RecordedBallResult> {
  return withTransaction(async (client) => {
    const { rows: matchRows } = await client.query<MatchRow>(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId],
    );

    if (matchRows.length === 0) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
    }

    const match = matchRows[0];
    const currentState: MatchScoringState = {
      currentInnings: match.current_innings,
      totalRuns: match.total_runs,
      wickets: match.wickets,
      legalBalls: match.legal_balls,
      maxOvers,
      battingTeam: match.batting_team,
      bowlingTeam: match.bowling_team,
      striker: match.striker,
      nonStriker: match.non_striker,
      bowler: match.bowler,
      status: match.status,
    };

    const computed = computeDeliveryOutcome(currentState, input);
    const nextSeq = match.last_seq + 1;

    const { rows: insertedBalls } = await client.query<BallRow>(
      `
      INSERT INTO balls (
        match_id, seq, innings, over_number, ball_in_over,
        striker, non_striker, bowler,
        batter_runs, wide_runs, noball_runs, bye_runs, legbye_runs, penalty_runs,
        total_runs, is_legal, is_wicket, wicket_type, dismissed_batter,
        commentary_status, commentary_source
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        $9, $10, $11, $12, $13, $14,
        $15, $16, $17, $18, $19,
        'pending', 'none'
      )
      RETURNING *
      `,
      [
        matchId,
        nextSeq,
        computed.innings,
        computed.overNumber,
        computed.ballInOver,
        computed.striker,
        computed.nonStriker,
        computed.bowler,
        computed.batterRuns,
        computed.wideRuns,
        computed.noballRuns,
        computed.byeRuns,
        computed.legbyeRuns,
        computed.penaltyRuns,
        computed.totalRuns,
        computed.isLegal,
        computed.isWicket,
        computed.wicketType,
        computed.dismissedBatter,
      ],
    );

    const { rows: updatedMatches } = await client.query<MatchRow>(
      `
      UPDATE matches
      SET
        batting_team = $2,
        bowling_team = $3,
        status = $4,
        current_innings = $5,
        total_runs = $6,
        wickets = $7,
        legal_balls = $8,
        last_seq = $9,
        striker = $10,
        non_striker = $11,
        bowler = $12,
        updated_at = NOW()
      WHERE id = $1
      RETURNING *
      `,
      [
        matchId,
        computed.nextState.battingTeam,
        computed.nextState.bowlingTeam,
        computed.nextState.status,
        computed.nextState.currentInnings,
        computed.nextState.totalRuns,
        computed.nextState.wickets,
        computed.nextState.legalBalls,
        nextSeq,
        computed.nextState.striker,
        computed.nextState.nonStriker,
        computed.nextState.bowler,
      ],
    );

    const updatedMatch = updatedMatches[0];

    await lockOverPredictions(client, matchId, match.loop_number, computed.innings, computed.overNumber);
    if (computed.overCompleted) {
      await scoreCompletedOver(client, matchId, match.loop_number, computed.innings, computed.overNumber);
    }

    return {
      ball: insertedBalls[0],
      match: {
        ...updatedMatch,
        overs: formatOvers(updatedMatch.legal_balls),
        runRate: calculateRunRate(updatedMatch.total_runs, updatedMatch.legal_balls),
      },
      overCompleted: computed.overCompleted,
      inningsCompleted: computed.inningsCompleted,
    };
  });
}

export async function rebuildMatchAggregate(matchId: string): Promise<MatchRow> {
  return withTransaction(async (client) => {
    const { rows: matchRows } = await client.query<MatchRow>(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId],
    );
    if (matchRows.length === 0) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
    }

    const match = matchRows[0];
    const { rows: aggRows } = await client.query<{
      total_runs: string;
      wickets: string;
      legal_balls: string;
    }>(
      `
      SELECT
        COALESCE(SUM(total_runs), 0) AS total_runs,
        COALESCE(SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END), 0) AS wickets,
        COALESCE(SUM(CASE WHEN is_legal THEN 1 ELSE 0 END), 0) AS legal_balls
      FROM balls
      WHERE match_id = $1 AND innings = $2
      `,
      [matchId, match.current_innings],
    );

    const { rows: seqRows } = await client.query<{ last_seq: string }>(
      'SELECT COALESCE(MAX(seq), 0) AS last_seq FROM balls WHERE match_id = $1',
      [matchId],
    );

    const { rows: updated } = await client.query<MatchRow>(
      `
      UPDATE matches
      SET total_runs = $2, wickets = $3, legal_balls = $4, last_seq = $5, updated_at = NOW()
      WHERE id = $1
      RETURNING *
      `,
      [
        matchId,
        Number(aggRows[0].total_runs),
        Math.min(10, Number(aggRows[0].wickets)),
        Number(aggRows[0].legal_balls),
        Number(seqRows[0].last_seq),
      ],
    );

    return updated[0];
  });
}
