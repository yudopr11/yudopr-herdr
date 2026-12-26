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
  formatAgyVersion,
  parseClaudeReset,
  parseClaudeUsage,
  default: Usage,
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

  it("parses claude /usage limits as percent left", () => {
    const now = new Date(2026, 11, 24, 20, 30).getTime();
    const result = [
      "You are currently using your subscription to power your Claude Code usage",
      "",
      "Current session: 2% used · 8m of 5h · resets Dec 25, 1:10am (Asia/Jakarta)",
      "Current week (all models): 13% used · day 7 of 7 · resets Dec 25, 5am (Asia/Jakarta)",
      "Current week (Opus): 90% used",
      "  48%  See what fills your context",
    ].join("\n");
    const { groups } = parseClaudeUsage(JSON.stringify({ is_error: false, result }), now);
    assert.deepEqual(groups.map(g => [g.name, g.buckets.map(b => [b.label, b.percent, b.resetTime])]), [
      ["All models", [
        ["5h", 98, new Date(2026, 11, 25, 1, 10).toISOString()],
        ["Week", 87, new Date(2026, 11, 25, 5, 0).toISOString()],
      ]],
      ["Opus", [["Week", 10, ""]]],
    ]);
    assert.deepEqual(parseClaudeUsage(JSON.stringify({ result: "Not logged in\nmore" })), { groups: [], note: "Not logged in" });
    assert.throws(() => parseClaudeUsage("nope"), /Invalid usage output/);
    assert.throws(() => parseClaudeUsage(JSON.stringify({ is_error: true, result: "Not logged in" })), /Not logged in/);
  });

  it("reads reset times without a date and across new year", () => {
    const now = new Date(2026, 11, 31, 23, 0).getTime();
    assert.equal(parseClaudeReset("3am", now), new Date(2027, 0, 1, 3, 0).toISOString());
    assert.equal(parseClaudeReset("Jan 2, 12pm", now), new Date(2027, 0, 2, 12, 0).toISOString());
    assert.equal(parseClaudeReset("soon", now), "");
  });

  it("does not mistake server errors for a missing CLI or a sign-in problem", () => {
    assert.equal(classifyUsageError("HTTP 404 not found"), "HTTP 404 not found");
    assert.equal(classifyUsageError("unknown author field"), "unknown author field");
    assert.match(classifyUsageError("cannot start agy: No such file or directory (os error 2)"), /agy CLI not found/);
    for (const text of ["401 Unauthorized", "authentication failed", "OAuth token expired", "You are signed out", "please log in"]) {
      assert.match(classifyUsageError(text), /agy login/, text);
    }
  });

  it("keeps the claude limits when only the version fails, and reports a missing CLI", async () => {
    const usage = JSON.stringify({ result: "Current session: 2% used · resets 1am (X)" });
    const load = async exec => {
      const jobs = [];
      const cx = { notify() {}, spawn: fn => jobs.push(fn(cx)), timer: { every() {} } };
      globalThis.__testHerdr = { exec };
      try {
        const view = new Usage();
        view.init({}, cx);
        await Promise.all(jobs);
        view.refreshClaude(cx);
        await Promise.all(jobs);
        return view.claude;
      } finally {
        delete globalThis.__testHerdr;
      }
    };
    const slow = await load(async (_cmd, args) => {
      if (args[0] === "--version") throw new Error("timed out");
      return { code: 0, stdout: usage, stderr: "" };
    });
    assert.equal(slow.error, null);
    assert.equal(slow.groups[0].buckets[0].percent, 98);
    const missing = await load(async () => { throw new Error("cannot start claude: program not found"); });
    assert.match(missing.error, /claude CLI not found/);
    const failing = await load(async (_cmd, args) => args[0] === "--version"
      ? { code: 0, stdout: "2.1.0 (Claude Code)", stderr: "" }
      : { code: 1, stdout: "", stderr: "network down" });
    assert.equal(failing.error, null);
    assert.equal(failing.limitsError, "network down");
    assert.equal(failing.lastLoadedAt, 0);
  });

  it("shows the agy version, and keeps the limits when it cannot be read", async () => {
    assert.equal(formatAgyVersion("1.2.3\r\n"), "1.2.3 (Antigravity)");
    assert.equal(formatAgyVersion("agy version v1.2.3-beta.1"), "1.2.3-beta.1 (Antigravity)");
    assert.equal(formatAgyVersion(""), "");
    const usage = JSON.stringify({ command: { data: { groups: [{ name: "Gemini", buckets: [] }] } } });
    for (const works of [true, false]) {
      const jobs = [];
      const cx = { notify() {}, spawn: fn => jobs.push(fn(cx)), timer: { every() {} } };
      globalThis.__testHerdr = {
        exec: async (_cmd, args) => {
          if (args[0] !== "--version") return { code: 0, stdout: usage, stderr: "" };
          if (!works) throw new Error("timed out");
          return { code: 0, stdout: "1.2.3\n", stderr: "" };
        },
      };
      try {
        const view = new Usage();
        view.init({}, cx);
        await Promise.all(jobs);
        assert.equal(view.agy.version, works ? "1.2.3 (Antigravity)" : "");
        assert.equal(view.agy.groups.length, 1);
        assert.equal(view.agy.error, null);
      } finally {
        delete globalThis.__testHerdr;
      }
    }
  });

  for (const code of [0, 1]) {
    it(`refreshes every 10 minutes when agy ${code ? "fails" : "works"}`, async () => {
      const realNow = Date.now;
      let now = 1e12;
      let tick;
      let jobs = [];
      const runs = [];
      const cx = { notify() {}, spawn: fn => jobs.push(fn(cx)), timer: { every: (_ms, fn) => { tick = fn; } } };
      Date.now = () => now;
      globalThis.__testHerdr = {
        exec: async (_cmd, args) => {
          if (args[0] === "--version") return { code: 0, stdout: "1.2.3", stderr: "" };
          runs.push(Math.round((now - 1e12) / 60000));
          now += 2000;
          return { code, stdout: JSON.stringify({ command: { data: { groups: [] } } }), stderr: "" };
        },
      };
      try {
        const view = new Usage();
        view.init({}, cx);
        for (let minute = 1; minute <= 30; minute++) {
          await Promise.all(jobs);
          jobs = [];
          now = 1e12 + minute * 60000;
          tick(cx);
        }
        await Promise.all(jobs);
      } finally {
        Date.now = realNow;
        delete globalThis.__testHerdr;
      }
      assert.deepEqual(runs, [0, 10, 20, 30]);
    });
  }

  it("skips live CLI exec and timer registration during herdr-app check", () => {
    let execCalled = false;
    let timerRegistered = false;
    const cx = {
      notify() {},
      spawn() { execCalled = true; },
      timer: { every() { timerRegistered = true; } },
    };
    globalThis.__testHerdr = { checking: true };
    try {
      const view = new Usage();
      view.init({}, cx);
      assert.equal(execCalled, false);
      assert.equal(timerRegistered, false);
    } finally {
      delete globalThis.__testHerdr;
    }
  });

  it("selectTab does not re-exec a failing CLI on every click and caches --version", async () => {
    const calls = [];
    const jobs = [];
    const cx = { notify() {}, spawn: fn => jobs.push(fn(cx)), timer: { every() {} } };
    globalThis.__testHerdr = {
      exec: async (cmd, args) => {
        calls.push(`${cmd} ${args[0]}`);
        if (cmd === "claude") throw new Error("cannot start claude: program not found");
        if (args[0] === "--version") return { code: 0, stdout: "1.2.3", stderr: "" };
        return { code: 0, stdout: JSON.stringify({ command: { data: { groups: [] } } }), stderr: "" };
      },
    };
    try {
      const view = new Usage();
      view.init({}, cx);
      view.enabled = ["agy", "claude"];
      await Promise.all(jobs);

      // First switch to claude tries once and fails
      view.selectTab("claude", cx);
      await Promise.all(jobs);
      const claudeCallsAfterFirst = calls.filter(c => c.startsWith("claude")).length;
      assert.ok(claudeCallsAfterFirst > 0);

      // Switching away and back must NOT re-exec failing claude
      view.selectTab("agy", cx);
      view.selectTab("claude", cx);
      await Promise.all(jobs);
      assert.equal(calls.filter(c => c.startsWith("claude")).length, claudeCallsAfterFirst);

      // Second manual agy refresh must NOT re-run agy --version once cached
      const verBefore = calls.filter(c => c === "agy --version").length;
      view.refreshAgy(cx);
      await Promise.all(jobs);
      assert.equal(calls.filter(c => c === "agy --version").length, verBefore);
    } finally {
      delete globalThis.__testHerdr;
    }
  });

  it("handles UTC reset times and surfaces stderr when non-zero claude /usage prints plain text", async () => {
    const now = Date.UTC(2026, 11, 26, 10, 0, 0);
    const out = JSON.stringify({ result: "Current session: 20% used (resets 12:30pm (UTC))" });
    const parsed = parseClaudeUsage(out, now);
    assert.equal(parsed.groups[0].buckets[0].resetTime, "2026-12-26T12:30:00.000Z");

    const jobs = [];
    const cx = { notify() {}, spawn: fn => jobs.push(fn(cx)), timer: { every() {} } };
    globalThis.__testHerdr = {
      exec: async (_cmd, args) => args[0] === "--version"
        ? { code: 0, stdout: "2.1.0", stderr: "" }
        : { code: 1, stdout: "plain text output", stderr: "real stderr failure" },
    };
    try {
      const view = new Usage();
      view.init({}, cx);
      view.refreshClaude(cx);
      await Promise.all(jobs);
      assert.equal(view.claude.limitsError, "real stderr failure");
    } finally {
      delete globalThis.__testHerdr;
    }
  });
});
