import ema200_zone_scanner as z


def _bars(closes):
    return [{"time": f"d{i}", "open": c, "high": c * 1.01, "low": c * 0.99, "close": c, "volume": 1e5}
            for i, c in enumerate(closes)]


def test_short_history_returns_none():
    assert z.compute_zone(_bars([100.0] * 219)) is None


def test_flat_range_is_hold_and_near():
    r = z.compute_zone(_bars([100.0 + (i % 6 - 3) for i in range(400)]))
    assert r["Zone"] == "EMA200 Hold" and r["near"]


def test_rising_trend_pullback_is_up():
    closes = [50 + i * 0.25 for i in range(400)]
    closes[-1] = closes[-1] * 0.82  # sharp pullback towards the rising EMA
    r = z.compute_zone(_bars(closes))
    assert r["Zone"] == "EMA200 Up" and r["EMA200 Slope %"] > 1


def test_falling_trend_is_down():
    r = z.compute_zone(_bars([200 - i * 0.25 for i in range(400)]))
    assert r["Zone"] == "EMA200 Down" and r["Position"] == "Below"
