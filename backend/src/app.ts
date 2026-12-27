import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestContext } from './middleware/requestContext.js';
import { authRouter } from './routes/auth.js';
import { healthRouter } from './routes/health.js';
import { createMatchesRouter } from './routes/matches.js';
import type { RecordedBallResult } from './services/ballService.js';
import type { ChatMessageDto } from './services/chatService.js';

export interface AppDeps {
  onBallRecorded?: (result: RecordedBallResult) => void;
  onChatMessage?: (message: ChatMessageDto) => void;
}

export function createApp(deps: AppDeps = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(requestContext);

  app.use('/api', healthRouter);
  app.use('/api/auth', authRouter);
  app.use(
    '/api/matches',
    createMatchesRouter({
      onBallRecorded: deps.onBallRecorded,
      onChatMessage: deps.onChatMessage,
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
