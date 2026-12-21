import urllib.parse

import pytest
from fastapi.testclient import TestClient

from backend import ibkr, main
from backend.ibkr import FlexClient, FlexError, parse_ib_date, parse_report, sync

ACTIVITY_XML = """<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="trades" type="AF">
<FlexStatements count="1">
<FlexStatement accountId="U1234567" fromDate="20251201" toDate="20251224" period="LastNDays">
<Trades>
<Trade accountId="U1234567" currency="USD" assetCategory="STK" symbol="AMZN" description="AMAZON.COM INC" conid="3691937" listingExchange="NASDAQ" tradeID="1001" transactionID="5001" ibExecID="0000e0d5.1" tradeDate="20251224" dateTime="20251224;093512" buySell="BUY" quantity="23" tradePrice="231.85" tradeMoney="5332.55" ibCommission="-1" ibCommissionCurrency="USD" taxes="0" levelOfDetail="EXECUTION" />
<Trade accountId="U1234567" currency="USD" assetCategory="STK" symbol="AMZN" tradeID="" tradeDate="20251224" buySell="BUY" quantity="23" tradePrice="231.85" ibCommission="-1" levelOfDetail="ORDER" />
<Trade accountId="U1234567" currency="USD" assetCategory="STK" symbol="BRK B" description="BERKSHIRE HATHAWAY INC-CL B" listingExchange="NYSE" tradeID="1002" tradeDate="20251218" buySell="SELL" quantity="-5" tradePrice="480.10" ibCommission="-1.02" ibCommissionCurrency="USD" levelOfDetail="EXECUTION" />
<Trade accountId="U1234567" currency="AUD" assetCategory="STK" symbol="BHP" description="BHP GROUP LTD" listingExchange="ASX" tradeID="1003" tradeDate="20251219" buySell="BUY" quantity="100" tradePrice="44.5" ibCommission="-6" ibCommissionCurrency="AUD" taxes="-0.5" levelOfDetail="EXECUTION" />
<Trade accountId="U1234567" currency="AUD" assetCategory="CASH" symbol="USD.AUD" tradeID="1004" tradeDate="20251219" buySell="SELL" quantity="-3000" tradePrice="1.52" ibCommission="-2" levelOfDetail="EXECUTION" />
<Trade accountId="U1234567" currency="USD" assetCategory="OPT" symbol="AAPL  260116C00250000" tradeID="1005" tradeDate="20251219" buySell="BUY" quantity="1" tradePrice="3.2" ibCommission="-0.65" levelOfDetail="EXECUTION" />
</Trades>
</FlexStatement>
</FlexStatements>
</FlexQueryResponse>
"""

TRADE_CONFIRM_XML = """<FlexQueryResponse queryName="today" type="TCF">
<FlexStatements count="1"><FlexStatement accountId="U1234567">
<TradeConfirms>
<TradeConfirm accountId="U1234567" currency="USD" assetCategory="STK" symbol="AMZN" tradeID="1001" execID="0000e0d5.1" tradeDate="2025-12-24" buySell="BUY" quantity="23" price="231.85" commission="-1" commissionCurrency="USD" levelOfDetail="EXECUTION" />
<TradeConfirm accountId="U1234567" currency="USD" assetCategory="STK" symbol="VOO" tradeID="1010" execID="0000e0d5.9" tradeDate="2025-12-26" buySell="BUY" quantity="2" price="630.00" commission="-1" commissionCurrency="USD" levelOfDetail="EXECUTION" />
</TradeConfirms>
</FlexStatement></FlexStatements>
</FlexQueryResponse>"""

# Same header as the existing CSV export in the repo (no ID columns, includes an FX row).
SIMPLE_CSV = '''"Symbol","Buy/Sell","CurrencyPrimary","Description","TradeDate","Quantity","TradePrice","TradeMoney","IBCommission","IBCommissionCurrency","FifoPnlRealized","MtmPnl","OrderTime"
"AMZN","BUY","USD","AMAZON.COM INC","20251224","23","231.85","5332.55","-1","USD","0","12.19",""
"CI","BUY","USD","THE CIGNA GROUP","20251218","22","271.66","5976.52","-1","USD","0","51.48",""
"USD.AUD","SELL","AUD","USD.AUD","20251218","-3000","1.52","-4560","-2","USD","0","0",""
'''

SECTIONED_CSV = """"BOF","U1234567","trades","1","20251201","20251224"
"BOS","TRNT","Trades"
"HEADER","TRNT","ClientAccountID","AssetClass","Symbol","TradeID","TradeDate","Buy/Sell","Quantity","TradePrice","IBCommission","CurrencyPrimary","LevelOfDetail"
"DATA","TRNT","U1234567","STK","MSFT","2001","20251220","BUY","10","480.5","-1","USD","EXECUTION"
"EOS","TRNT","1"
"EOF","U1234567"
"""

SEND_OK = """<FlexStatementResponse timestamp="21 December, 2025 05:00 AM EST">
<Status>Success</Status><ReferenceCode>REF123</ReferenceCode>
<url>https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</url>
</FlexStatementResponse>"""


def fail(code, msg="x"):
    return (f"<FlexStatementResponse><Status>Fail</Status><ErrorCode>{code}</ErrorCode>"
            f"<ErrorMessage>{msg}</ErrorMessage></FlexStatementResponse>")


class FakeHttp:
    """Scripted responses keyed by endpoint; records every URL called."""

    def __init__(self, script):
        self.script = {k: list(v) for k, v in script.items()}
        self.calls = []

    def __call__(self, url, timeout):
        self.calls.append(url)
        endpoint = urllib.parse.urlparse(url).path.rsplit("/", 1)[-1]
        return self.script[endpoint].pop(0)


def make_client(script, **kw):
    http = FakeHttp(script)
    sleeps = []
    client = FlexClient("TOKEN", http_get=http, sleep=sleeps.append, **kw)
    return client, http, sleeps


# ------------------------------------------------------------------ parsing


def test_activity_xml_maps_executions_only():
    txns = parse_report(ACTIVITY_XML)
    assert [t["ticker"] for t in txns] == ["BRK B", "BHP", "AMZN"]  # sorted by date
    amzn = txns[-1]
    assert amzn == {
        "date": "2025-12-24",
        "ticker": "AMZN",
        "exchange": "US",
        "currency": "USD",
        "side": "BUY",
        "quantity": 23.0,
        "price": 231.85,
        "fees": 1.0,
        "account": "IBKR",
        "source": "ibkr",
        "external_id": "ibkr:1001",
    }


def test_sell_quantity_positive_and_share_class_ticker():
    brk = next(t for t in parse_report(ACTIVITY_XML) if t["ticker"] == "BRK B")
    assert brk["side"] == "SELL" and brk["quantity"] == 5.0
    assert brk["fees"] == pytest.approx(1.02)


def test_asx_trade_currency_exchange_and_taxes_in_fees():
    bhp = next(t for t in parse_report(ACTIVITY_XML) if t["ticker"] == "BHP")
    assert bhp["currency"] == "AUD" and bhp["exchange"] == "ASX"
    assert bhp["fees"] == pytest.approx(6.5)


def test_can_opt_into_other_asset_categories():
    tickers = {t["ticker"] for t in parse_report(ACTIVITY_XML, asset_categories={"STK", "OPT"})}
    assert "AAPL 260116C00250000" in tickers


def test_trade_confirm_xml_uses_alt_field_names():
    txns = parse_report(TRADE_CONFIRM_XML)
    assert [(t["ticker"], t["date"], t["price"], t["fees"]) for t in txns] == [
        ("AMZN", "2025-12-24", 231.85, 1.0),
        ("VOO", "2025-12-26", 630.0, 1.0),
    ]


def test_simple_csv_without_ids_gets_stable_hash_and_skips_fx():
    a = parse_report(SIMPLE_CSV)
    b = parse_report(SIMPLE_CSV)
    assert [t["ticker"] for t in a] == ["CI", "AMZN"]
    assert all(t["external_id"].startswith("ibkr:h:") for t in a)
    assert [t["external_id"] for t in a] == [t["external_id"] for t in b]
    assert a[1]["fees"] == 1.0 and a[1]["currency"] == "USD"


def test_sectioned_csv_with_header_data_markers():
    (t,) = parse_report(SECTIONED_CSV)
    assert (t["ticker"], t["date"], t["quantity"], t["external_id"]) == (
        "MSFT", "2025-12-20", 10.0, "ibkr:2001")


@pytest.mark.parametrize("raw", ["20251224", "2025-12-24", "12/24/2025", "20251224;093512",
                                 "2025-12-24, 09:35:12", "24-Dec-25"])
def test_date_formats(raw):
    assert parse_ib_date(raw) == "2025-12-24"


def test_report_level_error_raises():
    with pytest.raises(FlexError) as e:
        parse_report(fail(1015, "Token is invalid."))
    assert e.value.code == "1015" and not e.value.retryable


# ------------------------------------------------------------------ client


def test_fetch_two_step_with_user_params():
    client, http, _ = make_client({"SendRequest": [SEND_OK], "GetStatement": [ACTIVITY_XML]})
    assert client.fetch("999", from_date="2025-01-01", to_date="20251231") == ACTIVITY_XML
    send = urllib.parse.parse_qs(urllib.parse.urlparse(http.calls[0]).query)
    assert send == {"t": ["TOKEN"], "v": ["3"], "q": ["999"], "fd": ["20250101"], "td": ["20251231"]}
    get = urllib.parse.parse_qs(urllib.parse.urlparse(http.calls[1]).query)
    assert get["q"] == ["REF123"]


def test_get_statement_retries_while_generating():
    client, http, sleeps = make_client(
        {"SendRequest": [SEND_OK], "GetStatement": [fail(1019), fail(1018), ACTIVITY_XML]})
    assert client.fetch("999") == ACTIVITY_XML
    assert len(http.calls) == 4
    assert sleeps[0] == 1.0 and len(sleeps) == 3 and sleeps[2] > sleeps[1]


def test_non_retryable_error_raises_immediately():
    client, http, _ = make_client({"SendRequest": [fail(1012, "Token has expired.")]})
    with pytest.raises(FlexError, match="1012"):
        client.fetch("999")
    assert len(http.calls) == 1


def test_gives_up_after_max_attempts():
    client, http, _ = make_client(
        {"SendRequest": [SEND_OK], "GetStatement": [fail(1019)] * 3}, max_attempts=3)
    with pytest.raises(FlexError) as e:
        client.fetch("999")
    assert e.value.retryable and len(http.calls) == 4


def test_from_and_to_dates_must_pair():
    client, _, _ = make_client({})
    with pytest.raises(ValueError):
        client.send_request("1", from_date="2025-01-01")


# ------------------------------------------------------------------ sync


def test_sync_merges_queries_and_dedupes_against_known():
    client, _, _ = make_client({
        "SendRequest": [SEND_OK, SEND_OK],
        "GetStatement": [ACTIVITY_XML, TRADE_CONFIRM_XML],
    })
    new = sync("TOKEN", ["activity", "today"], known_ids={"ibkr:1002"}, client=client)
    ids = [t["external_id"] for t in new]
    assert ids == ["ibkr:1003", "ibkr:1001", "ibkr:1010"]  # AMZN once, BRK known, sorted by date


# ------------------------------------------------------------------ API route


@pytest.fixture
def api(monkeypatch):
    calls = {}

    def fake_sync(token, query_ids, known_ids=(), **kw):
        calls.update(token=token, query_ids=query_ids, kw=kw)
        if token == "EXPIRED1":
            raise FlexError("1012", "Token has expired.")
        if token == "BUSYBUSY":
            raise FlexError("1019", "Statement generation in progress.")
        return parse_report(ACTIVITY_XML)

    monkeypatch.setattr(ibkr, "sync", fake_sync)
    return TestClient(main.app), calls


def test_route_returns_trade_rows(api):
    client, calls = api
    res = client.post("/api/ibkr/trades", json={"token": "12345678", "query_ids": [" 111 ", "222"]})
    assert res.status_code == 200
    assert [t["external_id"] for t in res.json()["trades"]] == ["ibkr:1002", "ibkr:1003", "ibkr:1001"]
    assert calls == {"token": "12345678", "query_ids": ["111", "222"], "kw": {}}


def test_route_passes_date_range(api):
    client, calls = api
    body = {"token": "12345678", "query_ids": ["111"], "from_date": "2025-01-01", "to_date": "2025-12-31"}
    assert client.post("/api/ibkr/trades", json=body).status_code == 200
    assert {k: str(v) for k, v in calls["kw"].items()} == {"from_date": "2025-01-01", "to_date": "2025-12-31"}


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"token": "12345678", "query_ids": ["abc"]}, 400),
        ({"token": "12345678", "query_ids": []}, 422),
        ({"token": "12 34", "query_ids": ["1"]}, 422),
        ({"token": "12345678", "query_ids": ["1"], "from_date": "2025-01-01"}, 400),
    ],
)
def test_route_validates_input(api, body, status):
    assert api[0].post("/api/ibkr/trades", json=body).status_code == status


def test_route_maps_flex_errors(api):
    client, _ = api
    res = client.post("/api/ibkr/trades", json={"token": "EXPIRED1", "query_ids": ["1"]})
    assert res.status_code == 400
    assert res.json()["detail"] == {"code": "1012", "message": "Token has expired."}
    res = client.post("/api/ibkr/trades", json={"token": "BUSYBUSY", "query_ids": ["1"]})
    assert res.status_code == 503
