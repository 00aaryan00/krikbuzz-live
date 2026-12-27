import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth, requireAuth, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { askMatchQuestion, getAskHistory } from '../services/askService.js';
import { recordBall, type RecordedBallResult } from '../services/ballService.js';
import {
  getRecentChatMessages,
  postChatMessage,
  type ChatMessageDto,
} from '../services/chatService.js';
import { getBallsSince, getMatchById, listMatches } from '../services/matchService.js';
import {
  getLeaderboard,
  getUserPredictions,
  submitPrediction,
} from '../services/predictionService.js';
import { generateDeliveryInput, resetMatchScoreboardKeepSeq } from '../services/simulatorService.js';
import { getInningsSummaries } from '../services/summaryService.js';

const sinceQuerySchema = z.object({
  since: z
    .string()
    .optional()
    .transform((val) => (val === undefined || val === '' ? 0 : Number(val)))
    .refine((num) => Number.isInteger(num) && num >= 0, {
      message: 'Query parameter "since" must be a non-negative integer',
    }),
});

const simulateBodySchema = z
  .object({
    batterRuns: z.number().int().min(0).max(6).optional(),
    wideRuns: z.number().int().min(0).max(5).optional(),
    noballRuns: z.number().int().min(0).max(5).optional(),
    byeRuns: z.number().int().min(0).max(6).optional(),
    legbyeRuns: z.number().int().min(0).max(6).optional(),
    penaltyRuns: z.number().int().min(0).max(5).optional(),
    isWicket: z.boolean().optional(),
    wicketType: z.string().min(1).max(40).optional(),
  })
  .optional();

export interface MatchesRouterDeps {
  onBallRecorded?: (result: RecordedBallResult) => void;
  onChatMessage?: (message: ChatMessageDto) => void;
}

export function createMatchesRouter(deps: MatchesRouterDeps = {}): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const matches = await listMatches();
      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const match = await getMatchById(req.params.id);
      res.status(200).json({ match });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    try {
      const parsed = sinceQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid query parameter',
        );
      }

      const balls = await getBallsSince(req.params.id, parsed.data.since);
      res.status(200).json({ balls });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/simulate',
    requireAuth,
    requireRole('admin'),
    async (req, res, next) => {
      try {
        const parsed = simulateBodySchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            parsed.error.issues[0]?.message ?? 'Invalid simulation payload',
          );
        }

        const matchId = String(req.params.id);
        if (matchId === 'demo') {
          const current = await getMatchById(matchId);
          if (current.status === 'completed') {
            await resetMatchScoreboardKeepSeq(matchId);
          }
        }

        const hasExplicitFields =
          parsed.data && Object.values(parsed.data).some((v) => v !== undefined);
        const input = hasExplicitFields ? parsed.data! : generateDeliveryInput();

        const result = await recordBall(matchId, input);
        deps.onBallRecorded?.(result);

        res.status(201).json({
          ball: result.ball,
          match: result.match,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const prediction = await submitPrediction(String(req.params.id), req.user!.id, req.body);
      res.status(201).json({ prediction });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const predictions = await getUserPredictions(String(req.params.id), req.user!.id);
      res.status(200).json({ predictions });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const leaderboard = await getLeaderboard(String(req.params.id));
      res.status(200).json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const message = await postChatMessage(
        String(req.params.id),
        req.user!.id,
        req.user!.name,
        req.ip ?? 'unknown',
        req.body,
      );
      deps.onChatMessage?.(message);
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/chat', async (req, res, next) => {
    try {
      const messages = await getRecentChatMessages(String(req.params.id));
      res.status(200).json({ messages });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/ask', optionalAuth, async (req, res, next) => {
    try {
      const result = await askMatchQuestion(
        String(req.params.id),
        req.body,
        {},
        req.user?.id ?? null,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/ask', optionalAuth, async (req, res, next) => {
    try {
      const history = await getAskHistory(String(req.params.id), req.user?.id ?? null);
      res.status(200).json({ history });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/summaries', async (req, res, next) => {
    try {
      const summaries = await getInningsSummaries(String(req.params.id));
      res.status(200).json({ summaries });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
