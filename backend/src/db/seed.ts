import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../utils/logger.js';
import { closePool, getPool } from './pool.js';

export async function seedDemoMatch(): Promise<void> {
  const pool = getPool();
  await pool.query(
    `
    INSERT INTO matches (
      id, title, team_a, team_b, batting_team, bowling_team,
      status, current_innings, striker, non_striker, bowler
    )
    VALUES (
      'demo',
      'India vs Australia — Live Demo T20',
      'IND',
      'AUS',
      'IND',
      'AUS',
      'live',
      1,
      'R. Sharma',
      'V. Kohli',
      'M. Starc'
    )
    ON CONFLICT (id) DO NOTHING;
    `,
  );
  logger.info('seed_demo_match_ensured', { matchId: 'demo' });
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  seedDemoMatch()
    .catch((err) => {
      logger.error('seed_failed', { error: err instanceof Error ? err.message : String(err) });
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
