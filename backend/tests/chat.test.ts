import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { moderateChatText, userChatRateLimiter, ipChatRateLimiter } from '../src/services/chatService.js';
import { SlidingWindowRateLimiter } from '../src/services/rateLimiter.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-phase9-chat';
const USER_EMAIL = 'phase9-fan@example.com';

describe('Phase 9 - Sliding Window & Moderation Unit Tests', () => {
  it('enforces 5 requests per 10s window and allows again after window expires', () => {
    let fakeNow = 100_000;
    const limiter = new SlidingWindowRateLimiter(5, 10_000, () => fakeNow);

    for (let i = 0; i < 5; i++) {
      expect(limiter.checkAndConsume('u1').allowed).toBe(true);
    }
    const sixth = limiter.checkAndConsume('u1');
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterSeconds).toBeGreaterThan(0);

    // Advance clock past 10s window
    fakeNow += 10_001;
    expect(limiter.checkAndConsume('u1').allowed).toBe(true);
  });

  it('blocks abusive/XSS content locally and falls back safely on provider timeout', async () => {
    const abusive = await moderateChatText('you are a bastard');
    expect(abusive.allowed).toBe(false);
    expect(abusive.source).toBe('local_blocklist');

    const xss = await moderateChatText('<script>alert(1)</script>');
    expect(xss.allowed).toBe(false);

    // Simulate AI provider timeout/network error
    const timeoutResult = await moderateChatText('What a great six!', {
      providerOverride: 'gemini',
      fetchImpl: async () => {
        throw new Error('The operation was aborted due to timeout');
      },
    });
    expect(timeoutResult.allowed).toBe(true);
    expect(timeoutResult.source).toBe('fallback_allow');
  });
});

describe.skipIf(!dbAvailable)('Phase 9 - Chat REST, Rate Limit, Moderation & WS Broadcast', () => {
  const broadcasted: Array<{ matchId: string; text: string }> = [];
  const app = createApp({
    onChatMessage: (msg) => {
      broadcasted.push({ matchId: msg.matchId, text: msg.text });
    },
  });
  let token = '';

  beforeAll(async () => {
    await runMigrations();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query('DELETE FROM users WHERE email = $1', [USER_EMAIL]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'Phase 9 Chat Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );

    const signup = await request(app).post('/api/auth/signup').send({
      email: USER_EMAIL,
      password: 'password123',
      name: 'Chat Fan',
    });
    token = signup.body.token;
  });

  beforeEach(() => {
    userChatRateLimiter.reset();
    ipChatRateLimiter.reset();
    broadcasted.length = 0;
  });

  afterAll(async () => {
    if (dbAvailable) {
      const pool = getPool();
      await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await pool.query('DELETE FROM users WHERE email = $1', [USER_EMAIL]);
      await closePool();
    }
  });

  it('persists and broadcasts valid chat, blocks abusive sample with 422 before saving', async () => {
    const blocked = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Total shit umpiring' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('MODERATION_BLOCKED');
    expect(broadcasted).toHaveLength(0);

    const ok = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Come on India! <b>Great shot</b>' });
    expect(ok.status).toBe(201);
    expect(ok.body.message.text).toBe('Come on India! <b>Great shot</b>');
    expect(broadcasted).toHaveLength(1);

    const history = await request(app).get(`/api/matches/${TEST_MATCH_ID}/chat`);
    expect(history.status).toBe(200);
    expect(history.body.messages).toHaveLength(1);
  });

  it('enforces 5 messages per 10 seconds under concurrent posts (6th returns 429)', async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        request(app)
          .post(`/api/matches/${TEST_MATCH_ID}/chat`)
          .set('Authorization', `Bearer ${token}`)
          .send({ text: `Message ${idx + 1}` }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const limited = responses.filter((r) => r.status === 429);
    expect(created).toHaveLength(5);
    expect(limited).toHaveLength(1);
    expect(limited[0].body.error.code).toBe('RATE_LIMITED');
  });
});
