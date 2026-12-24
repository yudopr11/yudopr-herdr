import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const STUB_URLS = new Map([
  ["gpui-kit", new URL("./stubs/gpui-kit.js", import.meta.url).href],
  ["gpui-base", new URL("./stubs/gpui-base.js", import.meta.url).href],
  ["herdr", new URL("./stubs/herdr.js", import.meta.url).href],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stubUrl = STUB_URLS.get(specifier);
    if (stubUrl) return { url: stubUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const {
  REFRESH_INTERVAL_MS,
  parseUsageJson,
  formatResetIn,
  usageBarColor,
  classifyUsageError,
  shouldAutoRefresh,
  normalizeProviders,
  resolveActiveTab,
  parseClaudeStats,
  formatTokens,
  classifyClaudeError,
} = await import("../mods/yudopr-usage/main.js");

describe("yudopr-usage helpers", () => {
  it("uses a 10-minute auto-refresh interval", () => {
    assert.equal(REFRESH_INTERVAL_MS, 10 * 60 * 1000);
  });

  it("parses agy usage --json output into normalized groups and buckets", () => {
    const sample = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.08016,
                  reset_time: "2026-12-28T03:18:13Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0.91508,
                  reset_time: "2026-12-24T17:34:59Z",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 1.4,
                },
                {
                  id: "3p-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: -0.2,
                },
              ],
            },
          ],
        },
      },
    });

    const parsed = parseUsageJson(sample);
    assert.equal(parsed.groups.length, 2);
    assert.equal(parsed.groups[0].name, "Gemini Models");
    assert.deepEqual(parsed.groups[0].buckets, [
      {
        id: "gemini-weekly",
        label: "Week",
        window: "weekly",
        percent: 8,
        remainingFraction: 0.08016,
        resetTime: "2026-12-28T03:18:13Z",
      },
      {
        id: "gemini-5h",
        label: "5h",
        window: "5h",
        percent: 92,
        remainingFraction: 0.91508,
        resetTime: "2026-12-24T17:34:59Z",
      },
    ]);
    assert.equal(parsed.groups[1].buckets[0].percent, 100);
    assert.equal(parsed.groups[1].buckets[1].percent, 0);
  });

  it("throws on malformed JSON or missing groups", () => {
    assert.throws(() => parseUsageJson("not json"), /Invalid usage output/);
    assert.throws(() => parseUsageJson("{}"), /No usage groups/);
  });

  it("formats reset countdowns compactly", () => {
    const now = Date.parse("2026-12-24T13:00:00Z");
    assert.equal(formatResetIn("", now), "");
    assert.equal(formatResetIn("invalid", now), "");
    assert.equal(formatResetIn("2026-12-24T12:59:00Z", now), "now");
    assert.equal(formatResetIn("2026-12-24T13:25:00Z", now), "25m");
    assert.equal(formatResetIn("2026-12-24T17:37:00Z", now), "4h 37m");
    assert.equal(formatResetIn("2026-12-24T17:00:00Z", now), "4h");
    assert.equal(formatResetIn("2026-12-28T03:00:00Z", now), "3d 14h");
    assert.equal(formatResetIn("2026-12-26T13:00:00Z", now), "2d");
  });

  it("picks monochrome/warning colors for quota bars", () => {
    const t = { ansi1: "#f00", ansi3: "#fa0", solid: "#fff" };
    assert.equal(usageBarColor(8, t), "#f00");
    assert.equal(usageBarColor(15, t), "#f00");
    assert.equal(usageBarColor(30, t), "#fa0");
    assert.equal(usageBarColor(40, t), "#fa0");
    assert.equal(usageBarColor(80, t), "#fff");
  });

  it("classifies missing agy and auth errors clearly", () => {
    assert.match(classifyUsageError("cannot start agy: program not found"), /agy CLI not found/);
    assert.match(classifyUsageError("spawn agy ENOENT"), /agy CLI not found/);
    assert.match(classifyUsageError("not signed in — please login"), /agy login/);
    assert.equal(classifyUsageError("timeout exceeded\nmore details"), "timeout exceeded");
  });

  it("gates auto-refresh on active window, loading state, and 10-minute interval", () => {
    const now = 1_000_000;
    assert.equal(shouldAutoRefresh(0, now, true, false), true);
    assert.equal(shouldAutoRefresh(0, now, false, false), false);
    assert.equal(shouldAutoRefresh(0, now, true, true), false);
    assert.equal(shouldAutoRefresh(now - REFRESH_INTERVAL_MS + 1, now, true, false), false);
    assert.equal(shouldAutoRefresh(now - REFRESH_INTERVAL_MS, now, true, false), true);
  });

  it("normalizes provider selection and resolves active tab", () => {
    assert.deepEqual(normalizeProviders(null), ["agy"]);
    assert.deepEqual(normalizeProviders("invalid"), ["agy"]);
    assert.deepEqual(normalizeProviders('["claude"]'), ["claude"]);
    assert.deepEqual(normalizeProviders('["claude","agy","other","agy"]'), ["agy", "claude"]);
    assert.deepEqual(normalizeProviders([]), []);

    assert.equal(resolveActiveTab([], "agy"), null);
    assert.equal(resolveActiveTab(["claude"], "agy"), "claude");
    assert.equal(resolveActiveTab(["agy", "claude"], "claude"), "claude");
    assert.equal(resolveActiveTab(["agy", "claude"], "unknown"), "agy");
  });

  it("parses Claude local stats-cache.json safely and formats token counts", () => {
    const raw = JSON.stringify({
      totalSessions: 12,
      totalMessages: 340,
      modelUsage: {
        "claude-sonnet-4": { inputTokens: 12000, outputTokens: 3500 },
        "claude-opus-4": { inputTokens: 1500000, outputTokens: 100000 },
      },
      dailyActivity: [
        { date: "2026-12-24", messageCount: 25, sessionCount: 2, toolCallCount: 9 },
      ],
    });
    const stats = parseClaudeStats(raw, "2026-12-24");
    assert.equal(stats.totalSessions, 12);
    assert.equal(stats.totalMessages, 340);
    assert.equal(stats.todayMessages, 25);
    assert.equal(stats.todaySessions, 2);
    assert.equal(stats.models.length, 2);
    assert.equal(stats.models[0].name, "claude-opus-4");
    assert.equal(stats.models[0].tokens, 1600000);
    assert.equal(stats.models[1].tokens, 15500);

    assert.equal(parseClaudeStats("not json"), null);
    assert.equal(formatTokens(950), "950");
    assert.equal(formatTokens(12500), "12.5k");
    assert.equal(formatTokens(1600000), "1.6M");
    assert.match(classifyClaudeError("cannot start claude: program not found"), /claude CLI not found/);
    assert.equal(classifyClaudeError("unexpected error\nline 2"), "unexpected error");
  });
});
