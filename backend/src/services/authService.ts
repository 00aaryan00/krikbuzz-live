import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError } from '../middleware/errorHandler.js';

export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
  created_at: Date;
}

const BCRYPT_ROUNDS = 10;

export const signupSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(80),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required').max(128),
});

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at.toISOString(),
  };
}

export function signAuthToken(user: PublicUser): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      typeof decoded.sub !== 'string' ||
      typeof decoded.email !== 'string' ||
      typeof decoded.name !== 'string' ||
      (decoded.role !== 'fan' && decoded.role !== 'admin')
    ) {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid authentication token');
    }
    return {
      sub: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token');
  }
}

export async function signup(rawInput: unknown): Promise<{ token: string; user: PublicUser }> {
  const parsed = signupSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid input');
  }

  const email = parsed.data.email.toLowerCase();
  const passwordHash = await bcrypt.hash(parsed.data.password, BCRYPT_ROUNDS);

  try {
    // Role is always server-assigned as 'fan' on public signup.
    const { rows } = await getPool().query<UserRow>(
      `
      INSERT INTO users (email, password_hash, name, role)
      VALUES ($1, $2, $3, 'fan')
      RETURNING id, email, password_hash, name, role, created_at
      `,
      [email, passwordHash, parsed.data.name],
    );

    const user = toPublicUser(rows[0]);
    const token = signAuthToken(user);
    return { token, user };
  } catch (err) {
    const pgCode = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
    if (pgCode === '23505') {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }
    throw err;
  }
}

export async function login(rawInput: unknown): Promise<{ token: string; user: PublicUser }> {
  const parsed = loginSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid input');
  }

  const email = parsed.data.email.toLowerCase();
  const { rows } = await getPool().query<UserRow>(
    'SELECT id, email, password_hash, name, role, created_at FROM users WHERE email = $1',
    [email],
  );

  if (rows.length === 0) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const userRow = rows[0];
  const matches = await bcrypt.compare(parsed.data.password, userRow.password_hash);
  if (!matches) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const user = toPublicUser(userRow);
  const token = signAuthToken(user);
  return { token, user };
}
