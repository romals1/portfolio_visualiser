"""Portfolio API: a thin Yahoo Finance proxy with a shared Postgres price cache.

Trades and cached prices are read by the browser straight from Supabase (RLS); this
service is only called for the bars the cache is missing.
"""

from __future__ import annotations

import os
import re
from datetime import date, datetime, timezone

from fastapi import BackgroundTasks, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, Field

from . import db
from .yahoo import fetch_histories

MAX_SYMBOLS = 150
SYMBOL_RE = re.compile(r"^[A-Z0-9^][A-Z0-9.\-=^&]{0,24}$")

app = FastAPI(title="Portfolio API", version="3.0.0")

origins = ["http://localhost:5173", "http://localhost:4173", "http://127.0.0.1:5173"]
if os.getenv("FRONTEND_URL"):
    origins.append(os.environ["FRONTEND_URL"].strip().rstrip("/"))
app.add_middleware(
    CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"], allow_headers=["*"]
)
app.add_middleware(GZipMiddleware, minimum_size=1000)


class RefreshItem(BaseModel):
    symbol: str
    start: date = Field(alias="from")


class RefreshRequest(BaseModel):
    symbols: list[RefreshItem]


@app.get("/api/health")
def health():
    return {"ok": True, "db": db.enabled()}


@app.post("/api/prices/refresh")
async def refresh_prices(body: RefreshRequest, background: BackgroundTasks):
    """Fetch daily bars from each symbol's `from` date to today.

    Returns {fetched_at, results: {symbol: {currency, timezone, bars: {d, c}, events,
    quote} | {error}}} and upserts the same data into the shared cache afterwards.
    """
    starts: dict[str, date] = {}
    for item in body.symbols:
        symbol = item.symbol.strip().upper()
        if not SYMBOL_RE.match(symbol):
            raise HTTPException(400, f"Invalid symbol: {item.symbol!r}")
        starts[symbol] = min(item.start, starts.get(symbol, item.start))
    if len(starts) > MAX_SYMBOLS:
        raise HTTPException(400, f"At most {MAX_SYMBOLS} symbols per request")

    fetched_at = datetime.now(timezone.utc)
    results = await fetch_histories(starts)
    background.add_task(db.save, results, starts, fetched_at)
    return {"fetched_at": fetched_at.isoformat(), "results": results}
