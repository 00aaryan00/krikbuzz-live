import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { upsertAdmin } from '../src/db/createAdmin.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { requireAuth, requireRole } from '../src/middleware/auth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

async function isDatabaseReachable(): Promise<boolean> {
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await isDatabaseReachable();
const FAN_EMAIL = 'phase4-fan@example.com';
const ADMIN_EMAIL = 'phase4-admin@example.com';

describe.skipIf(!dbAvailable)('Phase 4 - Auth & Roles', () => {
  const app = createApp();

  beforeAll(async () => {
    await runMigrations();
    await getPool().query('DELETE FROM users WHERE email = ANY($1)', [[FAN_EMAIL, ADMIN_EMAIL]]);
  });

  afterAll(async () => {
    if (dbAvailable) {
      await getPool().query('DELETE FROM users WHERE email = ANY($1)', [[FAN_EMAIL, ADMIN_EMAIL]]);
      await closePool();
    }
  });

  it('signs up a fan, ignores role injection, and omits password_hash', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: FAN_EMAIL,
      password: 'strongpassword123',
      name: 'Cricket Fan',
      role: 'admin',
    });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({
      email: FAN_EMAIL,
      name: 'Cricket Fan',
      role: 'fan',
    });
    expect(res.body.user.password_hash).toBeUndefined();
  });

  it('rejects duplicate email on signup with 409', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: FAN_EMAIL,
      password: 'strongpassword123',
      name: 'Duplicate Fan',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_EXISTS');
  });

  it('rejects weak password and invalid email with 400', async () => {
    const weak = await request(app).post('/api/auth/signup').send({
      email: 'bad-email',
      password: '123',
      name: '',
    });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in with valid credentials and rejects wrong password', async () => {
    const ok = await request(app).post('/api/auth/login').send({
      email: FAN_EMAIL,
      password: 'strongpassword123',
    });
    expect(ok.status).toBe(200);
    expect(typeof ok.body.token).toBe('string');
    expect(ok.body.user.role).toBe('fan');

    const bad = await request(app).post('/api/auth/login').send({
      email: FAN_EMAIL,
      password: 'wrongpassword',
    });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects missing, invalid, and expired tokens on protected routes', async () => {
    const missing = await request(app).get('/api/auth/me');
    expect(missing.status).toBe(401);

    const invalid = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not-a-real-jwt');
    expect(invalid.status).toBe(401);

    const expiredToken = jwt.sign(
      { sub: '123', email: FAN_EMAIL, name: 'Fan', role: 'fan' },
      env.JWT_SECRET,
      { expiresIn: -10 },
    );
    const expired = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expired.status).toBe(401);
  });

  it('enforces admin role server-side (403 for fan, 200 for bootstrapped admin)', async () => {
    await upsertAdmin(ADMIN_EMAIL, 'adminpass123', 'Admin User');

    const fanLogin = await request(app).post('/api/auth/login').send({
      email: FAN_EMAIL,
      password: 'strongpassword123',
    });
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: ADMIN_EMAIL,
      password: 'adminpass123',
    });

    const roleApp = express();
    roleApp.post('/admin-only', requireAuth, requireRole('admin'), (_req, res) => {
      res.status(200).json({ ok: true });
    });
    roleApp.use(errorHandler);

    const fanAttempt = await request(roleApp)
      .post('/admin-only')
      .set('Authorization', `Bearer ${fanLogin.body.token}`);
    expect(fanAttempt.status).toBe(403);
    expect(fanAttempt.body.error.code).toBe('FORBIDDEN');

    const adminAttempt = await request(roleApp)
      .post('/admin-only')
      .set('Authorization', `Bearer ${adminLogin.body.token}`);
    expect(adminAttempt.status).toBe(200);
    expect(adminAttempt.body).toEqual({ ok: true });
  });
});
