"""Daily price history from Yahoo Finance's chart API.

One HTTP request per symbol (run concurrently). Closes are split-adjusted but not
dividend-adjusted; dividends and splits come back as separate events.
"""

from __future__ import annotations

import asyncio
import math
from datetime import date, datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

from curl_cffi.requests import AsyncSession

CHART_URL = "https://query2.finance.yahoo.com/v8/finance/chart/{symbol}"
CONCURRENCY = 8


def _sig(value: float) -> float:
    """Round to 6 significant digits; Yahoo returns float32 noise like 660.9500122070312."""
    return float(f"{value:.6g}")


def _zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except Exception:  # noqa: BLE001 - unknown zone names fall back to UTC
        return ZoneInfo("UTC")


def parse_chart(payload: dict[str, Any]) -> dict[str, Any]:
    """Turn a chart API response into {currency, timezone, bars: {d, c}, events, quote}.

    Bar dates are the session dates in the exchange's own time zone (ASX sessions start
    at 10:00 Sydney, which is the previous day in UTC).
    """
    chart = payload.get("chart") or {}
    if chart.get("error"):
        err = chart["error"]
        raise LookupError(err.get("description") or err.get("code") or "Yahoo error")
    results = chart.get("result") or []
    if not results:
        raise LookupError("No data")
    result = results[0]
    meta = result.get("meta") or {}
    tz_name = meta.get("exchangeTimezoneName") or "UTC"
    tz = _zone(tz_name)

    def day(ts: int) -> str:
        return datetime.fromtimestamp(ts, tz).date().isoformat()

    stamps = result.get("timestamp") or []
    quotes = ((result.get("indicators") or {}).get("quote") or [{}])[0]
    closes = quotes.get("close") or []
    dates: list[str] = []
    values: list[float] = []
    for ts, close in zip(stamps, closes):
        if close is None or not math.isfinite(close) or close <= 0:
            continue
        d = day(ts)
        if dates and dates[-1] == d:  # Yahoo sometimes repeats the live bar
            values[-1] = _sig(close)
            continue
        dates.append(d)
        values.append(_sig(close))

    events: list[dict[str, Any]] = []
    raw_events = result.get("events") or {}
    for e in (raw_events.get("dividends") or {}).values():
        amount = e.get("amount")
        if amount and e.get("date"):
            events.append({"date": day(e["date"]), "kind": "div", "value": _sig(amount)})
    for e in (raw_events.get("splits") or {}).values():
        num, den = e.get("numerator"), e.get("denominator")
        if num and den and e.get("date"):
            events.append({"date": day(e["date"]), "kind": "split", "value": _sig(num / den)})
    events.sort(key=lambda e: (e["date"], e["kind"]))

    return {
        "currency": meta.get("currency"),
        "timezone": tz_name,
        "bars": {"d": dates, "c": values},
        "events": events,
        "quote": {"price": meta.get("regularMarketPrice"), "time": meta.get("regularMarketTime")},
    }


async def _fetch_one(session: AsyncSession, symbol: str, start: date) -> dict[str, Any]:
    # A day of slack: an ASX session on `start` begins the previous evening in UTC.
    begin = datetime.combine(start - timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc)
    params = {
        "period1": int(begin.timestamp()),
        "period2": int(datetime.now(timezone.utc).timestamp()) + 86400,
        "interval": "1d",
        "events": "div,split",
        "includePrePost": "false",
    }
    url = CHART_URL.format(symbol=quote(symbol, safe=""))
    last_error = "request failed"
    for attempt in range(3):
        resp = await session.get(url, params=params, timeout=20)
        if resp.status_code == 404:
            raise LookupError("Symbol not found on Yahoo Finance")
        if resp.status_code == 429 or resp.status_code >= 500:
            last_error = f"Yahoo returned HTTP {resp.status_code}"
            await asyncio.sleep(0.6 * (attempt + 1))
            continue
        resp.raise_for_status()
        return parse_chart(resp.json())
    raise RuntimeError(last_error)


async def fetch_histories(requests: dict[str, date]) -> dict[str, dict[str, Any]]:
    """Fetch {symbol: start} concurrently. Failures come back as {"error": message}."""
    semaphore = asyncio.Semaphore(CONCURRENCY)

    async with AsyncSession(impersonate="chrome") as session:

        async def run(symbol: str, start: date) -> tuple[str, dict[str, Any]]:
            async with semaphore:
                try:
                    return symbol, await _fetch_one(session, symbol, start)
                except Exception as exc:  # noqa: BLE001 - reported per symbol
                    return symbol, {"error": str(exc) or exc.__class__.__name__}

        pairs = await asyncio.gather(*(run(s, d) for s, d in requests.items()))
    return dict(pairs)
