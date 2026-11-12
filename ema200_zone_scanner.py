"""EMA 200 zone scanner — mapping.csv stocks with EPS Strength >= 80 and
Price Strength >= 80 whose price is near their 200-day EMA, tagged by
what the EMA itself is doing:

- "EMA200 Up"   — EMA200 rising (slope >= +SLOPE_FLAT_PCT over SLOPE_LOOKBACK
                  sessions): a pullback to a rising 200 EMA.
- "EMA200 Down" — EMA200 falling (slope <= -SLOPE_FLAT_PCT).
- "EMA200 Hold" — EMA200 flat in between: range-bound stock holding
                  around its 200 EMA.

"Near" = today's close within NEAR_PCT of EMA200 (either side).

History comes from Dhan's DAILY candles (~2 years), not S3 eod_data:
eod_data only holds ~200 sessions, too few for a converged EMA200 (with
203 bars the seed bar still carries ~13% weight). Dhan rate-limits that
endpoint (~1.2 calls/s), so ~130 stocks take ~110s — past CloudFront's 60s
limit. The history (up to yesterday) is therefore loaded once a day in the
background (load_history()) and each run only appends today's live quote
(one batched call), which takes seconds.
"""

import datetime
import logging
import threading
from concurrent.futures import ThreadPoolExecutor

import pandas as pd

from connectors import chart_connector, dhan_connector

logger = logging.getLogger(__name__)

IST = chart_connector.IST

MIN_EPS_STRENGTH = 80
MIN_PRICE_STRENGTH = 80
EMA_SPAN = 200
NEAR_PCT = 3.0            # |close - EMA200| / EMA200 <= 3%
SLOPE_LOOKBACK = 20       # sessions over which the EMA200 slope is measured
SLOPE_FLAT_PCT = 1.0      # |slope| below this -> flat / range-bound
HISTORY_DAYS = 730        # calendar days of daily candles (~490 sessions)
FETCH_WORKERS = 5

_history = {"date": None, "bars": {}, "skipped": []}
_history_lock = threading.Lock()


def _universe():
    """mapping.csv rows passing the strength filter."""
    return [
        s for s in chart_connector.get_watchlist_stocks_cached()
        if s["epsStrength"] is not None and s["priceStrength"] is not None
        and s["epsStrength"] >= MIN_EPS_STRENGTH and s["priceStrength"] >= MIN_PRICE_STRENGTH
    ]


def history_ready(today=None):
    today = today or datetime.datetime.now(IST).strftime("%Y-%m-%d")
    return _history["date"] == today


def load_history():
    """Fetch ~2 years of daily candles (ending yesterday, so the range and
    cache key stay fixed all day) for every stock in the universe."""
    with _history_lock:
        today = datetime.datetime.now(IST).date()
        if history_ready(today.isoformat()):
            return
        to_date = (today - datetime.timedelta(days=1)).isoformat()
        from_date = (today - datetime.timedelta(days=HISTORY_DAYS)).isoformat()
        mapping = chart_connector.get_symbol_mapping()
        symbols = [s["symbol"] for s in _universe() if s["symbol"] in mapping]

        def fetch(symbol):
            try:
                df = dhan_connector.get_historical_daily(mapping[symbol], from_date, to_date)
            except Exception as exc:
                logger.warning("EMA200 zone: %s history failed (%s)", symbol, exc)
                return symbol, None
            if df is None or df.empty:
                return symbol, None
            df = df[df["date"] < today.isoformat()].sort_values("date")
            return symbol, [
                {"time": r.date, "open": float(r.open), "high": float(r.high),
                 "low": float(r.low), "close": float(r.close), "volume": float(r.volume)}
                for r in df.itertuples()
            ]

        with ThreadPoolExecutor(FETCH_WORKERS) as pool:
            results = list(pool.map(fetch, symbols))

        _history["bars"] = {sym: bars for sym, bars in results if bars}
        _history["skipped"] = [sym for sym, bars in results if not bars]
        _history["date"] = today.isoformat()
        logger.info("EMA200 zone: history loaded for %s stocks (%s failed)",
                    len(_history["bars"]), len(_history["skipped"]))


def compute_zone(bars):
    """Pure function: daily bars (ascending) -> metrics dict, or None if
    there are fewer than EMA_SPAN + SLOPE_LOOKBACK bars."""
    if len(bars) < EMA_SPAN + SLOPE_LOOKBACK:
        return None
    close = pd.Series([b["close"] for b in bars], dtype=float)
    ema = close.ewm(span=EMA_SPAN, adjust=False).mean()

    last_close, last_ema = float(close.iloc[-1]), float(ema.iloc[-1])
    past_ema = float(ema.iloc[-1 - SLOPE_LOOKBACK])
    dist_pct = (last_close - last_ema) / last_ema * 100
    slope_pct = (last_ema - past_ema) / past_ema * 100

    if slope_pct >= SLOPE_FLAT_PCT:
        zone = "EMA200 Up"
    elif slope_pct <= -SLOPE_FLAT_PCT:
        zone = "EMA200 Down"
    else:
        zone = "EMA200 Hold"

    recent = close.iloc[-SLOPE_LOOKBACK:]
    recent_ema = ema.iloc[-SLOPE_LOOKBACK:]
    last = bars[-1]
    return {
        "near": abs(dist_pct) <= NEAR_PCT,
        "Zone": zone,
        "Position": "Above" if last_close >= last_ema else "Below",
        "Price": round(last_close, 2),
        "EMA200": round(last_ema, 2),
        "Dist %": round(dist_pct, 2),
        "EMA200 Slope %": round(slope_pct, 2),
        "Closes Above": int((recent > recent_ema).sum()),
        "Touched Today": bool(last["low"] <= last_ema <= last["high"]),
        "Bar Date": last["time"],
    }


def get_ema200_zone_matches():
    """Requires load_history() to have run today. Returns (DataFrame of
    near-EMA200 stocks sorted by |Dist %|, summary dict)."""
    if not history_ready():
        raise RuntimeError("EMA200 history not loaded yet")
    mapping = chart_connector.get_symbol_mapping()
    universe = _universe()

    rows, short_history = [], 0
    for stock in universe:
        symbol = stock["symbol"]
        bars = _history["bars"].get(symbol)
        if not bars:
            continue
        try:
            bars = chart_connector._merge_live_bar(list(bars), chart_connector._get_live_bar(mapping[symbol]))
        except Exception:
            pass  # history-only (up to yesterday) is still usable
        z = compute_zone(bars)
        if z is None:
            short_history += 1
            continue
        if not z.pop("near"):
            continue
        rows.append({
            "Stock Name": symbol,
            **z,
            "EPS Strength": stock["epsStrength"],
            "Price Strength": stock["priceStrength"],
            "RS Rating": stock["rsRating"],
            "Market Cap": stock["marketCap"],
            "Setup_Case": stock["setupCase"],
        })

    df = pd.DataFrame(rows)
    if not df.empty:
        df = df.reindex(df["Dist %"].abs().sort_values().index).reset_index(drop=True)
    summary = {
        "universe": len(universe),
        "short_history": short_history,
        "failed": len(_history["skipped"]),
        "zones": df["Zone"].value_counts().to_dict() if not df.empty else {},
    }
    return df, summary


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    load_history()
    df, summary = get_ema200_zone_matches()
    pd.set_option("display.width", 250)
    pd.set_option("display.max_columns", 30)
    print(summary)
    print(df)
