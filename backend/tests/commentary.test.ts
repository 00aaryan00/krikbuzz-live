import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { recordBall } from '../src/services/ballService.js';
import {
  buildFallbackCommentary,
  CommentaryWorker,
  type CommentaryUpdateEvent,
} from '../src/services/commentaryWorker.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-phase10-comm';

describe.skipIf(!dbAvailable)('Phase 10 - Async AI Commentary Worker', () => {
  beforeAll(async () => {
    await runMigrations();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'Phase 10 Commentary Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );
  });

  afterAll(async () => {
    if (dbAvailable) {
      await getPool().query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await closePool();
    }
  });

  it('never blocks ball recording even when AI provider is slow, and labels fallback honestly', async () => {
    const events: CommentaryUpdateEvent[] = [];
    const worker = new CommentaryWorker({
      maxQueueSize: 10,
      aiOverrides: {
        providerOverride: 'gemini',
        fetchImpl: async () => {
          await new Promise((r) => setTimeout(r, 150));
          throw new Error('Quota exhausted');
        },
      },
      onCommentaryReady: (ev) => events.push(ev),
    });

    const t0 = Date.now();
    const recorded = await recordBall(TEST_MATCH_ID, { batterRuns: 6 });
    worker.enqueue(recorded.ball);
    // Duplicate enqueue for the same ball must be ignored (idempotent)
    worker.enqueue(recorded.ball);
    const enqueueElapsedMs = Date.now() - t0;

    // Live path returns immediately without waiting for AI retries
    expect(enqueueElapsedMs).toBeLessThan(150);

    // Wait for async worker to finish fallback
    await new Promise((r) => setTimeout(r, 450));
    expect(events).toHaveLength(1);
    expect(events[0].commentarySource).toBe('fallback');
    expect(events[0].commentaryStatus).toBe('ready');
    expect(events[0].commentaryText).toContain('SIX!');
    worker.stop();
  });

  it('persists LLM commentary when provider succeeds and caps queue depth', async () => {
    const events: CommentaryUpdateEvent[] = [];
    const worker = new CommentaryWorker({
      maxQueueSize: 1,
      aiOverrides: {
        providerOverride: 'groq',
        apiKeyOverride: 'test-groq-key',
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Cracking drive through covers for four!' } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      },
      onCommentaryReady: (ev) => events.push(ev),
    });

    const b1 = await recordBall(TEST_MATCH_ID, { batterRuns: 4 });
    const b2 = await recordBall(TEST_MATCH_ID, { batterRuns: 1 });
    const b3 = await recordBall(TEST_MATCH_ID, { isWicket: true });

    expect(buildFallbackCommentary(b3.ball)).toContain('WICKET!');

    worker.enqueue(b1.ball);
    worker.enqueue(b2.ball);
    worker.enqueue(b3.ball); // Exceeds maxQueueSize=1 -> immediate fallback

    await new Promise((r) => setTimeout(r, 250));

    const { rows } = await getPool().query<{
      seq: number;
      commentary_status: string;
      commentary_source: string;
    }>(
      'SELECT seq, commentary_status, commentary_source FROM balls WHERE match_id = $1 AND seq >= 2 ORDER BY seq ASC',
      [TEST_MATCH_ID],
    );

    expect(rows.every((r) => r.commentary_status === 'ready')).toBe(true);
    expect(rows.some((r) => r.commentary_source === 'llm')).toBe(true);
    expect(events.length).toBeGreaterThanOrEqual(2);
    worker.stop();
  });

  it('skips LLM API call and uses fallback when 0 active viewers are connected', async () => {
    let llmCalls = 0;
    const worker = new CommentaryWorker({
      hasActiveViewers: () => false,
      aiOverrides: {
        providerOverride: 'groq',
        apiKeyOverride: 'test-groq-key',
        fetchImpl: async () => {
          llmCalls += 1;
          throw new Error('Should not be called when 0 viewers');
        },
      },
    });

    const b4 = await recordBall(TEST_MATCH_ID, { batterRuns: 2 });
    worker.enqueue(b4.ball);

    await new Promise((r) => setTimeout(r, 100));
    expect(llmCalls).toBe(0);

    const { rows } = await getPool().query<{ commentary_source: string; commentary_status: string }>(
      'SELECT commentary_source, commentary_status FROM balls WHERE id = $1',
      [b4.ball.id],
    );
    expect(rows[0]).toEqual({ commentary_source: 'fallback', commentary_status: 'ready' });
    worker.stop();
  });
});
