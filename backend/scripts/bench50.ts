import http from 'node:http';
import os from 'node:os';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { recordBall } from '../src/services/ballService.js';
import { MatchWsHub } from '../src/ws/hub.js';

const CLIENT_COUNT = 50;
const TRIALS = 10;
const BENCH_MATCH_ID = 'bench-50-match';

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx] * 100) / 100;
}

async function main(): Promise<void> {
  await runMigrations();
  const pool = getPool();
  await pool.query('DELETE FROM matches WHERE id = $1', [BENCH_MATCH_ID]);
  await pool.query(
    `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
     VALUES ($1, 'Bench 50 Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
    [BENCH_MATCH_ID],
  );

  const server = http.createServer(createApp());
  const hub = new MatchWsHub(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind bench server');
  }
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws?matchId=${BENCH_MATCH_ID}&since=0`;

  const clients: WebSocket[] = [];
  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, () => {
      return new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.once('open', () => {
          clients.push(ws);
          resolve();
        });
        ws.once('error', reject);
      });
    }),
  );

  // Let all clients finish replay transition to live
  await new Promise((r) => setTimeout(r, 150));

  const latenciesMs: number[] = [];

  for (let t = 1; t <= TRIALS; t++) {
    const startNs = process.hrtime.bigint();
    const waitAll = Promise.all(
      clients.map(
        (ws) =>
          new Promise<number>((resolve) => {
            const onMsg = (raw: WebSocket.RawData) => {
              const parsed = JSON.parse(raw.toString()) as { seq?: number };
              if (parsed.seq === t) {
                ws.off('message', onMsg);
                const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
                resolve(elapsedMs);
              }
            };
            ws.on('message', onMsg);
          }),
      ),
    );

    const recorded = await recordBall(BENCH_MATCH_ID, { batterRuns: 1 });
    hub.broadcastBall(BENCH_MATCH_ID, recorded.ball, recorded.match);

    const trialLatencies = await waitAll;
    latenciesMs.push(...trialLatencies);
  }

  latenciesMs.sort((a, b) => a - b);
  const p50 = percentile(latenciesMs, 50);
  const p95 = percentile(latenciesMs, 95);
  const max = Math.round(latenciesMs[latenciesMs.length - 1] * 100) / 100;

  console.log(
    JSON.stringify(
      {
        machine: `${os.platform()} ${os.arch()} (${os.cpus()[0]?.model ?? 'cpu'})`,
        network: 'loopback (127.0.0.1)',
        clients: CLIENT_COUNT,
        trials: TRIALS,
        samples: latenciesMs.length,
        p50Ms: p50,
        p95Ms: p95,
        maxMs: max,
        passedUnder1000Ms: max <= 1000,
      },
      null,
      2,
    ),
  );

  for (const ws of clients) {
    ws.close();
  }
  await hub.closeAll();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.query('DELETE FROM matches WHERE id = $1', [BENCH_MATCH_ID]);
  await closePool();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
