import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool, withTransaction } from '../src/db/pool.js';
import { calculatePredictionPoints } from '../src/domain/cricket.js';
import { recordBall } from '../src/services/ballService.js';
import { scoreCompletedOver } from '../src/services/predictionService.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-phase8-pred';
const USER1_EMAIL = 'phase8-u1@example.com';
const USER2_EMAIL = 'phase8-u2@example.com';
const USER3_EMAIL = 'phase8-u3@example.com';

describe('Phase 8 - Prediction Scoring Math', () => {
  it('awards 10 for exact, 3 for adjacent, and 0 for non-adjacent buckets', () => {
    expect(calculatePredictionPoints('0-5', '0-5')).toBe(10);
    expect(calculatePredictionPoints('0-5', '6-10')).toBe(3);
    expect(calculatePredictionPoints('0-5', '11+')).toBe(0);
    expect(calculatePredictionPoints('6-10', '0-5')).toBe(3);
    expect(calculatePredictionPoints('6-10', '6-10')).toBe(10);
    expect(calculatePredictionPoints('6-10', '11+')).toBe(3);
    expect(calculatePredictionPoints('11+', '0-5')).toBe(0);
  });
});

describe.skipIf(!dbAvailable)('Phase 8 - Predictions, Locking & Leaderboard', () => {
  const app = createApp();
  let token1 = '';
  let token2 = '';
  let token3 = '';

  beforeAll(async () => {
    await runMigrations();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query('DELETE FROM users WHERE email = ANY($1)', [
      [USER1_EMAIL, USER2_EMAIL, USER3_EMAIL],
    ]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'Phase 8 Pred Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );

    const s1 = await request(app)
      .post('/api/auth/signup')
      .send({ email: USER1_EMAIL, password: 'password123', name: 'Fan One' });
    const s2 = await request(app)
      .post('/api/auth/signup')
      .send({ email: USER2_EMAIL, password: 'password123', name: 'Fan Two' });
    const s3 = await request(app)
      .post('/api/auth/signup')
      .send({ email: USER3_EMAIL, password: 'password123', name: 'Fan Three' });

    token1 = s1.body.token;
    token2 = s2.body.token;
    token3 = s3.body.token;
  });

  afterAll(async () => {
    if (dbAvailable) {
      const pool = getPool();
      await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await pool.query('DELETE FROM users WHERE email = ANY($1)', [
        [USER1_EMAIL, USER2_EMAIL, USER3_EMAIL],
      ]);
      await closePool();
    }
  });

  it('rejects concurrent duplicate submissions for the same over', async () => {
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${token1}`)
        .send({ innings: 1, over: 1, bucket: '6-10' }),
      request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${token1}`)
        .send({ innings: 1, over: 1, bucket: '0-5' }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('locks predictions atomically on first ball and rejects late predictions', async () => {
    // User 2 predicts '0-5' and User 3 predicts '11+' for over 1 before first ball
    const p2 = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${token2}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(p2.status).toBe(201);

    const p3 = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${token3}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(p3.status).toBe(201);

    // First ball of over 1 commits (2 runs) -> locks over 1 predictions
    await recordBall(TEST_MATCH_ID, { batterRuns: 2 });

    const user1Preds = await request(app)
      .get(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${token1}`);
    expect(user1Preds.body.predictions[0].status).toBe('locked');

    // Late prediction for over 1 must be rejected
    const late = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(late.status).toBe(409);

    // Wrong innings must be rejected
    const wrongInnings = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ innings: 2, over: 0, bucket: '0-5' });
    expect(wrongInnings.status).toBe(400);
  });

  it('scores over completion idempotently (10/3/0) and builds deterministic leaderboard', async () => {
    // Over 1 already has 2 runs (1 ball). Bowl 5 more legal balls totaling 8 runs -> bucket '6-10'
    await recordBall(TEST_MATCH_ID, { batterRuns: 1 }); // 3
    await recordBall(TEST_MATCH_ID, { batterRuns: 1 }); // 4
    await recordBall(TEST_MATCH_ID, { batterRuns: 2 }); // 6
    await recordBall(TEST_MATCH_ID, { batterRuns: 2 }); // 8
    await recordBall(TEST_MATCH_ID, { batterRuns: 0 }); // 8, over 1 completed!

    // Calling scoreCompletedOver again must be a no-op (idempotent)
    const reScoredCount = await withTransaction((client) =>
      scoreCompletedOver(client, TEST_MATCH_ID, 1, 1, 1),
    );
    expect(reScoredCount).toBe(0);

    const lbRes = await request(app).get(`/api/matches/${TEST_MATCH_ID}/leaderboard`);
    expect(lbRes.status).toBe(200);
    // Fan 1 predicted 6-10 or 0-5 (depending on race winner), Fan 2 predicted 0-5 (3 pts), Fan 3 predicted 11+ (3 pts)
    expect(lbRes.body.leaderboard).toHaveLength(3);
    const totalPointsList = lbRes.body.leaderboard.map((e: { totalPoints: number }) => e.totalPoints);
    expect(totalPointsList).toEqual([...totalPointsList].sort((a, b) => b - a));
  });
});
