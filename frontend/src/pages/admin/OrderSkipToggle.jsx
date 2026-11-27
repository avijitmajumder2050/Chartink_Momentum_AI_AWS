import { useEffect, useState } from "react";
import { apiFetch } from "../../api/client";

// Today's "skip auto-orders" switches — GET/POST /api/admin/order-control.
// One per order source: the Quantile pick (breakout race / pivot) and
// trading-bot-algo's own Nifty 15-min breakout. Both are off by default
// and reset themselves every morning (stored per date in S3); alerts
// still go out. Also shows the automatic 1:2 rule: once the day's 1st
// trade (either source) touches 2R, the other source's order is skipped.
const REFRESH_MS = 60000;

const ROWS = [
  { source: "quantile", title: "Skip Quantile pick", hint: "Breakout race / pivot auto-order" },
  { source: "nifty", title: "Skip Nifty 15-min breakout", hint: "trading-bot-algo's own breakout order" },
];

const readJson = (res) => res.json().then((d) => (res.ok ? d : Promise.reject(new Error(d.error || res.status))));

function Switch({ on, disabled, onClick, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      style={{
        width: 52, height: 30, borderRadius: 999, border: "none", padding: 3, flexShrink: 0,
        cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.6 : 1,
        background: on ? "#E0473F" : "#C5C9D3", transition: "background 0.15s",
      }}
    >
      <span
        style={{
          display: "block", width: 24, height: 24, borderRadius: "50%", background: "#FFFFFF",
          transform: on ? "translateX(22px)" : "translateX(0)", transition: "transform 0.15s",
        }}
      />
    </button>
  );
}

export default function OrderSkipToggle() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      apiFetch("/api/admin/order-control")
        .then(readJson)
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

  const toggle = (source) => {
    if (!status || saving) return;
    setSaving(source);
    apiFetch("/api/admin/order-control", {
      method: "POST",
      body: JSON.stringify({ source, skip: !status.sources[source].toggle }),
    })
      .then(readJson)
      .then((d) => {
        setStatus(d);
        setError(null);
      })
      .catch((e) => setError(e.message))
      .finally(() => setSaving(null));
  };

  const auto = status?.auto?.skip ? status.auto : null;

  return (
    <div style={{ background: "#FFFFFF", border: "1px solid #E3E6EC", borderRadius: 14, padding: "6px 18px 14px", marginBottom: 18 }}>
      {ROWS.map(({ source, title, hint }, i) => {
        const s = status?.sources?.[source];
        const on = Boolean(s?.toggle);
        return (
          <div
            key={source}
            style={{
              display: "flex", alignItems: "center", justifyContent: "space-between", gap: 14, padding: "10px 0",
              borderTop: i ? "1px solid #F0F1F4" : "none",
            }}
          >
            <div style={{ minWidth: 0, flex: "1 1 240px" }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: "#14171F" }}>{title}</div>
              <div style={{ fontSize: 12.5, color: "#5B6270", marginTop: 3 }}>
                {on ? `ON${s.toggle_at ? ` since ${s.toggle_at}` : ""} — no order today; alerts still go out.` : `${hint} · off by default, resets every morning.`}
              </div>
            </div>
            <Switch on={on} disabled={!status || Boolean(saving)} onClick={() => toggle(source)} label={title} />
          </div>
        );
      })}
      {auto && (
        <div style={{ marginTop: 4, background: "#FBF2E1", color: "#8A6516", borderRadius: 10, padding: "9px 12px", fontSize: 12.5 }}>
          Auto 1:2 rule: {auto.symbol} reached {auto.rr}R at {auto.at} — no 2nd order today from either source.
        </div>
      )}
      {error && (
        <div style={{ marginTop: 4, background: "#FCEBEA", color: "#E0473F", borderRadius: 10, padding: "9px 12px", fontSize: 12.5 }}>
          {error}
        </div>
      )}
    </div>
  );
}
