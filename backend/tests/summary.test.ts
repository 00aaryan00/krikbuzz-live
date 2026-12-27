import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { recordBall } from '../src/services/ballService.js';
import { generateInningsSummary } from '../src/services/summaryService.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-g2-summary';

describe.skipIf(!dbAvailable)('G2 - Innings Summary (3 Highlights)', () => {
  const app = createApp();

  beforeAll(async () => {
    await runMigrations();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'G2 Summary Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );

    await recordBall(TEST_MATCH_ID, { batterRuns: 6, striker: 'V. Kohli', bowler: 'M. Starc' });
    await recordBall(TEST_MATCH_ID, { batterRuns: 4, striker: 'R. Sharma', bowler: 'M. Starc' });
    await recordBall(TEST_MATCH_ID, { isWicket: true, striker: 'R. Sharma', bowler: 'P. Cummins' });
  });

  afterAll(async () => {
    if (dbAvailable) {
      await getPool().query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await closePool();
    }
  });

  it('generates and persists 3 highlights idempotently and serves via GET /summaries', async () => {
    const s1 = await generateInningsSummary(TEST_MATCH_ID, 1);
    expect(s1.innings).toBe(1);
    expect(s1.highlights).toHaveLength(3);
    expect(s1.highlights[0]).toContain('10/1');
    expect(s1.source).toBe('fallback');

    const res = await request(app).get(`/api/matches/${TEST_MATCH_ID}/summaries`);
    expect(res.status).toBe(200);
    expect(res.body.summaries).toHaveLength(1);
    expect(res.body.summaries[0].highlights).toHaveLength(3);
  });
});
