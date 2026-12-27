# Architecture Decisions

## ADR-001: Modular Monolith with Express + TypeScript + Native `ws`
- **Status:** Accepted (Phase 0/1)
- **Context:** Challenge requires exact REST routes, `/ws?matchId=<id>&since=<seq>` protocol control, low latency, and free single-EC2 deployment.
- **Decision:** Use a single Node.js + TypeScript modular monolith (`backend/`) rather than microservices or Socket.IO.
- **Consequences:** Simpler deployment, zero extra broker overhead for single-instance demo, full control over WebSocket replay buffering.

## ADR-002: Fail-Fast Env Validation & Secret Redaction
- **Status:** Accepted (Phase 1)
- **Context:** Missing/malformed config or accidentally logged Bearer tokens are common security and reliability bugs.
- **Decision:** Validate `process.env` via Zod at startup and redact sensitive keys in `logger.ts`.
- **Consequences:** Server refuses to boot with invalid config; logs remain safe for debugging.

## ADR-003: PostgreSQL with Raw SQL Migrations & Strict Unique Constraints
- **Status:** Accepted (Phase 2)
- **Context:** Challenge requires atomic sequence allocation (`seq`), duplicate-free predictions per over, and transactional scoring without ORM magic hiding locks.
- **Decision:** Use `pg` directly with versioned SQL migrations (`001_init.sql`), `withTransaction()`, and DB-level `UNIQUE` + `CHECK` constraints.
- **Consequences:** Full control over `SELECT ... FOR UPDATE` and advisory locks; zero ORM overhead.

## ADR-004: Chat Moderation Fallback Policy (Conservative Local Filter + Bounded AI)
- **Status:** Accepted (Phase 9)
- **Context:** External LLM moderation APIs can time out or hit free-tier quotas.
- **Decision:** Always run a fast local blocklist (slurs/threats/XSS `<script>`) before persistence, then call the configured AI provider with a 2.5s timeout and 1 retry. On provider timeout/error, fall back to the local filter rather than silently failing open or taking down chat.
- **Consequences:** Abusive samples and `<script>` payloads are always blocked (`422`), while normal fan chat remains available during provider outages.
