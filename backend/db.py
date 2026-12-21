"""Optional persistence of fetched market data into Supabase Postgres.

Enabled when DATABASE_URL (or SUPABASE_DB_URL) is set. Writes the shared tables
price_symbols, prices and price_events (see supabase/migrations/0006_v2.sql).
Upserts overwrite, so a partial intraday bar is replaced by the final close on the
next refresh.
"""

from __future__ import annotations

import logging
import os
import threading
from datetime import date, datetime
from typing import Any

logger = logging.getLogger(__name__)

_pool = None
_pool_lock = threading.Lock()


def _database_url() -> str | None:
    return os.getenv("DATABASE_URL") or os.getenv("SUPABASE_DB_URL")


def enabled() -> bool:
    return bool(_database_url())


def _get_pool():
    global _pool  # lazily created, process-wide
    if _pool is None:
        with _pool_lock:
            if _pool is None:
                import psycopg2.pool

                _pool = psycopg2.pool.ThreadedConnectionPool(1, 3, _database_url())
    return _pool


SYMBOLS_UPSERT = """
insert into price_symbols (symbol, currency, timezone, history_from, fetched_at, error)
values %s
on conflict (symbol) do update set
  currency = coalesce(excluded.currency, price_symbols.currency),
  timezone = coalesce(excluded.timezone, price_symbols.timezone),
  history_from = case
    when excluded.error is not null then price_symbols.history_from
    else least(coalesce(price_symbols.history_from, excluded.history_from), excluded.history_from)
  end,
  fetched_at = excluded.fetched_at,
  error = excluded.error
"""

PRICES_UPSERT = """
insert into prices (symbol, date, close) values %s
on conflict (symbol, date) do update set close = excluded.close
"""

EVENTS_UPSERT = """
insert into price_events (symbol, date, kind, value) values %s
on conflict (symbol, date, kind) do update set value = excluded.value
"""


def save(results: dict[str, dict[str, Any]], starts: dict[str, date], fetched_at: datetime) -> None:
    """Persist one refresh. Runs after the response is sent; failures are only logged."""
    if not enabled() or not results:
        return
    symbol_rows = []
    price_rows = []
    event_rows = []
    for symbol, res in results.items():
        error = res.get("error")
        symbol_rows.append(
            (
                symbol,
                res.get("currency"),
                res.get("timezone"),
                None if error else starts[symbol],
                fetched_at,
                error,
            )
        )
        if error:
            continue
        bars = res["bars"]
        price_rows.extend((symbol, d, c) for d, c in zip(bars["d"], bars["c"]))
        event_rows.extend((symbol, e["date"], e["kind"], e["value"]) for e in res["events"])

    try:
        from psycopg2.extras import execute_values

        pool = _get_pool()
        conn = pool.getconn()
        try:
            with conn, conn.cursor() as cur:
                execute_values(cur, SYMBOLS_UPSERT, symbol_rows)
                if price_rows:
                    execute_values(cur, PRICES_UPSERT, price_rows, page_size=5000)
                if event_rows:
                    execute_values(cur, EVENTS_UPSERT, event_rows, page_size=5000)
        finally:
            pool.putconn(conn)
    except Exception:
        logger.exception("Saving %d symbols to the database failed", len(symbol_rows))
