"""Interactive Brokers trade sync via the Flex Web Service (standard library only).

A Flex Web Service token plus one or more Flex Query IDs -> rows for the `trades` table:
{date, ticker, exchange, currency, side, quantity, price, fees, account='IBKR', source='ibkr',
external_id='ibkr:<tradeID>'}. Only stock/ETF executions; FX conversions etc. are skipped.

Two-step protocol: SendRequest (token, query id) -> reference code -> GetStatement (poll until
ready). IB allows 1 request/s and 10/min per token; "still generating" errors are retried.
"""

from __future__ import annotations

import csv
import hashlib
import io
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections.abc import Callable, Iterable
from datetime import date, datetime

BASE_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService"
USER_AGENT = "portfolio-api-ibkr-sync/1.0"  # IB requires a User-Agent; value is arbitrary

# Error codes IB says to "try again shortly" (statement still generating, load, throttling).
RETRYABLE_CODES = {"1001", "1004", "1005", "1006", "1007", "1008", "1009", "1018", "1019", "1021"}

# Asset categories that are portfolio holdings (STK covers ETFs/ADRs). CASH = FX conversions.
DEFAULT_ASSET_CATEGORIES = frozenset({"STK"})

Transaction = dict

_FX_PAIR = re.compile(r"^[A-Z]{3}\.[A-Z]{3}$")


class FlexError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(f"IBKR Flex error {code}: {message}")
        self.code = code
        self.message = message

    @property
    def retryable(self) -> bool:
        return self.code in RETRYABLE_CODES


# --------------------------------------------------------------------------- HTTP client


def _default_http_get(url: str, timeout: float) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8-sig", errors="replace")


def _check_flex_status(text: str) -> ET.Element | None:
    """If ``text`` is a FlexStatementResponse envelope, return it; raise on Fail status."""
    head = text.lstrip()[:200]
    if "<FlexStatementResponse" not in head:
        return None
    root = ET.fromstring(text.strip())
    status = (root.findtext("Status") or "").strip()
    if status.lower() != "success":
        raise FlexError(
            (root.findtext("ErrorCode") or "?").strip(),
            (root.findtext("ErrorMessage") or status or "unknown error").strip(),
        )
    return root


class FlexClient:
    """Two-step Flex Web Service client: SendRequest -> reference code -> GetStatement.

    Rate limit per token is 1 req/s and 10 req/min, so retries back off and the
    total number of calls per fetch is capped by ``max_attempts``.
    """

    def __init__(
        self,
        token: str,
        *,
        base_url: str = BASE_URL,
        http_get: Callable[[str, float], str] | None = None,
        sleep: Callable[[float], None] = time.sleep,
        timeout: float = 30.0,
        max_attempts: int = 8,
        initial_delay: float = 2.0,
    ):
        if not token:
            raise ValueError("IBKR Flex token is required")
        self.token = str(token).strip()
        self.base_url = base_url.rstrip("/")
        self._get = http_get or _default_http_get
        self._sleep = sleep
        self.timeout = timeout
        self.max_attempts = max_attempts
        self.initial_delay = initial_delay

    def _call(self, endpoint: str, params: dict) -> str:
        qs = urllib.parse.urlencode({"t": self.token, "v": "3", **params})
        return self._get(f"{self.base_url}/{endpoint}?{qs}", self.timeout)

    def _with_retry(self, fn: Callable[[], str]) -> str:
        delay = self.initial_delay
        for attempt in range(1, self.max_attempts + 1):
            try:
                return fn()
            except FlexError as e:
                if not e.retryable or attempt == self.max_attempts:
                    raise
            except urllib.error.HTTPError as e:
                if e.code < 500 or attempt == self.max_attempts:
                    raise
            except urllib.error.URLError:
                if attempt == self.max_attempts:
                    raise
            self._sleep(delay)
            delay = min(delay * 1.6, 15.0)
        raise AssertionError("unreachable")

    def send_request(
        self,
        query_id: str,
        *,
        from_date: date | str | None = None,
        to_date: date | str | None = None,
    ) -> str:
        """Start generating a report and return its reference code.

        ``from_date``/``to_date`` override the query's saved period (both or neither;
        IB caps a single request at 365 days).
        """
        params: dict = {"q": str(query_id).strip()}
        if (from_date is None) != (to_date is None):
            raise ValueError("from_date and to_date must be given together")
        if from_date is not None:
            params["fd"] = _fmt_yyyymmdd(from_date)
            params["td"] = _fmt_yyyymmdd(to_date)

        def go() -> str:
            root = _check_flex_status(self._call("SendRequest", params))
            if root is None:
                raise FlexError("?", "Unexpected SendRequest response")
            ref = (root.findtext("ReferenceCode") or "").strip()
            if not ref:
                raise FlexError("?", "SendRequest returned no reference code")
            return ref

        return self._with_retry(go)

    def get_statement(self, reference_code: str) -> str:
        """Poll until the report is ready; returns the raw XML or CSV report text."""

        def go() -> str:
            text = self._call("GetStatement", {"q": reference_code})
            _check_flex_status(text)  # raises (possibly retryable) on Fail
            return text

        return self._with_retry(go)

    def fetch(self, query_id: str, **dates) -> str:
        ref = self.send_request(query_id, **dates)
        self._sleep(1.0)  # report is never ready instantly; respects 1 req/s
        return self.get_statement(ref)


# --------------------------------------------------------------------------- parsing


def _fmt_yyyymmdd(d: date | str) -> str:
    if isinstance(d, (date, datetime)):
        return d.strftime("%Y%m%d")
    return parse_ib_date(d).replace("-", "")


_DATE_FORMATS = ("%Y%m%d", "%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y", "%m/%d/%y", "%d-%b-%y", "%d-%b-%Y")


def parse_ib_date(value: str) -> str:
    """Normalise any IB Flex date / datetime string to YYYY-MM-DD.

    Handles the configurable Flex formats, e.g. ``20251224``, ``2025-12-24``,
    ``12/24/2025``, and datetimes like ``20251224;093512`` or ``2025-12-24, 09:35:12``.
    US-style ``MM/dd`` is tried before ``dd/MM`` (IB's default ordering).
    """
    s = (value or "").strip()
    for sep in (";", ",", " ", "T"):
        if sep in s:
            s = s.split(sep, 1)[0].strip()
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            continue
    raise ValueError(f"Unrecognised IB date: {value!r}")


def _num(value) -> float:
    if value is None:
        return 0.0
    s = str(value).strip().replace(",", "")
    if s in ("", "--", "N/A"):
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def _ticker(symbol: str) -> str:
    # Broker ticker as-is ("BRK B"), like the CSV importer; priceSymbol() maps it for Yahoo.
    return " ".join(symbol.strip().upper().split())


def _exchange_label(listing_exchange: str, currency: str) -> str:
    lx = (listing_exchange or "").upper()
    if lx in ("ASX", "ASXCEN", "CHIXAU") or currency == "AUD":
        return "ASX"
    if currency == "USD":
        return "US"
    return lx or currency


def _row_to_txn(row: dict, asset_categories: frozenset[str]) -> Transaction | None:
    """Map one Flex trade row (keys lower-cased) to a transaction, or None to skip it."""
    category = (row.get("assetcategory") or row.get("assetclass") or "STK").strip().upper()
    if category not in asset_categories:
        return None
    # Activity queries can include ORDER / SYMBOL_SUMMARY / CLOSED_LOT rows alongside
    # EXECUTION rows; only executions are individual trades.
    level = (row.get("levelofdetail") or "EXECUTION").strip().upper()
    if level != "EXECUTION":
        return None

    symbol = (row.get("symbol") or "").strip()
    if not symbol:
        return None
    if not (row.get("assetcategory") or row.get("assetclass")) and _FX_PAIR.match(symbol.upper()):
        return None  # FX conversion row in a report without an AssetCategory column

    qty = _num(row.get("quantity"))
    side = (row.get("buysell") or "").strip().upper()
    if side not in ("BUY", "SELL"):
        side = "BUY" if qty > 0 else "SELL"
    if qty == 0:
        return None

    raw_date = row.get("tradedate") or row.get("datetime") or row.get("date/time") or ""
    trade_date = parse_ib_date(raw_date)

    currency = (row.get("currency") or row.get("currencyprimary") or "USD").strip().upper()
    commission = _num(row.get("ibcommission") or row.get("commission"))
    taxes = _num(row.get("taxes") or row.get("tax"))

    account = (row.get("accountid") or row.get("clientaccountid") or "").strip()  # only for the hash key
    price = _num(row.get("tradeprice") or row.get("price"))

    trade_id = (row.get("tradeid") or "").strip()
    if trade_id:
        broker_id = f"ibkr:{trade_id}"
    elif (row.get("ibexecid") or row.get("execid") or "").strip():
        broker_id = f"ibkr:exec:{(row.get('ibexecid') or row.get('execid')).strip()}"
    else:
        # Report has no ID columns: derive a stable key from the trade's contents.
        # (Two identical fills on the same day would collide, so add TradeID to the query.)
        basis = "|".join(
            [account, trade_date, symbol.upper(), side, repr(abs(qty)), repr(price),
             (row.get("datetime") or row.get("ordertime") or "").strip()]
        )
        broker_id = "ibkr:h:" + hashlib.sha1(basis.encode()).hexdigest()[:16]

    return {
        "date": trade_date,
        "ticker": _ticker(symbol),
        "exchange": _exchange_label(row.get("listingexchange") or row.get("exchange") or "", currency),
        "currency": currency,
        "side": side,
        "quantity": abs(qty),
        "price": price,
        "fees": round(abs(commission) + abs(taxes), 8),
        "account": "IBKR",
        "source": "ibkr",
        "external_id": broker_id,
    }


def _iter_xml_rows(text: str) -> Iterable[dict]:
    root = ET.fromstring(text.strip())
    # <Trade> in Activity queries, <TradeConfirm> in Trade Confirmation queries.
    for tag in ("Trade", "TradeConfirm"):
        for el in root.iter(tag):
            yield {k.lower(): v for k, v in el.attrib.items()}


def _iter_csv_rows(text: str) -> Iterable[dict]:
    """Flex CSV can hold several sections, each starting with its own header row,
    optionally wrapped in BOF/BOA/BOS/HEADER/DATA marker columns."""
    header: list[str] | None = None
    for rec in csv.reader(io.StringIO(text)):
        if not rec or all(not c.strip() for c in rec):
            continue
        marker = rec[0].strip().upper()
        if marker in ("BOF", "EOF", "BOA", "EOA", "BOS", "EOS"):
            header = None
            continue
        if marker in ("HEADER", "DATA"):
            # "HEADER,TRNT,Symbol,..." / "DATA,TRNT,AAPL,..."
            rec_body = rec[2:]
            if marker == "HEADER":
                header = [c.strip().lower() for c in rec_body]
                continue
            rec = rec_body
        else:
            lowered = [c.strip().lower() for c in rec]
            if "symbol" in lowered and ("quantity" in lowered or "buy/sell" in lowered):
                header = lowered
                continue
        if header is None:
            continue
        row = dict(zip(header, (c.strip() for c in rec)))
        if "buy/sell" in row and "buysell" not in row:
            row["buysell"] = row["buy/sell"]
        yield row


def parse_report(
    text: str, *, asset_categories: Iterable[str] = DEFAULT_ASSET_CATEGORIES
) -> list[Transaction]:
    """Parse a Flex report (XML or CSV) into transactions, deduped and sorted by date."""
    cats = frozenset(c.upper() for c in asset_categories)
    text = text.lstrip("\ufeff")
    _check_flex_status(text)
    rows = _iter_xml_rows(text) if text.lstrip().startswith("<") else _iter_csv_rows(text)
    out: dict[str, Transaction] = {}
    for row in rows:
        txn = _row_to_txn(row, cats)
        if txn is not None:
            out.setdefault(txn["external_id"], txn)
    return sorted(out.values(), key=lambda t: (t["date"], t["ticker"], t["external_id"]))


def sync(
    token: str,
    query_ids: Iterable[str],
    known_ids: Iterable[str] = (),
    *,
    client: FlexClient | None = None,
    **fetch_kwargs,
) -> list[Transaction]:
    """Fetch every query, merge, and return only trades whose external_id is new.

    Pass an Activity query (history, final next day) and a Trade Confirmation query
    (today's fills within minutes); both carry the same tradeID, so overlaps dedupe.
    """
    client = client or FlexClient(token)
    seen = set(known_ids)
    new: list[Transaction] = []
    for i, qid in enumerate(query_ids):
        if i:
            client._sleep(1.0)  # 1 req/s per token
        for txn in parse_report(client.fetch(qid, **fetch_kwargs)):
            if txn["external_id"] not in seen:
                seen.add(txn["external_id"])
                new.append(txn)
    return sorted(new, key=lambda t: (t["date"], t["ticker"], t["external_id"]))
