import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { redactSensitive } from '../src/utils/logger.js';

describe('Phase 1 - Foundation & Health Contract', () => {
  const app = createApp();

  it('GET /api/health returns exact { status: "ok" } with 200', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('returns structured 404 for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('validates environment variables and rejects invalid port or insecure prod JWT', () => {
    expect(() => parseEnv({ PORT: 'not-a-number' })).toThrow(/Invalid environment configuration/);
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET must be set in production/);
    const valid = parseEnv({ NODE_ENV: 'test', PORT: '4500' });
    expect(valid.PORT).toBe(4500);
    expect(valid.NODE_ENV).toBe('test');
  });

  it('redacts sensitive fields in logger metadata', () => {
    const redacted = redactSensitive({
      authorization: 'Bearer secret-token',
      nested: { password: '123', safe: 'ok' },
    });
    expect(redacted).toEqual({
      authorization: '[REDACTED]',
      nested: { password: '[REDACTED]', safe: 'ok' },
    });
  });
});
