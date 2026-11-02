import { MOMENTUM_API_BASE_URL, MOMENTUM_EC2_LAMBDA_URL } from "../config";

// The Momentum Terminal backend (momentum-final's Flask app on its own
// EC2, Elastic IP 65.0.146.148) is a separate service from Quantile's
// API — CloudFront routes /momentum/* to it and a viewer-request
// function strips the prefix, so /momentum/api/watchlist reaches Flask
// as /api/watchlist. Plain fetch, not apiFetch: that backend has no
// Cognito auth, and Quantile's ID token has no business leaving for it.
export async function momentumFetch(method, path, body) {
  const res = await fetch(`${MOMENTUM_API_BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`HTTP ${res.status}`);
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Same Lambda function URL the old index_merge.html used
// (trading-app-mtf_mstock_UI_EC2_start_terminate): GET ?action=status,
// POST {action: "start" | "terminate"}. Never throws — a failed call
// reads as "stopped", matching the old page.
export async function ec2Call(action) {
  try {
    const base = MOMENTUM_EC2_LAMBDA_URL.endsWith("/") ? MOMENTUM_EC2_LAMBDA_URL : `${MOMENTUM_EC2_LAMBDA_URL}/`;
    const res = await fetch(action === "status" ? `${base}?action=status` : base, {
      method: action === "status" ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      ...(action !== "status" ? { body: JSON.stringify({ action }) } : {}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    return { success: false, state: "stopped", error: e.message };
  }
}
