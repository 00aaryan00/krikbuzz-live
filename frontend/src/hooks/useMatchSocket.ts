import { useEffect, useRef, useState } from 'react';
import { fetchBallsSince } from '../api/client';
import type { BallRecord, ChatMessage, InningsSummary, MatchSummary } from '../types';

export type SocketStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface UseMatchSocketOptions {
  matchId: string;
  initialLastSeq: number;
  onBall: (ball: BallRecord, match?: MatchSummary) => void;
  onCommentary: (update: {
    ballId: string;
    seq: number;
    commentaryText: string;
    commentaryStatus: 'ready' | 'failed';
    commentarySource: 'llm' | 'fallback';
  }) => void;
  onChat: (message: ChatMessage) => void;
  onInningsSummary?: (summary: InningsSummary) => void;
  onReconciledBalls: (balls: BallRecord[]) => void;
}

export function useMatchSocket({
  matchId,
  initialLastSeq,
  onBall,
  onCommentary,
  onChat,
  onInningsSummary,
  onReconciledBalls,
}: UseMatchSocketOptions) {
  const [status, setStatus] = useState<SocketStatus>('connecting');
  const lastSeqRef = useRef<number>(initialLastSeq);
  const lastEventAtRef = useRef<number>(Date.now());

  const callbacksRef = useRef({ onBall, onCommentary, onChat, onInningsSummary, onReconciledBalls });
  callbacksRef.current = { onBall, onCommentary, onChat, onInningsSummary, onReconciledBalls };

  useEffect(() => {
    lastSeqRef.current = Math.max(lastSeqRef.current, initialLastSeq);
  }, [initialLastSeq]);

  useEffect(() => {
    let closedByUser = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (closedByUser) return;
      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        attempt = 0;
        lastEventAtRef.current = Date.now();
        setStatus('live');
      };

      ws.onmessage = async (event) => {
        lastEventAtRef.current = Date.now();
        try {
          const payload = JSON.parse(event.data as string);

          if (payload.type === 'ball' && payload.ball) {
            const incomingSeq = Number(payload.seq);
            if (incomingSeq <= lastSeqRef.current) {
              return; // Deduplicate old/repeated events
            }
            if (incomingSeq > lastSeqRef.current + 1) {
              // Gap detected: reconcile missing balls from REST endpoint
              try {
                const { balls } = await fetchBallsSince(matchId, lastSeqRef.current);
                if (balls.length > 0) {
                  lastSeqRef.current = balls[balls.length - 1].seq;
                  callbacksRef.current.onReconciledBalls(balls);
                }
              } catch {
                // Next reconnect will reconcile if REST also fails transiently
              }
              return;
            }
            lastSeqRef.current = incomingSeq;
            callbacksRef.current.onBall(payload.ball as BallRecord, payload.match as MatchSummary | undefined);
          } else if (payload.type === 'commentary') {
            callbacksRef.current.onCommentary(payload);
          } else if (payload.type === 'innings_summary' && payload.summary) {
            callbacksRef.current.onInningsSummary?.(payload.summary as InningsSummary);
          } else if (payload.type === 'chat' && payload.message) {
            callbacksRef.current.onChat(payload.message as ChatMessage);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        attempt += 1;
        setStatus(navigator.onLine ? 'reconnecting' : 'offline');
        const delayMs = Math.min(8000, 500 * Math.pow(2, attempt - 1));
        reconnectTimer = window.setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const handleOnline = () => {
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        connect();
      }
    };
    const handleOffline = () => setStatus('offline');

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    const pingTimer = window.setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // Ignore send errors; watchdog/onclose will recover
        }
      }
    }, 25_000);

    const watchdogTimer = window.setInterval(() => {
      if (closedByUser) return;
      const silentMs = Date.now() - lastEventAtRef.current;
      if (silentMs < 6_500) return;

      void fetchBallsSince(matchId, lastSeqRef.current)
        .then(({ balls }) => {
          if (balls.length > 0) {
            lastEventAtRef.current = Date.now();
            lastSeqRef.current = balls[balls.length - 1].seq;
            if (balls.length === 1) {
              callbacksRef.current.onBall(balls[0]);
            } else {
              callbacksRef.current.onReconciledBalls(balls);
              callbacksRef.current.onBall(balls[balls.length - 1]);
            }
          } else if (silentMs > 20_000 && ws && ws.readyState === WebSocket.OPEN) {
            ws.close();
          }
        })
        .catch(() => {});
    }, 5_000);

    return () => {
      closedByUser = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.clearInterval(pingTimer);
      window.clearInterval(watchdogTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [matchId]);

  return { status };
}
