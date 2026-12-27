import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { upsertAdmin } from '../src/db/createAdmin.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import {
  createSeededRng,
  DemoSimulator,
  generateDeliveryInput,
} from '../src/services/simulatorService.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-phase7-sim';
const FAN_EMAIL = 'phase7-fan@example.com';
const ADMIN_EMAIL = 'phase7-admin@example.com';

describe('Phase 7 - Deterministic RNG', () => {
  it('produces identical delivery sequence for the same seed', () => {
    const rng1 = createSeededRng(12345);
    const rng2 = createSeededRng(12345);

    const seq1 = Array.from({ length: 10 }, () => generateDeliveryInput(rng1));
    const seq2 = Array.from({ length: 10 }, () => generateDeliveryInput(rng2));
    expect(seq1).toEqual(seq2);
  });
});

describe.skipIf(!dbAvailable)('Phase 7 - Demo Simulator & Admin Simulate Route', () => {
  beforeAll(async () => {
    await runMigrations();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query('DELETE FROM users WHERE email = ANY($1)', [[FAN_EMAIL, ADMIN_EMAIL]]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'Phase 7 Sim Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );
  });

  afterAll(async () => {
    if (dbAvailable) {
      const pool = getPool();
      await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await pool.query('DELETE FROM users WHERE email = ANY($1)', [[FAN_EMAIL, ADMIN_EMAIL]]);
      await closePool();
    }
  });

  it('enforces single-owner advisory lock and preserves seq across completed loop reset', async () => {
    const sim1 = new DemoSimulator({ matchId: TEST_MATCH_ID, intervalMs: 60_000, seed: 99 });
    const sim2 = new DemoSimulator({ matchId: TEST_MATCH_ID, intervalMs: 60_000, seed: 99 });

    expect(await sim1.start()).toBe(true);
    expect(await sim2.start()).toBe(false);

    const b1 = await sim1.tickOnce({ batterRuns: 4 });
    expect(b1?.ball.seq).toBe(1);

    // Mark match completed to test loop reset without resetting seq
    await getPool().query("UPDATE matches SET status = 'completed' WHERE id = $1", [TEST_MATCH_ID]);
    const b2 = await sim1.tickOnce({ batterRuns: 6 });
    expect(b2?.ball.seq).toBe(2);
    expect(b2?.match.status).toBe('live');
    expect(b2?.match.total_runs).toBe(6);

    await sim1.stop();
    expect(await sim2.start()).toBe(true);
    await sim2.stop();
  });

  it('enforces admin-only POST /api/matches/:id/simulate and broadcasts ball', async () => {
    const broadcastedSeqs: number[] = [];
    const app = createApp({
      onBallRecorded: (res) => {
        broadcastedSeqs.push(res.ball.seq);
      },
    });

    const fanRes = await request(app).post('/api/auth/signup').send({
      email: FAN_EMAIL,
      password: 'password123',
      name: 'Fan User',
    });
    await upsertAdmin(ADMIN_EMAIL, 'adminpass123', 'Admin User');
    const adminRes = await request(app).post('/api/auth/login').send({
      email: ADMIN_EMAIL,
      password: 'adminpass123',
    });

    const unauth = await request(app).post(`/api/matches/${TEST_MATCH_ID}/simulate`).send({});
    expect(unauth.status).toBe(401);

    const fanAttempt = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${fanRes.body.token}`)
      .send({ batterRuns: 4 });
    expect(fanAttempt.status).toBe(403);

    const adminAttempt = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminRes.body.token}`)
      .send({ batterRuns: 4 });
    expect(adminAttempt.status).toBe(201);
    expect(adminAttempt.body.ball.seq).toBe(3);
    expect(broadcastedSeqs).toEqual([3]);
  });
});
