// Quota windows / plan names parsed from the proxy's passive quota signals (gui/quota.js).
import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeCredential } from "../cloud/sanitize.mjs";

await import("../quota.js");
const Q = globalThis.CPQuota;
const NOW = Date.parse("2026-12-14T10:00:00Z");

test("codex primary/secondary windows become 5h and weekly remaining percentages", () => {
  const cred = {
    provider: "codex",
    quotaObservedAt: "2026-12-14T09:30:00Z",
    quotaSignals: {
      "X-Codex-Primary-Used-Percent": "38",
      "X-Codex-Primary-Window-Minutes": "300",
      "X-Codex-Primary-Reset-After-Seconds": "7200",
      "X-Codex-Secondary-Used-Percent": "71.5",
      "X-Codex-Secondary-Window-Minutes": "10080",
      "X-Codex-Secondary-Reset-At": String(NOW / 1000 + 3 * 86400),
      "X-Codex-Plan-Type": "plus",
    },
  };
  const w = Q.windows(cred, NOW);
  assert.deepEqual(w.map((x) => [x.label, x.remaining]), [["5 giờ", 62], ["Tuần", 28.5]]);
  assert.equal(w[0].resetAt, Date.parse("2026-12-14T11:30:00Z"), "reset-after counts from the observation time");
  assert.equal(w[1].resetAt, NOW + 3 * 86400e3);
  assert.equal(w[0].refreshed, false);
  assert.equal(Q.planName(cred), "Plus");
});

test("a window whose reset time has passed is reported as refreshed", () => {
  const cred = { quotaObservedAt: "2026-12-14T03:00:00Z", quotaSignals: { "x-codex-primary-used-percent": "100", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-after-seconds": "60" } };
  const [w] = Q.windows(cred, NOW);
  assert.equal(w.remaining, 0);
  assert.equal(w.refreshed, true);
});

test("claude unified windows use 0..1 utilization and rejected status", () => {
  const cred = {
    provider: "claude",
    observedAt: NOW,
    quotaSignals: {
      "Anthropic-Ratelimit-Unified-5h-Utilization": "0.25",
      "Anthropic-Ratelimit-Unified-5h-Reset": String(NOW / 1000 + 3600),
      "Anthropic-Ratelimit-Unified-5h-Status": "allowed",
      "Anthropic-Ratelimit-Unified-7d-Status": "rejected",
      "Anthropic-Ratelimit-Unified-7d-Reset": String(NOW / 1000 + 86400),
      "Anthropic-Ratelimit-Unified-Overage-Status": "allowed",
    },
  };
  const w = Q.windows(cred, NOW);
  assert.deepEqual(w.map((x) => [x.id, x.label, x.remaining, x.rejected]), [["5h", "5 giờ", 75, false], ["7d", "Tuần", 0, true]]);
  assert.equal(Q.observedAt(cred), NOW);
});

test("no signals, odd values and plan fallbacks", () => {
  assert.deepEqual(Q.windows({ quotaSignals: {} }), []);
  assert.deepEqual(Q.windows({}), []);
  assert.deepEqual(Q.windows({ quotaSignals: { "x-codex-primary-used-percent": "abc" } }), []);
  assert.equal(Q.windows({ quotaSignals: { "x-codex-primary-used-percent": "140" } }, NOW)[0].remaining, 0);
  assert.equal(Q.planName({ plan: "pro" }), "Pro");
  assert.equal(Q.planName({ plan: "chatgptteam" }), "Chatgptteam");
  assert.equal(Q.planName({ name: "codex-abc-me@example.com-team.json" }), "Team");
  assert.equal(Q.planName({ name: "gemini-me.json" }), "");
  assert.equal(Q.windowLabel(1440), "1 ngày");
});

test("the cloud keeps the plan name of synced credentials", () => {
  const c = sanitizeCredential({ authIndex: "a1", provider: "codex", plan: "plus", quotaSignals: { "X-Codex-Primary-Used-Percent": "10" } });
  assert.equal(c.plan, "plus");
  assert.equal(sanitizeCredential({ plan: "x".repeat(100) }).plan.length, 40);
});
