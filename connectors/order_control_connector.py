"""Per-day "skip orders" control shared with trading-bot-algo
(app/integrations/order_control.py there — same S3 layout):

  trading-bot/order-control/<YYYY-MM-DD>/manual.json  — admin toggles (written here):
                                                         {"skip_quantile", "skip_nifty", "by", "at"}
  trading-bot/order-control/<YYYY-MM-DD>/auto.json    — 1:2 rule (written by trading-bot-algo
                                                         once the day's 1st trade touches 2R)

The date is in the key, so each day starts with no files = orders ON —
the toggle resets itself every morning. new-dhan-trading-data is set
explicitly (not chart_connector's bucket probe, which prefers
dhan-trading-data) because it's the bucket both apps' roles can write.
"""

import datetime
import json

import boto3
import pytz
from botocore.exceptions import ClientError

AWS_REGION = "ap-south-1"
BUCKET = "new-dhan-trading-data"
PREFIX = "trading-bot/order-control"
AUTO_SKIP_RR = 2
# "quantile" = the Quantile pick (breakout race / pivot) auto-order,
# "nifty" = trading-bot-algo's own Nifty 15-min breakout.
SOURCES = {"quantile": "Quantile pick", "nifty": "Nifty 15-min breakout"}

IST = pytz.timezone("Asia/Kolkata")

_client = None


def _s3():
    global _client
    if _client is None:
        _client = boto3.client("s3", region_name=AWS_REGION)
    return _client


def today():
    return datetime.datetime.now(IST).strftime("%Y-%m-%d")


def _read(name, date_str):
    try:
        obj = _s3().get_object(Bucket=BUCKET, Key=f"{PREFIX}/{date_str}/{name}.json")
        return json.loads(obj["Body"].read())
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
            return None
        raise


def _manual_skip(manual, source):
    if not manual:
        return False
    if f"skip_{source}" in manual:
        return bool(manual[f"skip_{source}"])
    return bool(manual.get("skip"))  # single-toggle files from before the split


def get_status(date_str=None):
    """{"date", "manual", "auto", "sources": {source: {"label", "toggle",
    "skip", "reason"}}}. Raises on an S3 error."""
    date_str = date_str or today()
    manual = _read("manual", date_str)
    auto = auto_raw = _read("auto", date_str)
    auto = auto if auto and auto.get("skip") else None
    sources = {}
    for source, label in SOURCES.items():
        toggle = _manual_skip(manual, source)
        reason = None
        if toggle:
            reason = f"{label} skip toggle is ON (set by {manual.get('by') or 'admin'})"
        elif auto:
            reason = f"1st trade {auto.get('symbol')} already reached 1:{AUTO_SKIP_RR} — 2nd order not needed"
        sources[source] = {"label": label, "toggle": toggle, "toggle_at": (manual or {}).get(f"at_{source}") if toggle else None,
                           "skip": reason is not None, "reason": reason}
    return {"date": date_str, "manual": manual, "auto": auto_raw, "sources": sources}


def skip_reason(source):
    return get_status()["sources"][source]["reason"]


def set_manual(source, skip, by):
    """Turn today's skip toggle for one source on/off. Returns the new status."""
    if source not in SOURCES:
        raise ValueError(f"unknown source {source!r}")
    date_str = today()
    now = datetime.datetime.now(IST).strftime("%H:%M:%S")
    current = _read("manual", date_str) or {}
    body = {f"skip_{s}": _manual_skip(current, s) for s in SOURCES}
    body.update({f"at_{s}": current.get(f"at_{s}") for s in SOURCES})
    body.update({f"skip_{source}": bool(skip), f"at_{source}": now, "by": by, "at": now})
    _s3().put_object(Bucket=BUCKET, Key=f"{PREFIX}/{date_str}/manual.json",
                     Body=json.dumps(body).encode(), ContentType="application/json")
    return get_status(date_str)
