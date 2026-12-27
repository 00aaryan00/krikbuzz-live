# Architecture — Krikbuzz Live

## Overview

Krikbuzz Live is structured as a **modular monolith** to keep local development, transactional consistency, and single-instance free deployment simple and reliable, while keeping clear module boundaries for future scale-out.

## Current Module Layout (Phase 2)

```text
backend/
  src/
    config/env.ts              # Zod-validated environment configuration (incl. DATABASE_URL)
    db/
      pool.ts                  # pg.Pool singleton, withTransaction(), closePool()
      migrations/001_init.sql  # users, matches, balls, predictions, chat_messages tables + constraints
      migrate.ts               # Idempotent SQL migration runner (schema_migrations)
      seed.ts                  # Idempotent seed for 'demo' match
    domain/
      cricket.ts               # Pure cricket scoring rules, overs notation, run rate, buckets
    services/
      aiProvider.ts            # Configurable Gemini/Groq adapter with timeout & bounded retry
      askService.ts            # SQL-grounded Q&A + prompt-injection guard
      authService.ts           # Signup, login, bcryptjs hashing, JWT sign/verify
      ballService.ts           # Transactional recordBall() with FOR UPDATE lock & aggregate rebuild
      chatService.ts           # Moderation-before-persist chat & 5/10s rate limit integration
      commentaryWorker.ts      # Bounded async commentary queue with dedup & honest fallback
      matchService.ts          # listMatches(), getMatchById(), getBallsSince()
      predictionService.ts     # submitPrediction(), atomic first-ball lock, idempotent scoring, leaderboard
      rateLimiter.ts           # SlidingWindowRateLimiter
      simulatorService.ts      # DemoSimulator (advisory lock, seeded PRNG, continuous loop)
    utils/logger.ts            # Structured JSON logger with secret redaction
    middleware/
      auth.ts                  # requireAuth (Bearer JWT) & requireRole('admin')
      requestContext.ts        # Request ID propagation & request timing logs
      errorHandler.ts          # AppError, 404 handler, production-safe 500 handler
    routes/
      auth.ts                  # POST /api/auth/signup, /login, GET /api/auth/me
      health.ts                # GET /api/health -> { status: "ok" }
      matches.ts               # GET /api/matches, GET /api/matches/:id, GET /api/matches/:id/balls
    ws/
      hub.ts                   # MatchWsHub: /ws upgrade, subscribe-buffer-replay-drain, heartbeat
frontend/
  src/
    api/client.ts              # Typed REST client
    hooks/useMatchSocket.ts    # /ws client with lastSeq dedup, gap recovery & backoff reconnect
    components/AuthModal.tsx   # Accessible login/signup dialog
    App.tsx                    # Mobile-first live scoreboard, ball feed, predictions, chat, ask UI
    app.ts                     # Express app factory (security headers, CORS, routes)
    server.ts                  # HTTP server bootstrap & graceful SIGINT/SIGTERM shutdown
```

## Planned Layers (Upcoming Phases)

- **PostgreSQL (Phase 2):** Persistent source of truth for users, matches, sequence-numbered balls, predictions, and chat.
- **Cricket Scoring Engine (Phase 3):** Pure domain logic for legal balls, extras, overs notation, and run rate.
- **WebSocket Hub `/ws` (Phase 6):** Race-free reconnect replay (`since=<seq>`) with live buffering and deduplication.
- **Demo Simulator (Phase 7):** Single-owner delivery generator for match `demo`.
- **AI Workers (Phase 9–11):** Bounded, non-blocking commentary, moderation, and SQL-grounded "Ask the match".
