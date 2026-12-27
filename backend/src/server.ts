import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { closePool } from './db/pool.js';
import { CommentaryWorker } from './services/commentaryWorker.js';
import { DemoSimulator } from './services/simulatorService.js';
import { generateInningsSummary } from './services/summaryService.js';
import { logger } from './utils/logger.js';
import { MatchWsHub } from './ws/hub.js';

let wsHub: MatchWsHub;

const commentaryWorker = new CommentaryWorker({
  maxQueueSize: 50,
  hasActiveViewers: (matchId) => wsHub.getSubscriberCount(matchId) > 0,
  onCommentaryReady: (event) => {
    wsHub.broadcastEvent(event.matchId, event);
  },
});

function handleRecordedBall(result: Parameters<typeof commentaryWorker.enqueue>[0] extends never ? never : import('./services/ballService.js').RecordedBallResult) {
  wsHub.broadcastBall(result.ball.match_id, result.ball, result.match);
  commentaryWorker.enqueue(result.ball);
  if (result.inningsCompleted) {
    void generateInningsSummary(result.ball.match_id, result.ball.innings)
      .then((summary) => {
        wsHub.broadcastEvent(result.ball.match_id, { type: 'innings_summary', summary });
      })
      .catch((err) => {
        logger.error('innings_summary_failed', {
          matchId: result.ball.match_id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }
}

const app = createApp({
  onBallRecorded: handleRecordedBall,
  onChatMessage: (message) => {
    wsHub.broadcastEvent(message.matchId, { type: 'chat', message });
  },
});
const server = http.createServer(app);
wsHub = new MatchWsHub(server);

const simulator = new DemoSimulator({
  matchId: 'demo',
  intervalMs: 2500,
  onBallRecorded: handleRecordedBall,
});

server.listen(env.PORT, () => {
  logger.info('server_started', {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
  });
  if (env.NODE_ENV !== 'test') {
    void simulator.start().catch((err) => {
      logger.error('demo_simulator_start_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }
});

function shutdown(signal: string): void {
  logger.info('shutdown_initiated', { signal });
  server.close(async (err) => {
    if (err) {
      logger.error('shutdown_error', { error: err.message });
      process.exit(1);
    }
    try {
      commentaryWorker.stop();
      await simulator.stop();
      await wsHub.closeAll();
      await closePool();
      logger.info('shutdown_complete');
      process.exit(0);
    } catch (poolErr) {
      logger.error('shutdown_pool_error', {
        error: poolErr instanceof Error ? poolErr.message : String(poolErr),
      });
      process.exit(1);
    }
  });

  setTimeout(() => {
    logger.error('shutdown_forced_timeout');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
