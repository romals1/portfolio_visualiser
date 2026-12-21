# Portfolio Returns Viz

Visualises a personal share portfolio (ASX and US): holdings, trades, net return and time-weighted return against a benchmark (VOO by default), P&L by week / month / quarter / year, and benchmark metrics (beta, alpha, tracking error, ...). Trades come from CSV uploads (Superhero, Interactive Brokers, or this app's own CSV) or are entered by hand.

## How it works

```
browser ──(1 RPC: trades + stored prices)──▶ Supabase Postgres (RLS)
   │                                              ▲
   └──(only missing / stale symbols)──▶ FastAPI ──┘ upserts what it fetched
                                         │
                                         └──▶ Yahoo Finance chart API
```

- **Instant start:** the last snapshot (trades + prices) is cached in `localStorage` and rendered before any request.
- **One load:** `load_portfolio()` (a Postgres function) returns the user's trades and the stored daily closes they need in one round trip, only bars newer than what the browser already has.
- **Only what's missing:** the browser works out which symbols are stale (market-hours aware) and asks the API for just those; the API fetches them from Yahoo concurrently and saves them for next time. Benchmarks and FX rates go through the same path, so VOO costs nothing extra.
- **All maths in the browser** (`frontend/src/lib/compute.ts`, `metrics.ts`): positions, splits, dividends, FX via USD, P&L, TWR, benchmark mirroring.

## Layout

```
backend/              FastAPI price service (main.py, yahoo.py, db.py) + pytest tests
frontend/             React + TypeScript + Vite + Tailwind, Plotly (basic bundle, lazy-loaded)
supabase/migrations/  Database schema, applied in order (0006 is the current model)
```

## Local development

```bash
# API (from the repo root)
python3 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt pytest ruff
.venv/bin/uvicorn backend.main:app --reload --port 8000

# Frontend (separate terminal)
cd frontend && npm install && npm run dev   # http://localhost:5173, proxies /api to :8000
```

Without `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` the frontend runs in **local mode**: no login, trades saved in the browser. Without `DATABASE_URL` the API still serves prices but doesn't store them.

Checks:

```bash
cd frontend && npm test && npm run build    # vitest + typecheck + production build
.venv/bin/pytest && .venv/bin/ruff check backend/
```

## CSV formats

- **Superhero** transaction exports (ASX or US is detected; dividend rows are skipped, Yahoo provides dividends).
- **Interactive Brokers** trade CSVs (stocks only; `TradeID` becomes `external_id`, so re-imports don't duplicate).
- **This app's CSV** (Trades → Download CSV): `date,ticker,action,quantity,price,fees,exchange,currency,account`, with `exchange` `ASX` or `US` and prices/fees in the trade's currency.

## Deployment (Render + Supabase)

`render.yaml` describes the two services; pushing to `main` deploys both.

| Service | Env vars |
|---|---|
| `portfolio-api` (Python, free plan: sleeps after 15 min idle) | `DATABASE_URL` (Supabase Postgres connection string), `FRONTEND_URL` (for CORS) |
| `portfolio-frontend` (static) | `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (baked in at build time) |

Apply new files in `supabase/migrations/` to the Supabase project before deploying code that needs them.
