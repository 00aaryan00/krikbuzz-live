import bcrypt from 'bcryptjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../config/env.js';
import { closePool, getPool } from './pool.js';
import { logger } from '../utils/logger.js';

export async function upsertAdmin(email: string, password: string, name: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    throw new Error('ADMIN_EMAIL must be a valid email address');
  }
  if (!password || password.length < 8) {
    throw new Error('ADMIN_PASSWORD must be at least 8 characters');
  }
  const cleanName = name.trim() || 'Match Admin';
  const passwordHash = await bcrypt.hash(password, 10);

  await getPool().query(
    `
    INSERT INTO users (email, password_hash, name, role)
    VALUES ($1, $2, $3, 'admin')
    ON CONFLICT (email) DO UPDATE
      SET password_hash = EXCLUDED.password_hash,
          name = EXCLUDED.name,
          role = 'admin'
    `,
    [normalizedEmail, passwordHash, cleanName],
  );

  logger.info('admin_bootstrapped', { email: normalizedEmail });
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const email = process.env.ADMIN_EMAIL ?? '';
  const password = process.env.ADMIN_PASSWORD ?? '';
  const name = process.env.ADMIN_NAME ?? 'Match Admin';

  upsertAdmin(email, password, name)
    .catch((err) => {
      logger.error('admin_bootstrap_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
