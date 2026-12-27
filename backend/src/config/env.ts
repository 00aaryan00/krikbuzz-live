import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

const DEFAULT_DEV_JWT = 'dev-only-insecure-secret-change-in-prod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://krikbuzz:change_me@localhost:5433/krikbuzz'),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default(DEFAULT_DEV_JWT),
  JWT_EXPIRES_IN: z.string().min(1).default('7d'),
  AI_PROVIDER: z.enum(['none', 'gemini', 'groq']).default('none'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GROQ_API_KEY: z.string().optional().default(''),
  GROQ_API_KEY2: z.string().optional().default(''),
  GROQ_API_KEY3: z.string().optional().default(''),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function parseEnv(raw: NodeJS.ProcessEnv): EnvConfig {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.JWT_SECRET === DEFAULT_DEV_JWT) {
    throw new Error('Invalid environment configuration: JWT_SECRET must be set in production');
  }
  return parsed.data;
}

export const env: EnvConfig = parseEnv(process.env);
