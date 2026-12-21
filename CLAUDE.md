# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# API (run from the repo root: imports are backend.*)
python3 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt pytest ruff
.venv/bin/uvicorn backend.main:app --reload --port 8000
.venv/bin/pytest                 # backend/tests
.venv/bin/ruff check backend/

# Frontend
cd frontend && npm install
npm run dev                      # :5173, proxies /api to :8000 (or VITE_API_URL)
npm test                         # vitest: src/lib/*.test.ts
npm run build                    # tsc -b + vite build
```

No `VITE_SUPABASE_*` env → local mode (no login, trades in localStorage). No `DATABASE_URL` → the API fetches prices but doesn't persist them.

## Architecture

Supabase holds trades and a shared daily-price cache; the browser reads both directly (one RPC, RLS-protected) and does all computation; the FastAPI service only fetches missing prices from Yahoo and writes them back. Pushing to `main` deploys both Render services (`render.yaml`).

### Database (`supabase/migrations/`, current model in `0006_v2.sql` + `0008_tags.sql`)

- `trades`: one row per buy/sell. `exchange` 'US' | 'ASX', `currency` 'USD' | 'AUD' (price and fees in it), `quantity` always positive, `account` (e.g. 'Superhero', 'IBKR'), `source` ('manual' | 'csv' | 'ibkr' | 'legacy'), `external_id` (broker trade id, unique per user, e.g. 'ibkr:123'; inserts use upsert with ignoreDuplicates). Owner-only RLS.
- `price_symbols` / `prices` / `price_events`: keyed by Yahoo symbol ('VOO', 'CBA.AX', 'AUDUSD=X'). Closes are split-adjusted, not dividend-adjusted; events are dividends (cash per share) and splits (ratio). Readable by any signed-in user; written only by the API (service connection, bypasses RLS).
- `tags` (name, color, `rule` jsonb: `{account, exchange, currency, ticker: string[], from, to}`, fields AND, values OR; null = manual only) + `trade_tags(trade_id, tag_id, user_id)` manual links. Owner RLS. Rules are evaluated in the browser, never materialised.
- `load_portfolio(p_symbols, p_since)`: trades + tags + trade_tags + symbol meta + bars newer than `p_since[symbol]` + events, for the user's trade symbols plus `p_symbols` (benchmarks, FX).
- `ibkr_settings`: one row per user (Flex token, 1-3 Flex Query IDs, `last_synced_at`). Owner-only RLS.
- `user_transaction_rows` etc. are the v1 tables; `0007` copied them into `trades` (source 'legacy', account null). Not read by v2.

### Backend (`backend/`)

- `main.py`: `GET /api/health`, `POST /api/prices/refresh {symbols: [{symbol, from}]}` → `{fetched_at, results: {symbol: {currency, timezone, bars: {d, c}, events, quote} | {error}}}`; saves results to the DB in a background task.
- `main.py` also: `POST /api/ibkr/trades {token, query_ids, from_date?, to_date?}` → `{trades: [trades-table rows]}`. Stateless proxy to IBKR's Flex Web Service with the caller's token (IB has no CORS); 400 `{code, message}` for Flex errors, 503 when IB is still busy after retries.
- `ibkr.py`: Flex client (SendRequest → GetStatement, retries "still generating"/throttle codes) and XML/CSV parser; stock executions only; `external_id = 'ibkr:<tradeID>'`.
- `yahoo.py`: Yahoo chart API via curl_cffi (Chrome impersonation), concurrent; dates in the exchange's time zone; `quote` is the latest regular-market price/time (live during the session).
- `db.py`: psycopg2 pool + upserts (`history_from` only widens; errors keep the old range).

### Frontend (`frontend/src/`)

- `lib/useData.ts`: load order. Render the localStorage snapshot → `store.load()` (RPC) → `planRefresh()` → `fetchPrices()` for missing/stale symbols only → merge, save snapshot. Re-checks every 5 min and on tab focus.
- `lib/sync.ts`: pure merge/plan helpers (`planRefresh`, `applyLoad`, `applyRefresh`, split refetch). `lib/markets.ts`: Yahoo symbol mapping (`priceSymbol`), market sessions, `isMarketOpen`, `isStale` (market-hours aware; errors back off 24 h).
- `lib/store.ts`: `TradeStore` (`cloudStore` = Supabase, `localStore` = localStorage) + snapshot cache (`pv:cache:v1:<user>`).
- `lib/compute.ts`: `computePortfolio(trades, market, displayCurrency, benchmarks)` → per-date `Line`s (value, pnl, flowIn, flowOut, dividends) for the total, each holding and each benchmark. Quantities are restated by later splits; dividends use the previous close's holding; FX goes through USD (`XXXUSD=X`). A benchmark line replays the same cash flows into the benchmark (its dividends paid out as cash). Works on any subset of trades.
- `lib/metrics.ts`: TWR index (buys at start of day, sales/dividends at end), ranges and baselines, range stats, benchmark-relative stats, period buckets. `lib/views.ts`: chart/table shapes.
- `lib/tags.ts`: rule matching and `allocateTags()`: buys get their own tags (rule matches + manual links); sells are split FIFO across the lots they close (per symbol and account, split-adjusted) and inherit those lots' tags, so any tag subset is a consistent portfolio. `tradesForTags()` gives the subset for the tag filter / comparison.
- `lib/parsers.ts` + `lib/csv.ts`: Superhero / IBKR / manual CSV → `NewTrade[]`, and `tradesToCsv`.
- `lib/importPlan.ts`: `planImport` duplicate detection (external_id, else date/ticker/side/quantity/price). `lib/ibkr.ts`: API call, `planSync` (also treats fills as duplicates when saved id-less rows for that day/ticker/side cover the quantity), `isSyncDue`. `lib/useIbkr.ts`: loads settings; once trades are loaded, auto-syncs every 4 h (checked every 30 min) and inserts only new trades. The first sync is never automatic: it's reviewed in `ImportDialog`'s Interactive Brokers panel, which sets `last_synced_at`.
- `components/`: `Dashboard` (header, banners, tabs; chart tab is the default), `ChartTab` (net return vs benchmark, P&L by period bars, tag comparison, metrics), `TagsDialog` (tag list, rule editor, quick-add per account / US vs rest of world), `TagCompare` (one portfolio per tag: lines + stats vs benchmark), `HoldingsTab`, `TradesTab`, `ImportDialog` (duplicate detection), `Plot` (thin Plotly wrapper, basic bundle loaded lazily), `chartTheme` (fixed categorical palette, light/dark).

### Extension points

- **Tags:** new rule fields go in `TagRule` (`lib/tags.ts`: `matchesRule`, `cleanRule`, `describeRule`) and the form in `TagsDialog`; no migration needed (rule is jsonb). The Dashboard tag filter (union of selected tags, `pv:tag-filter`) scopes stats, charts and holdings; the Trades tab always shows every trade.
- **Live prices:** the API already returns `quote` and `isMarketOpen()` exists; append the quote as today's bar while the market is open (it is replaced by the close later because refreshes upsert by date).

### Agent instructions

Never create merge commits. Always rebase: use `git pull --rebase` (not `git pull`),
and `git rebase <base>` followed by fast-forward merge (`git merge --ff-only`) instead
of `git merge`. Keep history linear.

Always output with succinct language.
When running commands that may produce large output such as running tests, checks, or builds, always pipe stdout and stderr to a temporary file and only read it if necessary. Always delete the file when done.
Do not output diffs unless absolutely necessary to explain something.
For any tasks where you need to retry or do something differently, always add an instruction bullet point below this line to remember next time.
- Edit JSON files (package.json) with a real editor or the Edit tool, not `sed` line deletes: removing the last entry leaves a trailing comma.
- In SQL, parenthesise jsonb operators: `(r->'trades'->0) - 'id'`, not `r->'trades'->0 - 'id'`.
- Another dev server may already hold port 5173 or 8000: start local test servers on other ports with `--strictPort`, and set `FRONTEND_URL` on the API to the test origin for CORS.
- In a shallow single-branch clone, fetch main with an explicit refspec (`git fetch --depth=20 origin +refs/heads/main:refs/remotes/origin/main`); after a rebase, push with `--force-with-lease=<branch>:<old sha>` (plain `--force-with-lease` reports stale info).
