import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  let on = space?.machine ?? null;
  if (f?.pane === null) {
    on = f.terminal?.includes("/") ? f.terminal.split("/")[0] : null;
  }
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
function countLines(text) {
  if (!text) return 0;
  let count = 1, idx = text.indexOf("\n");
  while (idx !== -1) {
    count += 1;
    idx = text.indexOf("\n", idx + 1);
  }
  return text.endsWith("\n") ? count - 1 : count;
}

function takeLines(text, limit = 1500, startPrefix = null) {
  if (!text) return [];
  let pos = 0;
  if (startPrefix) {
    if (!text.startsWith(startPrefix)) {
      const hit = text.indexOf(`\n${startPrefix}`);
      if (hit < 0) return null;
      pos = hit + 1;
    }
  }
  const out = [];
  const endLimit = text.endsWith("\n") ? text.length - 1 : text.length;
  while (pos <= endLimit && out.length < limit) {
    const nl = text.indexOf("\n", pos);
    const stop = nl === -1 || nl > endLimit ? endLimit : nl;
    let line = text.slice(pos, stop);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    out.push(line);
    if (nl === -1 || nl >= endLimit) break;
    pos = nl + 1;
  }
  return out;
}
const clipLine = line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

function statusLetter(xy, fresh) {
  if (xy.includes("U") || xy === "AA" || xy === "DD") return "U";
  if (xy.includes("D")) return "D";
  if (fresh || xy.includes("A")) return "A";
  return "M";
}

function statusColor(status, t) {
  if (status === "A") return t.ansi2;
  if (status === "D" || status === "U") return t.ansi1;
  return t.blocked;
}

function parseNumstat(results) {
  const stats = {};
  for (const result of results) {
    if (result.code !== 0) throw new Error(result.stderr);
    for (const entry of result.stdout.split("\0")) {
      const [a, d, ...parts] = entry.split("\t");
      if (!parts.length) continue;
      const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0, binary: false };
      stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: Boolean(old.binary || a === "-") };
    }
  }
  return stats;
}

export function parseStatusFiles(shown, stats) {
  return shown.map((entry) => {
    const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
    const status = statusLetter(xy, fresh);
    const staged = status !== "U" && xy[0] !== " " && xy[0] !== "?";
    const stat = stats[path] ?? { add: 0, del: 0 };
    return { path, xy, status, fresh, staged, ...stat };
  });
}

function gitActionArgs(args) {
  return args.includes("--") ? ["--literal-pathspecs", ...args] : args;
}

export function discardCommands(file, hasHead) {
  const path = file.path;
  const xy = file.xy ?? "";
  if (file.fresh) return [["clean", "-fd", "--", path]];
  if (!hasHead) return [["rm", "--cached", "-f", "--", path]];
  if (xy === "AD" || xy === "DD") return [["rm", "--cached", "-f", "--", path]];
  if (xy === "UA" || xy === "DU") {
    return [["reset", "HEAD", "--", path], ["clean", "-fd", "--", path]];
  }
  if (xy === "AA") return [["checkout", "HEAD", "--", path]];
  if (file.status === "A" || xy[0] === "A") {
    return [["reset", "HEAD", "--", path], ["clean", "-fd", "--", path]];
  }
  return [["checkout", "HEAD", "--", path]];
}

async function loadNumstats(git, tracked, hasHead) {
  if (!tracked) return [];
  if (hasHead) return [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])];
  return [
    await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
    await git(["diff", "--numstat", "-z", "--no-renames"]),
  ];
}

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.message = ""; this.handle = cx.focus_handle();
    this.action = null; this.branch = null; this.ahead = 0; this.behind = 0; this.hasUpstream = false;
    this.stashCount = 0; this.viewMode = "changes"; this.commits = []; this.selectedCommit = null;
    this.notice = null; this.confirmDiscard = null; this.confirmDiscardUntil = 0; this.spinUntil = 0;
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  clearExpiredNotice(cx) {
    let changed = false;
    if (this.notice && Date.now() >= this.notice.until) {
      this.notice = null;
      changed = true;
    }
    if (this.confirmDiscard && Date.now() >= this.confirmDiscardUntil) {
      this.confirmDiscard = null;
      this.confirmDiscardUntil = 0;
      changed = true;
    }
    if (this.spinUntil && Date.now() >= this.spinUntil) {
      this.spinUntil = 0;
      changed = true;
    }
    if (changed) cx.notify();
  }

  refreshIfDue(cx) {
    this.clearExpiredNotice(cx);
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  resetForVisit(next, on) {
    this.context?.watch?.pending?.cancel();
    this.context = { key: next, on, dirtyAt: 0 };
    this.root = null; this.files = []; this.open = null;
    this.setLines([]); this.message = ""; this.input.set_value("");
    this.error = null; this.note = null; this.notice = null;
    this.closed = false; this.limited = false;
    this.branch = null; this.ahead = 0; this.behind = 0; this.hasUpstream = false;
    this.stashCount = 0; this.commits = []; this.commitsLoaded = false; this.loadingCommits = false; this.selectedCommit = null;
    this.confirmDiscard = null; this.confirmDiscardUntil = 0;
    this.loading = false;
    this.busy = false;
    this.action = null;
    this.diffSeq = (this.diffSeq || 0) + 1;
  }

  prepareRequest(context, visiting, force, now) {
    const hadDirty = context.dirtyAt > 0;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
      dirty: hadDirty || force || visiting || context.catchUp,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    return request;
  }

  applyScanMeta(scan, request, context) {
    const { started, pollAt, watchAt } = scan;
    context.lastStatus = started;
    context.pollAt = pollAt;
    context.watchAt = watchAt;
    if (context.dirtyAt <= started) context.dirtyAt = 0;
    if (scan.error) throw scan.error;
    if (scan.status.code !== 0) throw new Error(scan.status.stderr);
    if (request.urgent && request.after > started) context.catchUp = true;
  }

  applyRefreshState(root, on, hasHead, files, limited, context) {
    this.root = root; this.on = on; this.hasHead = hasHead;
    this.files = files; this.limited = limited; this.error = null;
    if (this.open && !files.some((f) => f.path === this.open)) {
      this.open = null;
      this.setLines([]);
    }
    if (!this.open && !this.closed && files.length) this.open = files[0].path;
    return this.open ? context : null;
  }

  async resolveRepoRoot(cwd, on, context) {
    if (context.repoRoot !== undefined) return context.repoRoot;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
    if (!this.current(context)) return undefined;
    context.repoRoot = top.code === 0 ? top.stdout.trim() : null;
    return context.repoRoot;
  }

  applySyncInfo(syncInfo) {
    this.branch = syncInfo.branch;
    this.ahead = syncInfo.ahead;
    this.behind = syncInfo.behind;
    this.hasUpstream = syncInfo.hasUpstream;
    this.stashCount = syncInfo.stashCount;
    if (syncInfo.commits !== undefined) {
      this.commits = syncInfo.commits;
      this.commitsLoaded = true;
    } else {
      this.commitsLoaded = false;
    }
  }

  async applyStatusEntries(root, on, git, statusStdout, resolvedSync, context) {
    this.applySyncInfo(resolvedSync);
    const entries = statusStdout.split("\0").filter(Boolean);
    const shown = entries.slice(0, 1000);
    const tracked = shown.some(entry => !entry.startsWith("??"));
    const hasHead = resolvedSync.hasHead;
    const stats = parseNumstat(await loadNumstats(git, tracked, hasHead));
    const files = parseStatusFiles(shown, stats);
    if (!this.current(context)) return;
    if (this.applyRefreshState(root, on, hasHead, files, entries.length > 1000, context) && this.viewMode === "changes") {
      try { await this.load(this.open, context); }
      catch { if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
    }
  }

  async refreshRepo(root, on, request, context, cx) {
    const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
    this.watch(root, context, cx);
    const idleWatchedPoll = Boolean(context.watch) && !request.dirty && context.lastStdout !== undefined;
    const scanPromise = repoStatus(root, on, request, cx, () => this.context === context);
    const syncPromise = idleWatchedPoll ? Promise.resolve(null) : this.loadSyncInfo(git, this.viewMode === "history");
    const [syncInfo, scan] = await Promise.all([syncPromise, scanPromise]);
    if (!scan || !this.current(context)) return;
    this.applyScanMeta(scan, request, context);
    const statusStdout = scan.status.stdout;
    if (idleWatchedPoll && statusStdout === context.lastStdout) return;
    context.lastStdout = statusStdout;
    const resolvedSync = syncInfo ?? await this.loadSyncInfo(git, this.viewMode === "history");
    if (!this.current(context)) return;
    await this.applyStatusEntries(root, on, git, statusStdout, resolvedSync, context);
  }

  async performRefresh(cwd, on, request, context, cx) {
    try {
      const root = await this.resolveRepoRoot(cwd, on, context);
      if (root === undefined || !this.current(context)) return;
      if (!root) {
        this.root = null; this.files = []; this.setLines([]); this.open = null;
        this.error = "Not a git repository";
        return;
      }
      await this.refreshRepo(root, on, request, context, cx);
    } catch (e) {
      if (this.current(context)) this.error = String(e);
    } finally {
      if (this.context === context) this.loading = false;
      cx.notify();
    }
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) this.resetForVisit(next, on);
    const context = this.context, now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    const request = this.prepareRequest(context, visiting, force, now);
    this.loading = true;
    cx.spawn(async (cx) => this.performRefresh(cwd, on, request, context, cx));
  }

  isCurrentDiff(context, mode, seq) {
    return this.current(context) && this.viewMode === mode && this.diffSeq === seq;
  }

  async readDiffLines(file, path, root, on) {
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) return ["Cannot preview this file (binary, too large, or unreadable)"];
      if (text.includes("\0")) return ["Binary file · no text diff"];
      file.add = countLines(text);
      return [`@@ -0,0 +1,${file.add} @@`, ...takeLines(text.slice(0, 400000), 1499).map(l => `+${l}`)];
    }
    const r = await exec("git", [...READ, "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
    if (r.code !== 0) throw new Error(r.stderr);
    const hunk = takeLines(r.stdout, 1500, "@@");
    if (hunk !== null) return hunk;
    return [file.binary ? "Binary file changed" : "No text diff available"];
  }

  async load(path, context, seq = this.diffSeq) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    const lines = await this.readDiffLines(file, path, root, on);
    if (this.isCurrentDiff(context, "changes", seq) && this.open === path) {
      this.setLines(lines.slice(0, 1500).map(clipLine));
    }
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    let longest = 0, maxNum = 0;
    for (const row of this.rows) {
      const cols = displayColumns(row.text);
      if (cols > longest) longest = cols;
      if (row.number && row.number > maxNum) maxNum = row.number;
    }
    this.longest = longest;
    this.gutterChars = Math.max(4, String(maxNum).length);
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const context = this.context;
    const seq = (this.diffSeq = (this.diffSeq || 0) + 1);
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context, seq); }
      catch (e) { if (this.current(context) && this.open === path && this.viewMode === "changes" && this.diffSeq === seq) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  async loadCommitsList(git) {
    const logRes = await git(["log", "-n", "20", "--pretty=format:%H%x09%h%x09%s%x09%ar"]).catch(() => null);
    if (logRes?.code !== 0) return [];
    return logRes.stdout.split(/\r?\n/).filter(Boolean).map(line => {
      const [hash, short, subject, ago] = line.split("\t");
      return { hash, short, subject, ago };
    });
  }

  async loadSyncInfo(git, includeCommits = false) {
    const [headRes, countRes, stashRes, commits] = await Promise.all([
      git(["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => null),
      git(["rev-list", "--left-right", "--count", "@{u}...HEAD"]).catch(() => null),
      git(["stash", "list"]).catch(() => null),
      includeCommits ? this.loadCommitsList(git) : Promise.resolve(undefined),
    ]);
    const hasHead = headRes?.code === 0;
    const rawBranch = hasHead ? headRes.stdout.trim() : "";
    const branch = rawBranch && rawBranch !== "HEAD" ? rawBranch : null;
    const stashCount = stashRes?.code === 0 ? stashRes.stdout.split(/\r?\n/).filter(Boolean).length : 0;
    if (countRes?.code !== 0) return { hasHead, branch, ahead: 0, behind: 0, hasUpstream: false, stashCount, commits };
    const [behindStr, aheadStr] = countRes.stdout.trim().split(/\s+/);
    return {
      hasHead,
      branch,
      behind: Number(behindStr) || 0,
      ahead: Number(aheadStr) || 0,
      hasUpstream: true,
      stashCount,
      commits,
    };
  }

  setNotice(text, level = "success", durationMs = 2500) {
    this.notice = { text, level, until: Date.now() + durationMs };
  }

  async execGitCommands(commands, label, root, on) {
    for (const args of commands) {
      const r = await exec("git", gitActionArgs(args), { cwd: root, on });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${label} failed`).trim());
    }
  }

  runGitAction(kind, label, commands, okText, cx) {
    if (!this.root || this.busy || this.loading || this.context?.key !== key()) return;
    const root = this.root, on = this.on, context = this.context;
    this.busy = true;
    this.action = kind;
    this.note = null;
    this.notice = null;
    cx.spawn(async (cx) => {
      try {
        await this.execGitCommands(commands, label, root, on);
        if (this.current(context)) {
          if (kind === "commit") { this.message = ""; this.input.set_value(""); }
          this.setNotice(okText, "success", 2500);
        }
      } catch (e) {
        if (this.current(context)) this.note = `${label} failed: ${String(e.message || e).split(/\r?\n/)[0]}`;
      } finally {
        if (this.context === context) {
          this.busy = false;
          this.action = null;
          this.refresh(cx, true);
        }
        cx.notify();
      }
    });
    cx.notify();
  }

  commit(cx) {
    if (this.files.some(f => f.status === "U")) {
      this.note = "Resolve merge conflicts before committing";
      cx?.notify?.();
      return;
    }
    const message = this.message.trim();
    if (!message) return;
    const stagedCount = this.files.filter(f => f.staged).length;
    const cmds = stagedCount > 0 ? [["commit", "-m", message]] : [["add", "-A"], ["commit", "-m", message]];
    this.runGitAction("commit", "Commit", cmds, "Committed", cx);
  }

  toggleStage(file, cx) {
    if (file.staged) {
      const cmd = this.hasHead ? ["reset", "HEAD", "--", file.path] : ["rm", "--cached", "-f", "--", file.path];
      this.runGitAction("unstage", "Unstage", [cmd], "Unstaged", cx);
      return;
    }
    this.runGitAction("stage", "Stage", [["add", "--", file.path]], "Staged", cx);
  }

  discardFile(file, cx) {
    if (this.busy || this.loading) return;
    if (this.confirmDiscard !== file.path) {
      this.confirmDiscard = file.path;
      this.confirmDiscardUntil = Date.now() + 4000;
      cx.notify();
      return;
    }
    this.confirmDiscard = null;
    this.confirmDiscardUntil = 0;
    const cmds = discardCommands(file, this.hasHead);
    this.runGitAction("discard", "Discard", cmds, "Discarded", cx);
  }

  stageAll(cx) {
    this.runGitAction("stage", "Stage all", [["add", "-A"]], "Staged all", cx);
  }

  unstageAll(cx) {
    if (this.files.some(f => f.status === "U")) {
      this.note = "Resolve merge conflicts before unstaging all";
      cx?.notify?.();
      return;
    }
    const cmd = this.hasHead ? ["reset", "HEAD", "--", "."] : ["rm", "-r", "--cached", "-f", "."];
    this.runGitAction("unstage", "Unstage all", [cmd], "Unstaged all", cx);
  }

  stashChanges(cx) {
    this.runGitAction("stash", "Stash", [["stash", "push", "-u"]], "Stashed", cx);
  }

  popStash(cx) {
    this.runGitAction("pop", "Stash pop", [["stash", "pop"]], "Popped stash", cx);
  }

  pickDefaultHistoryCommit(cx) {
    if (!this.commits.length) return false;
    const keep = this.selectedCommit && this.commits.some(c => c.hash === this.selectedCommit);
    const target = keep ? this.selectedCommit : this.commits[0].hash;
    this.pickCommit(target, cx);
    return true;
  }

  loadHistoryCommits(cx) {
    if (!this.root || this.loadingCommits) return;
    const root = this.root, on = this.on, context = this.context;
    const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
    this.loadingCommits = true;
    cx.spawn(async cx => {
      try {
        const commits = await this.loadCommitsList(git);
        if (!this.current(context)) return;
        this.commits = commits;
        this.commitsLoaded = true;
        if (this.viewMode === "history" && this.pickDefaultHistoryCommit(cx)) return;
      } finally {
        if (this.context === context) this.loadingCommits = false;
        cx.notify();
      }
    });
  }

  setViewMode(mode, cx) {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.note = null;
    this.setLines([]);
    const seq = (this.diffSeq = (this.diffSeq || 0) + 1);
    if (mode === "history") {
      if (!this.commitsLoaded) {
        this.loadHistoryCommits(cx);
        cx.notify();
        return;
      }
      if (this.pickDefaultHistoryCommit(cx)) return;
    }
    if (mode === "changes" && this.open) {
      const context = this.context;
      cx.spawn(async cx => {
        try { await this.load(this.open, context, seq); }
        catch { /* ignore */ }
        cx.notify();
      });
    }
    cx.notify();
  }

  pickCommit(hash, cx) {
    this.selectedCommit = hash;
    this.setLines([]);
    this.note = null;
    const root = this.root, on = this.on, context = this.context;
    const seq = (this.diffSeq = (this.diffSeq || 0) + 1);
    if (!root || !hash) { cx.notify(); return; }
    cx.spawn(async cx => {
      try {
        const r = await exec("git", [...READ, "show", "--no-ext-diff", "--no-textconv", "--no-color", "--stat", "-p", hash], { cwd: root, on });
        if (!this.isCurrentDiff(context, "history", seq) || this.selectedCommit !== hash) return;
        if (r.code !== 0) throw new Error(r.stderr || "Cannot load commit");
        this.setLines(takeLines(r.stdout, 1500).map(clipLine));
      } catch (e) {
        if (this.isCurrentDiff(context, "history", seq) && this.selectedCommit === hash) {
          this.note = `Cannot load commit: ${String(e.message || e).split(/\r?\n/)[0]}`;
        }
      } finally {
        cx.notify();
      }
    });
    cx.notify();
  }

  fetchRepo(cx) {
    this.runGitAction("fetch", "Fetch", [["fetch", "--prune"]], "Fetched", cx);
  }

  pullRepo(cx) {
    this.runGitAction("pull", "Pull", [["pull", "--ff-only"]], "Pulled", cx);
  }

  pushRepo(cx) {
    const cmd = this.hasUpstream || !this.branch ? ["push"] : ["push", "-u", "origin", this.branch];
    this.runGitAction("push", "Push", [cmd], "Pushed", cx);
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  syncButton(id, label, active, highlight, onClick, t) {
    let bg = t.raised;
    let fg = t.dim;
    let border = t.border;
    if (active) {
      fg = t.foreground;
      if (highlight) {
        bg = t.solid;
        fg = t.solid_foreground;
        border = t.solid;
      }
    }
    return h_flex()
      .id(id)
      .h(24)
      .px(9)
      .flex_none()
      .items_center()
      .rounded(0)
      .border_1()
      .border_color(border)
      .bg(bg)
      .text_color(fg)
      .text_size(11.5)
      .when(active, el => el.cursor_pointer().hover(s => s.opacity(0.88)))
      .on_click(onClick)
      .child(label);
  }

  syncBarLabels() {
    const pullSuffix = this.behind > 0 ? ` ↓${this.behind}` : "";
    const pushSuffix = this.ahead > 0 ? ` ↑${this.ahead}` : "";
    const popSuffix = this.stashCount > 0 ? ` (${this.stashCount})` : "";
    return {
      fetchLabel: this.action === "fetch" ? "…" : "Fetch",
      pullLabel: this.action === "pull" ? "…" : `Pull${pullSuffix}`,
      pushLabel: this.action === "push" ? "…" : `Push${pushSuffix}`,
      stashLabel: this.action === "stash" ? "…" : "Stash",
      popLabel: this.action === "pop" ? "…" : `Pop${popSuffix}`,
    };
  }

  renderRefreshButton(canSync, t) {
    const spinning = Boolean(this.loading || this.busy || (this.spinUntil && Date.now() < this.spinUntil));
    const idleColor = canSync ? t.foreground : t.dim;
    const icon = spinning
      ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.foreground).spin(700)
      : div().text_size(12).text_color(idleColor).child("↻");
    return h_flex()
      .id("git-refresh")
      .w(20)
      .h(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(0)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .tooltip("Refresh")
      .when(canSync, el => el.cursor_pointer().hover(s => s.opacity(0.88)))
      .on_click((_e, cx) => {
        if (!canSync) return;
        this.spinUntil = Date.now() + 600;
        this.refresh(cx, true);
        cx.notify();
      })
      .child(icon);
  }

  renderSyncBar(t) {
    const canSync = Boolean(this.root && !this.busy && !this.loading);
    const { fetchLabel, pullLabel, pushLabel, stashLabel, popLabel } = this.syncBarLabels();
    const canStash = canSync && this.files.length > 0;
    const canPop = canSync && this.stashCount > 0;
    return h_flex()
      .flex_none()
      .px(10)
      .py(6)
      .gap(4)
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.branch ?? ""))
      .when(canStash || this.action === "stash", el => el.child(this.syncButton("git-stash", stashLabel, canStash, false, (_e, cx) => this.stashChanges(cx), t)))
      .when(canPop || this.action === "pop", el => el.child(this.syncButton("git-pop", popLabel, canPop, false, (_e, cx) => this.popStash(cx), t)))
      .child(this.syncButton("git-fetch", fetchLabel, canSync, false, (_e, cx) => this.fetchRepo(cx), t))
      .child(this.syncButton("git-pull", pullLabel, canSync, this.behind > 0, (_e, cx) => this.pullRepo(cx), t))
      .child(this.syncButton("git-push", pushLabel, canSync, this.ahead > 0, (_e, cx) => this.pushRepo(cx), t));
  }

  renderFeedback(t) {
    if (this.note) return div().px(10).pb(6).text_size(11).text_color(t.ansi1).child(this.note);
    if (this.notice) return div().px(10).pb(6).text_size(11).text_color(t.ansi2).child(this.notice.text);
    return null;
  }

  emptyStateText() {
    if (this.error) return this.error;
    if (this.loading) return "Loading changes…";
    if (this.root) return "No uncommitted changes";
    return "No folder";
  }

  renderModeToggle(t, id, label, mode) {
    const active = this.viewMode === mode;
    return div().id(id).px(6).h(20).flex_none().flex().items_center().rounded(0).text_size(11).cursor_pointer()
      .border_1().border_color(active ? t.accent : t.border)
      .bg(active ? t.solid : t.raised)
      .text_color(active ? t.solid_foreground : t.muted)
      .on_click((_e, cx) => this.setViewMode(mode, cx))
      .child(label);
  }

  renderHeader(t, bare, add, del) {
    const canSync = Boolean(this.root && !this.busy && !this.loading);
    return h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(6).items_center()
      .when(bare, el => el.text_size(12.5))
      .when(!bare, el => el.border_b(1).border_color(t.border))
      .child(this.renderModeToggle(t, "mode-changes", "Changes", "changes"))
      .child(this.renderModeToggle(t, "mode-history", "History", "history"))
      .when(this.viewMode === "changes", el => el
        .child(div().px(5).py(1).rounded(0).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length}`)))
      .child(div().flex_1())
      .when(this.viewMode === "changes", el => el
        .child(div().text_size(11).text_color(t.ansi2).child(`+${add}`))
        .child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
      .child(this.renderRefreshButton(canSync, t));
  }

  renderListSubheader(t) {
    const count = this.files.length;
    const allStaged = count > 0 && this.files.every(f => f.staged);
    const bulkLabel = allStaged ? "− All" : "+ All";
    const bulkAction = (_e, cx) => allStaged ? this.unstageAll(cx) : this.stageAll(cx);
    const noun = count === 1 ? "file" : "files";
    return h_flex().h(24).flex_none().px(14).gap(6).items_center().border_t(1).border_color(t.border).bg(t.raised)
      .child(div().flex_1().text_size(10.5).text_color(t.dim).child(`${count} ${noun}`))
      .when(!this.busy, el => el
        .child(div().id("git-stage-all").px(6).h(17).flex().items_center().rounded(0).cursor_pointer()
          .text_size(10.5).text_color(t.muted).hover(s => s.text_color(t.foreground))
          .on_click(bulkAction)
          .child(bulkLabel)));
  }

  renderHistoryRow(c, t) {
    const selected = this.selectedCommit === c.hash;
    return h_flex().id(`commit-${c.hash}`).h(28).flex_none().px(8).gap(8).items_center().rounded(0).cursor_pointer()
      .when(selected, e => e.bg(t.selected))
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.pickCommit(c.hash, cx))
      .child(div().w(56).flex_none().text_size(11).text_color(t.ansi4).child(c.short))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(c.subject))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(c.ago));
  }

  renderFileActionBtn(id, label, color, tooltip, onClick) {
    return div().id(id).px(4).h(18).flex_none().flex().items_center().rounded(0).text_size(11).text_color(color)
      .tooltip(tooltip)
      .hover(s => s.bg(theme().raised).text_color(theme().foreground))
      .cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(label);
  }

  renderFileRow(f, t) {
    const parts = f.path.split("/"), name = parts.pop();
    const dir = parts.length ? parts.join("/") + "/" : "";
    const confirming = this.confirmDiscard === f.path;
    const stageLabel = f.staged ? "−" : "+";
    const stageColor = f.staged ? t.ansi2 : t.dim;
    const discardLabel = confirming ? "Sure?" : "↺";
    const discardColor = confirming ? t.ansi1 : t.dim;
    return h_flex().id(`change-${f.path}`).h(28).flex_none().px(8).gap(6).items_center().rounded(0).cursor_pointer()
      .when(this.open === f.path, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.pick(f.path, cx))
      .child(div().w(12).flex_none().text_size(11).text_color(statusColor(f.status, t)).child(f.status))
      .when(f.staged, (e) => e.child(div().size(5).flex_none().bg(t.ansi2)))
      .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(dir)).child(div().max_w(220).min_w(0).truncate().child(name)))
      .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
      .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
      .child(this.renderFileActionBtn(`stage-${f.path}`, stageLabel, stageColor, f.staged ? "Unstage" : "Stage", (_e, cx) => this.toggleStage(f, cx)))
      .child(this.renderFileActionBtn(`discard-${f.path}`, discardLabel, discardColor, "Discard changes", (_e, cx) => this.discardFile(f, cx)));
  }

  renderCommitBar(t, enabled) {
    const stagedCount = this.files.filter(f => f.staged).length;
    let label = stagedCount > 0 ? `Commit (${stagedCount})` : "Commit";
    if (this.action === "commit") label = "Committing…";
    return h_flex().flex_none().px(10).pb(10).gap(8)
      .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(0).border_1().border_color(this.typing ? t.accent : t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
      .child(div().id("commit").h(32).px(14).flex().items_center().rounded(0)
        .bg(enabled ? t.solid : t.raised)
        .text_color(enabled ? t.solid_foreground : t.dim)
        .text_size(12)
        .when(enabled, (e) => e.cursor_pointer())
        .on_click((_e, cx) => this.commit(cx))
        .child(label));
  }

  historyEmptyText() {
    return this.loading ? "Loading commits…" : "No commits";
  }

  diffHintText(isHistory) {
    if (isHistory) {
      return !this.selectedCommit && this.commits.length > 0 ? "Select a commit to view its diff" : "";
    }
    return !this.open && this.files.length > 0 ? "Select a file to view its changes" : "";
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size;
    const add = this.files.reduce((n, f) => n + f.add, 0);
    const del = this.files.reduce((n, f) => n + f.del, 0);
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    const bare = props()?.bare === true;
    const feedback = this.renderFeedback(t);
    const isHistory = this.viewMode === "history";
    const listCount = isHistory ? this.commits.length : this.files.length;
    const listItems = isHistory
      ? this.commits.map((c) => this.renderHistoryRow(c, t))
      : this.files.map((f) => this.renderFileRow(f, t));
    const emptyMsg = isHistory ? this.historyEmptyText() : this.emptyStateText();
    const diffHint = this.diffHintText(isHistory);
    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(0).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(this.renderHeader(t, bare, add, del))
      .when(!isHistory && this.files.length > 0, el => el.child(this.renderListSubheader(t)))
      .child(div().flex_1().min_h(44).max_h(listCount * 28 + 12).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6)
          .children(listItems)
          .when(!listCount, (e) => e.child(div().p(8).text_color(t.dim).child(emptyMsg))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(!isHistory && this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full())))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(Boolean(diffHint), (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child(diffHint))))
      .when(Boolean(feedback), (e) => e.child(feedback))
      .child(this.renderSyncBar(t))
      .when(!isHistory, (e) => e.child(this.renderCommitBar(t, enabled)));
  }
}
