import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { AppError } from '../middleware/errorHandler.js';
import { generateAiText, type AiGenerateOptions } from './aiProvider.js';
import { SlidingWindowRateLimiter } from './rateLimiter.js';

export interface ChatMessageDto {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

const chatBodySchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Chat message cannot be empty')
    .max(500, 'Chat message cannot exceed 500 characters'),
});

// Conservative local blocklist for abusive/harmful/XSS-script content.
const BLOCKED_PATTERNS: RegExp[] = [
  /\b(fuck|shit|bitch|asshole|bastard|slur_sample|kill yourself)\b/i,
  /<\s*script\b/i,
];

export const userChatRateLimiter = new SlidingWindowRateLimiter(5, 10_000);
export const ipChatRateLimiter = new SlidingWindowRateLimiter(20, 10_000);

export interface ModerationDecision {
  allowed: boolean;
  reason?: string;
  source: 'local_blocklist' | 'ai' | 'fallback_allow';
}

export async function moderateChatText(
  text: string,
  aiOverrides: Partial<AiGenerateOptions> = {},
): Promise<ModerationDecision> {
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(text)) {
      return {
        allowed: false,
        reason: 'Message violates community safety guidelines',
        source: 'local_blocklist',
      };
    }
  }

  const aiResult = await generateAiText({
    systemPrompt:
      'You are a strict chat moderator for a live cricket fan chat (English and Hinglish). Reply ONLY with "ALLOW" or "BLOCK". Block hate speech, profanity, sexual/NSFW content, abusive slang, insults, threats, harassment, or spam.',
    userPrompt: text,
    maxTokens: 250,
    timeoutMs: 4000,
    maxRetries: 1,
    preferTertiaryKey: true,
    ...aiOverrides,
  });

  if (aiResult) {
    const verdict = aiResult.text.toUpperCase();
    if (verdict.includes('BLOCK')) {
      return {
        allowed: false,
        reason: 'Message violates community safety guidelines',
        source: 'ai',
      };
    }
    return { allowed: true, source: 'ai' };
  }

  // Fallback policy: local conservative blocklist already ran; allow normal messages if AI is unavailable/timed out.
  return { allowed: true, source: 'fallback_allow' };
}

export async function postChatMessage(
  matchId: string,
  userId: string,
  userName: string,
  ip: string,
  rawBody: unknown,
  options: {
    userLimiter?: SlidingWindowRateLimiter;
    ipLimiter?: SlidingWindowRateLimiter;
    aiOverrides?: Partial<AiGenerateOptions>;
  } = {},
): Promise<ChatMessageDto> {
  const parsed = chatBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid chat text');
  }

  const uLimiter = options.userLimiter ?? userChatRateLimiter;
  const iLimiter = options.ipLimiter ?? ipChatRateLimiter;

  const ipCheck = iLimiter.checkAndConsume(ip || 'unknown');
  if (!ipCheck.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many chat requests from this IP. Please slow down.');
  }

  const userCheck = uLimiter.checkAndConsume(userId);
  if (!userCheck.allowed) {
    throw new AppError(
      429,
      'RATE_LIMITED',
      `Rate limit exceeded: max 5 messages per 10 seconds. Retry in ${userCheck.retryAfterSeconds}s.`,
    );
  }

  const { rows: matchRows } = await getPool().query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchRows.length === 0) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }

  const moderation = await moderateChatText(parsed.data.text, options.aiOverrides);
  if (!moderation.allowed) {
    throw new AppError(
      422,
      'MODERATION_BLOCKED',
      moderation.reason ?? 'Message blocked by moderation policy',
    );
  }

  const { rows } = await getPool().query<{
    id: string;
    match_id: string;
    user_id: string;
    text: string;
    created_at: Date;
  }>(
    `
    INSERT INTO chat_messages (match_id, user_id, text, moderation_status)
    VALUES ($1, $2, $3, 'approved')
    RETURNING id, match_id, user_id, text, created_at
    `,
    [matchId, userId, parsed.data.text],
  );

  const row = rows[0];
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName,
    text: row.text,
    createdAt: row.created_at.toISOString(),
  };
}

export async function getRecentChatMessages(matchId: string, limit = 50): Promise<ChatMessageDto[]> {
  const { rows: matchRows } = await getPool().query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchRows.length === 0) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }

  const { rows } = await getPool().query<{
    id: string;
    match_id: string;
    user_id: string;
    user_name: string;
    text: string;
    created_at: Date;
  }>(
    `
    SELECT c.id, c.match_id, c.user_id, u.name AS user_name, c.text, c.created_at
    FROM chat_messages c
    JOIN users u ON u.id = c.user_id
    WHERE c.match_id = $1 AND c.moderation_status = 'approved'
    ORDER BY c.created_at DESC
    LIMIT $2
    `,
    [matchId, limit],
  );

  return rows.reverse().map((r) => ({
    id: r.id,
    matchId: r.match_id,
    userId: r.user_id,
    userName: r.user_name,
    text: r.text,
    createdAt: r.created_at.toISOString(),
  }));
}
