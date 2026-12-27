# Test & Benchmark Log

## Latest Full Verification Run
- **Date:** 2026-12-27
- **Environment:** Windows 11 (`win32 x64`, AMD Ryzen 7 6800H), Node `v22.13.1`, Docker PostgreSQL 16 (`localhost:5433`)

### 1. Backend Checks (`cd backend`)
| Command | Result | Details |
|---|---|---|
| `npm run typecheck` | Pass | `tsc --noEmit -p tsconfig.json` (0 errors) |
| `npm run build` | Pass | `tsc -p tsconfig.json` |
| `npm test` | Pass | **12 Test Files, 50/50 Tests Passed** (`cricket`, `db`, `ballService`, `health`, `auth`, `matches`, `ws`, `simulator`, `predictions`, `chat`, `commentary`, `ask`) |

### 2. 50-Client WebSocket Latency Benchmark (`npm run bench:50`)
- **Machine:** `win32 x64 (AMD Ryzen 7 6800H with Radeon Graphics)`
- **Network:** `loopback (127.0.0.1)`
- **Clients:** `50` simultaneous WebSocket connections
- **Trials:** `10` ball broadcasts (`500` total deliveries measured)
- **Measured Latency:**
  - **p50:** `12.85 ms`
  - **p95:** `20.79 ms`
  - **max:** `21.83 ms`
- **Target (`<= 1000 ms`):** **Passed (`true`)**
- **Caveat:** Measured on local loopback (`127.0.0.1`) with `NODE_ENV=development` DB; public internet latency over EC2 will be measured separately after Phase 14 deployment.

### 3. Frontend Checks (`cd frontend`)
| Command | Result | Details |
|---|---|---|
| `npm run typecheck` | Pass | `tsc --noEmit` (0 errors) |
| `npm run build` | Pass | `tsc -b && vite build` (built `dist/` in 1.13s) |
