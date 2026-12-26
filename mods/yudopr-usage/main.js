// AI usage panel supporting `agy` (official `agy usage --json`) and `claude` (`claude -p /usage` limits + local stats cache).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, exec, home, readTextFile, theme, window } from "herdr";

export const REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 1000;
const PROVIDERS = ["agy", "claude"];
const STORE_PROVIDERS_KEY = "yudopr.usage.providers";
const STORE_TAB_KEY = "yudopr.usage.activeTab";

function bucketLabel(bucket) {
  if (bucket.window === "5h") return "5h";
  if (bucket.window === "weekly") return "Week";
  return bucket.name || bucket.window || bucket.id || "Limit";
}

function clampPercent(fraction) {
  const num = Number(fraction);
  if (!Number.isFinite(num)) return 0;
  return Math.round(Math.min(1, Math.max(0, num)) * 100);
}

export function parseUsageJson(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("Invalid usage output from agy");
  }
  const rawGroups = parsed?.command?.data?.groups;
  if (!Array.isArray(rawGroups)) {
    throw new Error("No usage groups returned by agy");
  }
  const groups = rawGroups.map(group => {
    const rawBuckets = Array.isArray(group?.buckets) ? group.buckets : [];
    const buckets = rawBuckets.map(bucket => ({
      id: String(bucket?.id || bucket?.window || bucket?.name || ""),
      label: bucketLabel(bucket ?? {}),
      window: String(bucket?.window || ""),
      percent: clampPercent(bucket?.remaining_fraction),
      remainingFraction: Number(bucket?.remaining_fraction ?? 0),
      resetTime: bucket?.reset_time ? String(bucket.reset_time) : "",
    }));
    return {
      name: String(group?.name || "Models"),
      buckets,
    };
  });
  return { groups };
}

export function formatResetIn(isoTime, now = Date.now()) {
  if (!isoTime) return "";
  const target = Date.parse(isoTime);
  if (!Number.isFinite(target)) return "";
  const diffMs = target - now;
  if (diffMs <= 0) return "now";
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${Math.max(1, minutes)}m`;
}

export function usageBarColor(percent, t) {
  if (percent <= 15) return t.ansi1;
  if (percent <= 40) return t.ansi3;
  return t.solid;
}

function isMissingCliError(lower) {
  // Only a program that cannot start: servers also answer "404 not found".
  return /enoent|(program|command|cli) not found|cannot find the (file|path)|no such file or directory|is not recognized/.test(lower);
}

export function classifyUsageError(err) {
  const text = String(err || "").trim();
  const lower = text.toLowerCase();
  if (isMissingCliError(lower)) {
    return "agy CLI not found — install agy and run agy login";
  }
  if (/\b(log ?in|logged (in|out)|sign(ed)? ?(in|out)|(o|un)?auth(enticat\w*|ori[sz]\w*)?|401)\b/.test(lower)) {
    return "Not signed in — run agy login";
  }
  return text.split(/\r?\n/)[0] || "Failed to load agy usage";
}

export function classifyClaudeError(err) {
  const text = String(err || "").trim();
  if (isMissingCliError(text.toLowerCase())) {
    return "claude CLI not found — install Claude Code CLI first";
  }
  return text.split(/\r?\n/)[0] || "Failed to check claude CLI";
}

// "1.2.3" becomes "1.2.3 (Antigravity)", like claude's own "2.1.0 (Claude Code)".
export function formatAgyVersion(stdout) {
  const line = String(stdout || "").trim().split(/\r?\n/)[0];
  const version = /\d+(?:\.\d+)+[\w.+-]*/.exec(line)?.[0];
  return version ? `${version} (Antigravity)` : "";
}

export function shouldAutoRefresh(lastTriedAt, now, active, loading) {
  if (!active || loading) return false;
  if (!lastTriedAt) return true;
  return now - lastTriedAt >= REFRESH_INTERVAL_MS;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function localDateString(now = Date.now()) {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function buildResetDate(year, month, day, hours, minutes, isUtc) {
  return isUtc
    ? new Date(Date.UTC(year, month, day, hours, minutes))
    : new Date(year, month, day, hours, minutes);
}

function baseDateParts(now, isUtc) {
  const base = new Date(now);
  if (isUtc) {
    return { year: base.getUTCFullYear(), month: base.getUTCMonth(), day: base.getUTCDate() };
  }
  return { year: base.getFullYear(), month: base.getMonth(), day: base.getDate() };
}

// "Dec 25, 1:10am" or "1:10am", in local time (or UTC when tz is UTC/GMT), as an ISO time.
export function parseClaudeReset(text, now = Date.now(), tz = "") {
  const m = /^(?:([a-z]{3})[a-z]* (\d{1,2})(?:,| at)? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(String(text || "").trim());
  if (!m) return "";
  const isUtc = /^(?:utc|gmt)$/i.test(String(tz || "").trim());
  const base = baseDateParts(now, isUtc);
  const hours = Number(m[3]) % 12 + (m[5].toLowerCase() === "pm" ? 12 : 0);
  const minutes = Number(m[4] || 0);
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : base.month;
  if (month < 0) return "";
  const day = m[2] ? Number(m[2]) : base.day;
  let at = buildResetDate(base.year, month, day, hours, minutes, isUtc);
  const dayMs = 24 * 60 * 60 * 1000;
  if (!m[1] && at.getTime() < now - 60 * 1000) {
    at = buildResetDate(base.year, month, day + 1, hours, minutes, isUtc);
  } else if (m[1] && at.getTime() < now - 180 * dayMs) {
    at = buildResetDate(base.year + 1, month, day, hours, minutes, isUtc);
  }
  return at.toISOString();
}

function parseClaudeUsageLine(line, now) {
  const m = /^Current (session|week)(?: \(([^)]+)\))?: (\d+(?:\.\d+)?)% used(.*)$/i.exec(line.trim());
  if (!m) return null;
  const session = m[1].toLowerCase() === "session";
  const name = session || !m[2] || /^all models$/i.test(m[2]) ? "All models" : m[2];
  const tail = m[4].trim().replace(/^\((.*)\)$/, "$1").trim();
  const reset = /resets (.+?)(?: \(([^)]*)\))?$/i.exec(tail);
  const remainingFraction = 1 - Number(m[3]) / 100;
  return {
    name,
    bucket: {
      id: `claude-${name}-${session ? "5h" : "weekly"}`,
      label: session ? "5h" : "Week",
      window: session ? "5h" : "weekly",
      percent: clampPercent(remainingFraction),
      remainingFraction,
      resetTime: reset ? parseClaudeReset(reset[1], now, reset[2] || "") : "",
    },
  };
}

// Reads the limits from `claude -p /usage --output-format json`; shows what is left, like agy.
export function parseClaudeUsage(stdout, now = Date.now()) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("Invalid usage output from claude");
  }
  if (parsed?.is_error) throw new Error(String(parsed.result || "claude /usage failed"));
  const groups = new Map();
  for (const line of String(parsed?.result || "").split(/\r?\n/)) {
    const item = parseClaudeUsageLine(line, now);
    if (!item) continue;
    if (!groups.has(item.name)) groups.set(item.name, { name: item.name, buckets: [] });
    groups.get(item.name).buckets.push(item.bucket);
  }
  const note = groups.size ? "" : String(parsed?.result || "").trim().split(/\r?\n/)[0];
  return { groups: Array.from(groups.values()), note };
}

export function normalizeProviders(raw) {
  let list = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return ["agy"];
    }
  }
  if (!Array.isArray(list)) return ["agy"];
  const picked = new Set(list.filter(p => PROVIDERS.includes(p)));
  return PROVIDERS.filter(p => picked.has(p));
}

export function resolveActiveTab(enabled, current) {
  if (!enabled.length) return null;
  if (enabled.length === 1) return enabled[0];
  if (enabled.includes(current)) return current;
  return enabled[0];
}

export function formatTokens(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function sumModelTokens(entry) {
  if (!entry || typeof entry !== "object") return 0;
  return (
    Number(entry.inputTokens || 0) +
    Number(entry.outputTokens || 0) +
    Number(entry.cacheReadInputTokens || 0) +
    Number(entry.cacheCreationInputTokens || 0)
  );
}

export function parseClaudeStats(raw, todayStr = localDateString()) {
  if (!raw || typeof raw !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const usageMap = parsed.modelUsage && typeof parsed.modelUsage === "object" ? parsed.modelUsage : {};
  const models = Object.entries(usageMap)
    .map(([name, entry]) => ({ name, tokens: sumModelTokens(entry) }))
    .filter(m => m.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 4);
  const daily = Array.isArray(parsed.dailyActivity) ? parsed.dailyActivity : [];
  const today = daily.find(item => item?.date === todayStr);
  return {
    totalSessions: Number(parsed.totalSessions || 0),
    totalMessages: Number(parsed.totalMessages || 0),
    todaySessions: Number(today?.sessionCount || 0),
    todayMessages: Number(today?.messageCount || 0),
    models,
  };
}

function formatClock(timestamp) {
  if (!timestamp) return "";
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function claudeStatsPath() {
  const base = home().replace(/[/\\]+$/, "");
  return `${base}/.claude/stats-cache.json`;
}

function readStored(key) {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

const PROVIDER_META = {
  agy: { label: "Antigravity (agy)", icon: "mods/yudopr-usage/agy.svg" },
  claude: { label: "Claude Code", icon: "mods/yudopr-usage/claude.svg" },
};

function providerIcon(provider, size, color) {
  return svg(PROVIDER_META[provider].icon).size(size).flex_none().text_color(color);
}

export default class Usage extends View {
  init(_props, cx) {
    this.enabled = normalizeProviders(readStored(STORE_PROVIDERS_KEY));
    this.activeTab = resolveActiveTab(this.enabled, readStored(STORE_TAB_KEY));
    this.pickerOpen = false;
    this.agy = { version: "", groups: [], loading: false, error: null, lastLoadedAt: 0, lastTriedAt: 0 };
    this.claude = { installed: false, version: "", groups: [], note: "", limitsError: null, stats: null, loading: false, error: null, lastLoadedAt: 0, lastTriedAt: 0 };
    if (checking()) return;
    this.refreshEnabled(cx);
    cx.timer.every(CHECK_INTERVAL_MS, innerCx => this.refreshIfDue(innerCx));
  }

  persistSelection() {
    writeStored(STORE_PROVIDERS_KEY, JSON.stringify(this.enabled));
    if (this.activeTab) writeStored(STORE_TAB_KEY, this.activeTab);
  }

  toggleProvider(provider, cx) {
    const next = new Set(this.enabled);
    if (next.has(provider)) next.delete(provider);
    else next.add(provider);
    this.enabled = PROVIDERS.filter(p => next.has(p));
    this.activeTab = resolveActiveTab(this.enabled, this.activeTab);
    this.persistSelection();
    if (this.enabled.includes(provider)) this.refreshProvider(provider, cx);
    cx.notify();
  }

  selectTab(provider, cx) {
    if (!this.enabled.includes(provider)) return;
    this.activeTab = provider;
    this.persistSelection();
    this.refreshProviderIfEmpty(provider, cx);
    cx.notify();
  }

  refreshProviderIfEmpty(provider, cx) {
    if (provider === "agy" && !this.agy.lastTriedAt && !this.agy.loading) {
      this.refreshAgy(cx);
    } else if (provider === "claude" && !this.claude.lastTriedAt && !this.claude.loading) {
      this.refreshClaude(cx);
    }
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false;
    const now = Date.now();
    if (active) cx.notify(); // keeps the reset countdowns moving
    if (this.enabled.includes("agy") && shouldAutoRefresh(this.agy.lastTriedAt, now, active, this.agy.loading)) {
      this.refreshAgy(cx);
    }
    if (this.enabled.includes("claude") && shouldAutoRefresh(this.claude.lastTriedAt, now, active, this.claude.loading)) {
      this.refreshClaude(cx);
    }
  }

  refreshProvider(provider, cx) {
    if (provider === "agy") this.refreshAgy(cx);
    else if (provider === "claude") this.refreshClaude(cx);
  }

  refreshEnabled(cx) {
    for (const provider of this.enabled) this.refreshProvider(provider, cx);
  }

  refreshAgy(cx) {
    if (this.agy.loading) return;
    this.agy.loading = true;
    this.agy.lastTriedAt = Date.now();
    cx.notify();
    cx.spawn(async innerCx => {
      try {
        const [res, version] = await Promise.all([
          exec("agy", ["usage", "--json"], { timeout: 15000 }),
          // Only a label: a failure here must not hide the limits.
          this.agy.version
            ? Promise.resolve(null)
            : exec("agy", ["--version"], { timeout: 8000 }).catch(() => null),
        ]);
        if (version?.code === 0) this.agy.version = formatAgyVersion(version.stdout) || this.agy.version;
        if (res?.code !== 0) {
          throw new Error(res?.stderr || res?.stdout || `agy exited with code ${res?.code}`);
        }
        const parsed = parseUsageJson(res.stdout);
        this.agy.groups = parsed.groups;
        this.agy.error = null;
        this.agy.lastLoadedAt = Date.now();
      } catch (e) {
        this.agy.error = classifyUsageError(e?.message || e);
      } finally {
        this.agy.loading = false;
        innerCx.notify();
      }
    });
  }

  refreshClaude(cx) {
    if (this.claude.loading) return;
    this.claude.loading = true;
    this.claude.lastTriedAt = Date.now();
    cx.notify();
    cx.spawn(async innerCx => {
      try {
        // The version is only a label: unless claude is missing, a failure must not hide the limits.
        const [res] = await Promise.all([
          this.claude.version
            ? Promise.resolve(null)
            : exec("claude", ["--version"], { timeout: 8000 }).catch(e => ({ code: -1, stderr: String(e?.message || e) })),
          this.loadClaudeLimits(),
        ]);
        if (res?.code === 0) this.claude.version = String(res.stdout || "").trim().split(/\r?\n/)[0];
        else if (this.claude.limitsError && isMissingCliError(String(res?.stderr || "").toLowerCase())) throw new Error(res.stderr);
        this.claude.installed = true;
        const raw = await readTextFile(claudeStatsPath()).catch(() => null);
        this.claude.stats = parseClaudeStats(raw);
        this.claude.error = null;
        if (!this.claude.limitsError) this.claude.lastLoadedAt = Date.now();
      } catch (e) {
        this.claude.installed = false;
        this.claude.stats = null;
        this.claude.error = classifyClaudeError(e?.message || e);
      } finally {
        this.claude.loading = false;
        innerCx.notify();
      }
    });
  }

  async loadClaudeLimits() {
    try {
      // /usage is answered by the CLI itself: no model call, no tokens. Safe mode skips hooks and MCP servers.
      const res = await exec("claude", ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--safe-mode"], { cwd: home(), timeout: 60000 });
      if (res?.code !== 0 && !res?.stdout) throw new Error(res?.stderr || "claude /usage failed");
      let parsed;
      try {
        parsed = parseClaudeUsage(res.stdout);
      } catch (parseErr) {
        if (res?.code !== 0) throw new Error(res?.stderr || res?.stdout || "claude /usage failed");
        throw parseErr;
      }
      this.claude.groups = parsed.groups;
      this.claude.note = parsed.note;
      this.claude.limitsError = null;
    } catch (e) {
      this.claude.limitsError = String(e?.message || e).trim().split(/\r?\n/)[0];
    }
  }

  activeState() {
    if (this.activeTab === "claude") return this.claude;
    if (this.activeTab === "agy") return this.agy;
    return null;
  }

  renderHeaderTabs(t) {
    if (this.enabled.length === 1 && this.activeTab) {
      return div()
        .flex()
        .items_center()
        .tooltip(PROVIDER_META[this.activeTab].label)
        .child(providerIcon(this.activeTab, 14, t.foreground));
    }
    if (this.enabled.length <= 1) return null;
    return h_flex()
      .gap(4)
      .items_center()
      .children(
        this.enabled.map(provider => {
          const active = this.activeTab === provider;
          return div()
            .id(`usage-tab-${provider}`)
            .size(22)
            .flex()
            .items_center()
            .justify_center()
            .rounded(0)
            .border_1()
            .border_color(active ? t.accent : t.border)
            .bg(active ? t.selected : t.background)
            .text_color(active ? t.foreground : t.dim)
            .cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip(PROVIDER_META[provider].label)
            .accessibility_label(PROVIDER_META[provider].label)
            .on_click((_e, cx) => this.selectTab(provider, cx))
            .child(providerIcon(provider, 13, active ? t.foreground : t.dim));
        })
      );
  }

  renderHeader(t) {
    const state = this.activeState();
    const loading = Boolean(state?.loading);
    const updated = state?.lastLoadedAt ? formatClock(state.lastLoadedAt) : "";
    const tabs = this.renderHeaderTabs(t);
    const refreshIcon = svg("mods/yudopr-usage/refresh.svg")
      .size(12)
      .flex_none()
      .when(loading, el => el.spin(900));
    return h_flex()
      .h(32)
      .flex_none()
      .px(10)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.raised)
      .child(div().text_size(11).font_medium().text_color(t.foreground).child("Usage"))
      .when(Boolean(tabs), el => el.child(tabs))
      .child(div().flex_1())
      .when(Boolean(updated), el =>
        el.child(div().text_size(10.5).text_color(t.dim).child(updated))
      )
      .child(
        div()
          .id("usage-picker-toggle")
          .px(6)
          .h(22)
          .flex()
          .items_center()
          .rounded(0)
          .border_1()
          .border_color(this.pickerOpen ? t.accent : t.border)
          .bg(this.pickerOpen ? t.solid : t.background)
          .text_size(10.5)
          .text_color(this.pickerOpen ? t.solid_foreground : t.muted)
          .cursor_pointer()
          .hover(s => s.text_color(this.pickerOpen ? t.solid_foreground : t.foreground))
          .tooltip("Choose AI providers to show (agy / claude)")
          .on_click((_e, cx) => {
            this.pickerOpen = !this.pickerOpen;
            cx.notify();
          })
          .child("Sources")
      )
      .child(
        div()
          .id("usage-refresh")
          .size(22)
          .flex()
          .items_center()
          .justify_center()
          .rounded(0)
          .border_1()
          .border_color(t.border)
          .bg(t.background)
          .text_color(loading ? t.dim : t.muted)
          .cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Refresh usage (auto-refreshes every 10m)")
          .accessibility_label("Refresh usage")
          .on_click((_e, cx) => {
            if (this.activeTab) this.refreshProvider(this.activeTab, cx);
          })
          .child(refreshIcon)
      );
  }

  renderPicker(t) {
    return h_flex()
      .h(28)
      .flex_none()
      .px(10)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.background)
      .children(
        PROVIDERS.map(provider => {
          const on = this.enabled.includes(provider);
          return h_flex()
            .id(`usage-toggle-${provider}`)
            .px(7)
            .h(18)
            .gap(4)
            .items_center()
            .rounded(0)
            .border_1()
            .border_color(on ? t.accent : t.border)
            .bg(on ? t.solid : t.raised)
            .text_size(10.5)
            .text_color(on ? t.solid_foreground : t.muted)
            .cursor_pointer()
            .on_click((_e, cx) => this.toggleProvider(provider, cx))
            .child(providerIcon(provider, 11, on ? t.solid_foreground : t.muted))
            .child(provider);
        })
      );
  }

  renderBucket(bucket, t, now, keyPrefix = "") {
    const barColor = usageBarColor(bucket.percent, t);
    const pctColor = bucket.percent <= 40 ? barColor : t.foreground;
    const reset = formatResetIn(bucket.resetTime, now);
    return h_flex()
      .id(`usage-bucket-${keyPrefix}${bucket.id}`)
      .gap(8)
      .items_center()
      .child(div().w(34).flex_none().text_size(11).text_color(t.dim).child(bucket.label))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .h(6)
          .rounded(0)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .child(div().h_full().w(`${bucket.percent}%`).bg(barColor))
      )
      .child(
        div()
          .w(32)
          .flex_none()
          .text_right()
          .text_size(11)
          .text_color(pctColor)
          .child(`${bucket.percent}%`)
      )
      .child(
        div()
          .w(44)
          .flex_none()
          .text_right()
          .text_size(10.5)
          .text_color(t.dim)
          .child(reset)
      );
  }

  renderErrorBox(message, t) {
    return div()
      .p(8)
      .rounded(0)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .text_size(11)
      .text_color(t.ansi1)
      .child(message);
  }

  renderGroups(groups, t) {
    const now = Date.now();
    return groups.map((group, gi) =>
      v_flex()
        .gap(5)
        .child(div().text_size(11).font_medium().text_color(t.muted).truncate().child(`${group.name} · % left`))
        .children(group.buckets.map((bucket, bi) => this.renderBucket(bucket, t, now, `${gi}-${bi}-`)))
    );
  }

  renderAgyBody(t) {
    const state = this.agy;
    if (!state.groups.length && state.loading) {
      return div().text_size(11.5).text_color(t.dim).child("Checking agy usage…");
    }
    if (!state.groups.length && state.error) {
      return this.renderErrorBox(state.error, t);
    }
    if (!state.groups.length) {
      return div().text_size(11.5).text_color(t.dim).child("No usage data");
    }
    return v_flex()
      .gap(10)
      .children(this.renderGroups(state.groups, t))
      .when(Boolean(state.error), el =>
        el.child(div().text_size(10.5).text_color(t.ansi1).truncate().child(state.error))
      )
      .when(Boolean(state.version), el =>
        el.child(div().text_size(10.5).text_color(t.dim).truncate().child(state.version))
      );
  }

  renderStatRow(label, value, t) {
    return h_flex()
      .justify_between()
      .items_center()
      .text_size(11)
      .child(div().text_color(t.dim).child(label))
      .child(div().text_color(t.foreground).child(value));
  }

  renderClaudeBody(t) {
    const state = this.claude;
    if (!state.lastLoadedAt && !state.limitsError && state.loading) {
      return div().text_size(11.5).text_color(t.dim).child("Checking claude CLI…");
    }
    if (state.error) {
      return this.renderErrorBox(state.error, t);
    }
    return v_flex()
      .gap(10)
      .children(this.renderGroups(state.groups, t))
      .when(Boolean(state.limitsError), el =>
        el.child(div().text_size(10.5).text_color(t.ansi1).child(`Limits not updated: ${state.limitsError}`))
      )
      .when(!state.groups.length && !state.limitsError, el =>
        el.child(div().text_size(10.5).text_color(t.dim).child(`No 5h/weekly limits reported${state.note ? `: ${state.note}` : ""}`))
      )
      .when(Boolean(state.stats), el => el.child(this.renderClaudeStats(state.stats, t)))
      .when(Boolean(state.version), el =>
        el.child(div().text_size(10.5).text_color(t.dim).truncate().child(state.version))
      );
  }

  renderClaudeStats(stats, t) {
    return v_flex()
      .gap(6)
      .child(this.renderStatRow("Today", `${stats.todayMessages} msgs · ${stats.todaySessions} sess`, t))
      .child(this.renderStatRow("Total", `${stats.totalMessages} msgs · ${stats.totalSessions} sess`, t))
      .when(stats.models.length > 0, el =>
        el.child(
          v_flex()
            .gap(3)
            .pt(2)
            .children(stats.models.map(m => this.renderStatRow(m.name, `${formatTokens(m.tokens)} tok`, t)))
        )
      );
  }

  renderBody(t) {
    if (!this.activeTab) {
      return div().text_size(11).text_color(t.dim).child("No source selected — click Sources to enable agy or claude.");
    }
    if (this.activeTab === "claude") return this.renderClaudeBody(t);
    return this.renderAgyBody(t);
  }

  render(_cx) {
    const t = theme();
    return v_flex()
      .id("yudopr-usage")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .child(this.renderHeader(t))
      .when(this.pickerOpen, el => el.child(this.renderPicker(t)))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .px(10)
          .py(8)
          .child(this.renderBody(t))
      );
  }
}
