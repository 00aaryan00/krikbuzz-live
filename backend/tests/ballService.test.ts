import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { rebuildMatchAggregate, recordBall } from '../src/services/ballService.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-phase3-match';

describe.skipIf(!dbAvailable)('Phase 3 - Ball Service & Scoreboard Persistence', () => {
  beforeAll(async () => {
    await runMigrations();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'Phase 3 Test Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );
  });

  afterAll(async () => {
    if (dbAvailable) {
      await getPool().query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await closePool();
    }
  });

  it('persists balls with strictly increasing seq and updates match aggregates', async () => {
    const r1 = await recordBall(TEST_MATCH_ID, { batterRuns: 4 });
    expect(r1.ball.seq).toBe(1);
    expect(r1.ball.is_legal).toBe(true);
    expect(r1.match.total_runs).toBe(4);
    expect(r1.match.overs).toBe('0.1');

    const r2 = await recordBall(TEST_MATCH_ID, { wideRuns: 1 });
    expect(r2.ball.seq).toBe(2);
    expect(r2.ball.is_legal).toBe(false);
    expect(r2.match.total_runs).toBe(5);
    expect(r2.match.overs).toBe('0.1');
    expect(r2.match.last_seq).toBe(2);
  });

  it('rebuilds match aggregate accurately from persisted balls', async () => {
    const pool = getPool();
    await pool.query('UPDATE matches SET total_runs = 999, legal_balls = 99 WHERE id = $1', [
      TEST_MATCH_ID,
    ]);

    const rebuilt = await rebuildMatchAggregate(TEST_MATCH_ID);
    expect(rebuilt.total_runs).toBe(5);
    expect(rebuilt.legal_balls).toBe(1);
    expect(rebuilt.last_seq).toBe(2);
  });
});
