import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type AiProviderName = 'none' | 'gemini' | 'groq';

export interface AiGenerateOptions {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
  maxRetries?: number;
  providerOverride?: AiProviderName;
  apiKeyOverride?: string;
  disableBackup?: boolean;
  preferSecondaryKey?: boolean;
  preferTertiaryKey?: boolean;
  fetchImpl?: typeof fetch;
}

export interface AiGenerateResult {
  text: string;
  provider: 'gemini' | 'groq';
}

async function callSingleProvider(
  provider: 'gemini' | 'groq',
  options: AiGenerateOptions,
): Promise<AiGenerateResult | null> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const maxRetries = options.maxRetries ?? 1;
  const fetchFn = options.fetchImpl ?? fetch;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (provider === 'gemini') {
        const apiKey = options.apiKeyOverride ?? env.GEMINI_API_KEY;
        if (!apiKey) return null;
        const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: options.systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: options.userPrompt }] }],
            generationConfig: {
              maxOutputTokens: options.maxTokens ?? 120,
              temperature: 0.2,
            },
          }),
        });

        if (!res.ok) {
          throw new Error(`Gemini HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (!text) return null;
        return { text, provider: 'gemini' };
      }

      if (provider === 'groq') {
        const apiKey = options.apiKeyOverride ?? env.GROQ_API_KEY;
        if (!apiKey) return null;
        const model = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
        const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            model,
            max_tokens: Math.max(250, options.maxTokens ?? 250),
            temperature: 0.2,
            messages: [
              { role: 'system', content: options.systemPrompt },
              { role: 'user', content: options.userPrompt },
            ],
          }),
        });

        if (res.status === 429) {
          logger.warn('ai_provider_rate_limited', { provider, attempt });
          return null; // Don't waste a retry on 429; move immediately to backup key/provider
        }
        if (!res.ok) {
          throw new Error(`Groq HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (!text) return null;
        return { text, provider: 'groq' };
      }
    } catch (err) {
      logger.warn('ai_provider_attempt_failed', {
        provider,
        attempt,
        error: err instanceof Error ? err.message : String(err),
      });
      if (attempt === maxRetries) {
        return null;
      }
    }
  }

  return null;
}

export async function generateAiText(options: AiGenerateOptions): Promise<AiGenerateResult | null> {
  const primary = options.providerOverride ?? env.AI_PROVIDER;
  if (primary === 'none') {
    return null;
  }

  // Dedicated tertiary-key lane (used by Chat Moderation) so Ask & Commentary never drain it.
  if (options.preferTertiaryKey && !options.providerOverride) {
    if (env.GROQ_API_KEY3) {
      const groq3 = await callSingleProvider('groq', {
        ...options,
        apiKeyOverride: env.GROQ_API_KEY3,
      });
      if (groq3) return groq3;
    }
    if (env.GEMINI_API_KEY) {
      return callSingleProvider('gemini', options);
    }
    return null;
  }

  // Dedicated secondary-key lane (used by Ask Match & Innings Summary) so high-volume commentary never drains it.
  if (options.preferSecondaryKey && !options.providerOverride) {
    if (env.GROQ_API_KEY2) {
      const groq2 = await callSingleProvider('groq', {
        ...options,
        apiKeyOverride: env.GROQ_API_KEY2,
      });
      if (groq2) return groq2;
    }
    if (env.GEMINI_API_KEY) {
      return callSingleProvider('gemini', options);
    }
    return null;
  }

  const primaryResult = await callSingleProvider(primary, options);
  if (primaryResult) {
    return primaryResult;
  }

  if (options.disableBackup) {
    return null;
  }

  // If no explicit override was passed, try GROQ_API_KEY2 (if primary was groq) then the other provider.
  if (!options.providerOverride) {
    if (primary === 'groq' && env.GROQ_API_KEY2) {
      const groq2Result = await callSingleProvider('groq', {
        ...options,
        apiKeyOverride: env.GROQ_API_KEY2,
      });
      if (groq2Result) {
        return groq2Result;
      }
    }

    const secondary: 'gemini' | 'groq' = primary === 'groq' ? 'gemini' : 'groq';
    const hasSecondaryKey =
      secondary === 'gemini' ? Boolean(env.GEMINI_API_KEY) : Boolean(env.GROQ_API_KEY);
    if (hasSecondaryKey) {
      return callSingleProvider(secondary, options);
    }
  }

  return null;
}
