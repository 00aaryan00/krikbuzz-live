import { getPool } from '../db/pool.js';
import { formatBallOverLabel } from '../domain/cricket.js';
import { logger } from '../utils/logger.js';
import { generateAiText, type AiGenerateOptions } from './aiProvider.js';
import type { BallRow } from './ballService.js';

export interface CommentaryUpdateEvent {
  type: 'commentary';
  matchId: string;
  ballId: string;
  seq: number;
  commentaryText: string;
  commentaryStatus: 'ready' | 'failed';
  commentarySource: 'llm' | 'fallback';
}

export function buildFallbackCommentary(ball: BallRow): string {
  const overLabel = formatBallOverLabel(ball.over_number, ball.ball_in_over);
  if (ball.is_wicket) {
    return `Over ${overLabel}: WICKET! ${ball.bowler} dismisses ${ball.dismissed_batter ?? ball.striker} (${ball.wicket_type ?? 'out'}).`;
  }
  if (ball.wide_runs > 0) {
    return `Over ${overLabel}: ${ball.bowler} to ${ball.striker}, wide ball (${ball.total_runs} run${ball.total_runs === 1 ? '' : 's'}).`;
  }
  if (ball.noball_runs > 0) {
    return `Over ${overLabel}: ${ball.bowler} to ${ball.striker}, no-ball (${ball.total_runs} run${ball.total_runs === 1 ? '' : 's'}).`;
  }
  if (ball.bye_runs > 0 || ball.legbye_runs > 0) {
    const extraLabel = ball.bye_runs > 0 ? 'byes' : 'leg-byes';
    return `Over ${overLabel}: ${ball.bowler} to ${ball.striker}, ${ball.total_runs} ${extraLabel}.`;
  }
  if (ball.batter_runs === 6) {
    return `Over ${overLabel}: SIX! ${ball.striker} hits ${ball.bowler} for 6 runs.`;
  }
  if (ball.batter_runs === 4) {
    return `Over ${overLabel}: FOUR! ${ball.striker} sends ${ball.bowler} to the boundary for 4.`;
  }
  if (ball.batter_runs === 0) {
    return `Over ${overLabel}: ${ball.bowler} to ${ball.striker}, dot ball (0 runs).`;
  }
  return `Over ${overLabel}: ${ball.bowler} to ${ball.striker}, ${ball.batter_runs} run${ball.batter_runs === 1 ? '' : 's'}.`;
}

export function buildCommentaryPrompt(ball: BallRow): string {
  const payload = {
    innings: ball.innings,
    over: ball.over_number,
    ballInOver: ball.ball_in_over,
    bowler: ball.bowler,
    striker: ball.striker,
    batterRuns: ball.batter_runs,
    wideRuns: ball.wide_runs,
    noballRuns: ball.noball_runs,
    byeRuns: ball.bye_runs,
    legbyeRuns: ball.legbye_runs,
    penaltyRuns: ball.penalty_runs,
    totalRuns: ball.total_runs,
    isWicket: ball.is_wicket,
    wicketType: ball.wicket_type,
  };
  return JSON.stringify(payload);
}

export interface CommentaryWorkerOptions {
  maxQueueSize?: number;
  aiOverrides?: Partial<AiGenerateOptions>;
  hasActiveViewers?: (matchId: string) => boolean;
  onCommentaryReady?: (event: CommentaryUpdateEvent) => void;
}

export class CommentaryWorker {
  private readonly maxQueueSize: number;
  private readonly aiOverrides: Partial<AiGenerateOptions>;
  private readonly hasActiveViewers?: (matchId: string) => boolean;
  private readonly onCommentaryReady?: (event: CommentaryUpdateEvent) => void;
  private readonly queue: BallRow[] = [];
  private readonly seenBallIds = new Set<string>();
  private processing = false;
  private stopped = false;

  constructor(options: CommentaryWorkerOptions = {}) {
    this.maxQueueSize = options.maxQueueSize ?? 50;
    this.aiOverrides = options.aiOverrides ?? {};
    this.hasActiveViewers = options.hasActiveViewers;
    this.onCommentaryReady = options.onCommentaryReady;
  }

  public getQueueDepth(): number {
    return this.queue.length;
  }

  public enqueue(ball: BallRow): void {
    if (this.stopped) return;
    if (this.seenBallIds.has(ball.id)) {
      return;
    }

    if (this.hasActiveViewers && !this.hasActiveViewers(ball.match_id)) {
      this.seenBallIds.add(ball.id);
      const fallbackText = buildFallbackCommentary(ball);
      void this.persistAndNotify(ball, fallbackText, 'ready', 'fallback');
      return;
    }

    if (this.queue.length >= this.maxQueueSize) {
      this.seenBallIds.add(ball.id);
      const fallbackText = buildFallbackCommentary(ball);
      void this.persistAndNotify(ball, fallbackText, 'ready', 'fallback');
      logger.warn('commentary_queue_capped_fallback', {
        ballId: ball.id,
        seq: ball.seq,
        queueDepth: this.queue.length,
      });
      return;
    }

    this.seenBallIds.add(ball.id);
    this.queue.push(ball);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.processing || this.stopped) {
      return;
    }
    this.processing = true;

    try {
      while (!this.stopped && this.queue.length > 0) {
        const ball = this.queue.shift()!;
        await this.processBall(ball);
      }
    } finally {
      this.processing = false;
    }
  }

  private async processBall(ball: BallRow): Promise<void> {
    const aiRes = await generateAiText({
      systemPrompt:
        'Write exactly ONE concise cricket commentary sentence (max 20 words) using ONLY the JSON ball fields provided. Do not invent player stats, records, match scores, or facts not in the JSON.',
      userPrompt: buildCommentaryPrompt(ball),
      maxTokens: 60,
      timeoutMs: 2500,
      maxRetries: 1,
      disableBackup: true,
      ...this.aiOverrides,
    });

    const text = aiRes ? aiRes.text.slice(0, 220) : buildFallbackCommentary(ball);
    const source: 'llm' | 'fallback' = aiRes ? 'llm' : 'fallback';
    await this.persistAndNotify(ball, text, 'ready', source);
  }

  private async persistAndNotify(
    ball: BallRow,
    text: string,
    status: 'ready' | 'failed',
    source: 'llm' | 'fallback',
  ): Promise<void> {
    try {
      const { rowCount } = await getPool().query(
        `
        UPDATE balls
        SET commentary_text = $2,
            commentary_status = $3,
            commentary_source = $4
        WHERE id = $1 AND commentary_status = 'pending'
        `,
        [ball.id, text, status, source],
      );

      if ((rowCount ?? 0) > 0) {
        this.onCommentaryReady?.({
          type: 'commentary',
          matchId: ball.match_id,
          ballId: ball.id,
          seq: ball.seq,
          commentaryText: text,
          commentaryStatus: status,
          commentarySource: source,
        });
      }
    } catch (err) {
      logger.error('commentary_persist_failed', {
        ballId: ball.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  public stop(): void {
    this.stopped = true;
    this.queue.length = 0;
  }
}
