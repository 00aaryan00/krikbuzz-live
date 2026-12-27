import { getPool } from '../db/pool.js';
import { calculateRunRate, formatOvers } from '../domain/cricket.js';
import { AppError } from '../middleware/errorHandler.js';
import type { BallRow, MatchRow } from './ballService.js';

export interface MatchSummary extends MatchRow {
  overs: string;
  runRate: number;
}

function enrichMatch(row: MatchRow): MatchSummary {
  return {
    ...row,
    overs: formatOvers(row.legal_balls),
    runRate: calculateRunRate(row.total_runs, row.legal_balls),
  };
}

export async function listMatches(): Promise<MatchSummary[]> {
  const { rows } = await getPool().query<MatchRow>(
    'SELECT * FROM matches ORDER BY created_at ASC, id ASC',
  );
  return rows.map(enrichMatch);
}

export async function getMatchById(matchId: string): Promise<MatchSummary> {
  const { rows } = await getPool().query<MatchRow>('SELECT * FROM matches WHERE id = $1', [
    matchId,
  ]);
  if (rows.length === 0) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }
  return enrichMatch(rows[0]);
}

export async function getBallsSince(matchId: string, since: number): Promise<BallRow[]> {
  await getMatchById(matchId);
  const { rows } = await getPool().query<BallRow>(
    `
    SELECT *
    FROM balls
    WHERE match_id = $1 AND seq > $2
    ORDER BY seq ASC
    `,
    [matchId, since],
  );
  return rows;
}
