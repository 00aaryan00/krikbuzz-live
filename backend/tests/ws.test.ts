import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { recordBall } from '../src/services/ballService.js';
import { MatchWsHub } from '../src/ws/hub.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const TEST_MATCH_ID = 'test-phase6-ws';

function collectMessages(ws: WebSocket, count: number, timeoutMs = 3000): Promise<Array<{ type: string; seq: number }>> {
  return new Promise((resolve, reject) => {
    const items: Array<{ type: string; seq: number }> = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${count} messages; got ${items.length}`));
    }, timeoutMs);

    ws.on('message', (data) => {
      items.push(JSON.parse(data.toString()));
      if (items.length >= count) {
        clearTimeout(timer);
        resolve(items);
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe.skipIf(!dbAvailable)('Phase 6 - WebSocket Replay & Fan-out', () => {
  let server: http.Server;
  let hub: MatchWsHub;
  let baseUrl: string;
  let raceHook: ((matchId: string) => Promise<void>) | null = null;

  beforeAll(async () => {
    await runMigrations();
    const pool = getPool();
    await pool.query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, batting_team, bowling_team, status)
       VALUES ($1, 'Phase 6 WS Match', 'IND', 'AUS', 'IND', 'AUS', 'live')`,
      [TEST_MATCH_ID],
    );

    await recordBall(TEST_MATCH_ID, { batterRuns: 1 });
    await recordBall(TEST_MATCH_ID, { batterRuns: 2 });
    await recordBall(TEST_MATCH_ID, { batterRuns: 4 });

    server = http.createServer(createApp());
    hub = new MatchWsHub(server, {
      onBeforeReplayQuery: async (matchId) => {
        if (raceHook) {
          await raceHook(matchId);
        }
      },
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind test server');
    }
    baseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (dbAvailable) {
      await hub.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await getPool().query('DELETE FROM matches WHERE id = $1', [TEST_MATCH_ID]);
      await closePool();
    }
  });

  it('replays missed balls in ascending seq order when since=1', async () => {
    const ws = new WebSocket(`${baseUrl}/ws?matchId=${TEST_MATCH_ID}&since=1`);
    const msgs = await collectMessages(ws, 2);
    expect(msgs.map((m) => m.type)).toEqual(['ball', 'ball']);
    expect(msgs.map((m) => m.seq)).toEqual([2, 3]);
    ws.close();
  });

  it('prevents losing or duplicating a ball arriving during replay (race test)', async () => {
    let injected = false;
    raceHook = async () => {
      if (injected) return;
      injected = true;
      // Simulates a live ball committed & broadcast AFTER subscribe but BEFORE/DURING replay query
      const res = await recordBall(TEST_MATCH_ID, { batterRuns: 6 });
      hub.broadcastBall(TEST_MATCH_ID, res.ball, res.match);
    };

    const ws = new WebSocket(`${baseUrl}/ws?matchId=${TEST_MATCH_ID}&since=1`);
    const msgs = await collectMessages(ws, 3);
    raceHook = null;

    expect(msgs.map((m) => m.seq)).toEqual([2, 3, 4]);

    // Sending duplicate seq=4 must be ignored by the hub
    const lastBall = await getPool().query('SELECT * FROM balls WHERE match_id = $1 AND seq = 4', [
      TEST_MATCH_ID,
    ]);
    hub.broadcastBall(TEST_MATCH_ID, lastBall.rows[0]);

    const extra = await Promise.race([
      collectMessages(ws, 1, 400).then(() => 'got-extra'),
      new Promise<string>((resolve) => setTimeout(() => resolve('no-duplicate'), 200)),
    ]);
    expect(extra).toBe('no-duplicate');
    ws.close();
  });

  it('broadcasts live balls to multiple simultaneous clients and supports reconnect', async () => {
    const c1 = new WebSocket(`${baseUrl}/ws?matchId=${TEST_MATCH_ID}&since=4`);
    const c2 = new WebSocket(`${baseUrl}/ws?matchId=${TEST_MATCH_ID}&since=4`);

    await Promise.all([
      new Promise<void>((res) => c1.once('open', () => res())),
      new Promise<void>((res) => c2.once('open', () => res())),
    ]);
    // Give replay step a tick to transition to live
    await new Promise((res) => setTimeout(res, 50));

    const p1 = collectMessages(c1, 1);
    const p2 = collectMessages(c2, 1);

    const r5 = await recordBall(TEST_MATCH_ID, { batterRuns: 1 });
    hub.broadcastBall(TEST_MATCH_ID, r5.ball, r5.match);

    const [m1, m2] = await Promise.all([p1, p2]);
    expect(m1[0].seq).toBe(5);
    expect(m2[0].seq).toBe(5);

    c1.close();
    c2.close();

    // Simulate reconnect after missing seq 6
    const r6 = await recordBall(TEST_MATCH_ID, { batterRuns: 2 });
    hub.broadcastBall(TEST_MATCH_ID, r6.ball, r6.match);

    const reconnected = new WebSocket(`${baseUrl}/ws?matchId=${TEST_MATCH_ID}&since=5`);
    const missed = await collectMessages(reconnected, 1);
    expect(missed[0].seq).toBe(6);
    reconnected.close();
  });

  it('closes with 1008 on invalid since or unknown matchId', async () => {
    const badSince = new WebSocket(`${baseUrl}/ws?matchId=${TEST_MATCH_ID}&since=-5`);
    const code1 = await new Promise<number>((resolve) => badSince.once('close', (code) => resolve(code)));
    expect(code1).toBe(1008);

    const badMatch = new WebSocket(`${baseUrl}/ws?matchId=nonexistent-match&since=0`);
    const code2 = await new Promise<number>((resolve) => badMatch.once('close', (code) => resolve(code)));
    expect(code2).toBe(1008);
  });
});
