import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { BallRow } from '../services/ballService.js';
import type { CommentaryUpdateEvent } from '../services/commentaryWorker.js';
import { getBallsSince, type MatchSummary } from '../services/matchService.js';
import type { InningsSummaryEvent } from '../services/summaryService.js';
import { logger } from '../utils/logger.js';

export interface BallWsEvent {
  type: 'ball';
  seq: number;
  ball: BallRow;
  match?: MatchSummary;
}

export type WsEvent =
  | BallWsEvent
  | CommentaryUpdateEvent
  | InningsSummaryEvent
  | { type: 'chat'; [key: string]: unknown }
  | { type: 'prediction_update'; [key: string]: unknown };

interface ClientSession {
  ws: WebSocket;
  matchId: string;
  mode: 'replaying' | 'live';
  lastSentSeq: number;
  buffer: WsEvent[];
  isAlive: boolean;
}

export interface MatchWsHubOptions {
  heartbeatIntervalMs?: number;
  onBeforeReplayQuery?: (matchId: string) => Promise<void>;
}

export class MatchWsHub {
  private readonly wss: WebSocketServer;
  private readonly clientsByMatch = new Map<string, Set<ClientSession>>();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly onBeforeReplayQuery?: (matchId: string) => Promise<void>;

  constructor(server: http.Server, options: MatchWsHubOptions = {}) {
    this.wss = new WebSocketServer({ noServer: true });
    this.onBeforeReplayQuery = options.onBeforeReplayQuery;

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        void this.handleConnection(ws, url);
      });
    });

    const intervalMs = options.heartbeatIntervalMs ?? 30_000;
    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.clientsByMatch.values()) {
        for (const session of clients) {
          if (!session.isAlive) {
            session.ws.terminate();
            continue;
          }
          session.isAlive = false;
          if (session.ws.readyState === WebSocket.OPEN) {
            session.ws.ping();
          }
        }
      }
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  private async handleConnection(ws: WebSocket, url: URL): Promise<void> {
    const matchId = url.searchParams.get('matchId')?.trim() ?? '';
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw === null || sinceRaw === '' ? 0 : Number(sinceRaw);

    if (!matchId || !Number.isInteger(since) || since < 0) {
      ws.close(1008, 'Invalid matchId or since query parameter');
      return;
    }

    // Install live subscription/buffer BEFORE querying DB so no ball is lost mid-replay.
    const session: ClientSession = {
      ws,
      matchId,
      mode: 'replaying',
      lastSentSeq: since,
      buffer: [],
      isAlive: true,
    };

    let subscribers = this.clientsByMatch.get(matchId);
    if (!subscribers) {
      subscribers = new Set();
      this.clientsByMatch.set(matchId, subscribers);
    }
    subscribers.add(session);

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('close', () => {
      this.removeSession(session);
    });

    ws.on('error', (err) => {
      logger.warn('ws_client_error', { matchId, error: err.message });
      this.removeSession(session);
    });

    try {
      if (this.onBeforeReplayQuery) {
        await this.onBeforeReplayQuery(matchId);
      }

      const replayBalls = await getBallsSince(matchId, since);
      if (ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        return;
      }

      for (const ball of replayBalls) {
        if (ball.seq > session.lastSentSeq) {
          this.sendJson(ws, { type: 'ball', seq: ball.seq, ball });
          session.lastSentSeq = ball.seq;
        }
      }

      // Drain buffered live events that arrived while DB replay was in flight.
      const buffered = session.buffer.splice(0, session.buffer.length);
      buffered.sort((a, b) => {
        const seqA = a.type === 'ball' ? a.seq : Number.MAX_SAFE_INTEGER;
        const seqB = b.type === 'ball' ? b.seq : Number.MAX_SAFE_INTEGER;
        return seqA - seqB;
      });

      for (const event of buffered) {
        if (event.type === 'ball') {
          if (event.seq > session.lastSentSeq) {
            this.sendJson(ws, event);
            session.lastSentSeq = event.seq;
          }
        } else {
          this.sendJson(ws, event);
        }
      }

      session.mode = 'live';
    } catch (err) {
      logger.warn('ws_replay_failed', {
        matchId,
        error: err instanceof Error ? err.message : String(err),
      });
      this.removeSession(session);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1008, 'Match not found or replay failed');
      }
    }
  }

  private removeSession(session: ClientSession): void {
    const subscribers = this.clientsByMatch.get(session.matchId);
    if (!subscribers) {
      return;
    }
    subscribers.delete(session);
    if (subscribers.size === 0) {
      this.clientsByMatch.delete(session.matchId);
    }
  }

  private sendJson(ws: WebSocket, payload: WsEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  public broadcastBall(matchId: string, ball: BallRow, match?: MatchSummary): void {
    const event: BallWsEvent = {
      type: 'ball',
      seq: ball.seq,
      ball,
      ...(match ? { match } : {}),
    };
    this.broadcastEvent(matchId, event);
  }

  public broadcastEvent(matchId: string, event: WsEvent): void {
    const subscribers = this.clientsByMatch.get(matchId);
    if (!subscribers) {
      return;
    }

    for (const session of subscribers) {
      if (session.ws.readyState !== WebSocket.OPEN) {
        continue;
      }

      if (session.mode === 'replaying') {
        session.buffer.push(event);
        continue;
      }

      if (event.type === 'ball') {
        if (event.seq > session.lastSentSeq) {
          this.sendJson(session.ws, event);
          session.lastSentSeq = event.seq;
        }
      } else {
        this.sendJson(session.ws, event);
      }
    }
  }

  public getSubscriberCount(matchId?: string): number {
    if (matchId) {
      return this.clientsByMatch.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.clientsByMatch.values()) {
      total += set.size;
    }
    return total;
  }

  public async closeAll(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const subscribers of this.clientsByMatch.values()) {
      for (const session of subscribers) {
        session.ws.close(1001, 'Server shutting down');
      }
    }
    this.clientsByMatch.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    logger.info('ws_hub_closed');
  }
}
