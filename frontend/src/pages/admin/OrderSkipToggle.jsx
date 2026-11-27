import { useEffect, useState } from "react";
import { apiFetch } from "../../api/client";

// Today's "skip auto-orders" switch — GET/POST /api/admin/order-control.
// Off by default and resets itself every morning (the flag is stored per
// date in S3). trading-bot-algo checks it before every order, from both
// the Quantile breakout/pivot intents and its own Nifty breakout; alerts
// still go out. It also shows the automatic 1:2 rule: once the day's 1st
// trade touches 2R, no 2nd order is placed.
const REFRESH_MS = 60000;

export default function OrderSkipToggle() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      apiFetch("/api/admin/order-control")
        .then((res) => res.json().then((d) => (res.ok ? d : Promise.reject(new Error(d.error || res.status)))))
        .then((d) => {
          if (cancelled) return;
          setStatus(d);
          setError(null);
        })
        .catch((e) => !cancelled && setError(e.message));
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const manualOn = Boolean(status?.manual?.skip);
  const auto = status?.auto?.skip ? status.auto : null;

  const toggle = () => {
    if (!status || saving) return;
    setSaving(true);
    apiFetch("/api/admin/order-control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ skip: !manualOn }),
    })
      .then((res) => res.json().then((d) => (res.ok ? d : Promise.reject(new Error(d.error || res.status)))))
      .then((d) => {
        setStatus(d);
        setError(null);
      })
      .catch((e) => setError(e.message))
      .finally(() => setSaving(false));
  };

  return (
    <div style={{ background: "#FFFFFF", border: "1px solid #E3E6EC", borderRadius: 14, padding: "14px 18px", marginBottom: 18 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 260px" }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: "#14171F" }}>Skip auto-orders today</div>
          <div style={{ fontSize: 12.5, color: "#5B6270", marginTop: 3 }}>
            {manualOn
              ? `ON since ${status.manual.at} — no Dhan order from either bot today; alerts still go out.`
              : "Off by default · resets every morning. Turn on to skip all auto-orders for the rest of today."}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={manualOn}
          aria-label="Skip auto-orders today"
          disabled={!status || saving}
          onClick={toggle}
          style={{
            width: 52, height: 30, borderRadius: 999, border: "none", padding: 3, flexShrink: 0,
            cursor: !status || saving ? "default" : "pointer", opacity: !status || saving ? 0.6 : 1,
            background: manualOn ? "#E0473F" : "#C5C9D3", transition: "background 0.15s",
          }}
        >
          <span
            style={{
              display: "block", width: 24, height: 24, borderRadius: "50%", background: "#FFFFFF",
              transform: manualOn ? "translateX(22px)" : "translateX(0)", transition: "transform 0.15s",
            }}
          />
        </button>
      </div>
      {auto && (
        <div style={{ marginTop: 12, background: "#FBF2E1", color: "#8A6516", borderRadius: 10, padding: "9px 12px", fontSize: 12.5 }}>
          Auto 1:2 rule: {auto.symbol} reached {auto.rr}R at {auto.at} — no 2nd order today.
        </div>
      )}
      {error && (
        <div style={{ marginTop: 12, background: "#FCEBEA", color: "#E0473F", borderRadius: 10, padding: "9px 12px", fontSize: 12.5 }}>
          {error}
        </div>
      )}
    </div>
  );
}
