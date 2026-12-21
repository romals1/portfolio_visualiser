from backend.yahoo import parse_chart

# 2026-12-17 and 2026-12-18 sessions at 10:00 Sydney (AEDT, UTC+11) start the previous day in UTC.
ASX_DEC17 = 1797462000  # 2026-12-16T23:00:00Z
ASX_DEC18 = 1797548400  # 2026-12-17T23:00:00Z


def chart(meta, timestamps, closes, events=None):
    result = {"meta": meta, "timestamp": timestamps, "indicators": {"quote": [{"close": closes}]}}
    if events:
        result["events"] = events
    return {"chart": {"result": [result], "error": None}}


def test_bar_dates_use_the_exchange_time_zone():
    out = parse_chart(
        chart(
            {"currency": "AUD", "exchangeTimezoneName": "Australia/Sydney"},
            [ASX_DEC17, ASX_DEC18],
            [158.6199951171875, 160.0],
        )
    )
    assert out["bars"] == {"d": ["2026-12-17", "2026-12-18"], "c": [158.62, 160.0]}
    assert out["currency"] == "AUD"
    assert out["timezone"] == "Australia/Sydney"


def test_null_closes_are_skipped_and_repeated_days_keep_the_latest():
    out = parse_chart(
        chart(
            {"currency": "AUD", "exchangeTimezoneName": "Australia/Sydney"},
            [ASX_DEC17, ASX_DEC18, ASX_DEC18 + 3600],
            [None, 159.0, 159.5],
        )
    )
    assert out["bars"] == {"d": ["2026-12-18"], "c": [159.5]}


def test_dividends_and_splits_become_events():
    out = parse_chart(
        chart(
            {"currency": "USD", "exchangeTimezoneName": "America/New_York"},
            [1797604200],  # 2026-12-18 09:30 New York
            [141.22000122070312],
            {
                "dividends": {"1797604200": {"amount": 0.01, "date": 1797604200}},
                "splits": {"1797604200": {"date": 1797604200, "numerator": 10, "denominator": 1}},
            },
        )
    )
    assert out["bars"] == {"d": ["2026-12-18"], "c": [141.22]}
    assert out["events"] == [
        {"date": "2026-12-18", "kind": "div", "value": 0.01},
        {"date": "2026-12-18", "kind": "split", "value": 10.0},
    ]


def test_errors_raise_lookup_error():
    payload = {"chart": {"result": None, "error": {"code": "Not Found", "description": "No data found"}}}
    try:
        parse_chart(payload)
    except LookupError as exc:
        assert "No data found" in str(exc)
    else:
        raise AssertionError("expected LookupError")
