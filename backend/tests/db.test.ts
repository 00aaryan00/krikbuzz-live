import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { seedDemoMatch } from '../src/db/seed.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();

describe.skipIf(!dbAvailable)('Phase 2 - Database & Domain Schema', () => {
  beforeAll(async () => {
    await runMigrations();
    await seedDemoMatch();
  });

  afterAll(async () => {
    await closePool();
  });

  it('runs migrations idempotently without re-applying', async () => {
    const secondRun = await runMigrations();
    expect(secondRun).toEqual([]);
  });

  it('seeds the demo match idempotently', async () => {
    await seedDemoMatch();
    const { rows } = await getPool().query<{ id: string; status: string }>(
      "SELECT id, status FROM matches WHERE id = 'demo'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('demo');
  });

  it('enforces unique (match_id, seq) on balls', async () => {
    const pool = getPool();
    await pool.query("DELETE FROM balls WHERE match_id = 'demo' AND seq = 999999");
    await pool.query(
      `INSERT INTO balls (
        match_id, seq, innings, over_number, ball_in_over,
        striker, non_striker, bowler, total_runs, is_legal
      ) VALUES ('demo', 999999, 1, 1, 1, 'A', 'B', 'C', 1, true)`,
    );

    await expect(
      pool.query(
        `INSERT INTO balls (
          match_id, seq, innings, over_number, ball_in_over,
          striker, non_striker, bowler, total_runs, is_legal
        ) VALUES ('demo', 999999, 1, 1, 2, 'A', 'B', 'C', 2, true)`,
      ),
    ).rejects.toThrow();

    await pool.query("DELETE FROM balls WHERE match_id = 'demo' AND seq = 999999");
  });

  it('enforces unique (match_id, user_id, innings, over_number) on predictions', async () => {
    const pool = getPool();
    const { rows: userRows } = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ('phase2-test@example.com', 'hash', 'Tester', 'fan')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
    );
    const userId = userRows[0].id;

    await pool.query('DELETE FROM predictions WHERE user_id = $1', [userId]);
    await pool.query(
      `INSERT INTO predictions (match_id, user_id, innings, over_number, bucket)
       VALUES ('demo', $1, 1, 5, '6-10')`,
      [userId],
    );

    await expect(
      pool.query(
        `INSERT INTO predictions (match_id, user_id, innings, over_number, bucket)
         VALUES ('demo', $1, 1, 5, '11+')`,
        [userId],
      ),
    ).rejects.toThrow();

    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
  });
});
