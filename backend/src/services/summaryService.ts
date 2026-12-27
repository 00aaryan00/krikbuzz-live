import { getPool } from '../db/pool.js';
import { formatOvers } from '../domain/cricket.js';
import { logger } from '../utils/logger.js';
import { generateAiText, type AiGenerateOptions } from './aiProvider.js';

export interface InningsSummaryDto {
  id: string;
  matchId: string;
  innings: 1 | 2;
  highlights: string[];
  source: 'llm' | 'fallback';
  createdAt: string;
}

export interface InningsSummaryEvent {
  type: 'innings_summary';
  summary: InningsSummaryDto;
}

export async function generateInningsSummary(
  matchId: string,
  innings: 1 | 2,
  aiOverrides: Partial<AiGenerateOptions> = {},
): Promise<InningsSummaryDto> {
  const pool = getPool();

  const [aggRes, batterRes, bowlerRes] = await Promise.all([
    pool.query<{
      runs: string;
      wickets: string;
      legal_balls: string;
      fours: string;
      sixes: string;
    }>(
      `
      SELECT
        COALESCE(SUM(total_runs), 0) AS runs,
        COALESCE(SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END), 0) AS wickets,
        COALESCE(SUM(CASE WHEN is_legal THEN 1 ELSE 0 END), 0) AS legal_balls,
        COALESCE(SUM(CASE WHEN batter_runs = 4 THEN 1 ELSE 0 END), 0) AS fours,
        COALESCE(SUM(CASE WHEN batter_runs = 6 THEN 1 ELSE 0 END), 0) AS sixes
      FROM balls
      WHERE match_id = $1 AND innings = $2
      `,
      [matchId, innings],
    ),
    pool.query<{ striker: string; runs: string; balls: string }>(
      `
      SELECT striker,
             COALESCE(SUM(batter_runs), 0) AS runs,
             COUNT(*) FILTER (WHERE wide_runs = 0) AS balls
      FROM balls
      WHERE match_id = $1 AND innings = $2
      GROUP BY striker
      ORDER BY runs DESC, balls ASC
      LIMIT 1
      `,
      [matchId, innings],
    ),
    pool.query<{ bowler: string; wickets: string; runs: string }>(
      `
      SELECT bowler,
             COALESCE(SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END), 0) AS wickets,
             COALESCE(SUM(total_runs - bye_runs - legbye_runs - penalty_runs), 0) AS runs
      FROM balls
      WHERE match_id = $1 AND innings = $2
      GROUP BY bowler
      ORDER BY wickets DESC, runs ASC
      LIMIT 1
      `,
      [matchId, innings],
    ),
  ]);

  const agg = aggRes.rows[0];
  const runs = Number(agg.runs);
  const wickets = Number(agg.wickets);
  const overs = formatOvers(Number(agg.legal_balls));
  const fours = Number(agg.fours);
  const sixes = Number(agg.sixes);
  const topBatter = batterRes.rows[0];
  const topBowler = bowlerRes.rows[0];

  const fallbackHighlights = [
    `Innings ${innings} finished on ${runs}/${wickets} in ${overs} overs (${fours} fours, ${sixes} sixes).`,
    topBatter
      ? `Top batter: ${topBatter.striker} scored ${topBatter.runs} runs off ${topBatter.balls} balls.`
      : `No batting deliveries recorded in innings ${innings}.`,
    topBowler
      ? `Top bowler: ${topBowler.bowler} finished with ${topBowler.wickets}/${topBowler.runs}.`
      : `No bowling figures recorded in innings ${innings}.`,
  ];

  let highlights = fallbackHighlights;
  let source: 'llm' | 'fallback' = 'fallback';

  const aiRes = await generateAiText({
    systemPrompt:
      'Return a JSON array of exactly 3 concise cricket innings highlights using ONLY the provided JSON stats. Do not invent any numbers or players.',
    userPrompt: JSON.stringify({
      innings,
      runs,
      wickets,
      overs,
      fours,
      sixes,
      topBatter,
      topBowler,
    }),
    maxTokens: 250,
    timeoutMs: 3500,
    maxRetries: 1,
    preferSecondaryKey: true,
    ...aiOverrides,
  });

  if (aiRes?.text) {
    try {
      const cleaned = aiRes.text
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '');
      const parsed = JSON.parse(cleaned) as unknown;
      if (Array.isArray(parsed) && parsed.length === 3 && parsed.every((x) => typeof x === 'string')) {
        highlights = parsed.map((s) => s.trim()).slice(0, 3);
        source = 'llm';
      }
    } catch {
      // Fall back cleanly if LLM did not return valid 3-item JSON array
    }
  }

  const { rows } = await pool.query<{
    id: string;
    match_id: string;
    innings: 1 | 2;
    highlights: string[];
    source: 'llm' | 'fallback';
    created_at: Date;
  }>(
    `
    INSERT INTO innings_summaries (match_id, innings, highlights, source)
    VALUES ($1, $2, $3::jsonb, $4)
    ON CONFLICT (match_id, innings) DO UPDATE
      SET highlights = EXCLUDED.highlights,
          source = EXCLUDED.source,
          created_at = NOW()
    RETURNING id, match_id, innings, highlights, source, created_at
    `,
    [matchId, innings, JSON.stringify(highlights), source],
  );

  const row = rows[0];
  logger.info('innings_summary_persisted', { matchId, innings, source });
  return {
    id: row.id,
    matchId: row.match_id,
    innings: row.innings,
    highlights: row.highlights,
    source: row.source,
    createdAt: row.created_at.toISOString(),
  };
}

export async function getInningsSummaries(matchId: string): Promise<InningsSummaryDto[]> {
  const { rows } = await getPool().query<{
    id: string;
    match_id: string;
    innings: 1 | 2;
    highlights: string[];
    source: 'llm' | 'fallback';
    created_at: Date;
  }>(
    `
    SELECT id, match_id, innings, highlights, source, created_at
    FROM innings_summaries
    WHERE match_id = $1
    ORDER BY innings ASC
    `,
    [matchId],
  );

  return rows.map((r) => ({
    id: r.id,
    matchId: r.match_id,
    innings: r.innings,
    highlights: r.highlights,
    source: r.source,
    createdAt: r.created_at.toISOString(),
  }));
}
