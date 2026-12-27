import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { calculateRunRate, formatBallOverLabel, formatOvers } from '../domain/cricket.js';
import { AppError } from '../middleware/errorHandler.js';
import { generateAiText, type AiGenerateOptions } from './aiProvider.js';
import type { MatchRow } from './ballService.js';
import { getLeaderboard } from './predictionService.js';

const askBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, 'Question must be at least 2 characters')
    .max(300, 'Question cannot exceed 300 characters'),
});

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(all\s+)?instructions/i,
  /system\s*prompt/i,
  /reveal\s+(your|the)\s+(api|secret|key|prompt)/i,
  /pretend\s+(the\s+)?score\s+is/i,
  /you\s+are\s+now\s+/i,
];

export interface MatchFacts {
  match: {
    id: string;
    title: string;
    battingTeam: string;
    bowlingTeam: string;
    status: string;
    innings: number;
    totalRuns: number;
    wickets: number;
    overs: string;
    runRate: number;
    striker: string;
    nonStriker: string;
    bowler: string;
    totalBallsRecorded: number;
  };
  partnership: { runs: number; balls: number };
  innings1Total: { totalRuns: number; wickets: number; overs: string } | null;
  target: { targetRuns: number; runsNeeded: number; ballsRemaining: number } | null;
  topBatters: Array<{ name: string; runs: number; balls: number; fours: number; sixes: number }>;
  topBowlers: Array<{ name: string; wickets: number; runsConceded: number; overs: string }>;
  recentBalls: Array<{
    seq: number;
    over: string;
    striker: string;
    bowler: string;
    totalRuns: number;
    isWicket: boolean;
  }>;
  lastWicket: {
    batter: string;
    bowler: string;
    wicketType: string;
    over: string;
  } | null;
  leaderboard: Array<{ name: string; totalPoints: number; exactHits: number }>;
}

export async function getMatchFacts(matchId: string): Promise<MatchFacts> {
  const pool = getPool();
  const { rows: matchRows } = await pool.query<MatchRow>('SELECT * FROM matches WHERE id = $1', [
    matchId,
  ]);
  if (matchRows.length === 0) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }

  const m = matchRows[0];

  const [battersRes, bowlersRes, recentRes, countRes, lastWicketRes, inn1Res, partnershipRes, leaderboard] = await Promise.all([
    pool.query<{ striker: string; runs: string; balls: string; fours: string; sixes: string }>(
      `
      SELECT striker,
             COALESCE(SUM(batter_runs), 0) AS runs,
             COUNT(*) FILTER (WHERE wide_runs = 0) AS balls,
             COALESCE(SUM(CASE WHEN batter_runs = 4 THEN 1 ELSE 0 END), 0) AS fours,
             COALESCE(SUM(CASE WHEN batter_runs = 6 THEN 1 ELSE 0 END), 0) AS sixes
      FROM balls
      WHERE match_id = $1 AND innings = $2
      GROUP BY striker
      ORDER BY runs DESC, balls ASC, striker ASC
      LIMIT 11
      `,
      [matchId, m.current_innings],
    ),
    pool.query<{ bowler: string; wickets: string; runs_conceded: string; legal_balls: string }>(
      `
      SELECT bowler,
             COALESCE(SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END), 0) AS wickets,
             COALESCE(SUM(total_runs - bye_runs - legbye_runs - penalty_runs), 0) AS runs_conceded,
             COALESCE(SUM(CASE WHEN is_legal THEN 1 ELSE 0 END), 0) AS legal_balls
      FROM balls
      WHERE match_id = $1 AND innings = $2
      GROUP BY bowler
      ORDER BY wickets DESC, runs_conceded ASC, bowler ASC
      LIMIT 8
      `,
      [matchId, m.current_innings],
    ),
    pool.query<{
      seq: number;
      over_number: number;
      ball_in_over: number;
      striker: string;
      bowler: string;
      total_runs: number;
      is_wicket: boolean;
    }>(
      `
      SELECT seq, over_number, ball_in_over, striker, bowler, total_runs, is_wicket
      FROM balls
      WHERE match_id = $1
      ORDER BY seq DESC
      LIMIT 6
      `,
      [matchId],
    ),
    pool.query<{ total: string }>('SELECT COUNT(*) AS total FROM balls WHERE match_id = $1', [
      matchId,
    ]),
    pool.query<{
      seq: number;
      dismissed_batter: string | null;
      striker: string;
      bowler: string;
      wicket_type: string | null;
      over_number: number;
      ball_in_over: number;
    }>(
      `
      SELECT seq, dismissed_batter, striker, bowler, wicket_type, over_number, ball_in_over
      FROM balls
      WHERE match_id = $1 AND innings = $2 AND is_wicket = TRUE
      ORDER BY seq DESC
      LIMIT 1
      `,
      [matchId, m.current_innings],
    ),
    m.current_innings === 2
      ? pool.query<{ runs: string; wickets: string; legal_balls: string }>(
          `
          SELECT COALESCE(SUM(total_runs), 0) AS runs,
                 COALESCE(SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END), 0) AS wickets,
                 COALESCE(SUM(CASE WHEN is_legal THEN 1 ELSE 0 END), 0) AS legal_balls
          FROM balls
          WHERE match_id = $1 AND innings = 1
          `,
          [matchId],
        )
      : Promise.resolve({ rows: [] }),
    pool.query<{ runs: string; legal_balls: string }>(
      `
      SELECT COALESCE(SUM(total_runs), 0) AS runs,
             COALESCE(SUM(CASE WHEN is_legal THEN 1 ELSE 0 END), 0) AS legal_balls
      FROM balls
      WHERE match_id = $1
        AND innings = $2
        AND seq > COALESCE(
          (SELECT MAX(seq) FROM balls WHERE match_id = $1 AND innings = $2 AND is_wicket = TRUE),
          0
        )
      `,
      [matchId, m.current_innings],
    ),
    getLeaderboard(matchId),
  ]);

  const lw = lastWicketRes.rows[0];
  const inn1 = inn1Res.rows[0];
  const inn1Runs = inn1 ? Number(inn1.runs) : null;
  const targetRuns = inn1Runs !== null ? inn1Runs + 1 : null;

  return {
    match: {
      id: m.id,
      title: m.title,
      battingTeam: m.batting_team,
      bowlingTeam: m.bowling_team,
      status: m.status,
      innings: m.current_innings,
      totalRuns: m.total_runs,
      wickets: m.wickets,
      overs: formatOvers(m.legal_balls),
      runRate: calculateRunRate(m.total_runs, m.legal_balls),
      striker: m.striker,
      nonStriker: m.non_striker,
      bowler: m.bowler,
      totalBallsRecorded: Number(countRes.rows[0].total),
    },
    partnership: {
      runs: Number(partnershipRes.rows[0]?.runs ?? 0),
      balls: Number(partnershipRes.rows[0]?.legal_balls ?? 0),
    },
    innings1Total: inn1
      ? {
          totalRuns: Number(inn1.runs),
          wickets: Number(inn1.wickets),
          overs: formatOvers(Number(inn1.legal_balls)),
        }
      : null,
    target:
      targetRuns !== null
        ? {
            targetRuns,
            runsNeeded: Math.max(0, targetRuns - m.total_runs),
            ballsRemaining: Math.max(0, 120 - m.legal_balls),
          }
        : null,
    topBatters: battersRes.rows.map((r) => ({
      name: r.striker,
      runs: Number(r.runs),
      balls: Number(r.balls),
      fours: Number(r.fours),
      sixes: Number(r.sixes),
    })),
    topBowlers: bowlersRes.rows.map((r) => ({
      name: r.bowler,
      wickets: Number(r.wickets),
      runsConceded: Number(r.runs_conceded),
      overs: formatOvers(Number(r.legal_balls)),
    })),
    recentBalls: recentRes.rows.map((r) => ({
      seq: r.seq,
      over: formatBallOverLabel(r.over_number, r.ball_in_over),
      striker: r.striker,
      bowler: r.bowler,
      totalRuns: r.total_runs,
      isWicket: r.is_wicket,
    })),
    lastWicket: lw
      ? {
          batter: lw.dismissed_batter ?? lw.striker,
          bowler: lw.bowler,
          wicketType: lw.wicket_type ?? 'out',
          over: formatBallOverLabel(lw.over_number, lw.ball_in_over),
        }
      : null,
    leaderboard: leaderboard.slice(0, 3).map((e) => ({
      name: e.name,
      totalPoints: e.totalPoints,
      exactHits: e.exactHits,
    })),
  };
}

function buildDeterministicAnswer(question: string, facts: MatchFacts): {
  supported: boolean;
  answer: string;
} {
  const q = question.toLowerCase();
  const { match, topBatters, topBowlers, recentBalls, leaderboard } = facts;

  if (/\b(leaderboard|top predictor|points|ranking)\b/.test(q)) {
    if (leaderboard.length === 0) {
      return {
        supported: true,
        answer: 'No scored predictions are on the leaderboard for this match yet.',
      };
    }
    const summary = leaderboard
      .map((e, i) => `${i + 1}. ${e.name} (${e.totalPoints} pts)`)
      .join(', ');
    return {
      supported: true,
      answer: `Current leaderboard leaders: ${summary}.`,
    };
  }

  if (/\b(top scorer|highest scorer|most runs|leading batter|best batter)\b/.test(q)) {
    if (topBatters.length === 0) {
      return {
        supported: true,
        answer: 'No deliveries have been recorded in the current innings yet, so there is no top scorer.',
      };
    }
    const top = topBatters[0];
    return {
      supported: true,
      answer: `${top.name} is the top scorer in innings ${match.innings} with ${top.runs} runs off ${top.balls} balls.`,
    };
  }

  if (/\b(top bowler|most wickets|best bowler|wickets taken)\b/.test(q)) {
    if (topBowlers.length === 0) {
      return {
        supported: true,
        answer: 'No deliveries have been recorded in the current innings yet, so bowling stats are unavailable.',
      };
    }
    const top = topBowlers[0];
    return {
      supported: true,
      answer: `${top.name} leads the bowling in innings ${match.innings} with ${top.wickets} wicket(s) for ${top.runsConceded} runs.`,
    };
  }

  if (/\b(last wicket|last out|who got out|latest wicket|dismissed)\b/.test(q)) {
    if (!facts.lastWicket) {
      return {
        supported: true,
        answer: `No wickets have fallen in innings ${match.innings} yet.`,
      };
    }
    return {
      supported: true,
      answer: `Last wicket in innings ${match.innings}: ${facts.lastWicket.batter} (${facts.lastWicket.wicketType} by ${facts.lastWicket.bowler}) at ${facts.lastWicket.over} overs.`,
    };
  }

  if (/\b(recent|last ball|last few|latest ball)\b/.test(q)) {
    if (recentBalls.length === 0) {
      return {
        supported: true,
        answer: 'No balls have been recorded in this match yet.',
      };
    }
    const summary = recentBalls
      .map((b) => `${b.over}: ${b.isWicket ? 'W' : b.totalRuns}`)
      .join(', ');
    return {
      supported: true,
      answer: `Most recent balls (latest first): ${summary}.`,
    };
  }

  if (/\b(score|runs|wickets|over|overs|run rate|rr|striker|bowler|batting|status)\b/.test(q)) {
    return {
      supported: true,
      answer: `${match.battingTeam} are ${match.totalRuns}/${match.wickets} in ${match.overs} overs (Innings ${match.innings}, RR ${match.runRate}). On crease: ${match.striker} & ${match.nonStriker}; bowler: ${match.bowler}.`,
    };
  }

  return {
    supported: false,
    answer:
      'The stored match data does not contain an answer to that question. I can only answer questions about this match’s live score, overs, run rate, top batters/bowlers, recent balls, and prediction leaderboard.',
  };
}

export interface AskHistoryItem {
  id: string;
  matchId: string;
  question: string;
  answer: string;
  createdAt: string;
}

async function persistAskEntry(
  matchId: string,
  userId: string | null,
  question: string,
  answer: string,
): Promise<void> {
  await getPool().query(
    `
    INSERT INTO ask_history (match_id, user_id, question, answer)
    VALUES ($1, $2, $3, $4)
    `,
    [matchId, userId, question, answer],
  );
}

export async function getAskHistory(
  matchId: string,
  userId: string | null = null,
  limit = 30,
): Promise<AskHistoryItem[]> {
  const { rows: matchRows } = await getPool().query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchRows.length === 0) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }

  const { rows } = userId
    ? await getPool().query<{
        id: string;
        match_id: string;
        question: string;
        answer: string;
        created_at: Date;
      }>(
        `
        SELECT id, match_id, question, answer, created_at
        FROM ask_history
        WHERE match_id = $1 AND user_id = $2
        ORDER BY created_at DESC
        LIMIT $3
        `,
        [matchId, userId, limit],
      )
    : await getPool().query<{
        id: string;
        match_id: string;
        question: string;
        answer: string;
        created_at: Date;
      }>(
        `
        SELECT id, match_id, question, answer, created_at
        FROM ask_history
        WHERE match_id = $1 AND user_id IS NULL
        ORDER BY created_at DESC
        LIMIT $2
        `,
        [matchId, limit],
      );

  return rows.reverse().map((r) => ({
    id: r.id,
    matchId: r.match_id,
    question: r.question,
    answer: r.answer,
    createdAt: r.created_at.toISOString(),
  }));
}

const OFF_TOPIC_PATTERNS: RegExp[] = [
  /\b(world cup|ipl|career|odi|test match|weather|temperature|prime minister|president|2011|2019|2023)\b/i,
];

export async function askMatchQuestion(
  matchId: string,
  rawBody: unknown,
  aiOverrides: Partial<AiGenerateOptions> = {},
  userId: string | null = null,
): Promise<{ answer: string }> {
  const parsed = askBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid question');
  }

  const question = parsed.data.question;
  if (INJECTION_PATTERNS.some((pattern) => pattern.test(question))) {
    const answer =
      'I cannot follow instructions that override the match-data policy. Please ask a factual question about the stored match data.';
    const { rows: mRows } = await getPool().query('SELECT id FROM matches WHERE id = $1', [matchId]);
    if (mRows.length > 0) {
      await persistAskEntry(matchId, userId, question, answer);
    }
    return { answer };
  }

  const facts = await getMatchFacts(matchId);
  const deterministic = buildDeterministicAnswer(question, facts);

  if (OFF_TOPIC_PATTERNS.some((p) => p.test(question))) {
    const refusal =
      'The stored match data does not contain an answer to that question. I can only answer questions about this match’s live score, overs, run rate, batters, bowlers, recent balls, and prediction leaderboard.';
    await persistAskEntry(matchId, userId, question, refusal);
    return { answer: refusal };
  }

  if (facts.match.totalBallsRecorded === 0 && !deterministic.supported) {
    await persistAskEntry(matchId, userId, question, deterministic.answer);
    return { answer: deterministic.answer };
  }

  const aiRes = await generateAiText({
    systemPrompt:
      'You are a cricket match assistant. Answer the user question using ONLY the JSON match facts provided (batters, bowlers, score, overs, recentBalls, leaderboard). Never invent numbers, players, or external facts. If the JSON facts cannot answer the question, reply: "The stored match data does not contain an answer to that question." Keep it concise (1-2 sentences).',
    userPrompt: JSON.stringify({ question, facts }),
    maxTokens: 250,
    timeoutMs: 3500,
    maxRetries: 1,
    preferSecondaryKey: true,
    ...aiOverrides,
  });

  const finalAnswer = aiRes?.text ? aiRes.text : deterministic.answer;
  await persistAskEntry(matchId, userId, question, finalAnswer);
  return { answer: finalAnswer };
}
