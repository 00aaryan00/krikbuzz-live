import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { seedDemoMatch } from '../src/db/seed.js';
import { recordBall } from '../src/services/ballService.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-phase5-match';

describe.skipIf(!dbAvailable)('Phase 5 - Match & Ball History APIs', () => {
  const app = createApp();

  beforeAll(async () => {
    await runMigrations();
    await seedDemoMatch();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'Phase 5 History Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );

    await recordBall(TEST_MATCH_ID, { batterRuns: 1 });
    await recordBall(TEST_MATCH_ID, { batterRuns: 4 });
    await recordBall(TEST_MATCH_ID, { batterRuns: 6 });
    await recordBall(TEST_MATCH_ID, { wideRuns: 1 });
  });

  afterAll(async () => {
    if (dbAvailable) {
      await getPool().query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await closePool();
    }
  });

  it('GET /api/matches lists matches including demo with overs and runRate', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.matches)).toBe(true);
    const demo = res.body.matches.find((m: { id: string }) => m.id === 'demo');
    expect(demo).toBeDefined();
    expect(typeof demo.overs).toBe('string');
    expect(typeof demo.runRate).toBe('number');
  });

  it('GET /api/matches/:id/balls defaults since=0 and returns ascending seq', async () => {
    const res = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls`);
    expect(res.status).toBe(200);
    expect(res.body.balls).toHaveLength(4);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3, 4]);
  });

  it('GET /api/matches/:id/balls?since=2 returns only seq > 2 in ascending order', async () => {
    const res = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?since=2`);
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([3, 4]);
  });

  it('returns 400 for invalid since and 404 for unknown match', async () => {
    const badSince = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?since=-1`);
    expect(badSince.status).toBe(400);
    expect(badSince.body.error.code).toBe('VALIDATION_ERROR');

    const nonNumSince = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?since=abc`);
    expect(nonNumSince.status).toBe(400);

    const missingMatch = await request(app).get('/api/matches/unknown-match/balls?since=0');
    expect(missingMatch.status).toBe(404);
    expect(missingMatch.body.error.code).toBe('MATCH_NOT_FOUND');
  });
});
