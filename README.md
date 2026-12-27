# Krikbuzz Live

A mobile-first live cricket match centre built phase-by-phase with Node.js, Express, TypeScript, native WebSockets (`ws`), PostgreSQL, and React.

## Current Status

- **Phases 0–11 (Backend):** Completed and verified (49/49 tests passing, 50-client WS benchmark verified).
- **Phase 12 (Frontend):** React + Vite + TypeScript UI integrated with live APIs and `/ws`.

## Prerequisites

- Node.js `v22+`
- npm `v11+`
- Docker (for local PostgreSQL in upcoming phases)

## Setup

1. Copy `.env.example` to `.env` (do not commit `.env`):
   ```bash
   cp .env.example .env
   ```
2. Install backend dependencies:
   ```bash
   cd backend && npm install
   ```

## Run & Test Commands (Backend)

- Type-check: `npm run typecheck`
- Build: `npm run build`
- Run tests: `npm test`
- Start dev server: `npm run dev`

## API Contract

| Route | Method | Description |
|---|---|---|
| `/api/health` | `GET` | Returns `{ "status": "ok" }` with HTTP `200` |
| `/api/auth/signup` | `POST` | Body `{ email, password, name }` -> `{ token, user }` (`201`, role `'fan'`) |
| `/api/auth/login` | `POST` | Body `{ email, password }` -> `{ token, user }` (`200`) |
| `/api/auth/me` | `GET` | Protected route returning current authenticated user |
| `/api/matches` | `GET` | List matches with `overs` and `runRate` |
| `/api/matches/:id/balls?since=<seq>` | `GET` | Returns `{ balls: [...] }` where `seq > since`, ascending |
| `/api/matches/:id/simulate` | `POST` | Admin-only delivery simulation (`recordBall` + WS broadcast) |
| `/api/matches/:id/predictions` | `POST` | Auth required; body `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `/api/matches/:id/predictions` | `GET` | Auth required; list current user's predictions (`DESC`) |
| `/api/matches/:id/leaderboard` | `GET` | Deterministic match prediction leaderboard |
| `/api/matches/:id/chat` | `POST` | Auth required; body `{ text }`; 5/10s rate limit + moderation (`422` if blocked) |
| `/api/matches/:id/chat` | `GET` | Recent approved chat messages for match |
| `/api/matches/:id/ask` | `POST` | Body `{ question }` -> `{ answer }` grounded in PostgreSQL match data |
| `/api/matches/:id/ask` | `GET` | Persisted Ask-the-Match Q&A history for match |
| `/ws?matchId=<id>&since=<seq>` | `WS` | Race-free replay + live `type: "ball"` fan-out |

## Admin Bootstrap (No Hardcoded Credentials)

```bash
cd backend
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=your_strong_password ADMIN_NAME="Match Admin" npm run db:create-admin
```

## Test & Benchmark Summary

See [TEST_LOG.md](TEST_LOG.md) for full details:
- Backend: **12 test files, 50/50 tests passing** (`npm test`)
- 50-client WS benchmark (loopback): **p50 12.85 ms, p95 20.79 ms, max 21.83 ms** (`npm run bench:50`)
- Frontend: `typecheck` and `vite build` passing

## AI Usage & Known Limitations

- **Commentary & Moderation Adapter:** Configurable via `AI_PROVIDER` (`none` | `groq` | `gemini`). When `AI_PROVIDER=none`, `0` WebSocket viewers are connected, or free-tier quota is exhausted, deterministic fallback commentary/moderation is used and **honestly labeled** (`commentary_source = 'fallback'`).
- **Ask the Match:** Always runs deterministic SQL aggregations first; refuses unsupported questions and prompt-injection overrides.
- **Single-Instance Scope:** Initial architecture is a modular monolith targeting single-EC2 free deployment; scaling to 100k concurrent viewers requires Redis Pub/Sub and multiple WS nodes.
