// Turns the passive quota headers the proxy records per credential (quotaSignals) into
// "remaining %" windows, and names the subscription plan. Shared by the local usage page and
// the cloud dashboard (window.CPQuota); also loadable in Node tests via globalThis.CPQuota.
(function (root) {
  const num = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const clamp = (n) => Math.min(100, Math.max(0, n));
  // Unix seconds or milliseconds -> milliseconds.
  const toMs = (v) => (v == null ? null : v > 1e12 ? v : v * 1000);

  function lowerKeys(signals) {
    const out = {};
    if (!signals || typeof signals !== "object") return out;
    for (const [k, v] of Object.entries(signals)) out[String(k).toLowerCase()] = v;
    return out;
  }

  function windowLabel(minutes, fallback) {
    if (minutes === 300) return "5 giờ";
    if (minutes === 10080) return "Tuần";
    if (minutes && minutes % 1440 === 0) return minutes / 1440 + " ngày";
    if (minutes && minutes % 60 === 0) return minutes / 60 + " giờ";
    if (minutes) return minutes + " phút";
    return fallback;
  }

  function claudeLabel(id) {
    if (id === "5h") return "5 giờ";
    if (id === "7d") return "Tuần";
    const m = /^7d[_-](.+)$/.exec(id);
    if (m) return "Tuần · " + m[1].replace(/^oi$/i, "Opus").replace(/^(.)/, (c) => c.toUpperCase());
    return id;
  }

  // Returns [{ id, label, used, remaining, resetAt, rejected }] sorted short window first.
  function windows(cred, now) {
    const sig = lowerKeys(cred && cred.quotaSignals);
    const observed = observedAt(cred);
    const out = [];
    for (const w of ["primary", "secondary"]) {
      const used = num(sig["x-codex-" + w + "-used-percent"]);
      if (used === null) continue;
      const minutes = num(sig["x-codex-" + w + "-window-minutes"]);
      let resetAt = toMs(num(sig["x-codex-" + w + "-reset-at"]));
      if (!resetAt) {
        const after = num(sig["x-codex-" + w + "-reset-after-seconds"]);
        if (after !== null && observed) resetAt = observed + after * 1000;
      }
      out.push({ id: w, minutes: minutes || (w === "primary" ? 300 : 10080), label: windowLabel(minutes, w === "primary" ? "Ngắn hạn" : "Dài hạn"), used: clamp(used), resetAt, rejected: false });
    }
    const ids = new Set();
    for (const k of Object.keys(sig)) {
      const m = /^anthropic-ratelimit-unified-(.+)-(utilization|status)$/.exec(k);
      if (m && m[1] !== "overage" && m[1] !== "fallback") ids.add(m[1]);
    }
    for (const id of ids) {
      const status = String(sig["anthropic-ratelimit-unified-" + id + "-status"] || "").toLowerCase();
      let used = num(sig["anthropic-ratelimit-unified-" + id + "-utilization"]);
      // Anthropic reports utilization as a 0..1 fraction.
      if (used !== null && used <= 1) used *= 100;
      const rejected = status === "rejected";
      if (used === null) {
        if (!rejected) continue;
        used = 100;
      }
      const minutes = id === "5h" ? 300 : /^7d/.test(id) ? 10080 : 0;
      out.push({ id, minutes, label: claudeLabel(id), used: clamp(rejected ? Math.max(used, 100) : used), resetAt: toMs(num(sig["anthropic-ratelimit-unified-" + id + "-reset"])), rejected });
    }
    const t = now || Date.now();
    for (const w of out) {
      w.remaining = clamp(100 - w.used);
      // After the reset time the recorded number is stale: the window has refilled.
      w.refreshed = Boolean(w.resetAt && w.resetAt <= t);
    }
    out.sort((a, b) => (a.minutes || 0) - (b.minutes || 0));
    return out;
  }

  function observedAt(cred) {
    const v = cred && (cred.quotaObservedAt != null ? cred.quotaObservedAt : cred.observedAt);
    if (v == null) return null;
    const n = typeof v === "number" ? toMs(v) : Date.parse(v);
    return Number.isFinite(n) ? n : null;
  }

  const PLAN_NAMES = { plus: "Plus", pro: "Pro", team: "Team", free: "Free", enterprise: "Enterprise", business: "Business", edu: "Edu", max: "Max", max5: "Max 5x", max20: "Max 20x" };
  function planName(cred) {
    const sig = lowerKeys(cred && cred.quotaSignals);
    let raw = String((cred && cred.plan) || sig["x-codex-plan-type"] || "").trim();
    if (!raw && cred && cred.name) {
      // Codex auth files are named codex-<id>-<email>-<plan>.json.
      const m = /-(plus|pro|team|free|enterprise|business|edu)\.json$/i.exec(cred.name);
      if (m) raw = m[1];
    }
    if (!raw) return "";
    const key = raw.toLowerCase().replace(/[\s_-]+/g, "");
    return PLAN_NAMES[key] || raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  const api = { windows, observedAt, planName, windowLabel };
  root.CPQuota = api;
})(typeof window !== "undefined" ? window : globalThis);
