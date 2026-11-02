import { useCallback, useEffect, useRef, useState } from "react";
import { momentumFetch, ec2Call } from "../../api/momentumClient";

// Ported from the standalone Momentum Terminal (S3 index_merge.html) —
// watchlist, active trades, auto-buy and the EC2 start/terminate toggle,
// against the unchanged momentum-final Flask API. The old page polled
// trades from three overlapping timers; here each feed has one timer and
// polling pauses while the tab is hidden.
const TRADES_MS = 10000;
const SLOW_MS = 30000; // watchlist, P&L, EC2 status
const EC2_POLL_MS = 5000;
const EC2_POLL_MAX = 40;

const C = { text: "#14171F", muted: "#8A90A0", sub: "#5B6270", border: "#E3E6EC", accent: "#4640DE", green: "#17A673", red: "#E0473F", amber: "#B98A2E" };

const num = (v) => {
  const n = parseFloat(v);
  return Number.isNaN(n) ? null : n;
};
const fmt = (v, d = 2) => {
  const n = num(v);
  return n === null ? "—" : n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
};
const signed = (v) => (v > 0 ? `+₹${fmt(v)}` : v < 0 ? `−₹${fmt(Math.abs(v))}` : "₹0.00");
const pnlColor = (v) => (v > 0 ? C.green : v < 0 ? C.red : C.sub);

function todayIST() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

const cell = { padding: "11px 12px", fontSize: 13, whiteSpace: "nowrap" };
const mono = { ...cell, fontFamily: "'IBM Plex Mono', monospace" };
const input = { fontFamily: "inherit", fontSize: 13, padding: "9px 11px", borderRadius: 9, border: `1px solid ${C.border}`, background: "#FFFFFF", color: C.text, width: "100%", boxSizing: "border-box" };

function btn(kind = "plain", small = false) {
  const colors = {
    plain: { background: "#FFFFFF", color: C.text, border: `1px solid ${C.border}` },
    dark: { background: C.text, color: "#FFFFFF", border: "none" },
    primary: { background: C.accent, color: "#FFFFFF", border: "none" },
    green: { background: C.green, color: "#FFFFFF", border: "none" },
    red: { background: C.red, color: "#FFFFFF", border: "none" },
  }[kind];
  return { ...colors, cursor: "pointer", fontFamily: "inherit", fontSize: small ? 12 : 13, fontWeight: 700, padding: small ? "5px 10px" : "9px 16px", borderRadius: small ? 7 : 9, whiteSpace: "nowrap" };
}

function Badge({ children, color, background }) {
  return <span style={{ fontSize: 11, fontWeight: 700, padding: "3px 8px", borderRadius: 100, color, background }}>{children}</span>;
}

function Stat({ label, value, color, hint }) {
  return (
    <div style={{ background: "#FFFFFF", border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 18px", minWidth: 130, flex: "1 1 130px" }}>
      <span style={{ fontSize: 11, color: C.muted, textTransform: "uppercase" }}>{label}</span>
      <div style={{ fontSize: 20, fontWeight: 800, marginTop: 4, color: color || C.text }}>{value}</div>
      {hint && <span style={{ fontSize: 11, color: C.muted }}>{hint}</span>}
    </div>
  );
}

function Switch({ checked, disabled, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      style={{ width: 40, height: 22, borderRadius: 100, border: "none", padding: 2, cursor: disabled ? "default" : "pointer", background: checked ? C.green : "#C5C9D3", opacity: disabled ? 0.6 : 1, flexShrink: 0 }}
    >
      <span style={{ display: "block", width: 18, height: 18, borderRadius: "50%", background: "#FFFFFF", transform: checked ? "translateX(18px)" : "none", transition: "transform .15s" }} />
    </button>
  );
}

function Card({ title, badge, children, right }) {
  return (
    <div style={{ background: "#FFFFFF", border: `1px solid ${C.border}`, borderRadius: 16, overflow: "hidden", marginBottom: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, padding: "14px 16px", borderBottom: `1px solid ${C.border}` }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <h2 style={{ fontSize: 15, fontWeight: 800, margin: 0 }}>{title}</h2>
          {badge && <span style={{ fontSize: 12, color: C.muted }}>{badge}</span>}
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

function Modal({ title, onClose, children, footer }) {
  return (
    <div onClick={(e) => e.target === e.currentTarget && onClose()} style={{ position: "fixed", inset: 0, background: "rgba(20,23,31,.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
      <div role="dialog" aria-label={title} style={{ background: "#FFFFFF", borderRadius: 16, width: "100%", maxWidth: 420, padding: "22px 22px 18px", maxHeight: "90vh", overflowY: "auto" }}>
        <h3 style={{ fontSize: 17, fontWeight: 800, margin: "0 0 14px" }}>{title}</h3>
        {children}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
          <button type="button" onClick={onClose} style={btn()}>Cancel</button>
          {footer}
        </div>
      </div>
    </div>
  );
}

function Row({ k, v, color }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: "1px solid #F0F1F4", fontSize: 13 }}>
      <span style={{ color: C.sub }}>{k}</span>
      <span style={{ fontWeight: 700, color: color || C.text, fontFamily: "'IBM Plex Mono', monospace" }}>{v}</span>
    </div>
  );
}

function rr(entry, sl, tgt) {
  const gap = entry - sl;
  return gap > 0 && tgt > entry ? (tgt - entry) / gap : null;
}

const EC2_LABEL = {
  running: { text: "Online", dot: C.green },
  pending: { text: "Starting…", dot: C.amber },
  stopping: { text: "Stopping…", dot: C.amber },
  stopped: { text: "Offline", dot: "#C5C9D3" },
};

export default function AdminMomentum() {
  const [wlRows, setWlRows] = useState([]);
  const [atRows, setAtRows] = useState([]);
  const [pnl, setPnl] = useState(null);
  const [autoBuy, setAutoBuy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [offline, setOffline] = useState(false);
  const [lastUpdate, setLastUpdate] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [cleanupDismissed, setCleanupDismissed] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [ec2State, setEc2State] = useState("unknown");
  const [ec2Busy, setEc2Busy] = useState(false);

  const toast = useCallback((title, msg, type = "i") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, title, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  // ── Data feeds ──────────────────────────────────────────────
  const loadWatchlist = useCallback(async () => {
    const d = await momentumFetch("GET", "/api/watchlist");
    if (d.success) setWlRows(d.data);
  }, []);
  const loadTrades = useCallback(async () => {
    const d = await momentumFetch("GET", "/api/trades/active");
    if (d.success) setAtRows(d.data);
  }, []);
  const loadPnl = useCallback(async () => {
    const d = await momentumFetch("GET", "/api/pnl");
    if (d.success) setPnl(d);
  }, []);

  // Background polls never toast — a stopped server would otherwise
  // raise an error every 10s; the offline banner covers it instead.
  const quiet = useCallback(
    (fn) => () =>
      fn()
        .then(() => {
          setOffline(false);
          setLastUpdate(new Date());
        })
        .catch(() => setOffline(true)),
    []
  );

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    await Promise.allSettled([quiet(loadWatchlist)(), quiet(loadTrades)(), quiet(loadPnl)()]);
    setRefreshing(false);
  }, [quiet, loadWatchlist, loadTrades, loadPnl]);

  const fetchEc2Status = useCallback(async () => {
    const d = await ec2Call("status");
    const s = d && d.success !== false ? d.state || "unknown" : "stopped";
    if (s === "pending" || s === "stopping") return;
    setEc2State(s === "terminated" || s === "not_found" ? "stopped" : s);
  }, []);

  // The poll timers live for the page's lifetime; refs let them read
  // the current toggles without tearing down and restarting.
  const ec2BusyRef = useRef(false);
  const autoRefreshRef = useRef(autoRefresh);
  useEffect(() => {
    ec2BusyRef.current = ec2Busy;
    autoRefreshRef.current = autoRefresh;
  }, [ec2Busy, autoRefresh]);

  useEffect(() => {
    refreshAll();
    fetchEc2Status();
    momentumFetch("GET", "/api/auto_buy_status")
      .then((d) => d.success && setAutoBuy(!!d.auto_buy_enabled))
      .catch(() => {});

    const visible = () => !document.hidden;
    const timers = [
      setInterval(() => visible() && quiet(loadTrades)(), TRADES_MS),
      setInterval(() => {
        if (!visible()) return;
        quiet(loadPnl)();
        if (autoRefreshRef.current) quiet(loadWatchlist)();
        if (!ec2BusyRef.current) fetchEc2Status();
      }, SLOW_MS),
    ];
    const onVisible = () => visible() && refreshAll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      timers.forEach(clearInterval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshAll, fetchEc2Status, quiet, loadTrades, loadPnl, loadWatchlist]);

  // ── EC2 toggle ──────────────────────────────────────────────
  const pollEc2UntilStable = async () => {
    for (let i = 0; i < EC2_POLL_MAX; i++) {
      const d = await ec2Call("status");
      const s = d.state || "unknown";
      if (s !== "pending" && s !== "stopping") return s === "terminated" || s === "not_found" ? "stopped" : s;
      setEc2State(s);
      await new Promise((r) => setTimeout(r, EC2_POLL_MS));
    }
    return "unknown";
  };

  const toggleEc2 = async (on) => {
    if (ec2Busy) return;
    // The 09:10 IST schedule (trading-app-mtf_mstock_EC2_launch) launches
    // the server without saving its id where this Lambda looks, so the
    // Lambda reports "stopped" while it runs — and a start then would
    // launch a second instance and move the Elastic IP onto it.
    if (on) {
      try {
        await momentumFetch("GET", "/health");
        toast("Server", "Already running (started by the schedule) — not launching a second instance", "i");
        return;
      } catch {
        // not answering — genuinely offline, go ahead and start
      }
    }
    if (!on && !window.confirm("Are you sure you want to completely TERMINATE the momentum EC2 instance?")) return;
    setEc2Busy(true);
    setEc2State(on ? "pending" : "stopping");
    toast("Server", on ? "Issuing EC2 start command…" : "Terminating EC2…");
    const d = await ec2Call(on ? "start" : "terminate");
    if (d && d.success) {
      const s = await pollEc2UntilStable();
      setEc2State(s);
      if (on && s === "running") {
        toast("Server", "EC2 online ✓", "s");
        refreshAll();
      } else if (!on) toast("Server", "EC2 terminated", "i");
    } else {
      toast("Server", `${on ? "Start" : "Terminate"} failed: ${d?.error || "unknown error"}`, "e");
      await fetchEc2Status();
    }
    setEc2Busy(false);
  };

  // ── Actions (user-initiated: errors toast) ──────────────────
  const act = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      toast("API error", e.message, "e");
      return null;
    }
  };

  const toggleAutoBuy = async (on) => {
    setAutoBuy(on);
    const d = await act(() => momentumFetch("POST", "/api/auto_buy_toggle", { enabled: on }));
    if (d?.success) toast("Auto-buy", on ? "ENABLED" : "DISABLED", on ? "s" : "i");
    else setAutoBuy(!on);
  };

  const scan = async () => {
    setScanning(true);
    const d = await act(() => momentumFetch("POST", "/api/watchlist/scan"));
    if (d?.success) {
      setWlRows(d.data);
      toast("Scan", `${d.data.filter((r) => r.Breakout === "YES").length} breakout(s)`);
    }
    setScanning(false);
  };

  // Add symbol + search
  const [form, setForm] = useState({ symbol: "", entry: "", sl: "", tgt: "" });
  const [adding, setAdding] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const searchTimer = useRef(null);
  const onSymbolInput = (value) => {
    setForm((f) => ({ ...f, symbol: value }));
    clearTimeout(searchTimer.current);
    const q = value.trim();
    if (q.length < 2) return setSuggestions([]);
    searchTimer.current = setTimeout(() => {
      momentumFetch("GET", `/api/search_symbol?q=${encodeURIComponent(q)}`)
        .then((d) => setSuggestions(d.success ? d.data || [] : []))
        .catch(() => setSuggestions([]));
    }, 320);
  };

  const validate = (entry, sl, tgt) => {
    if (!entry || !sl || !tgt) return "All price fields required";
    if (sl >= entry) return "SL must be below Entry";
    if (tgt <= entry) return "Target must be above Entry";
    return null;
  };

  const addSymbol = async (e) => {
    e.preventDefault();
    const symbol = form.symbol.trim().toUpperCase();
    const entry = num(form.entry) || 0, sl = num(form.sl) || 0, tgt = num(form.tgt) || 0;
    if (!symbol) return toast("Missing", "Symbol required", "e");
    const err = validate(entry, sl, tgt);
    if (err) return toast("Invalid", err, "e");
    setAdding(true);
    const d = await act(() => momentumFetch("POST", "/api/watchlist", { symbol, entry_price: entry, sl_price: sl, target_price: tgt }));
    if (d?.success) {
      toast("Added", `${symbol} added`, "s");
      setForm({ symbol: "", entry: "", sl: "", tgt: "" });
      await act(loadWatchlist);
    }
    setAdding(false);
  };

  const deleteSymbol = async (sym) => {
    if (!window.confirm(`Remove ${sym}?`)) return;
    const d = await act(() => momentumFetch("DELETE", `/api/watchlist/${encodeURIComponent(sym)}`));
    if (d) toast("Removed", sym);
    await act(loadWatchlist);
  };

  // Buy modal
  const [buy, setBuy] = useState(null); // { row, mode, qty }
  const execBuy = async () => {
    const { row: r, mode, qty } = buy;
    const body = { symbol: r.Symbol, entry_price: num(r.Entry_Price), sl_price: num(r.SL_Price), target_price: num(r.Target_Price) };
    if (mode === "manual") {
      const q = parseInt(qty, 10) || 0;
      if (q < 1) return toast("Invalid", "Enter a valid quantity", "e");
      body.qty = q;
    }
    setBuy(null);
    toast("Placing", mode === "manual" ? `${r.Symbol} × ${body.qty}` : `${r.Symbol} (auto-sizing)`);
    const d = await act(() => momentumFetch("POST", "/api/trade/buy", body));
    if (d?.success) toast("Order placed", `${r.Symbol} ✓`, "s");
    refreshAll();
  };

  // Edit modal
  const [edit, setEdit] = useState(null); // { row, entry, sl, tgt }
  const execEdit = async () => {
    const entry = num(edit.entry) || 0, sl = num(edit.sl) || 0, tgt = num(edit.tgt) || 0;
    const err = validate(entry, sl, tgt);
    if (err) return toast("Invalid", err, "e");
    const sym = edit.row.Symbol;
    setEdit(null);
    const d = await act(() => momentumFetch("PUT", `/api/watchlist/${encodeURIComponent(sym)}`, { entry_price: entry, sl_price: sl, target_price: tgt }));
    if (d?.success) toast("Saved", `${sym} ✓`, "s");
    await act(loadWatchlist);
  };

  // Exit modal
  const [exit, setExit] = useState(null); // { row, mode, qty }
  const execExit = async () => {
    const { row: r, mode, qty } = exit;
    const total = parseInt(r.Qty, 10) || 0;
    let body = {};
    if (mode === "partial") {
      const sell = parseInt(qty, 10) || 0;
      if (sell < 1 || sell >= total) return toast("Invalid", `Qty must be 1–${total - 1}`, "e");
      body = { qty: sell };
    }
    setExit(null);
    toast(mode === "full" ? "Exiting" : "Partial exit", mode === "full" ? `${r.Symbol} — full ${total}` : `${r.Symbol} — selling ${body.qty}`);
    const d = await act(() => momentumFetch("POST", `/api/trade/exit/${encodeURIComponent(r.Order_ID)}`, body));
    if (d?.success) toast(mode === "full" ? "Exited" : "Partial done", mode === "full" ? `${r.Symbol} ✓` : `sold ${body.qty} ✓`, "s");
    await act(loadTrades);
  };

  // Stale breakouts from a previous day (old page's cleanup banner)
  const today = todayIST();
  const stale = wlRows.filter((r) => r.Breakout === "YES" && r.Breakout_Date && r.Breakout_Date < today).map((r) => r.Symbol);
  const runCleanup = async () => {
    setCleaning(true);
    const d = await act(() => momentumFetch("POST", "/api/watchlist/cleanup"));
    if (d) toast("Cleanup", d.success && d.count > 0 ? `${d.count} removed` : "Nothing to remove", d.count > 0 ? "s" : "i");
    await act(loadWatchlist);
    setCleaning(false);
  };

  const p = pnl?.pnl || {};
  const realised = p.realized_pnl || 0, unrealised = p.unrealized_pnl || 0, total = p.total_pnl || 0;
  const breakouts = wlRows.filter((r) => r.Breakout === "YES").length;
  // Lambda says stopped but the API answers: running outside the toggle.
  const scheduledRun = ec2State === "stopped" && !offline && lastUpdate !== null;
  const ec2 = scheduledRun ? { text: "Online (scheduled)", dot: C.green } : EC2_LABEL[ec2State] || { text: "Unknown", dot: "#C5C9D3" };
  const ec2On = ec2State === "running" || ec2State === "pending" || scheduledRun;

  const editRR = edit ? rr(num(edit.entry) || 0, num(edit.sl) || 0, num(edit.tgt) || 0) : null;
  const exitTotal = exit ? parseInt(exit.row.Qty, 10) || 0 : 0;
  const exitSell = exit ? parseInt(exit.qty, 10) || 0 : 0;

  return (
    <div style={{ padding: "30px clamp(16px, 4vw, 36px) 60px" }}>
      {/* Header + controls */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 14, marginBottom: 20 }}>
        <div>
          <span style={{ fontSize: 12, color: C.muted }}>Momentum Terminal · Angel One</span>
          <h1 style={{ fontSize: 24, fontWeight: 800, marginTop: 2 }}>Momentum Trading</h1>
          <p style={{ fontSize: 13, color: C.sub, marginTop: 6 }}>
            Breakout watchlist and live trades. {lastUpdate ? `Updated ${lastUpdate.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST.` : ""}
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div title={scheduledRun ? "Started by the 09:10 IST schedule — this toggle can't terminate it" : ec2On ? "Click to terminate" : "Click to start"} style={{ display: "flex", alignItems: "center", gap: 9, background: "#FFFFFF", border: `1px solid ${C.border}`, borderRadius: 10, padding: "7px 12px" }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: ec2.dot }} />
            <span style={{ fontSize: 12.5, fontWeight: 700, minWidth: 64 }}>Server {ec2Busy && ec2State !== "pending" && ec2State !== "stopping" ? "…" : ec2.text}</span>
            <Switch label="Momentum server" checked={ec2On} disabled={ec2Busy || scheduledRun || ec2State === "pending" || ec2State === "stopping"} onChange={toggleEc2} />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 9, background: "#FFFFFF", border: `1px solid ${C.border}`, borderRadius: 10, padding: "7px 12px" }}>
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>Auto-buy</span>
            <Switch label="Auto-buy" checked={autoBuy} disabled={offline} onChange={toggleAutoBuy} />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 9, background: "#FFFFFF", border: `1px solid ${C.border}`, borderRadius: 10, padding: "7px 12px" }}>
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>Auto-refresh</span>
            <Switch label="Auto-refresh watchlist" checked={autoRefresh} onChange={setAutoRefresh} />
          </div>
          <button type="button" onClick={refreshAll} disabled={refreshing} style={btn("dark")}>{refreshing ? "Refreshing…" : "↻ Refresh"}</button>
        </div>
      </div>

      {offline && (
        <div style={{ background: "#FCEBEA", color: C.red, borderRadius: 10, padding: "10px 14px", fontSize: 13, marginBottom: 16 }}>
          Can't reach the momentum server{ec2State === "stopped" ? " — it's offline. Use the Server toggle to start it." : ec2State === "pending" ? " — it's starting up." : "."} Showing the last loaded data.
        </div>
      )}

      {/* Stats */}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 18 }}>
        <Stat label="Watchlist" value={wlRows.length} />
        <Stat label="Breakouts" value={breakouts} color={breakouts ? C.green : undefined} />
        <Stat label="Open trades" value={atRows.length} />
        <Stat label="Balance" value={pnl?.available_balance !== undefined ? `₹${Math.round(pnl.available_balance).toLocaleString("en-IN")}` : "—"} color={C.accent} />
        <Stat label="Realised" value={pnl ? signed(realised) : "—"} color={pnlColor(realised)} />
        <Stat label="Unrealised" value={pnl ? signed(unrealised) : "—"} color={pnlColor(unrealised)} />
        <Stat label="Total P&L" value={pnl ? signed(total) : "—"} color={pnlColor(total)} hint={total > 0 ? "▲ gaining" : total < 0 ? "▼ losing" : ""} />
      </div>

      {stale.length > 0 && !cleanupDismissed && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, background: "#FBF2E1", color: C.amber, borderRadius: 10, padding: "10px 14px", fontSize: 13, marginBottom: 16 }}>
          <span>Breakouts from a previous day still in the watchlist: <b>{stale.join(", ")}</b></span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" onClick={runCleanup} disabled={cleaning} style={btn("red", true)}>{cleaning ? "Deleting…" : "Delete all"}</button>
            <button type="button" onClick={() => setCleanupDismissed(true)} style={btn("plain", true)}>Dismiss</button>
          </div>
        </div>
      )}

      {/* Add symbol */}
      <Card title="Add to watchlist">
        <form onSubmit={addSymbol} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10, padding: 16, alignItems: "end" }}>
          <label style={{ fontSize: 11.5, color: C.muted, position: "relative" }}>
            Symbol
            <input value={form.symbol} onChange={(e) => onSymbolInput(e.target.value)} onBlur={() => setTimeout(() => setSuggestions([]), 150)} placeholder="e.g. RELIANCE" autoComplete="off" style={{ ...input, marginTop: 4 }} />
            {suggestions.length > 0 && (
              <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#FFFFFF", border: `1px solid ${C.border}`, borderRadius: 9, marginTop: 4, zIndex: 20, maxHeight: 240, overflowY: "auto", boxShadow: "0 8px 24px rgba(20,23,31,.12)" }}>
                {suggestions.map((s) => (
                  <button
                    key={s.symbol}
                    type="button"
                    onMouseDown={() => {
                      setForm((f) => ({ ...f, symbol: s.symbol }));
                      setSuggestions([]);
                    }}
                    style={{ display: "flex", justifyContent: "space-between", width: "100%", padding: "8px 11px", border: "none", background: "transparent", cursor: "pointer", fontFamily: "inherit", fontSize: 13, color: C.text }}
                  >
                    <b>{s.symbol}</b>
                    <span style={{ color: C.muted, fontSize: 11.5 }}>{s.token} · {s.margin}×</span>
                  </button>
                ))}
              </div>
            )}
          </label>
          {[["entry", "Entry"], ["sl", "Stop loss"], ["tgt", "Target"]].map(([key, label]) => (
            <label key={key} style={{ fontSize: 11.5, color: C.muted }}>
              {label}
              <input type="number" step="0.05" min="0" value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} style={{ ...input, marginTop: 4 }} />
            </label>
          ))}
          <button type="submit" disabled={adding} style={btn("primary")}>{adding ? "Adding…" : "+ Add"}</button>
        </form>
      </Card>

      {/* Watchlist */}
      <Card
        title="Watchlist"
        badge={`${wlRows.length} symbols`}
        right={<button type="button" onClick={scan} disabled={scanning} style={btn("plain", true)}>{scanning ? "Scanning…" : "⚡ Scan breakouts"}</button>}
      >
        <div className="table-wrap">
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                {["#", "Symbol", "Token", "Entry", "SL", "Target", "LTP", "Risk", "R:R", "Rank", "Breakout", ""].map((h) => (
                  <th key={h} style={{ padding: "11px 12px", fontSize: 11, color: C.muted, textTransform: "uppercase", textAlign: "left", whiteSpace: "nowrap" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!wlRows.length ? (
                <tr><td colSpan={12} style={{ padding: "30px 16px", textAlign: "center", fontSize: 13, color: C.muted }}>No symbols — add one above.</td></tr>
              ) : (
                wlRows.map((r, i) => {
                  const brk = r.Breakout === "YES", bought = r.Action === "AUTO_BUYED";
                  const ltp = num(r.ltp) || 0, entry = num(r.Entry_Price) || 0, sl = num(r.SL_Price) || 0, tgt = num(r.Target_Price) || 0;
                  const pct = entry && ltp ? ((ltp - entry) / entry) * 100 : 0;
                  const ratio = rr(entry, sl, tgt);
                  return (
                    <tr key={r.Symbol} style={{ borderBottom: "1px solid #F0F1F4", background: bought ? "#F3F2FD" : brk ? "#EEF9F4" : undefined }}>
                      <td style={{ ...cell, color: C.muted, fontSize: 11 }}>{i + 1}</td>
                      <td style={cell}>
                        <span style={{ fontWeight: 700 }}>{r.Symbol}</span>
                        {(bought || brk) && <span style={{ display: "block", marginTop: 3 }}>{bought ? <Badge color={C.accent} background="#ECEBFC">Bought</Badge> : <Badge color={C.green} background="#E6F7F1">Breakout</Badge>}</span>}
                      </td>
                      <td style={{ ...mono, color: C.muted, fontSize: 11.5 }}>{r.Angel_Token || "—"}</td>
                      <td style={mono}>{fmt(r.Entry_Price)}</td>
                      <td style={{ ...mono, color: C.red }}>{fmt(r.SL_Price)}</td>
                      <td style={{ ...mono, color: C.green }}>{fmt(r.Target_Price)}</td>
                      <td style={mono}>
                        <span style={{ fontWeight: brk ? 700 : 400 }}>{ltp ? fmt(ltp) : "—"}</span>{" "}
                        {pct !== 0 && <span style={{ fontSize: 11.5, color: pnlColor(pct) }}>{pct > 0 ? "+" : ""}{pct.toFixed(2)}%</span>}
                      </td>
                      <td style={{ ...mono, color: C.amber }}>{entry && sl ? `${((Math.abs(entry - sl) / entry) * 100).toFixed(2)}%` : "—"}</td>
                      <td style={{ ...mono, color: C.green }}>{ratio ? `1:${ratio.toFixed(1)}` : "—"}</td>
                      <td style={cell}>{r.Rank && r.Rank !== "0" ? <Badge color={C.accent} background="#ECEBFC">#{r.Rank}</Badge> : "—"}</td>
                      <td style={cell}>{brk ? <Badge color={C.green} background="#E6F7F1">YES</Badge> : <Badge color={C.sub} background="#F0F1F4">NO</Badge>}</td>
                      <td style={cell}>
                        <div style={{ display: "flex", gap: 6 }}>
                          {!bought && <button type="button" onClick={() => setBuy({ row: r, mode: "auto", qty: "" })} style={btn("green", true)}>▶ Buy</button>}
                          <button type="button" onClick={() => setEdit({ row: r, entry: fmt(r.Entry_Price).replace(/,/g, ""), sl: fmt(r.SL_Price).replace(/,/g, ""), tgt: fmt(r.Target_Price).replace(/,/g, "") })} style={btn("plain", true)}>✎ Edit</button>
                          <button type="button" onClick={() => deleteSymbol(r.Symbol)} aria-label={`Remove ${r.Symbol}`} style={{ ...btn("plain", true), color: C.red }}>✕</button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Active trades */}
      <Card title="Active trades" badge={`${atRows.length} open · refreshing every ${TRADES_MS / 1000}s`}>
        <div className="table-wrap">
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                {["#", "Symbol", "Entry", "SL", "Target", "Qty", "LTP", "Last SL", "Trail", "Entry time", "P&L", "Phase", ""].map((h) => (
                  <th key={h} style={{ padding: "11px 12px", fontSize: 11, color: C.muted, textTransform: "uppercase", textAlign: "left", whiteSpace: "nowrap" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!atRows.length ? (
                <tr><td colSpan={13} style={{ padding: "30px 16px", textAlign: "center", fontSize: 13, color: C.muted }}>No active trades</td></tr>
              ) : (
                atRows.map((r, i) => {
                  const ltp = num(r.ltp) || 0, live = num(r.live_pnl) || 0, pct = num(r.pct_change) || 0, trail = r.Trailing_Active === "True";
                  const phase = { BREAKEVEN: ["BEVEN", C.amber, "#FBF2E1"], TRAILING: ["TRAIL", C.green, "#E6F7F1"], ENTRY: ["ENTRY", C.accent, "#ECEBFC"] }[r.SubAction];
                  return (
                    <tr key={r.Order_ID || r.Symbol} style={{ borderBottom: "1px solid #F0F1F4", background: trail ? "#EEF9F4" : undefined }}>
                      <td style={{ ...cell, color: C.muted, fontSize: 11 }}>{i + 1}</td>
                      <td style={{ ...cell, fontWeight: 700 }}>{r.Symbol}</td>
                      <td style={mono}>{fmt(r.Entry_Price)}</td>
                      <td style={{ ...mono, color: C.red }}>{fmt(r.SL_Price)}</td>
                      <td style={{ ...mono, color: C.green }}>{fmt(r.Target_Price)}</td>
                      <td style={{ ...mono, fontWeight: 700, color: C.amber }}>{r.Qty}</td>
                      <td style={mono}>
                        {ltp ? fmt(ltp) : "—"} {pct !== 0 && <span style={{ fontSize: 11.5, color: pnlColor(pct) }}>{pct > 0 ? "+" : ""}{pct.toFixed(2)}%</span>}
                      </td>
                      <td style={{ ...mono, color: C.amber }}>{fmt(r.Last_SL)}</td>
                      <td style={cell}>{trail ? <Badge color={C.green} background="#E6F7F1">ON</Badge> : "—"}</td>
                      <td style={{ ...mono, color: C.sub, fontSize: 11.5 }}>{(r.Entry_Time || "").slice(11, 19) || "—"}</td>
                      <td style={{ ...mono, fontWeight: 700, color: pnlColor(live) }}>{signed(live)}</td>
                      <td style={cell}>{phase ? <Badge color={phase[1]} background={phase[2]}>{phase[0]}</Badge> : r.SubAction || "—"}</td>
                      <td style={cell}>
                        <button type="button" onClick={() => setExit({ row: r, mode: "full", qty: "" })} style={btn("red", true)}>✕ Exit</button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Buy modal */}
      {buy && (
        <Modal title={`Buy ${buy.row.Symbol}`} onClose={() => setBuy(null)} footer={<button type="button" onClick={execBuy} style={btn("green")}>▶ Place order</button>}>
          <Row k="Entry" v={`₹${fmt(buy.row.Entry_Price)}`} color={C.accent} />
          <Row k="Stop loss" v={`₹${fmt(buy.row.SL_Price)}`} color={C.red} />
          <Row k="Target" v={`₹${fmt(buy.row.Target_Price)}`} color={C.green} />
          <Row k="R:R" v={(() => { const x = rr(num(buy.row.Entry_Price), num(buy.row.SL_Price), num(buy.row.Target_Price)); return x ? `1:${x.toFixed(2)}` : "—"; })()} color={C.amber} />
          <Row k="LTP" v={buy.row.ltp ? `₹${fmt(buy.row.ltp)}` : "—"} />
          <div style={{ display: "flex", gap: 6, marginTop: 14 }}>
            {[["auto", "Auto qty"], ["manual", "Manual qty"]].map(([m, label]) => (
              <button key={m} type="button" onClick={() => setBuy((b) => ({ ...b, mode: m }))} style={btn(buy.mode === m ? "primary" : "plain", true)}>{label}</button>
            ))}
          </div>
          {buy.mode === "auto" ? (
            <p style={{ fontSize: 12.5, color: C.sub, marginTop: 10 }}>Quantity is sized by the backend from your risk settings.</p>
          ) : (
            <div style={{ marginTop: 10 }}>
              <input type="number" min="1" step="1" value={buy.qty} onChange={(e) => setBuy((b) => ({ ...b, qty: e.target.value }))} placeholder="Quantity" style={input} autoFocus />
              {parseInt(buy.qty, 10) > 0 && (
                <p style={{ fontSize: 12, color: C.sub, marginTop: 6 }}>
                  ₹{fmt(num(buy.row.Entry_Price) * parseInt(buy.qty, 10))} capital · ₹{fmt(parseInt(buy.qty, 10) * Math.abs(num(buy.row.Entry_Price) - num(buy.row.SL_Price)))} risk
                </p>
              )}
            </div>
          )}
        </Modal>
      )}

      {/* Edit modal */}
      {edit && (
        <Modal title={`Edit ${edit.row.Symbol}`} onClose={() => setEdit(null)} footer={<button type="button" onClick={execEdit} style={btn("primary")}>Save</button>}>
          {[["entry", "Entry"], ["sl", "Stop loss"], ["tgt", "Target"]].map(([key, label]) => (
            <label key={key} style={{ display: "block", fontSize: 11.5, color: C.muted, marginBottom: 10 }}>
              {label}
              <input type="number" step="0.05" value={edit[key]} onChange={(e) => setEdit((x) => ({ ...x, [key]: e.target.value }))} style={{ ...input, marginTop: 4 }} />
            </label>
          ))}
          {(() => {
            const entry = num(edit.entry) || 0, gap = entry && num(edit.sl) ? Math.abs(entry - num(edit.sl)) : 0;
            return (
              <>
                <Row k="Risk" v={gap && entry ? `${((gap / entry) * 100).toFixed(2)}%` : "—"} color={C.amber} />
                <Row k="R:R" v={editRR ? `1:${editRR.toFixed(2)}` : "—"} color={C.green} />
                <Row k="SL gap" v={gap ? `₹${gap.toFixed(2)}` : "—"} />
              </>
            );
          })()}
        </Modal>
      )}

      {/* Exit modal */}
      {exit && (
        <Modal
          title={`Exit ${exit.row.Symbol}`}
          onClose={() => setExit(null)}
          footer={
            <button type="button" onClick={execExit} disabled={exit.mode === "partial" && (exitSell < 1 || exitSell >= exitTotal)} style={btn(exit.mode === "full" ? "red" : "primary")}>
              {exit.mode === "full" ? `Confirm full exit (${exitTotal})` : "Confirm partial exit"}
            </button>
          }
        >
          <Row k="Total qty" v={`${exitTotal} shares`} color={C.amber} />
          <Row k="Entry" v={`₹${fmt(exit.row.Entry_Price)}`} color={C.accent} />
          <Row k="LTP" v={exit.row.ltp ? `₹${fmt(exit.row.ltp)}` : "—"} />
          <Row k="Live P&L" v={signed(num(exit.row.live_pnl) || 0)} color={pnlColor(num(exit.row.live_pnl) || 0)} />
          <div style={{ display: "flex", gap: 6, marginTop: 14 }}>
            <button type="button" onClick={() => setExit((x) => ({ ...x, mode: "full" }))} style={btn(exit.mode === "full" ? "red" : "plain", true)}>Full exit</button>
            <button type="button" disabled={exitTotal < 2} onClick={() => setExit((x) => ({ ...x, mode: "partial" }))} style={btn(exit.mode === "partial" ? "primary" : "plain", true)}>Partial exit</button>
          </div>
          {exit.mode === "full" ? (
            <p style={{ fontSize: 12.5, color: C.sub, marginTop: 10 }}>Sells all {exitTotal} shares at market.</p>
          ) : (
            <div style={{ marginTop: 10 }}>
              <input type="number" min="1" max={exitTotal - 1} step="1" value={exit.qty} onChange={(e) => setExit((x) => ({ ...x, qty: e.target.value }))} placeholder={`Qty to sell (1–${exitTotal - 1})`} style={input} autoFocus />
              <p style={{ fontSize: 12, marginTop: 6, color: exitSell >= 1 && exitSell < exitTotal ? C.green : C.red }}>
                {exitSell < 1 ? "Qty must be ≥ 1" : exitSell >= exitTotal ? `Qty must be < ${exitTotal} — use Full exit` : `${exitTotal - exitSell} shares remain`}
              </p>
            </div>
          )}
        </Modal>
      )}

      {/* Toasts */}
      <div style={{ position: "fixed", right: 16, bottom: 16, display: "flex", flexDirection: "column", gap: 8, zIndex: 1100, maxWidth: "calc(100vw - 32px)" }}>
        {toasts.map((t) => (
          <div key={t.id} role="status" style={{ background: "#14171F", color: "#FFFFFF", borderRadius: 10, padding: "10px 14px", minWidth: 220, borderLeft: `4px solid ${t.type === "s" ? C.green : t.type === "e" ? C.red : C.accent}`, boxShadow: "0 8px 24px rgba(20,23,31,.2)" }}>
            <div style={{ fontSize: 12.5, fontWeight: 700 }}>{t.title}</div>
            <div style={{ fontSize: 12, color: "#C5C9D3", marginTop: 2 }}>{t.msg}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
