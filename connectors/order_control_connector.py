"""Per-day "skip orders" control shared with trading-bot-algo
(app/integrations/order_control.py there — same S3 layout):

  trading-bot/order-control/<YYYY-MM-DD>/manual.json  — admin toggle (written here)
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


def get_status(date_str=None):
    """{"date", "manual": {...} | None, "auto": {...} | None,
    "skip": bool, "reason": str | None}. Raises on an S3 error."""
    date_str = date_str or today()
    manual = _read("manual", date_str)
    auto = _read("auto", date_str)
    reason = None
    if manual and manual.get("skip"):
        reason = f"Skip-orders toggle is ON (set by {manual.get('by') or 'admin'})"
    elif auto and auto.get("skip"):
        reason = f"1st trade {auto.get('symbol')} already reached 1:{AUTO_SKIP_RR} — 2nd order not needed"
    return {"date": date_str, "manual": manual, "auto": auto, "skip": reason is not None, "reason": reason}


def set_manual(skip, by):
    """Turn today's skip-orders toggle on/off. Returns the new status."""
    date_str = today()
    body = {"skip": bool(skip), "by": by, "at": datetime.datetime.now(IST).strftime("%H:%M:%S")}
    _s3().put_object(Bucket=BUCKET, Key=f"{PREFIX}/{date_str}/manual.json",
                     Body=json.dumps(body).encode(), ContentType="application/json")
    return get_status(date_str)
