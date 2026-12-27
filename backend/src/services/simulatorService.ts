import type pg from 'pg';
import type { DeliveryInput } from '../domain/cricket.js';
import { getPool, withTransaction } from '../db/pool.js';
import { seedDemoMatch } from '../db/seed.js';
import { recordBall, type RecordedBallResult } from './ballService.js';
import { logger } from '../utils/logger.js';

export type RngFn = () => number;

/** Deterministic Mulberry32 PRNG for reproducible test mode. */
export function createSeededRng(seed: number): RngFn {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateDeliveryInput(rng: RngFn = Math.random): DeliveryInput {
  const roll = rng();
  if (roll < 0.30) return { batterRuns: 0 };
  if (roll < 0.62) return { batterRuns: 1 };
  if (roll < 0.74) return { batterRuns: 2 };
  if (roll < 0.85) return { batterRuns: 4 };
  if (roll < 0.91) return { batterRuns: 6 };
  if (roll < 0.95) return { wideRuns: 1 };
  if (roll < 0.97) return { noballRuns: 1, batterRuns: 1 };
  return { isWicket: true, wicketType: 'caught' };
}

export async function resetMatchScoreboardKeepSeq(matchId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query('DELETE FROM innings_summaries WHERE match_id = $1', [matchId]);
    await client.query('DELETE FROM balls WHERE match_id = $1', [matchId]);
    await client.query(
      `
      UPDATE matches
      SET
        batting_team = team_a,
        bowling_team = team_b,
        status = 'live',
        current_innings = 1,
        total_runs = 0,
        wickets = 0,
        legal_balls = 0,
        loop_number = loop_number + 1,
        striker = 'R. Sharma',
        non_striker = 'V. Kohli',
        bowler = 'M. Starc',
        updated_at = NOW()
      WHERE id = $1
      `,
      [matchId],
    );
  });
  logger.info('demo_match_loop_reset', { matchId });
}

export interface DemoSimulatorOptions {
  matchId?: string;
  intervalMs?: number;
  seed?: number;
  onBallRecorded?: (result: RecordedBallResult) => void;
}

export class DemoSimulator {
  private readonly matchId: string;
  private readonly intervalMs: number;
  private readonly rng: RngFn;
  private readonly onBallRecorded?: (result: RecordedBallResult) => void;
  private lockClient: pg.PoolClient | null = null;
  private timer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(options: DemoSimulatorOptions = {}) {
    this.matchId = options.matchId ?? 'demo';
    this.intervalMs = options.intervalMs ?? 2500;
    this.rng = options.seed !== undefined ? createSeededRng(options.seed) : Math.random;
    this.onBallRecorded = options.onBallRecorded;
  }

  public async start(): Promise<boolean> {
    if (this.lockClient) {
      return true;
    }

    await seedDemoMatch();
    const client = await getPool().connect();
    try {
      const { rows } = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
        [this.matchId],
      );

      if (!rows[0]?.acquired) {
        client.release();
        logger.info('demo_simulator_lock_held_elsewhere', { matchId: this.matchId });
        if (!this.retryTimer) {
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            void this.start().catch((retryErr) => {
              logger.error('demo_simulator_retry_failed', {
                matchId: this.matchId,
                error: retryErr instanceof Error ? retryErr.message : String(retryErr),
              });
            });
          }, 5000);
          this.retryTimer.unref();
        }
        return false;
      }

      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }

      this.lockClient = client;
      this.lockClient.on('error', (err) => {
        logger.error('demo_simulator_lock_client_error', { error: err.message });
        if (this.timer) {
          clearInterval(this.timer);
          this.timer = null;
        }
        this.lockClient = null;
        void this.start().catch(() => {});
      });

      this.timer = setInterval(() => {
        void this.tickOnce();
      }, this.intervalMs);
      this.timer.unref();

      logger.info('demo_simulator_started', {
        matchId: this.matchId,
        intervalMs: this.intervalMs,
      });
      return true;
    } catch (err) {
      client.release();
      throw err;
    }
  }

  public async tickOnce(overrideInput?: DeliveryInput): Promise<RecordedBallResult | null> {
    if (this.ticking) {
      return null;
    }
    this.ticking = true;
    try {
      const { rows } = await getPool().query<{ status: string }>(
        'SELECT status FROM matches WHERE id = $1',
        [this.matchId],
      );
      if (rows[0]?.status === 'completed') {
        await resetMatchScoreboardKeepSeq(this.matchId);
      }

      const input = overrideInput ?? generateDeliveryInput(this.rng);
      const result = await recordBall(this.matchId, input);
      this.onBallRecorded?.(result);
      return result;
    } catch (err) {
      logger.error('demo_simulator_tick_error', {
        matchId: this.matchId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      this.ticking = false;
    }
  }

  public async stop(): Promise<void> {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.lockClient) {
      const client = this.lockClient;
      this.lockClient = null;
      try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [this.matchId]);
      } catch {
        // Connection close releases the session-level advisory lock automatically.
      } finally {
        client.release();
      }
      logger.info('demo_simulator_stopped', { matchId: this.matchId });
    }
  }
}
