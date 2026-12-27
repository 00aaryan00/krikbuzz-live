import type pg from 'pg';
import { z } from 'zod';
import { getPool, withTransaction } from '../db/pool.js';
import {
  calculatePredictionPoints,
  getOverBucket,
  type OverBucket,
} from '../domain/cricket.js';
import { AppError } from '../middleware/errorHandler.js';
import type { MatchRow } from './ballService.js';

export interface PredictionRow {
  id: string;
  match_id: string;
  user_id: string;
  loop_number: number;
  innings: 1 | 2;
  over_number: number;
  bucket: OverBucket;
  status: 'open' | 'locked' | 'scored';
  points: number;
  locked_at: Date | null;
  scored_at: Date | null;
  created_at: Date;
}

export interface LeaderboardEntry {
  userId: string;
  name: string;
  totalPoints: number;
  exactHits: number;
  predictionsScored: number;
}

export const submitPredictionSchema = z.object({
  innings: z.number().int().refine((v) => v === 1 || v === 2, {
    message: 'innings must be 1 or 2',
  }),
  over: z.number().int().min(1, 'over must be a 1-based integer >= 1').max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

export async function submitPrediction(
  matchId: string,
  userId: string,
  rawInput: unknown,
): Promise<PredictionRow> {
  const parsed = submitPredictionSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid prediction');
  }

  const { innings, over, bucket } = parsed.data;

  return withTransaction(async (client) => {
    // Row lock serializes against recordBall() so first-ball lock boundary is race-free.
    const { rows: matchRows } = await client.query<MatchRow>(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId],
    );
    if (matchRows.length === 0) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
    }

    const match = matchRows[0];
    if (match.status !== 'live') {
      throw new AppError(409, 'MATCH_NOT_LIVE', 'Predictions are only accepted for live matches');
    }

    if (innings < match.current_innings) {
      throw new AppError(409, 'INNINGS_ALREADY_ENDED', 'Target innings has already ended');
    }

    if (innings === match.current_innings) {
      const currentOver = Math.floor(match.legal_balls / 6) + 1;
      if (over < currentOver) {
        throw new AppError(409, 'OVER_ALREADY_STARTED', `Over ${over} has already started or finished`);
      }

      if (over === currentOver) {
        const { rows: ballCheck } = await client.query<{ count: string }>(
          'SELECT COUNT(*) AS count FROM balls WHERE match_id = $1 AND innings = $2 AND over_number = $3',
          [matchId, innings, over],
        );
        if (Number(ballCheck[0].count) > 0) {
          throw new AppError(
            409,
            'OVER_ALREADY_STARTED',
            `Over ${over} has already started (first delivery committed)`,
          );
        }
      }
    }

    try {
      const { rows } = await client.query<PredictionRow>(
        `
        INSERT INTO predictions (match_id, user_id, loop_number, innings, over_number, bucket, status)
        VALUES ($1, $2, $3, $4, $5, $6, 'open')
        RETURNING *
        `,
        [matchId, userId, match.loop_number, innings, over, bucket],
      );
      return rows[0];
    } catch (err) {
      const pgCode = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
      if (pgCode === '23505') {
        throw new AppError(
          409,
          'DUPLICATE_PREDICTION',
          'You have already submitted a prediction for this over',
        );
      }
      throw err;
    }
  });
}

export async function lockOverPredictions(
  client: pg.PoolClient,
  matchId: string,
  loopNumber: number,
  innings: number,
  overNumber: number,
): Promise<number> {
  const res = await client.query(
    `
    UPDATE predictions
    SET status = 'locked', locked_at = COALESCE(locked_at, NOW())
    WHERE match_id = $1 AND loop_number = $2 AND innings = $3 AND over_number = $4 AND status = 'open'
    `,
    [matchId, loopNumber, innings, overNumber],
  );
  return res.rowCount ?? 0;
}

export async function scoreCompletedOver(
  client: pg.PoolClient,
  matchId: string,
  loopNumber: number,
  innings: number,
  overNumber: number,
): Promise<number> {
  const { rows: sumRows } = await client.query<{ over_runs: string }>(
    `
    SELECT COALESCE(SUM(total_runs), 0) AS over_runs
    FROM balls
    WHERE match_id = $1 AND innings = $2 AND over_number = $3
    `,
    [matchId, innings, overNumber],
  );
  const actualBucket = getOverBucket(Number(sumRows[0].over_runs));

  // Idempotent: only score predictions not yet scored.
  const { rows: pending } = await client.query<{ id: string; bucket: OverBucket }>(
    `
    SELECT id, bucket
    FROM predictions
    WHERE match_id = $1 AND loop_number = $2 AND innings = $3 AND over_number = $4 AND status IN ('open', 'locked')
    FOR UPDATE
    `,
    [matchId, loopNumber, innings, overNumber],
  );

  for (const pred of pending) {
    const points = calculatePredictionPoints(pred.bucket, actualBucket);
    await client.query(
      `
      UPDATE predictions
      SET status = 'scored', points = $2, locked_at = COALESCE(locked_at, NOW()), scored_at = NOW()
      WHERE id = $1 AND status IN ('open', 'locked')
      `,
      [pred.id, points],
    );
  }

  return pending.length;
}

export async function getUserPredictions(matchId: string, userId: string): Promise<PredictionRow[]> {
  const { rows } = await getPool().query<PredictionRow>(
    `
    SELECT *
    FROM predictions
    WHERE match_id = $1 AND user_id = $2
    ORDER BY created_at DESC
    `,
    [matchId, userId],
  );
  return rows;
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const { rows: matchRows } = await getPool().query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchRows.length === 0) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }

  const { rows } = await getPool().query<{
    user_id: string;
    name: string;
    total_points: string;
    exact_hits: string;
    predictions_scored: string;
  }>(
    `
    SELECT
      u.id AS user_id,
      u.name AS name,
      COALESCE(SUM(p.points), 0) AS total_points,
      COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exact_hits,
      COUNT(p.id) FILTER (WHERE p.status = 'scored') AS predictions_scored
    FROM predictions p
    JOIN users u ON u.id = p.user_id
    WHERE p.match_id = $1 AND p.status = 'scored'
    GROUP BY u.id, u.name
    ORDER BY
      total_points DESC,
      exact_hits DESC,
      MIN(p.scored_at) ASC,
      u.id ASC
    LIMIT 50
    `,
    [matchId],
  );

  return rows.map((r) => ({
    userId: r.user_id,
    name: r.name,
    totalPoints: Number(r.total_points),
    exactHits: Number(r.exact_hits),
    predictionsScored: Number(r.predictions_scored),
  }));
}
