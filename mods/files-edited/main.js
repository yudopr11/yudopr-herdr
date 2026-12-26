// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, Input, InputState, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, props, openOverlay, notify, appHome } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();
const menuBus = globalThis[Symbol.for("herdr.filesMenu.v1")] ??= new Map();

function pruneScans(now) {
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
}

function canReuseScan(scan, after, urgent) {
  if (scan?.status?.code !== 0 || Date.now() >= scan.pollAt) return false;
  return scan.started >= after || (!urgent && Date.now() < scan.watchAt);
}

function shouldStartScan(scan, { after, visiting, urgent }) {
  if (canReuseScan(scan, after, urgent)) return false;
  const pending = scan && !scan.pollAt && !scan.task.is_done();
  if (!pending) return true;
  return Boolean(visiting && scan.started !== undefined && scan.started < after);
}

function startRepoScan(repo, root, on, allowInactive, cx) {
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
  return next;
}

async function repoStatus(root, on, opts, cx, current) {
  const repo = JSON.stringify([on, root]);
  pruneScans(Date.now());
  while (current()) {
    let scan = scans.get(repo);
    if (shouldStartScan(scan, opts)) {
      if (!opts.allowInactive && window()?.active === false) return null;
      scan = startRepoScan(repo, root, on, opts.allowInactive, cx);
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
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  let on = space?.machine ?? null;
  if (f?.pane === null) {
    on = f.terminal?.includes("/") ? f.terminal.split("/")[0] : null;
  }
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${/[\\/]$/.test(root) ? root : root + "/"}${path}`;
const normPath = p => p.replaceAll("\\", "/").replace(/\/+$/, "").replace(/^([A-Z]):\//, (_m, d) => `${d.toLowerCase()}:/`);

export function branchMenuLayout({ branchCount, branchError, branchLoading }) {
  const showLoading = branchLoading && !branchCount;
  const showEmpty = !branchLoading && !branchCount && !branchError;
  const errorH = branchError ? branchError.split(/\r?\n/).length * 18 + 8 : 0;
  const statusH = showLoading || showEmpty ? 24 : 0;
  const rowsH = branchCount * 26 + errorH + statusH;
  const maxH = 360;
  const contentH = Math.max(34, rowsH + 9);
  return {
    height: Math.min(contentH, maxH),
    scrollable: contentH > maxH || Boolean(branchError),
    showLoading,
    showEmpty,
  };
}

const markForEntry = xy => {
  if (xy === "??") return "U";
  if (xy.includes("U") || xy === "AA" || xy === "DD") return "C";
  if (xy.includes("D")) return "D";
  if (xy[0] === "A") return "A";
  if (xy[0] === "M" && xy[1] === " ") return "S";
  return "M";
};

const MARK_LABEL = { U: "U", A: "A", S: "M", M: "M", D: "D", C: "C" };
const MARK_PRIORITY = { U: 1, A: 2, S: 3, M: 4, D: 5, C: 6 };

const markColor = (mark, t) => {
  if (mark === "U") return t.ansi2;
  if (mark === "A") return t.ansi6;
  if (mark === "S") return t.ansi4;
  if (mark === "D" || mark === "C") return t.ansi1;
  return t.ansi3;
};

function buildGitMarks(root, stdout) {
  const marks = {};
  const dirMarks = {};
  const normRoot = normPath(root);
  const entries = stdout.split("\0").filter(Boolean).slice(0, TOTAL);
  for (const entry of entries) {
    const rel = entry.slice(3).replaceAll("\\", "/");
    const mark = markForEntry(entry.slice(0, 2));
    marks[normPath(under(normRoot, rel))] = mark;
    const prio = MARK_PRIORITY[mark] ?? 0;
    const parts = rel.split("/");
    let cur = normRoot;
    for (let i = 0; i < parts.length - 1; i++) {
      cur = `${cur}/${parts[i]}`;
      const existing = dirMarks[cur];
      if (!existing || prio > (MARK_PRIORITY[existing] ?? 0)) dirMarks[cur] = mark;
    }
  }
  return { marks, dirMarks };
}

export function parseIgnoredOutput(stdout) {
  const ignored = new Set();
  if (!stdout) return ignored;
  for (const raw of stdout.split("\n")) {
    const cleaned = raw.replace(/\r$/, "").replaceAll("\\", "/").replace(/\/+$/, "");
    if (cleaned) ignored.add(cleaned);
  }
  return ignored;
}

export function chunkIgnorePaths(paths, maxChars = 6000, maxItems = 200) {
  const chunks = [];
  let current = [];
  let chars = 0;
  for (const path of paths) {
    const cost = path.length + 1;
    if (current.length && (current.length >= maxItems || chars + cost > maxChars)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(path);
    chars += cost;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

async function checkIgnoredPaths(root, on, entriesByFolder) {
  const candidates = [];
  for (const [prefix, list] of entriesByFolder) {
    for (const entry of list ?? []) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      candidates.push(entry.dir ? `${rel}/` : rel);
    }
  }
  const ignored = new Set();
  if (!candidates.length) return ignored;
  const flags = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "check-ignore", "--"];
  const check = async paths => {
    const r = await exec("git", [...flags, ...paths], { cwd: root, on }).catch(() => null);
    if (r?.code === 0) for (const path of parseIgnoredOutput(r.stdout)) ignored.add(path);
    return r?.code;
  };
  for (const chunk of chunkIgnorePaths(candidates)) {
    if (await check(chunk) !== 128) continue;
    // One path inside a submodule or behind a symlink makes git reject the whole list: ask per folder.
    const folders = new Map();
    for (const path of chunk) {
      const folder = path.replace(/\/$/, "").split("/").slice(0, -1).join("/");
      if (!folders.has(folder)) folders.set(folder, []);
      folders.get(folder).push(path);
    }
    if (folders.size > 1) for (const paths of folders.values()) await check(paths);
  }
  return ignored;
}

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif|tiff?)$/i;
const PDF_EXT = /\.pdf$/i;
const formatBytes = bytes => {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};
const psQuote = s => s.replace(/['‘’‚‛]/g, "$&$&");
const psPath = s => s.replaceAll("/", "\\");
const isMissingSh = e => String(e).includes("cannot start sh: program not found");
const PER_FOLDER = 500, TOTAL = 5000;

let previewSeq = 0;

export function isValidEntryName(name) {
  const s = String(name ?? "").trim();
  if (!s || s === "." || s === "..") return false;
  return !/[\\/]/.test(s);
}

export function isPdfFile(path) {
  return PDF_EXT.test(path ?? "");
}

export function clampPdfPage(page, pageCount) {
  const n = Math.max(1, Math.floor(Number(page) || 1));
  return pageCount > 0 ? Math.min(n, pageCount) : n;
}

export function parsePdfRenderMeta(stdout) {
  const first = String(stdout ?? "").split(/\r?\n/).find(line => line.trim().length > 0) ?? "";
  if (!first) return { pages: 0, size: 0, stamp: null };
  const parts = first.split("|");
  const pages = Math.max(0, Number.parseInt(parts[0], 10) || 0);
  const size = Math.max(0, Number(parts[1]) || 0);
  const stamp = parts[2] ? parts[2].trim() || null : null;
  return { pages, size, stamp };
}

export function formatPdfMeta(page, pageCount, size) {
  const pageLabel = pageCount > 0 ? `Page ${page} / ${pageCount}` : `Page ${page}`;
  const sizeLabel = formatBytes(size);
  return sizeLabel ? `PDF · ${pageLabel} · ${sizeLabel}` : `PDF · ${pageLabel}`;
}

function buildWindowsPdfScript(srcPath, previewDir, dstPath, page) {
  const s = psQuote(psPath(srcPath));
  const d = psQuote(psPath(previewDir));
  const out = psQuote(psPath(dstPath));
  const pg = Math.max(1, Math.floor(Number(page) || 1));
  return [
    "$ErrorActionPreference='Stop'",
    `$src='${s}'; $dir='${d}'; $out='${out}'; $req=${pg}`,
    "if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw 'File not found' }",
    "New-Item -ItemType Directory -Force -Path $dir | Out-Null",
    "$item = Get-Item -LiteralPath $src",
    "$ppm = Get-Command pdftoppm -ErrorAction SilentlyContinue",
    "if ($ppm) {",
    "  $pages = 0; $info = Get-Command pdfinfo -ErrorAction SilentlyContinue",
    "  if ($info) { $m = (& $info.Source $src 2>$null | Select-String -Pattern '^Pages:\\s*(\\d+)' | Select-Object -First 1); if ($m) { $pages = [int]$m.Matches[0].Groups[1].Value } }",
    "  $pg = if ($pages -gt 0 -and $req -gt $pages) { $pages } else { $req }",
    "  $base = $out -replace '\\.png$',''",
    "  & $ppm.Source -png -r 144 -f $pg -l $pg -singlefile $src $base 2>$null",
    "  if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath ($base + '.png'))) { '{0}|{1}|{2}:{1}' -f $pages, $item.Length, $item.LastWriteTimeUtc.Ticks; exit 0 }",
    "}",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$asTaskG = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]",
    "$asTaskA = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and -not $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]",
    "function Await($op, $t) { $task = $asTaskG.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(); $task.Result }",
    "function AwaitAction($op) { $task = $asTaskA.Invoke($null, @($op)); $task.Wait() }",
    "[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]",
    "[void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]",
    "[void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]",
    "[void][Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]",
    "$sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($src)) ([Windows.Storage.StorageFile])",
    "$doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($sf)) ([Windows.Data.Pdf.PdfDocument])",
    "$pages = [int]$doc.PageCount",
    "if ($pages -lt 1) { throw 'Empty PDF' }",
    "$pg = if ($req -gt $pages) { $pages } else { $req }",
    "$page = $doc.GetPage([uint32]($pg - 1))",
    "$stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream",
    "$opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions",
    "$opts.DestinationWidth = [uint32]([Math]::Max(300, [Math]::Min(1400, [Math]::Round($page.Size.Width * 1.5))))",
    "AwaitAction ($page.RenderToStreamAsync($stream, $opts))",
    "$stream.Seek(0)",
    "$dr = New-Object Windows.Storage.Streams.DataReader($stream)",
    "$sz = [uint32]$stream.Size",
    "[void](Await ($dr.LoadAsync($sz)) ([uint32]))",
    "$bytes = New-Object byte[] $sz",
    "$dr.ReadBytes($bytes)",
    "[System.IO.File]::WriteAllBytes($out, $bytes)",
    "$page.Dispose(); $stream.Dispose()",
    "if (-not (Test-Path -LiteralPath $out -PathType Leaf) -or (Get-Item -LiteralPath $out).Length -eq 0) { throw 'Render produced empty image' }",
    "'{0}|{1}|{2}:{1}' -f $pages, $item.Length, $item.LastWriteTimeUtc.Ticks",
  ].join("\n");
}

const UNIX_LOCAL_PDF_SH = [
  'set -e',
  'dir="$1"; src="$2"; out="$3"; req="$4"',
  '[ -f "$src" ] || { echo "File not found" >&2; exit 1; }',
  'mkdir -p "$dir"',
  'sz="$(wc -c < "$src" | tr -d " ")"',
  'st="$(stat -c "%Y:%s" "$src" 2>/dev/null || stat -f "%m:%z" "$src" 2>/dev/null || true)"',
  'pages=0',
  'if command -v pdfinfo >/dev/null 2>&1; then pages="$(pdfinfo "$src" 2>/dev/null | awk \'/^Pages:/{print $2; exit}\')"; fi',
  'if [ -z "$pages" ] || [ "$pages" = "0" ]; then if command -v mutool >/dev/null 2>&1; then pages="$(mutool info "$src" 2>/dev/null | awk \'/^Pages:/{print $2; exit}\')"; fi; fi',
  'pages="${pages:-0}"',
  'pg="$req"; if [ "$pages" -gt 0 ] 2>/dev/null && [ "$pg" -gt "$pages" ] 2>/dev/null; then pg="$pages"; fi',
  'if command -v pdftoppm >/dev/null 2>&1; then base="${out%.png}"; pdftoppm -png -r 144 -f "$pg" -l "$pg" -singlefile "$src" "$base" >/dev/null 2>&1; [ -f "$base.png" ] && [ "$base.png" != "$out" ] && mv -f "$base.png" "$out" || true',
  'elif command -v mutool >/dev/null 2>&1; then mutool draw -F png -r 144 -o "$out" "$src" "$pg" >/dev/null 2>&1',
  'elif command -v gs >/dev/null 2>&1; then gs -q -dNOPAUSE -dBATCH -sDEVICE=png16m -r144 -dFirstPage="$pg" -dLastPage="$pg" -sOutputFile="$out" "$src"',
  'else echo "NO_RENDERER" >&2; exit 2; fi',
  '[ -s "$out" ] || { echo "Render produced empty image" >&2; exit 1; }',
  'printf "%s|%s|%s\\n" "$pages" "$sz" "$st"',
].join("\n");

const UNIX_REMOTE_PDF_SH = [
  'set -e',
  'src="$1"; req="$2"',
  '[ -f "$src" ] || { echo "File not found" >&2; exit 1; }',
  'tmp="$(mktemp "${TMPDIR:-/tmp}/herdr-pdf-XXXXXX")"',
  'trap \'rm -f "$tmp" "$tmp.png"\' EXIT',
  'sz="$(wc -c < "$src" | tr -d " ")"',
  'st="$(stat -c "%Y:%s" "$src" 2>/dev/null || stat -f "%m:%z" "$src" 2>/dev/null || true)"',
  'pages=0',
  'if command -v pdfinfo >/dev/null 2>&1; then pages="$(pdfinfo "$src" 2>/dev/null | awk \'/^Pages:/{print $2; exit}\')"; fi',
  'if [ -z "$pages" ] || [ "$pages" = "0" ]; then if command -v mutool >/dev/null 2>&1; then pages="$(mutool info "$src" 2>/dev/null | awk \'/^Pages:/{print $2; exit}\')"; fi; fi',
  'pages="${pages:-0}"',
  'pg="$req"; if [ "$pages" -gt 0 ] 2>/dev/null && [ "$pg" -gt "$pages" ] 2>/dev/null; then pg="$pages"; fi',
  'if command -v pdftoppm >/dev/null 2>&1; then pdftoppm -png -r 144 -f "$pg" -l "$pg" -singlefile "$src" "$tmp" >/dev/null 2>&1; out="$tmp.png"',
  'elif command -v mutool >/dev/null 2>&1; then mutool draw -F png -r 144 -o "$tmp.png" "$src" "$pg" >/dev/null 2>&1; out="$tmp.png"',
  'elif command -v gs >/dev/null 2>&1; then gs -q -dNOPAUSE -dBATCH -sDEVICE=png16m -r144 -dFirstPage="$pg" -dLastPage="$pg" -sOutputFile="$tmp.png" "$src"; out="$tmp.png"',
  'else echo "NO_RENDERER" >&2; exit 2; fi',
  '[ -s "$out" ] || { echo "Render produced empty image" >&2; exit 1; }',
  'printf "%s|%s|%s\\n" "$pages" "$sz" "$st"',
  'base64 < "$out" | tr -d "\\r\\n"; printf "\\n"',
].join("\n");

const WIN_DIR_CMD = "chcp 65001>nul&dir /a:d /b 2>nul&echo __HERDR_FILES__&dir /a:-d /b 2>nul&exit /b 0";

export function parseWindowsCmdDir(stdout) {
  const out = [];
  let inFiles = false;
  for (const raw of String(stdout ?? "").split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line) continue;
    if (!inFiles && line === "__HERDR_FILES__") { inFiles = true; continue; }
    if (line === ".git") continue;
    out.push({ name: line, dir: !inFiles });
    if (out.length > PER_FOLDER) break;
  }
  return out;
}

async function windowsDirectory(path, on) {
  const r = await exec("cmd", ["/d", "/c", WIN_DIR_CMD], { cwd: psPath(path), on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  return parseWindowsCmdDir(r.stdout);
}

async function windowsDirectories(paths, on) {
  return Promise.all(paths.map(async p => {
    try {
      return { ok: true, items: await windowsDirectory(p, on) };
    } catch (e) {
      return { ok: false, err: String(e?.message || e) };
    }
  }));
}

function parsePosixDirectories(stdout, count) {
  const fields = stdout.split("\0");
  const results = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    const tag = fields[pos++];
    if (tag === "E") {
      const err = fields[pos++] || "Cannot list this folder";
      pos++;
      results.push({ ok: false, err });
      continue;
    }
    if (tag !== "O") {
      results.push({ ok: false, err: "Cannot list this folder" });
      continue;
    }
    const items = [];
    while (pos < fields.length) {
      const kind = fields[pos++];
      if (!kind) break;
      const name = fields[pos++] ?? "";
      items.push({ name, dir: kind === "d" });
    }
    results.push({ ok: true, items });
  }
  return results;
}

async function posixDirectories(paths, on) {
  const script = 'for dir in "$@"; do if [ ! -d "$dir" ]; then printf "E\\0Cannot list this folder\\0\\0"; continue; fi; printf "O\\0"; n=0; for p in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; printf "\\0"; done';
  let r;
  try { r = await exec("sh", ["-c", script, "files", ...paths], { on }); }
  catch (e) {
    if (on && isMissingSh(e)) return windowsDirectories(paths, on);
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list folders");
  return parsePosixDirectories(r.stdout, paths.length);
}

async function directories(paths, on) {
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectories(paths, on);
  return posixDirectories(paths, on);
}

async function directory(path, on) {
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory(path, on);
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory(path, on);
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {}; this.dirMarks = {}; this.ignored = new Set(); this.branch = null;
    this.branchMenu = false; this.branches = []; this.branchLoading = false; this.branchError = null;
    this.selected = new Set(); this.anchor = null; this.cursor = null; this.visiblePaths = []; this.visibleEntries = new Map();
    this.dragActive = false; this.dragStart = null; this.dragMoved = false;
    this.marqueeStart = null; this.marqueeCurrent = null; this.rowClickedThisPress = false;
    this.handle = cx.focus_handle();
    this.deleting = false;
    this.notice = null;
    this.noticeDirty = false;
    this.pendingVisit = false;
    this.filterOpen = false;
    this.filterText = "";
    this.repoFiles = null;
    this.repoFilesLoading = false;
    this.treeScroll = ScrollHandle.new();
    this.filterInput = InputState.new({ placeholder: "Filter files…" });
    this.filterInput.on("change", (_e, innerCx) => {
      this.filterText = this.filterInput.value();
      innerCx.notify();
    });
    this.refresh(cx);
    cx.timer.every(100, cx => this.flushPending(cx));
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  hasPendingWork() {
    return Boolean(this.pendingVisit || this.notice || this.noticeDirty || this.pendingAction || this.pendingDelete);
  }

  flushNotice(cx) {
    if (this.notice && Date.now() >= this.notice.until) {
      this.notice = null;
      this.noticeDirty = false;
      cx.notify();
    } else if (this.noticeDirty) {
      this.noticeDirty = false;
      cx.notify();
    }
  }

  flushPending(cx, checkLocation = false) {
    if (!this.hasPendingWork() && !checkLocation) return false;
    if (this.pendingVisit || (checkLocation && key() !== this.context?.key)) {
      this.pendingVisit = false;
      this.refresh(cx);
      return true;
    }
    this.flushNotice(cx);
    if (this.pendingAction && !this.deleting) {
      const action = this.pendingAction;
      this.pendingAction = null;
      this.runPendingAction(action, cx);
      return true;
    }
    if (this.pendingDelete && !this.deleting) {
      const items = this.pendingDelete;
      this.pendingDelete = null;
      this.deleteSelected(items, cx);
      return true;
    }
    return false;
  }

  runPendingAction(action, cx) {
    const map = {
      "new-file": () => this.createNewFile(action.dir, action.name, cx, action.target),
      "new-folder": () => this.createNewFolder(action.dir, action.name, cx, action.target),
      "rename": () => this.renameItem(action.path, action.name, cx, action.target),
      "open": () => this.show(action.path, cx),
      "toggle": () => this.toggle(action.path, cx),
      "select-all": () => this.selectAllPreview(cx),
      "copy-paths": () => this.copyPaths(action.items, action.relative, cx),
      "copy-text": () => {
        cx.write_to_clipboard(action.text);
        this.showNotice(action.notice, "success", action.duration ?? 1400);
        cx.notify();
      },
    };
    map[action.kind]?.();
  }

  selectAllPreview(cx) {
    if (!this.code) return;
    const text = this.code.value();
    this.code.focus();
    this.code.set_selected_range({ start: 0, end: text.length });
    cx.notify();
  }

  showNotice(text, level = "success", durationMs = 1500) {
    this.notice = { text, level, until: Date.now() + durationMs };
    this.noticeDirty = true;
  }

  refreshIfDue(cx) {
    if (this.flushPending(cx, true)) return;
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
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

  current(context) {
    return this.context === context && key() === context.key;
  }

  storeFolderEntries(path, entries, context) {
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    let entries;
    try {
      entries = await directory(path ? under(root, path) : root, on);
    } catch (e) {
      if (path) {
        this.folders.delete(path);
        this.entries.delete(path);
        notify({ title: "Cannot open folder", body: String(e.message || e).split(/\r?\n/)[0], level: "warning", timeout: 3000 });
        return;
      }
      throw e;
    }
    this.storeFolderEntries(path, entries, context);
  }

  async loadFoldersBatch(targets, context) {
    if (targets.length <= 1) {
      if (targets.length === 1) await this.loadFolder(targets[0], context);
      return;
    }
    const { on, cwd: root } = context;
    const fullPaths = targets.map(p => p ? under(root, p) : root);
    const results = await directories(fullPaths, on);
    if (!this.current(context)) return;
    for (let i = 0; i < targets.length; i++) {
      const path = targets[i], res = results[i];
      if (!res?.ok) {
        if (!path) throw new Error(res?.err || "Cannot list this folder");
        this.folders.delete(path);
        this.entries.delete(path);
        notify({ title: "Cannot open folder", body: String(res?.err || "Cannot list this folder").split(/\r?\n/)[0], level: "warning", timeout: 3000 });
        continue;
      }
      let items = [];
      if (Array.isArray(res.items)) items = res.items;
      else if (res.items) items = [res.items];
      this.storeFolderEntries(path, items, context);
    }
  }

  resetForVisit(next, cwd, on, cx) {
    if (this.context) {
      const draft = this.file && this.fileDirty && this.code
        ? { path: this.file, value: this.code.value(), original: this.fileOriginal, mdRaw: this.mdRaw }
        : null;
      this.saved.set(this.context.key, { folders: this.folders, file: this.file, draft });
      this.context.watch?.pending?.cancel();
    }
    const saved = this.saved.get(next);
    this.context = { key: next, cwd, on, dirtyAt: 0 };
    this.root = cwd;
    this.on = on;
    this.entries = new Map();
    this.folders = new Set(saved?.folders);
    this.pending = new Set();
    this.marks = {};
    this.dirMarks = {};
    this.ignored = new Set();
    this.branch = null;
    this.branchMenu = false;
    this.branches = [];
    this.branchLoading = false;
    this.branchError = null;
    this.repoFiles = null;
    this.repoFilesLoading = false;
    this.selected = new Set();
    this.anchor = null;
    this.cursor = null;
    this.visiblePaths = [];
    this.visibleEntries = new Map();
    this.dragActive = false;
    this.dragStart = null;
    this.dragMoved = false;
    this.deleting = false;
    this.show(null);
    this.error = null;
    this.limited = false;
    this.loading = false;
    if (saved?.file) {
      const draft = saved.draft?.path === saved.file ? saved.draft : null;
      this.show(saved.file, cx, draft);
    }
  }

  async fetchBranch(root, on) {
    const flags = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
    const headRes = await exec("git", [...flags, "branch", "--show-current"], { cwd: root, on }).catch(() => null);
    if (headRes?.code !== 0) return null;
    const named = headRes.stdout.trim();
    if (named) return named;
    const shaRes = await exec("git", [...flags, "rev-parse", "--short", "HEAD"], { cwd: root, on }).catch(() => null);
    if (shaRes?.code === 0 && shaRes.stdout.trim()) return `@${shaRes.stdout.trim()}`;
    return null;
  }

  async loadGitState(cwd, on, request, context, dirtyAtListing, cx) {
    let root = context.repoRoot;
    if (root === undefined) {
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
      if (!this.current(context)) return null;
      root = top?.code === 0 ? top.stdout.trim() : null;
      context.repoRoot = root;
    }
    if (!root) {
      context.watchAt = Date.now();
      return { marks: {}, dirMarks: {}, branch: null, repoRoot: null, covered: dirtyAtListing };
    }
    const [branch, scan] = await Promise.all([
      this.fetchBranch(root, on),
      repoStatus(root, on, request, cx, () => this.context === context),
    ]);
    if (!scan || !this.current(context)) return null;
    context.lastStatus = scan.started;
    context.pollAt = scan.pollAt;
    context.watchAt = scan.watchAt;
    const covered = Math.min(dirtyAtListing, scan.started);
    if (request.urgent && request.after > scan.started) context.catchUp = true;
    const { marks, dirMarks } = scan.status?.code === 0
      ? buildGitMarks(root, scan.status.stdout)
      : { marks: {}, dirMarks: {} };
    return { marks, dirMarks, branch, repoRoot: root, covered };
  }

  prepareRefreshRequest(context, visiting, now) {
    const hadDirty = context.dirtyAt > 0;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
      dirty: hadDirty || visiting || context.catchUp,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    return request;
  }

  async performRefresh(cwd, on, request, context, cx) {
    try {
      this.watch(cwd, context, cx);
      const dirtyAtListing = context.dirtyAt;
      const idleWatchedPoll = Boolean(context.watch) && !request.dirty && this.entries.has("");
      if (!idleWatchedPoll) {
        const targets = ["", ...this.folders];
        await this.loadFoldersBatch(targets, context);
        if (!this.current(context)) return;
      }
      const git = await this.loadGitState(cwd, on, request, context, dirtyAtListing, cx);
      if (!git || !this.current(context)) return;
      if (context.dirtyAt <= git.covered) context.dirtyAt = 0;
      this.marks = git.marks;
      this.dirMarks = git.dirMarks;
      this.branch = git.branch;
      this.repoRoot = git.repoRoot;
      const ok = await this.refreshIgnored(cwd, on, git.repoRoot, idleWatchedPoll, context);
      if (!ok) return;
      this.error = null;
      if (!idleWatchedPoll) this.refreshOpenFile(context, cwd, on, cx);
    } catch (e) {
      if (this.current(context)) this.error = String(e);
    } finally {
      if (this.context === context) this.loading = false;
      cx.notify();
    }
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) this.resetForVisit(next, cwd, on, cx);
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    const request = this.prepareRefreshRequest(context, visiting, now);
    this.loading = true;
    this.limited = false;
    cx.spawn(cx => this.performRefresh(cwd, on, request, context, cx));
  }

  async refreshIgnored(cwd, on, repoRoot, idleWatchedPoll, context) {
    if (!repoRoot) {
      this.ignored = new Set();
      return true;
    }
    if (idleWatchedPoll && this.ignored) return true;
    const checked = new Set(this.entries.keys());
    const nextIgnored = await checkIgnoredPaths(cwd, on, this.entries);
    if (!this.current(context)) return false;
    // A folder opened while git was running did its own check: keep that result.
    for (const path of this.ignored ?? []) {
      if (!checked.has(path.split("/").slice(0, -1).join("/"))) nextIgnored.add(path);
    }
    this.ignored = nextIgnored;
    return true;
  }

  async loadAndCheckFolder(path, context, cx) {
    await this.loadFolder(path, context);
    if (!this.current(context)) return;
    cx?.notify?.();
    if (!this.repoRoot || this.isPathIgnored(path)) return;
    const items = this.entries.get(path) ?? [];
    const extra = await checkIgnoredPaths(this.root, this.on, new Map([[path, items]]));
    if (!this.current(context) || !extra.size) return;
    this.ignored ??= new Set();
    for (const p of extra) this.ignored.add(p);
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of Array.from(this.folders)) {
        if (folder === path || folder.startsWith(path + "/")) this.folders.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadAndCheckFolder(path, context, cx); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  toggleBranchMenu(cx) {
    if (this.branchMenu) {
      this.branchMenu = false;
      this.branchError = null;
      cx.notify();
      return;
    }
    if (!this.repoRoot) return;
    this.branchMenu = true;
    this.branchLoading = true;
    this.branchError = null;
    const context = this.context, root = this.repoRoot, on = this.on;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"], { cwd: root, on });
        if (!this.current(context) || !this.branchMenu) return;
        if (r.code !== 0) throw new Error(r.stderr || "Cannot list branches");
        this.branches = r.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      } catch (e) {
        if (this.current(context) && this.branchMenu) this.branchError = String(e.message || e);
      } finally {
        if (this.context === context) this.branchLoading = false;
        cx.notify();
      }
    });
  }

  switchBranch(name, cx) {
    if (!name || name === this.branch || !this.repoRoot || this.branchLoading) {
      this.branchMenu = false;
      this.branchError = null;
      cx.notify();
      return;
    }
    const context = this.context, root = this.repoRoot, on = this.on;
    this.branchLoading = true;
    this.branchError = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec("git", ["switch", name], { cwd: root, on });
        if (!this.current(context)) return;
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot switch branch").trim());
        this.branch = name;
        this.branchMenu = false;
        this.branchError = null;
        context.catchUp = true;
        context.dirtyAt = Date.now() + 1;
        this.refresh(cx);
      } catch (e) {
        if (this.current(context)) this.branchError = String(e.message || e);
      } finally {
        if (this.context === context) this.branchLoading = false;
        cx.notify();
      }
    });
  }

  isWindowsLocal() {
    return !this.on && window()?.platform === "windows" && !settings()?.wsl;
  }

  absPath(rel) {
    const full = under(this.root, rel);
    return this.isWindowsLocal() ? full.replaceAll("/", "\\") : full;
  }

  selectedList() {
    if (!this.selected.size) return [];
    const ordered = this.visiblePaths.filter(p => this.selected.has(p));
    const seen = new Set(ordered);
    for (const p of this.selected) {
      if (!seen.has(p)) ordered.push(p);
    }
    return ordered;
  }

  selectRange(fromPath, toPath, additive = false) {
    const a = this.visiblePaths.indexOf(fromPath);
    const b = this.visiblePaths.indexOf(toPath);
    if (a < 0 || b < 0) return false;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const next = additive ? new Set(this.selected) : new Set();
    for (let i = lo; i <= hi; i++) next.add(this.visiblePaths[i]);
    this.selected = next;
    return true;
  }

  actionTarget() {
    return { context: this.context, root: this.root, on: this.on, winLocal: this.isWindowsLocal() };
  }

  resolveTargetPath(rel, target) {
    const full = under(target.root, rel);
    return target.winLocal ? full.replaceAll("/", "\\") : full;
  }

  openDeleteDialog() {
    const items = this.selectedList();
    if (!items.length) return;
    const target = this.actionTarget();
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const preview = items.length <= 5
      ? items.join("\n")
      : `${items.slice(0, 5).join("\n")}\n… and ${items.length - 5} more`;
    menuBus.set(token, {
      count: items.length,
      preview,
      recycleBin: target.winLocal,
      onDelete: () => this.queueDelete(items, target),
    });
    openOverlay({
      mod: "files-menu",
      kind: "dialog",
      modal: true,
      width: 380,
      height: 170,
      props: { mode: "confirm-delete", token },
    });
  }

  queueDelete(items, target = this.actionTarget()) {
    if (!items?.length || this.deleting) return;
    this.pendingDelete = { items, target };
    this.showNotice(`Deleting ${items.length === 1 ? items[0].split(/[\\/]/).pop() : items.length + " items"}…`, "info", 4000);
  }

  moveCursor(delta, extend, cx) {
    const list = this.visiblePaths;
    if (!list.length) return;
    const current = this.cursor ?? this.anchor;
    let idx = current ? list.indexOf(current) : -1;
    if (idx < 0) idx = delta > 0 ? 0 : list.length - 1;
    else idx = Math.max(0, Math.min(list.length - 1, idx + delta));
    const target = list[idx];
    this.cursor = target;
    if (extend) {
      if (!this.anchor) this.anchor = current ?? target;
      this.selectRange(this.anchor, target, false);
    } else {
      this.selected = new Set([target]);
      this.anchor = target;
    }
    cx.notify();
  }

  handleEnterKey(cx) {
    const p = this.cursor ?? this.anchor;
    const entry = p ? this.visibleEntries.get(p) : null;
    if (!entry) return false;
    if (entry.dir) this.toggle(p, cx);
    else this.show(p, cx);
    return true;
  }

  handleRightKey(cx) {
    const p = this.cursor ?? this.anchor;
    const entry = p ? this.visibleEntries.get(p) : null;
    if (!entry?.dir) return false;
    if (!this.folders.has(p)) this.toggle(p, cx);
    else this.moveCursor(1, false, cx);
    return true;
  }

  handleLeftKey(cx) {
    const p = this.cursor ?? this.anchor;
    if (!p) return false;
    const entry = this.visibleEntries.get(p);
    if (entry?.dir && this.folders.has(p)) {
      this.toggle(p, cx);
      return true;
    }
    if (!p.includes("/")) return false;
    const parent = p.slice(0, p.lastIndexOf("/"));
    this.cursor = parent;
    this.anchor = parent;
    this.selected = new Set([parent]);
    cx.notify();
    return true;
  }

  selectAllVisible(cx) {
    this.selected = new Set(this.visiblePaths);
    if (!this.anchor && this.visiblePaths.length) this.anchor = this.visiblePaths[0];
    cx.notify();
    return true;
  }

  clearFocusSelection(cx) {
    this.branchMenu = false;
    this.selected = new Set();
    this.anchor = null;
    this.cursor = null;
    cx.notify();
    return true;
  }

  openRenameDialog() {
    const items = this.selectedList();
    if (items.length !== 1) return;
    const path = items[0];
    const target = this.actionTarget();
    const base = path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    menuBus.set(token, {
      onRename: newName => { this.pendingAction = { kind: "rename", path, name: newName, target }; },
    });
    openOverlay({
      mod: "files-menu",
      kind: "dialog",
      modal: true,
      width: 340,
      height: 150,
      props: { mode: "rename", value: base, token },
    });
  }

  async execCreateFile(full, on, winLocal = this.isWindowsLocal()) {
    const runPs = () => {
      const q = psQuote(psPath(full));
      const cmd = `$ErrorActionPreference='Stop'; if (Test-Path -LiteralPath '${q}') { throw 'Already exists' }; New-Item -ItemType File -Path '${q}' | Out-Null`;
      return exec("powershell", ["-NoProfile", "-Command", cmd], { on });
    };
    if (winLocal) return runPs();
    try {
      return await exec("sh", ["-c", 'if [ -e "$1" ] || [ -L "$1" ]; then echo "Already exists" >&2; exit 1; fi; touch -- "$1"', "files-new", full], { on });
    } catch (e) {
      if (on && isMissingSh(e)) return runPs();
      throw e;
    }
  }

  async createNewFile(parentDir, name, cx, target = this.actionTarget()) {
    if (!isValidEntryName(name)) {
      this.showNotice("Invalid file name", "error", 2500);
      cx.notify();
      return;
    }
    const rel = parentDir ? `${parentDir}/${name}` : name;
    const full = this.resolveTargetPath(rel, target);
    const { context, on } = target;
    cx.spawn(async cx => {
      try {
        const r = await this.execCreateFile(full, on, target.winLocal);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Create failed").trim());
        if (!this.current(context)) return;
        if (parentDir) this.folders.add(parentDir);
        this.repoFiles = null;
        this.selected = new Set([rel]);
        this.anchor = rel;
        this.cursor = rel;
        if (context) { context.catchUp = true; context.dirtyAt = Date.now() + 1; }
        this.showNotice(`Created ${name}`, "success", 1500);
        this.refresh(cx);
      } catch (e) {
        if (this.current(context)) this.showNotice(String(e.message || e).split(/\r?\n/)[0], "error", 3000);
      } finally {
        cx.notify();
      }
    });
  }

  async execCreateFolder(full, on, winLocal = this.isWindowsLocal()) {
    const runPs = () => {
      const q = psQuote(psPath(full));
      const cmd = `$ErrorActionPreference='Stop'; if (Test-Path -LiteralPath '${q}') { throw 'Already exists' }; New-Item -ItemType Directory -Path '${q}' | Out-Null`;
      return exec("powershell", ["-NoProfile", "-Command", cmd], { on });
    };
    if (winLocal) return runPs();
    try {
      return await exec("sh", ["-c", 'if [ -e "$1" ] || [ -L "$1" ]; then echo "Already exists" >&2; exit 1; fi; mkdir -p -- "$1"', "files-mkdir", full], { on });
    } catch (e) {
      if (on && isMissingSh(e)) return runPs();
      throw e;
    }
  }

  async createNewFolder(parentDir, name, cx, target = this.actionTarget()) {
    if (!isValidEntryName(name)) {
      this.showNotice("Invalid folder name", "error", 2500);
      cx.notify();
      return;
    }
    const rel = parentDir ? `${parentDir}/${name}` : name;
    const full = this.resolveTargetPath(rel, target);
    const { context, on } = target;
    cx.spawn(async cx => {
      try {
        const r = await this.execCreateFolder(full, on, target.winLocal);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Create folder failed").trim());
        if (!this.current(context)) return;
        if (parentDir) this.folders.add(parentDir);
        this.folders.add(rel);
        this.repoFiles = null;
        this.selected = new Set([rel]);
        this.anchor = rel;
        this.cursor = rel;
        if (context) { context.catchUp = true; context.dirtyAt = Date.now() + 1; }
        this.showNotice(`Created ${name}/`, "success", 1500);
        this.refresh(cx);
      } catch (e) {
        if (this.current(context)) this.showNotice(String(e.message || e).split(/\r?\n/)[0], "error", 3000);
      } finally {
        cx.notify();
      }
    });
  }

  async execRename(fullOld, fullNew, newName, on, winLocal = this.isWindowsLocal()) {
    const runPs = () => {
      const qOld = psQuote(psPath(fullOld));
      const qNew = psQuote(newName);
      const oldBase = fullOld.split(/[\\/]/).pop() ?? "";
      const caseOnly = oldBase !== newName && oldBase.toLowerCase() === newName.toLowerCase();
      let cmd = `$ErrorActionPreference='Stop'; Rename-Item -LiteralPath '${qOld}' -NewName '${qNew}'`;
      if (caseOnly) {
        const tmp = `${newName}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const qTmp = psQuote(tmp);
        const parent = fullOld.slice(0, Math.max(fullOld.lastIndexOf("\\"), fullOld.lastIndexOf("/")));
        const sep = fullOld.includes("\\") ? "\\" : "/";
        const qTmpFull = psQuote(psPath(`${parent}${sep}${tmp}`));
        cmd = `$ErrorActionPreference='Stop'; Rename-Item -LiteralPath '${qOld}' -NewName '${qTmp}'; Rename-Item -LiteralPath '${qTmpFull}' -NewName '${qNew}'`;
      }
      return exec("powershell", ["-NoProfile", "-Command", cmd], { on });
    };
    if (winLocal) return runPs();
    const oldBase = fullOld.split(/[\\/]/).pop() ?? "";
    const caseOnly = oldBase !== newName && oldBase.toLowerCase() === newName.toLowerCase();
    const posixScript = caseOnly
      ? 'tmp="$1.tmp-$$"; mv -- "$1" "$tmp" && mv -- "$tmp" "$2"'
      : 'if [ -e "$2" ] || [ -L "$2" ]; then echo "Already exists" >&2; exit 1; fi; mv -- "$1" "$2"';
    try {
      return await exec("sh", ["-c", posixScript, "files-mv", fullOld, fullNew], { on });
    } catch (e) {
      if (on && isMissingSh(e)) return runPs();
      throw e;
    }
  }

  updateRenamedFolders(oldRel, newRel) {
    for (const folder of Array.from(this.folders)) {
      if (folder === oldRel || folder.startsWith(oldRel + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
        this.folders.add(newRel + folder.slice(oldRel.length));
      }
    }
  }

  async renameItem(oldRel, newName, cx, target = this.actionTarget()) {
    if (!isValidEntryName(newName)) {
      this.showNotice("Invalid name", "error", 2500);
      cx.notify();
      return;
    }
    const parent = oldRel.includes("/") ? oldRel.slice(0, oldRel.lastIndexOf("/")) : "";
    const newRel = parent ? `${parent}/${newName}` : newName;
    if (newRel === oldRel) return;
    const fullOld = this.resolveTargetPath(oldRel, target);
    const fullNew = this.resolveTargetPath(newRel, target);
    const { context, on } = target;
    cx.spawn(async cx => {
      try {
        const r = await this.execRename(fullOld, fullNew, newName, on, target.winLocal);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Rename failed").trim());
        if (!this.current(context)) return;
        this.updateRenamedFolders(oldRel, newRel);
        if (this.file === oldRel) this.file = newRel;
        this.repoFiles = null;
        this.selected = new Set([newRel]);
        this.anchor = newRel;
        this.cursor = newRel;
        if (context) { context.catchUp = true; context.dirtyAt = Date.now() + 1; }
        this.showNotice("Renamed", "success", 1400);
        this.refresh(cx);
      } catch (e) {
        if (this.current(context)) this.showNotice(String(e.message || e).split(/\r?\n/)[0], "error", 3000);
      } finally {
        cx.notify();
      }
    });
  }

  loadRepoFiles(cx) {
    if (this.repoFiles || this.repoFilesLoading || !this.repoRoot || !this.root) return;
    const context = this.context, root = this.root, on = this.on;
    this.repoFilesLoading = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, on });
        if (!this.current(context) || r.code !== 0) return;
        this.repoFiles = r.stdout.split("\0").filter(Boolean);
      } catch {
        // Leave null so tree filtering still works cleanly.
      } finally {
        if (this.context === context) this.repoFilesLoading = false;
        cx.notify();
      }
    });
  }

  openFilter(cx) {
    this.filterOpen = true;
    this.repoFiles = null;
    this.loadRepoFiles(cx);
    this.filterInput.focus();
    cx.timer.after(40, () => this.filterInput?.focus());
    cx.notify();
  }

  closeFilter(cx) {
    this.filterOpen = false;
    this.filterText = "";
    this.filterInput.set_value("");
    this.handle.focus();
    cx.notify();
  }

  toggleFilter(cx) {
    if (this.filterOpen) this.closeFilter(cx);
    else this.openFilter(cx);
  }

  handleKeyDown(e, cx) {
    const mod = e.modifiers ?? {};
    const cmd = Boolean(mod.control || mod.platform);
    const shift = Boolean(mod.shift);
    const handlers = {
      down: () => { this.moveCursor(1, shift, cx); return true; },
      up: () => { this.moveCursor(-1, shift, cx); return true; },
      a: () => cmd ? this.selectAllVisible(cx) : false,
      c: () => (cmd && this.selected.size) ? (this.copySelectedPaths(false, cx), true) : false,
      f: () => cmd ? (this.toggleFilter(cx), true) : false,
      f2: () => this.selected.size === 1 ? (this.openRenameDialog(), true) : false,
      delete: () => this.selected.size ? (this.openDeleteDialog(cx), true) : false,
      escape: () => this.filterOpen ? (this.closeFilter(cx), true) : this.clearFocusSelection(cx),
      enter: () => this.handleEnterKey(cx),
      right: () => this.handleRightKey(cx),
      left: () => this.handleLeftKey(cx),
    };
    const fn = handlers[e.key];
    if (fn?.()) cx.stop_propagation();
  }

  handleRowClick(path, entry, event, cx) {
    this.handle.focus();
    if (this.dragMoved) {
      this.dragMoved = false;
      return;
    }
    const mod = event?.modifiers ?? {};
    const multi = Boolean(mod.control || mod.platform);
    const range = Boolean(mod.shift);

    if (range && this.anchor && this.selectRange(this.anchor, path, multi)) {
      this.cursor = path;
      cx.notify();
      return;
    }

    if (multi) {
      if (this.selected.has(path)) this.selected.delete(path);
      else this.selected.add(path);
      this.anchor = path;
      this.cursor = path;
      cx.notify();
      return;
    }

    this.selected = new Set([path]);
    this.anchor = path;
    this.cursor = path;
    if (entry.dir) this.toggle(path, cx);
    else if ((event?.click_count ?? 1) >= 2) this.show(path, cx);
    else cx.notify();
  }

  handleRowRightClick(path, entry, event, cx) {
    this.handle.focus();
    if (!this.selected.has(path)) {
      this.selected = new Set([path]);
      this.anchor = path;
      this.cursor = path;
    }
    this.branchMenu = false;
    cx.notify();
    const items = this.selectedList();
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const preview = items.length <= 5
      ? items.join("\n")
      : `${items.slice(0, 5).join("\n")}\n… and ${items.length - 5} more`;
    let parentDir = path;
    if (!entry.dir) {
      parentDir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    }
    const target = this.actionTarget();
    menuBus.set(token, {
      count: items.length,
      preview,
      recycleBin: target.winLocal,
      single: items.length === 1 ? { path, dir: entry.dir, open: this.folders.has(path) } : null,
      onOpen: () => { this.pendingAction = { kind: "open", path }; },
      onToggle: () => { this.pendingAction = { kind: "toggle", path }; },
      onNewFile: name => { this.pendingAction = { kind: "new-file", dir: parentDir, name, target }; },
      onNewFolder: name => { this.pendingAction = { kind: "new-folder", dir: parentDir, name, target }; },
      onRename: newName => { this.pendingAction = { kind: "rename", path, name: newName, target }; },
      onCopy: relative => { this.pendingAction = { kind: "copy-paths", items, relative }; },
      onDelete: () => this.queueDelete(items, target),
    });
    const at = event?.position ? { x: event.position.x, y: event.position.y } : "pointer";
    openOverlay({ mod: "files-menu", kind: "popup", at, frame: "none", props: { token } });
  }

  handleEmptyRightClick(event, cx) {
    this.handle.focus();
    this.selected = new Set();
    this.anchor = null;
    this.cursor = null;
    this.branchMenu = false;
    cx.notify();
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const target = this.actionTarget();
    menuBus.set(token, {
      count: 0,
      empty: true,
      single: null,
      onNewFile: name => { this.pendingAction = { kind: "new-file", dir: "", name, target }; },
      onNewFolder: name => { this.pendingAction = { kind: "new-folder", dir: "", name, target }; },
    });
    const at = event?.position ? { x: event.position.x, y: event.position.y } : "pointer";
    openOverlay({ mod: "files-menu", kind: "popup", at, frame: "none", props: { token } });
  }

  copySelectedPaths(relative, cx) {
    this.copyPaths(this.selectedList(), relative, cx);
  }

  copyPaths(items, relative, cx) {
    if (!items?.length) return;
    const text = items.map(p => relative ? p : this.absPath(p)).join("\n");
    cx.write_to_clipboard(text);
    const label = relative ? "rel path" : "path";
    const title = items.length === 1 ? `Copied ${label}` : `Copied ${items.length} ${label}s`;
    this.showNotice(title, "success", 1500);
    cx.notify();
  }

  pruneNestedTargets(targets) {
    const normalized = targets.map(p => p.replace(/[\\/]+$/, ""));
    return targets.filter((raw, i) => {
      const cur = normalized[i];
      return !normalized.some((other, j) => j !== i && (cur.startsWith(other + "/") || cur.startsWith(other + "\\")));
    });
  }

  async execDelete(targets, on, winLocal = this.isWindowsLocal()) {
    const topTargets = this.pruneNestedTargets(targets);
    const runPs = () => {
      const calls = topTargets.map(p => {
        const q = psQuote(psPath(p));
        return `if (Test-Path -LiteralPath '${q}' -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('${q}', 'OnlyErrorDialogs', 'SendToRecycleBin') } elseif (Test-Path -LiteralPath '${q}') { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${q}', 'OnlyErrorDialogs', 'SendToRecycleBin') }`;
      }).join("; ");
      const cmd = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; ${calls}`;
      return exec("powershell", ["-NoProfile", "-Command", cmd], { on });
    };
    if (winLocal) return runPs();
    try {
      return await exec("sh", ["-c", 'rm -rf -- "$@"', "files-rm", ...topTargets], { on });
    } catch (e) {
      if (on && isMissingSh(e)) return runPs();
      throw e;
    }
  }

  pruneDeleted(items) {
    for (const p of items) {
      for (const folder of Array.from(this.folders)) {
        if (folder === p || folder.startsWith(p + "/")) {
          this.folders.delete(folder);
          this.entries.delete(folder);
        }
      }
      if (this.file && (this.file === p || this.file.startsWith(p + "/"))) this.show(null);
    }
  }

  normalizeDeleteReq(req) {
    if (req && !Array.isArray(req)) {
      return { items: req.items, target: req.target ?? this.actionTarget() };
    }
    return { items: req, target: this.actionTarget() };
  }

  deleteNoticeTitle(count, winLocal) {
    if (winLocal) return count === 1 ? "Moved to Recycle Bin" : `Moved ${count} to Recycle Bin`;
    return count === 1 ? "Deleted" : `Deleted ${count} items`;
  }

  deleteSelected(req, cx) {
    const { items, target } = this.normalizeDeleteReq(req);
    if (!items?.length || this.deleting) return;
    const { context, on, winLocal } = target;
    const targets = items.map(p => this.resolveTargetPath(p, target));
    this.deleting = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await this.execDelete(targets, on, winLocal);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Delete failed").trim());
        if (!this.current(context)) return;
        this.pruneDeleted(items);
        this.repoFiles = null;
        this.selected = new Set();
        this.anchor = null;
        this.cursor = null;
        if (context) { context.catchUp = true; context.dirtyAt = Date.now() + 1; }
        this.showNotice(this.deleteNoticeTitle(items.length, winLocal), "success", 1600);
        this.refresh(cx);
      } catch (e) {
        if (this.current(context)) this.showNotice(String(e.message || e).split(/\r?\n/)[0], "error", 3200);
      } finally {
        if (this.context === context) this.deleting = false;
        cx.notify();
      }
    });
  }

  isMarkdownFile(path) {
    return /\.(md|markdown)$/i.test(path ?? "");
  }

  isImageFile(path) {
    return IMAGE_EXT.test(path ?? "");
  }

  isPdfFile(path) {
    return isPdfFile(path);
  }

  isWindowsWsl() {
    return !this.on && window()?.platform === "windows" && Boolean(settings()?.wsl);
  }

  close() {
    this.code?.release?.();
    this.code = null;
    this.filterInput?.release?.();
    this.filterInput = null;
    this.treeScroll?.release?.();
    this.treeScroll = null;
    this.context?.watch?.pending?.cancel?.();
    if (this.activeMenuToken) {
      menuBus.delete(this.activeMenuToken);
      this.activeMenuToken = null;
    }
  }

  async getFileStamp(srcPath, on = null) {
    const runPs = async () => {
      const s = psQuote(psPath(srcPath));
      const cmd = `$ErrorActionPreference='Stop'; if (Test-Path -LiteralPath '${s}' -PathType Leaf) { $i = Get-Item -LiteralPath '${s}'; '{0}:{1}' -f $i.LastWriteTimeUtc.Ticks, $i.Length }`;
      const r = await exec("powershell", ["-NoProfile", "-Command", cmd], { on });
      return r.code === 0 ? (r.stdout.trim() || null) : null;
    };
    if (!on && this.isWindowsLocal()) return runPs();
    try {
      const r = await exec("sh", ["-c", '[ -f "$1" ] || exit 0; stat -c "%Y:%s" "$1" 2>/dev/null || stat -f "%m:%z" "$1" 2>/dev/null', "files-stat", srcPath], { on });
      return r.code === 0 ? (r.stdout.trim() || null) : null;
    } catch (e) {
      if (on && isMissingSh(e)) return runPs();
      return null;
    }
  }

  async getImageStamp(srcPath) {
    return this.getFileStamp(srcPath, null);
  }

  async writeLocalPreviewBase64(previewDir, cacheName, b64) {
    const modDir = `${appHome().replace(/\\/g, "/").replace(/\/+$/, "")}/mods/files-edited`;
    const b64Path = `${modDir}/.${cacheName}.b64`;
    const dstPath = `${previewDir}/${cacheName}`;
    await writeTextFile(b64Path, b64, null);
    if (window()?.platform === "windows") {
      const d = psQuote(psPath(previewDir)), s = psQuote(psPath(b64Path)), out = psQuote(psPath(dstPath));
      const cmd = `$ErrorActionPreference='Stop'; New-Item -ItemType Directory -Force -Path '${d}' | Out-Null; try { [System.IO.File]::WriteAllBytes('${out}', [Convert]::FromBase64String([System.IO.File]::ReadAllText('${s}'))) } finally { Remove-Item -LiteralPath '${s}' -Force -ErrorAction SilentlyContinue }`;
      const r = await exec("powershell", ["-NoProfile", "-Command", cmd], { timeout: 15000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot decode PDF preview").trim());
      return;
    }
    const r = await exec("sh", ["-c", 'mkdir -p "$1" && (base64 -d < "$2" > "$3" 2>/dev/null || base64 -D < "$2" > "$3"); rc=$?; rm -f "$2"; exit $rc', "files-pdf-b64", previewDir, b64Path, dstPath], { timeout: 15000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot decode PDF preview").trim());
  }

  async stageRemotePdfPreview(srcPath, reqPage, on, previewDir, cacheName) {
    const r = await exec("sh", ["-c", UNIX_REMOTE_PDF_SH, "files-pdf-remote", srcPath, String(reqPage)], { on, timeout: 20000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot render PDF").trim());
    const lines = String(r.stdout ?? "").split(/\r?\n/);
    const meta = parsePdfRenderMeta(lines[0] ?? "");
    const b64 = lines.slice(1).join("").trim();
    if (!b64) throw new Error("Empty PDF image data");
    await this.writeLocalPreviewBase64(previewDir, cacheName, b64);
    return meta;
  }

  async stageLocalPdfPreview(srcPath, reqPage, previewDir, dstPath) {
    const r = this.isWindowsLocal()
      ? await exec("powershell", ["-NoProfile", "-Command", buildWindowsPdfScript(srcPath, previewDir, dstPath, reqPage)], { timeout: 20000 })
      : await exec("sh", ["-c", UNIX_LOCAL_PDF_SH, "files-pdf", previewDir, srcPath, dstPath, String(reqPage)], { timeout: 20000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot render PDF").trim());
    return parsePdfRenderMeta(r.stdout);
  }

  async stagePdfPreview(srcPath, page, on) {
    const reqPage = Math.max(1, Math.floor(Number(page) || 1));
    previewSeq += 1;
    const cacheName = `pdf-${Date.now()}-${previewSeq}-${reqPage}.png`;
    const rel = `mods/files-edited/.preview/${cacheName}`;
    const previewDir = `${appHome().replace(/\\/g, "/").replace(/\/+$/, "")}/mods/files-edited/.preview`;
    const dstPath = `${previewDir}/${cacheName}`;
    const meta = (on || this.isWindowsWsl())
      ? await this.stageRemotePdfPreview(srcPath, reqPage, on, previewDir, cacheName)
      : await this.stageLocalPdfPreview(srcPath, reqPage, previewDir, dstPath);
    return { rel, ...meta, page: clampPdfPage(reqPage, meta.pages) };
  }

  async extractPdfText(srcPath, on) {
    const r = await exec("pdftotext", ["-layout", srcPath, "-"], { on, timeout: 15000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "pdftotext failed").trim());
    return r.stdout ?? "";
  }

  applyPdfResult(staged) {
    this.pdfSrc = staged.rel;
    this.pdfPage = staged.page;
    this.pdfPageCount = staged.pages;
    this.pdfSize = staged.size;
    this.pdfStamp = staged.stamp;
    this.pdfMeta = formatPdfMeta(staged.page, staged.pages, staged.size);
    this.fileError = null;
    this.pdfFallbackNote = null;
  }

  applyPdfText(path, text) {
    const safe = String(text ?? "");
    const truncated = safe.length > 400000;
    const bounded = truncated ? safe.slice(0, 400000) + "\n… (file truncated)" : safe;
    this.code?.release();
    this.code = this.createEditorState(path, bounded, true);
    this.fileOriginal = safe;
    this.fileTruncated = truncated;
    this.fileDirty = false;
    this.fileError = null;
    this.pdfTextLoaded = true;
    this.pdfTextError = null;
  }

  loadPdf(path, page, context, on, cx) {
    const reqId = (this.pdfReqId = (this.pdfReqId || 0) + 1);
    const srcPath = this.absPath(path);
    this.pdfLoading = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const staged = await this.stagePdfPreview(srcPath, page, on);
        if (this.file !== path || !this.current(context) || this.pdfReqId !== reqId) return;
        this.applyPdfResult(staged);
      } catch {
        if (this.file !== path || !this.current(context) || this.pdfReqId !== reqId) return;
        if (this.pdfSrc) {
          this.showNotice("Cannot render PDF page", "error", 2500);
        } else {
          await this.fallbackPdfText(path, srcPath, context, on, reqId);
        }
      } finally {
        if (this.file === path && this.pdfReqId === reqId) this.pdfLoading = false;
        cx.notify();
      }
    });
  }

  async fallbackPdfText(path, srcPath, context, on, reqId) {
    try {
      const [text, stamp] = await Promise.all([
        this.extractPdfText(srcPath, on),
        this.getFileStamp(srcPath, on).catch(() => null),
      ]);
      if (this.file !== path || !this.current(context) || this.pdfReqId !== reqId) return;
      this.pdfRaw = true;
      this.pdfStamp = stamp;
      this.applyPdfText(path, text);
      this.pdfFallbackNote = "Text fallback · install poppler-utils (pdftoppm) for visual pages";
    } catch {
      if (this.file !== path || !this.current(context) || this.pdfReqId !== reqId) return;
      this.fileError = "Cannot preview this PDF — install poppler-utils (pdftoppm/pdftotext) or click Open";
    }
  }

  goPdfPage(nextPage, cx) {
    if (!this.file || !this.isPdfFile(this.file)) return;
    const target = clampPdfPage(nextPage, this.pdfPageCount);
    if (target === this.pdfPage && this.pdfSrc && !this.pdfLoading) return;
    this.loadPdf(this.file, target, this.context, this.on, cx);
  }

  loadPdfText(path, context, on, cx) {
    const srcPath = this.absPath(path);
    const textReqId = (this.pdfTextReqId = (this.pdfTextReqId || 0) + 1);
    this.pdfTextLoading = true;
    this.pdfTextError = null;
    cx.spawn(async cx => {
      try {
        const text = await this.extractPdfText(srcPath, on);
        if (this.file !== path || !this.current(context) || this.pdfTextReqId !== textReqId) return;
        this.applyPdfText(path, text);
      } catch {
        if (this.file !== path || !this.current(context) || this.pdfTextReqId !== textReqId) return;
        this.pdfTextError = "Text view unavailable — install poppler-utils (pdftotext)";
      } finally {
        if (this.file === path && this.pdfTextReqId === textReqId) this.pdfTextLoading = false;
        cx.notify();
      }
    });
  }

  togglePdfMode(cx) {
    if (!this.file || !this.isPdfFile(this.file)) return;
    this.pdfRaw = !this.pdfRaw;
    if (this.pdfRaw && !this.pdfTextLoaded && !this.pdfTextLoading) {
      this.loadPdfText(this.file, this.context, this.on, cx);
    }
    cx.notify();
  }

  async stageWslImagePreview(srcPath, previewDir, cacheName, rel) {
    const r = await exec("sh", ["-c", 'printf "%s|%s\\n" "$(wc -c < "$1" | tr -d " ")" "$(stat -c "%Y:%s" "$1" 2>/dev/null || true)"; base64 < "$1" | tr -d "\\r\\n"; printf "\\n"', "files-img-wsl", srcPath]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot load image").trim());
    const lines = String(r.stdout ?? "").split(/\r?\n/);
    const [lenStr, stamp] = (lines[0] ?? "").trim().split("|");
    const b64 = lines.slice(1).join("").trim();
    if (!b64) throw new Error("Empty image data");
    await this.writeLocalPreviewBase64(previewDir, cacheName, b64);
    return { rel, size: Number(lenStr), stamp: stamp || null };
  }

  async stageImagePreview(srcPath, ext) {
    previewSeq += 1;
    const cacheName = `p-${Date.now()}-${previewSeq}.${ext}`;
    const rel = `mods/files-edited/.preview/${cacheName}`;
    const previewDir = `${appHome().replace(/\\/g, "/").replace(/\/+$/, "")}/mods/files-edited/.preview`;
    const dstPath = `${previewDir}/${cacheName}`;
    if (this.isWindowsWsl()) return this.stageWslImagePreview(srcPath, previewDir, cacheName, rel);
    if (this.isWindowsLocal()) {
      const s = psQuote(srcPath), d = psQuote(previewDir), out = psQuote(dstPath);
      const cmd = `$ErrorActionPreference='Stop'; New-Item -ItemType Directory -Force -Path '${d}' | Out-Null; Copy-Item -LiteralPath '${s}' -Destination '${out}' -Force; $i = Get-Item -LiteralPath '${s}'; '{0}|{1}' -f $i.Length, $i.LastWriteTimeUtc.Ticks`;
      const r = await exec("powershell", ["-NoProfile", "-Command", cmd]);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot load image").trim());
      const [lenStr, ticks] = r.stdout.trim().split("|");
      return { rel, size: Number(lenStr), stamp: ticks ? `${ticks}:${lenStr}` : null };
    }
    const r = await exec("sh", ["-c", 'mkdir -p "$1" && cp -- "$2" "$3" && printf "%s|%s" "$(wc -c < "$2" | tr -d " ")" "$(stat -c "%Y:%s" "$2" 2>/dev/null || stat -f "%m:%z" "$2" 2>/dev/null)"', "files-img", previewDir, srcPath, dstPath]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Cannot load image").trim());
    const [lenStr, stamp] = r.stdout.trim().split("|");
    return { rel, size: Number(lenStr), stamp: stamp || null };
  }

  openExternal(path, cx) {
    if (!path || this.on) return;
    const target = this.absPath(path);
    cx.spawn(async () => {
      try {
        if (this.isWindowsLocal()) {
          await exec("powershell", ["-NoProfile", "-Command", `Start-Process -FilePath '${psQuote(target)}'`]);
        } else if (this.isWindowsWsl()) {
          const w = await exec("sh", ["-c", 'wslpath -w "$1"', "files-wslpath", target]);
          const winTarget = w.code === 0 ? w.stdout.trim() : target;
          await exec("powershell", ["-NoProfile", "-Command", `Start-Process -FilePath '${psQuote(winTarget)}'`]);
        } else {
          await exec("sh", ["-c", 'open "$1" 2>/dev/null || xdg-open "$1" >/dev/null 2>&1 &', "files-open", target]);
        }
      } catch (e) {
        this.showNotice(String(e.message || e).split(/\r?\n/)[0], "error", 3000);
      }
    });
  }

  applyImageResult(path, ext, isSvg, staged, svgText) {
    this.imageSrc = staged.rel;
    this.imageStamp = staged.stamp;
    this.fileError = null;
    const sizeLabel = formatBytes(staged.size);
    this.imageMeta = sizeLabel ? `${ext.toUpperCase()} · ${sizeLabel}` : ext.toUpperCase();
    if (isSvg && svgText !== null && !svgText.includes("\0") && !this.fileDirty) {
      const truncated = svgText.length > 400000;
      const bounded = truncated ? svgText.slice(0, 400000) + "\n… (file truncated)" : svgText;
      if (svgText !== this.fileOriginal || !this.code) {
        this.code?.release();
        this.fileOriginal = svgText;
        this.fileTruncated = truncated;
        this.code = this.createEditorState(path, bounded, truncated);
      }
    }
  }

  loadImage(path, context, root, cx) {
    const ext = (path.split(".").pop() || "png").toLowerCase();
    const isSvg = ext === "svg";
    const reqId = (this.fileReqId = (this.fileReqId || 0) + 1);
    cx.spawn(async cx => {
      try {
        const [staged, svgText] = await Promise.all([
          this.stageImagePreview(this.absPath(path), ext),
          isSvg ? readTextFile(under(root, path), { on: null }).catch(() => null) : Promise.resolve(null),
        ]);
        if (this.file !== path || !this.current(context) || this.fileReqId !== reqId) return;
        this.applyImageResult(path, ext, isSvg, staged, svgText);
      } catch {
        if (this.file === path && this.current(context) && this.fileReqId === reqId) this.fileError = "Cannot preview this image";
      } finally {
        cx.notify();
      }
    });
  }

  refreshOpenFile(context, root, on, cx) {
    const path = this.file;
    if (!path || this.fileDirty || this.fileSaving || this.fileReloading) return;
    if (this.isImageFile(path)) {
      if (on) return;
      this.refreshOpenImage(path, context, root, cx);
      return;
    }
    if (this.isPdfFile(path)) {
      this.refreshOpenPdf(path, context, on, cx);
      return;
    }
    this.refreshOpenText(path, context, root, on, cx);
  }

  async reloadPdfContent(path, srcPath, stamp, context, on) {
    if (!this.pdfSrc) {
      const text = await this.extractPdfText(srcPath, on);
      if (this.isStalePreview(path, context)) return false;
      this.pdfStamp = stamp;
      this.applyPdfText(path, text);
      return true;
    }
    const staged = await this.stagePdfPreview(srcPath, this.pdfPage || 1, on);
    if (this.isStalePreview(path, context)) return false;
    this.applyPdfResult(staged);
    if (this.pdfTextLoaded) {
      const text = await this.extractPdfText(srcPath, on).catch(() => null);
      if (!this.isStalePreview(path, context) && text !== null) this.applyPdfText(path, text);
    }
    return true;
  }

  refreshOpenPdf(path, context, on, cx) {
    if (this.pdfLoading) return;
    const srcPath = this.absPath(path);
    this.fileReloading = true;
    cx.spawn(async cx => {
      try {
        const stamp = await this.getFileStamp(srcPath, on);
        if (this.isStalePreview(path, context)) return;
        if (!stamp) {
          this.clearPreviewState("This file is no longer available");
          cx.notify();
          return;
        }
        if (stamp === this.pdfStamp) return;
        if (await this.reloadPdfContent(path, srcPath, stamp, context, on)) cx.notify();
      } catch {
        // Keep the existing PDF preview visible on transient read errors.
      } finally {
        if (this.context === context && this.file === path) this.fileReloading = false;
      }
    });
  }

  isStalePreview(path, context) {
    return this.file !== path || !this.current(context) || this.fileDirty || this.fileSaving;
  }

  clearPreviewState(message) {
    this.code?.release();
    this.code = null;
    this.mdText = null;
    this.fileOriginal = null;
    this.imageSrc = null;
    this.imageMeta = null;
    this.imageStamp = null;
    this.pdfSrc = null;
    this.pdfMeta = null;
    this.pdfStamp = null;
    this.pdfPageCount = 0;
    this.pdfRaw = false;
    this.pdfTextLoaded = false;
    this.pdfTextLoading = false;
    this.pdfTextError = null;
    this.pdfFallbackNote = null;
    this.fileError = message;
  }

  applyTextContent(path, text, on) {
    if (text === null) {
      this.clearPreviewState("This file is no longer available");
      return true;
    }
    if (text.includes("\0")) {
      this.clearPreviewState("Binary file · no text preview");
      return true;
    }
    if (text === this.fileOriginal && this.code) return false;
    const truncated = text.length > 400000;
    const bounded = truncated ? text.slice(0, 400000) + "\n… (file truncated)" : text;
    this.code?.release();
    this.fileError = null;
    this.fileOriginal = text;
    this.fileTruncated = truncated;
    if (this.isMarkdownFile(path)) this.mdText = bounded;
    this.code = this.createEditorState(path, bounded, Boolean(on) || truncated);
    return true;
  }

  refreshOpenText(path, context, root, on, cx) {
    this.fileReloading = true;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.isStalePreview(path, context)) return;
        if (this.applyTextContent(path, text, on)) cx.notify();
      } catch {
        // Keep the existing preview visible on transient read errors.
      } finally {
        if (this.file === path) this.fileReloading = false;
      }
    });
  }

  refreshOpenImage(path, context, root, cx) {
    const ext = (path.split(".").pop() || "png").toLowerCase();
    const isSvg = ext === "svg";
    const srcPath = this.absPath(path);
    this.fileReloading = true;
    cx.spawn(async cx => {
      try {
        const stamp = await this.getImageStamp(srcPath);
        if (this.isStalePreview(path, context)) return;
        if (!stamp) {
          this.clearPreviewState("This file is no longer available");
          cx.notify();
          return;
        }
        if (stamp === this.imageStamp) return;
        const [staged, svgText] = await Promise.all([
          this.stageImagePreview(srcPath, ext),
          isSvg ? readTextFile(under(root, path), { on: null }).catch(() => null) : Promise.resolve(null),
        ]);
        if (this.isStalePreview(path, context)) return;
        this.applyImageResult(path, ext, isSvg, staged, svgText);
        cx.notify();
      } catch {
        // Keep the existing image preview visible on transient read errors.
      } finally {
        if (this.file === path) this.fileReloading = false;
      }
    });
  }

  createEditorState(path, bounded, readonly) {
    const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
    const state = EditorState.new({
      language: LANG[ext] ?? ext,
      readonly,
      value: bounded,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
    if (!readonly) {
      state.on?.("change", (_e, innerCx) => {
        if (this.code !== state) return;
        this.confirmBackFile = null;
        this.confirmBackUntil = 0;
        const current = state.value();
        const dirty = current !== this.fileOriginal;
        if (this.mdText !== null) this.mdText = current;
        if (dirty !== this.fileDirty) {
          this.fileDirty = dirty;
          innerCx?.notify?.();
        }
      });
    }
    return state;
  }

  resetPreview(path) {
    this.code?.release();
    this.code = null;
    this.file = path;
    this.fileError = null;
    this.mdText = null;
    this.mdRaw = false;
    this.mdSelection = "";
    this.imageSrc = null;
    this.imageMeta = null;
    this.imageStamp = null;
    this.imageRaw = false;
    this.pdfSrc = null;
    this.pdfPage = 1;
    this.pdfPageCount = 0;
    this.pdfSize = 0;
    this.pdfMeta = null;
    this.pdfStamp = null;
    this.pdfRaw = false;
    this.pdfLoading = false;
    this.pdfTextLoaded = false;
    this.pdfTextLoading = false;
    this.pdfTextError = null;
    this.pdfFallbackNote = null;
    this.pdfReqId = (this.pdfReqId || 0) + 1;
    this.pdfTextReqId = (this.pdfTextReqId || 0) + 1;
    this.fileReqId = (this.fileReqId || 0) + 1;
    this.fileOriginal = null;
    this.fileDirty = false;
    this.fileSaving = false;
    this.fileReloading = false;
    this.fileTruncated = false;
    this.confirmBackFile = null;
    this.confirmBackUntil = 0;
  }

  loadText(path, context, root, on, cx) {
    const reqId = (this.fileReqId = (this.fileReqId || 0) + 1);
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context) || this.fileReqId !== reqId || this.fileDirty) return;
        this.applyTextContent(path, text, on);
      } catch {
        if (this.file === path && this.current(context) && this.fileReqId === reqId) {
          this.fileError = "Cannot preview this file (binary, too large, or unreadable)";
        }
      } finally {
        cx.notify();
      }
    });
  }

  show(path, cx, draft = null) {
    this.resetPreview(path);
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    if (draft) {
      this.fileOriginal = draft.original;
      this.fileDirty = true;
      this.mdRaw = Boolean(draft.mdRaw);
      if (this.isMarkdownFile(path)) this.mdText = draft.value;
      this.code = this.createEditorState(path, draft.value, Boolean(on));
      cx.notify();
      return;
    }
    if (this.isImageFile(path)) {
      if (on) { this.fileError = "Remote image preview is not available"; cx.notify(); return; }
      this.loadImage(path, context, root, cx);
      return;
    }
    if (this.isPdfFile(path)) {
      this.loadPdf(path, 1, context, on, cx);
      return;
    }
    this.loadText(path, context, root, on, cx);
  }

  applySavedState(next, context) {
    this.fileOriginal = next;
    const current = this.code?.value() ?? next;
    this.fileDirty = current !== next;
    this.confirmBackFile = null;
    this.confirmBackUntil = 0;
    if (this.mdText !== null) this.mdText = current;
    if (context) {
      context.catchUp = true;
      context.dirtyAt = Date.now() + 1;
    }
    this.showNotice("Saved", "success", 1400);
  }

  saveFile(cx) {
    if (!this.file || !this.code || this.on || this.fileTruncated || this.fileSaving) return;
    const next = this.code.value();
    const expected = this.fileOriginal;
    if (next === expected) return;
    const context = this.context;
    const targetPath = this.absPath(this.file);
    const activeFile = this.file;
    this.fileSaving = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await writeTextFile(targetPath, next, expected);
        if (this.context !== context || this.file !== activeFile) return;
        this.applySavedState(next, context);
      } catch (e) {
        if (this.context === context) {
          this.showNotice(String(e.message || e).split(/\r?\n/)[0], "error", 3200);
        }
      } finally {
        if (this.context === context && this.file === activeFile) this.fileSaving = false;
        cx.notify();
      }
    });
  }

  isPathIgnored(path) {
    if (!this.ignored?.size) return false;
    if (this.ignored.has(path)) return true;
    let idx = path.indexOf("/");
    while (idx !== -1) {
      if (this.ignored.has(path.slice(0, idx))) return true;
      idx = path.indexOf("/", idx + 1);
    }
    return false;
  }

  rowMarkStyle(entry, mark, selected, t, ignored = false) {
    const tint = mark ? markColor(mark, t) : null;
    const iconName = entry.dir ? "folder" : "file";
    let iconColor = ignored ? t.dim : t.muted;
    if (selected) iconColor = t.foreground;
    if (tint) iconColor = tint;
    let nameColor = ignored ? t.dim : t.foreground;
    if (tint) nameColor = tint;
    return { tint, iconName, iconColor, nameColor };
  }

  renderRowBadge(entry, mark, tint) {
    if (!mark) return null;
    if (entry.dir) return div().size(5).rounded(0).flex_none().bg(tint);
    return div().text_size(11).text_color(tint).child(MARK_LABEL[mark] ?? mark);
  }

  renderRow(path, entry, depth, t, prevSelected = false, nextSelected = false) {
    const open = this.folders.has(path);
    const full = normPath(under(this.root, path));
    const mark = entry.dir ? this.dirMarks[full] : this.marks[full];
    const ignored = this.isPathIgnored(path);
    const selected = this.selected.has(path);
    const { tint, iconName, iconColor, nameColor } = this.rowMarkStyle(entry, mark, selected, t, ignored);
    const chevronIcon = open ? "down" : "right";
    const chevron = entry.dir
      ? svg(`mods/files-edited/chevron-${chevronIcon}.svg`).size(12).flex_none().text_color(t.dim)
      : div().w(12).flex_none();
    const badge = this.renderRowBadge(entry, mark, tint);
    const rectBorder = this.dragActive && this.dragMoved ? t.accent : t.border;
    return h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(0).cursor_pointer()
      .when(selected, el => el.bg(t.selected).border_l(1).border_r(1).border_color(rectBorder)
        .when(!prevSelected, row => row.border_t(1))
        .when(!nextSelected, row => row.border_b(1)))
      .when(!selected, el => el.hover(s => s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => {
        this.dragActive = true;
        this.dragStart = path;
        this.dragMoved = false;
        this.rowClickedThisPress = true;
        this.handle.focus();
        cx.notify();
      })
      .on_hover((hovered, cx) => {
        if (hovered && this.dragActive && this.dragStart && this.dragStart !== path) {
          this.dragMoved = true;
          this.anchor = this.dragStart;
          this.cursor = path;
          this.selectRange(this.dragStart, path, false);
          cx.notify();
        }
      })
      .on_mouse_up("left", () => { this.dragActive = false; })
      .on_click((e, cx) => this.handleRowClick(path, entry, e, cx))
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.handleRowRightClick(path, entry, e, cx); })
      .child(chevron)
      .child(svg(`mods/files-edited/${iconName}.svg`).size(14).flex_none().text_color(iconColor))
      .child(div().flex_1().min_w(0).truncate().when(Boolean(tint || selected || ignored), el => el.text_color(nameColor)).child(entry.name))
      .when(Boolean(badge), el => el.child(badge));
  }

  matchesFilter(prefix, entry, query, cache = null) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (cache?.has(path)) return cache.get(path);
    const hit = path.toLowerCase().includes(query)
      || (entry.dir && (this.entries.get(path) ?? []).some(child => this.matchesFilter(path, child, query, cache)));
    if (cache) cache.set(path, hit);
    return hit;
  }

  collectVisibleRows(prefix, depth, out, query = "", filterCache = query ? new Map() : null) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      if (query && !this.matchesFilter(prefix, entry, query, filterCache)) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      this.visiblePaths.push(path);
      this.visibleEntries.set(path, entry);
      out.push({ path, entry, depth });
      const expand = entry.dir && (this.folders.has(path) || Boolean(query && this.entries.has(path)));
      if (expand) this.collectVisibleRows(path, depth + 1, out, query, filterCache);
    }
    return out;
  }

  rows(prefix, depth, out, t, query = "") {
    const items = this.collectVisibleRows(prefix, depth, [], query);
    for (let i = 0; i < items.length; i++) {
      const { path, entry, depth: rowDepth } = items[i];
      const prevSelected = i > 0 && this.selected.has(items[i - 1].path);
      const nextSelected = i + 1 < items.length && this.selected.has(items[i + 1].path);
      out.push(this.renderRow(path, entry, rowDepth, t, prevSelected, nextSelected));
    }
    return out;
  }

  renderFilterBar(t) {
    return h_flex().flex_none().px(8).py(5).gap(6).items_center().border_b(1).border_color(t.border).bg(t.raised)
      .on_key_down((e, cx) => {
        const mod = e.modifiers ?? {};
        if (e.key === "escape" || (e.key === "f" && (mod.control || mod.platform))) {
          this.closeFilter(cx);
          cx.stop_propagation();
        }
      })
      .child(Input.new(this.filterInput).flex_1().min_w(0).h(24).px(6).rounded(0).border_1().border_color(t.border).bg(t.background).text_size(11.5).text_color(t.foreground))
      .child(div().id("files-filter-close").px(5).h(24).flex().items_center().cursor_pointer().text_size(11).text_color(t.dim).hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => this.closeFilter(cx))
        .child("×"));
  }

  emptyStateText() {
    if (this.error) return this.error;
    if (this.loading) return "Loading files…";
    if (this.root) return "No files";
    return "No folder";
  }

  renderMdToggle(t) {
    return h_flex().id("files-md-toggle").px(7).h(18).flex_none().items_center().rounded(0).border_1().border_color(t.border).bg(t.raised).cursor_pointer().text_size(11).text_color(t.muted).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => {
        if (this.mdRaw && this.code) this.mdText = this.code.value();
        this.mdRaw = !this.mdRaw;
        cx.notify();
      })
      .child(this.mdRaw ? "Preview" : "Edit");
  }

  renderSaveButton(t) {
    return h_flex().id("files-save-btn").px(7).h(18).flex_none().gap(4).items_center().rounded(0).bg(t.solid).cursor_pointer().text_size(11).text_color(t.solid_foreground).hover(s => s.opacity(0.88))
      .on_click((_e, cx) => this.saveFile(cx))
      .child(this.fileSaving ? "Saving…" : "Save");
  }

  renderImageToggle(t) {
    return h_flex().id("files-img-toggle").px(7).h(18).flex_none().items_center().rounded(0).border_1().border_color(t.border).bg(t.raised).cursor_pointer().text_size(11).text_color(t.muted).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => {
        this.imageRaw = !this.imageRaw;
        cx.notify();
      })
      .child(this.imageRaw ? "Preview" : "Edit");
  }

  renderPdfToggle(t) {
    return h_flex().id("files-pdf-toggle").px(7).h(18).flex_none().items_center().rounded(0).border_1().border_color(t.border).bg(t.raised).cursor_pointer().text_size(11).text_color(t.muted).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => this.togglePdfMode(cx))
      .child(this.pdfRaw ? "Preview" : "Text");
  }

  renderOpenExternalButton(t) {
    return h_flex().id("files-open-ext-btn").px(7).h(18).flex_none().items_center().rounded(0).border_1().border_color(t.border).bg(t.raised).cursor_pointer().text_size(11).text_color(t.muted).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => this.openExternal(this.file, cx))
      .child("Open");
  }

  renderTreeHeaderActions(t) {
    const items = [];
    if (this.branch) {
      items.push(h_flex().id("files-branch-btn").min_w(0).gap(4).px(6).h(18).items_center().rounded(0).border_1().border_color(t.border).bg(t.raised).cursor_pointer().text_size(11).text_color(t.muted).hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => this.toggleBranchMenu(cx))
        .child(svg("mods/files-edited/git-branch.svg").size(11).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().child(this.branch)));
    }
    items.push(h_flex().id("files-filter-btn").px(5).h(18).flex_none().items_center().rounded(0).border_1().border_color(this.filterOpen ? t.accent : t.border).bg(this.filterOpen ? t.solid : t.raised).cursor_pointer().text_size(10.5).text_color(this.filterOpen ? t.solid_foreground : t.muted).hover(s => s.text_color(this.filterOpen ? t.solid_foreground : t.foreground))
      .on_click((_e, cx) => this.filterOpen ? this.closeFilter(cx) : this.openFilter(cx))
      .child("Find"));
    return items;
  }

  renderHeaderActions(t) {
    if (!this.file) return this.renderTreeHeaderActions(t);
    const items = [];
    const isPdf = this.isPdfFile(this.file);
    if (this.mdText !== null) items.push(this.renderMdToggle(t));
    if (this.imageSrc && this.code) items.push(this.renderImageToggle(t));
    if (isPdf && this.pdfSrc) items.push(this.renderPdfToggle(t));
    if ((this.imageSrc || isPdf) && !this.on) items.push(this.renderOpenExternalButton(t));
    if (this.fileDirty) items.push(this.renderSaveButton(t));
    return items;
  }

  handleBackClick(cx) {
    if (this.fileDirty && (this.confirmBackFile !== this.file || Date.now() >= this.confirmBackUntil)) {
      this.confirmBackFile = this.file;
      this.confirmBackUntil = Date.now() + 4000;
      this.showNotice("Unsaved changes — press ← again to discard, or Ctrl+S to save", "error", 3000);
      cx.notify();
      return;
    }
    this.show(null);
    cx.notify();
  }

  renderHeader(t, bare) {
    const title = bare ? div().font_medium() : div().font_semibold();
    const label = this.file ?? this.root?.split(/[\\/]/).pop() ?? "";
    const rightSize = bare ? 12.5 : 12;
    return h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
      .when(bare, el => el.text_size(12.5))
      .when(!bare, el => el.border_b(1).border_color(t.border))
      .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.handleBackClick(cx)).child("←")))
      .child(title.child("Files"))
      .children(this.renderHeaderActions(t))
      .child(div().flex_1().min_w(0).truncate().text_right().text_size(rightSize).text_color(this.fileDirty ? t.foreground : t.dim).child(this.fileDirty ? `● ${label}` : label));
  }

  renderBranchMenu(t) {
    const { height, scrollable, showLoading, showEmpty } = branchMenuLayout({
      branchCount: this.branches.length,
      branchError: this.branchError,
      branchLoading: this.branchLoading,
    });
    return v_flex().id("files-branch-menu").flex_none().h(height).when(scrollable, el => el.overflow_y_scrollbar()).px(6).py(4).border_b(1).border_color(t.border).bg(t.background)
      .when(Boolean(this.branchError), el => el.child(div().px(8).py(4).text_size(11).text_color(t.ansi1).child(this.branchError)))
      .when(showLoading, el => el.child(div().px(8).py(4).text_size(11).text_color(t.dim).child("Loading branches…")))
      .children(this.branches.map(name => {
        const active = name === this.branch;
        return h_flex().id(`branch-${name}`).h(26).flex_none().px(8).gap(6).items_center().rounded(0).cursor_pointer().text_size(12).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.switchBranch(name, cx))
          .child(div().w(12).flex_none().text_color(active ? t.ansi2 : t.dim).child(active ? "✓" : ""))
          .child(div().flex_1().min_w(0).truncate().text_color(active ? t.foreground : t.muted).child(name));
      }))
      .when(showEmpty, el => el.child(div().px(8).py(4).text_size(11).text_color(t.dim).child("No local branches")));
  }

  getPreviewSelection() {
    if (this.isPdfFile(this.file) && !this.pdfRaw) {
      return { selected: "", full: "", canSelectAll: false };
    }
    if (this.mdText !== null && !this.mdRaw) {
      return { selected: this.mdSelection || "", full: this.mdText, canSelectAll: false };
    }
    if (!this.code) return { selected: "", full: "", canSelectAll: false };
    const full = this.code.value();
    const range = this.code.selected_range?.();
    const start = range ? Math.min(range.start, range.end) : 0;
    const end = range ? Math.max(range.start, range.end) : 0;
    return { selected: end > start ? full.slice(start, end) : "", full, canSelectAll: true };
  }

  handlePreviewRightClick(event, cx) {
    if (!this.file) return;
    const { selected, full, canSelectAll } = this.getPreviewSelection();
    if (!full && !selected) return;
    const path = this.file;
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    menuBus.set(token, {
      previewMenu: true,
      hasSelection: Boolean(selected),
      onCopySelection: () => {
        this.pendingAction = { kind: "copy-text", text: selected, notice: "Copied", duration: 1200 };
      },
      onCopyAll: () => {
        this.pendingAction = { kind: "copy-text", text: full, notice: "Copied file", duration: 1200 };
      },
      onSelectAll: canSelectAll ? () => {
        this.pendingAction = { kind: "select-all" };
      } : null,
      onCopyPath: relative => {
        this.pendingAction = {
          kind: "copy-text",
          text: relative ? path : this.absPath(path),
          notice: relative ? "Copied rel path" : "Copied path",
          duration: 1400,
        };
      },
    });
    const at = event?.position ? { x: event.position.x, y: event.position.y } : "pointer";
    openOverlay({ mod: "files-menu", kind: "popup", at, frame: "none", props: { token } });
    cx.stop_propagation();
  }

  renderPdfControls(t) {
    const canPrev = this.pdfPage > 1 && !this.pdfLoading;
    const canNext = (this.pdfPageCount === 0 || this.pdfPage < this.pdfPageCount) && !this.pdfLoading;
    const pageText = this.pdfPageCount > 0 ? `${this.pdfPage} / ${this.pdfPageCount}` : `Page ${this.pdfPage}`;
    return h_flex().id("files-pdf-pager").gap(6).items_center().justify_center()
      .child(h_flex().id("files-pdf-prev").px(7).h(20).items_center().rounded(0).border_1().border_color(t.border).bg(t.raised)
        .text_size(11).text_color(canPrev ? t.muted : t.dim)
        .when(canPrev, el => el.cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_e, cx) => this.goPdfPage(this.pdfPage - 1, cx)))
        .child("← Prev"))
      .child(div().px(6).text_size(11).text_color(t.muted).child(this.pdfLoading ? "Rendering…" : pageText))
      .child(h_flex().id("files-pdf-next").px(7).h(20).items_center().rounded(0).border_1().border_color(t.border).bg(t.raised)
        .text_size(11).text_color(canNext ? t.muted : t.dim)
        .when(canNext, el => el.cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_e, cx) => this.goPdfPage(this.pdfPage + 1, cx)))
        .child("Next →"));
  }

  renderPdfPreview(font, t) {
    if (this.pdfRaw) {
      if (this.code) {
        return v_flex().id("files-pdf-text-wrap").flex_1().min_h(0)
          .when(Boolean(this.pdfFallbackNote), el => el.child(div().px(12).py(5).border_b(1).border_color(t.border).bg(t.raised).text_size(11).text_color(t.dim).child(this.pdfFallbackNote)))
          .child(v_flex().id("files-editor-wrap").flex_1().min_h(0)
            .on_mouse_down("right", (e, cx) => this.handlePreviewRightClick(e, cx))
            .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)));
      }
      return div().p(12).text_color(t.dim).child(this.pdfTextError || "Extracting PDF text…");
    }
    if (this.pdfSrc) {
      return v_flex().id("files-pdf-view").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10).items_center()
        .child(this.renderPdfControls(t))
        .child(div().w_full().max_w_full().p(8).rounded(0).border_1().border_color(t.border).bg(t.raised).flex().items_center().justify_center()
          .child(image(this.pdfSrc).w_full().max_w_full()))
        .when(Boolean(this.pdfMeta), el => el.child(div().text_size(11).text_color(t.dim).child(this.pdfMeta)));
    }
    return div().p(12).text_color(t.dim).child(this.fileError || "Rendering PDF…");
  }

  renderPreview(font, t) {
    if (this.isPdfFile(this.file)) return this.renderPdfPreview(font, t);
    if (this.imageSrc && !this.imageRaw) {
      return v_flex().id("files-img-view").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10).items_center()
        .child(div().w_full().max_w_full().p(8).rounded(0).border_1().border_color(t.border).bg(t.raised).flex().items_center().justify_center()
          .child(image(this.imageSrc).w_full().max_w_full()))
        .when(Boolean(this.imageMeta), el => el.child(div().text_size(11).text_color(t.dim).child(this.imageMeta)));
    }
    if (this.mdText !== null && !this.mdRaw) {
      return v_flex().id("files-md-view").flex_1().min_h(0).overflow_y_scrollbar().p(14)
        .on_mouse_down("right", (e, cx) => this.handlePreviewRightClick(e, cx))
        .child(TextView.markdown("files-md", this.mdText).selectable(true).on_selection_change(sel => {
          this.mdSelection = sel?.text ?? "";
        }));
    }
    if (this.code) {
      return v_flex().id("files-editor-wrap").flex_1().min_h(0)
        .on_mouse_down("right", (e, cx) => this.handlePreviewRightClick(e, cx))
        .on_key_down((e, cx) => {
          const mod = e.modifiers ?? {};
          if (e.key === "s" && (mod.control || mod.platform)) {
            this.saveFile(cx);
            cx.stop_propagation();
          }
        })
        .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0));
    }
    return div().p(12).text_color(t.dim).child(this.fileError || "Loading file…");
  }

  handleTreeMouseDown(e, cx) {
    if (!e.local_position) return;
    if (!this.rowClickedThisPress && !e.modifiers?.control && !e.modifiers?.platform && !e.modifiers?.shift) {
      this.selected = new Set();
      this.anchor = null;
      this.cursor = null;
    }
    this.rowClickedThisPress = false;
    this.dragActive = true;
    this.dragMoved = false;
    this.marqueeStart = { x: e.local_position.x, y: e.local_position.y };
    this.marqueeCurrent = { x: e.local_position.x, y: e.local_position.y };
    this.handle.focus();
    cx.notify();
  }

  selectMarqueeRows(top, bottom) {
    const pad = 6, rowH = 28;
    const count = this.visiblePaths.length;
    if (!count) return;
    const zoom = settings().zoom || 1;
    const scrollY = this.treeScroll?.offset?.().y ?? 0;
    const adjTop = top / zoom + scrollY;
    const adjBottom = bottom / zoom + scrollY;
    const startIdx = Math.max(0, Math.floor((adjTop - pad) / rowH));
    const endIdx = Math.min(count - 1, Math.floor((adjBottom - pad) / rowH));
    const next = new Set();
    if (adjBottom >= pad && adjTop <= pad + count * rowH) {
      for (let i = startIdx; i <= endIdx; i++) {
        next.add(this.visiblePaths[i]);
      }
    }
    this.selected = next;
    if (next.size) {
      const first = this.visiblePaths[startIdx];
      const last = this.visiblePaths[endIdx];
      this.anchor = first;
      this.cursor = last;
    }
  }

  handleTreeMouseMove(e, cx) {
    if (!this.dragActive || !this.marqueeStart || !e.local_position) return;
    const x = e.local_position.x, y = e.local_position.y;
    const dx = x - this.marqueeStart.x, dy = y - this.marqueeStart.y;
    if (!this.dragMoved && Math.hypot(dx, dy) < 4) return;
    this.dragMoved = true;
    this.marqueeCurrent = { x, y };
    const top = Math.max(0, Math.min(this.marqueeStart.y, y));
    const bottom = Math.max(0, Math.max(this.marqueeStart.y, y));
    this.selectMarqueeRows(top, bottom);
    cx.notify();
  }

  endDrag(cx) {
    const hadMarquee = Boolean(this.marqueeStart || this.marqueeCurrent);
    this.dragActive = false;
    this.rowClickedThisPress = false;
    this.marqueeStart = null;
    this.marqueeCurrent = null;
    if (hadMarquee) cx.notify();
  }

  renderMarquee(t) {
    if (!this.dragActive || !this.dragMoved || !this.marqueeStart || !this.marqueeCurrent) return null;
    const z = settings()?.zoom || 1;
    const left = Math.max(0, Math.min(this.marqueeStart.x, this.marqueeCurrent.x) / z);
    const top = Math.max(0, Math.min(this.marqueeStart.y, this.marqueeCurrent.y) / z);
    const width = Math.abs(this.marqueeCurrent.x - this.marqueeStart.x) / z;
    const height = Math.abs(this.marqueeCurrent.y - this.marqueeStart.y) / z;
    return div()
      .absolute()
      .left(left)
      .top(top)
      .w(width)
      .h(height)
      .rounded(0)
      .border_1()
      .border_color(t.accent)
      .bg(t.accent + "22");
  }

  renderRepoMatches(query, t) {
    if (!query || !this.repoFiles?.length) return [];
    const shown = new Set(this.visiblePaths);
    const hits = [];
    for (const rel of this.repoFiles) {
      if (shown.has(rel)) continue;
      if (!rel.toLowerCase().includes(query)) continue;
      hits.push(rel);
      if (hits.length >= 100) break;
    }
    if (!hits.length) return [];
    const header = div().px(8).pt(10).pb(4).text_size(10.5).text_color(t.dim).child("More in repo");
    const rows = hits.map(rel => {
      const slash = rel.lastIndexOf("/");
      const dir = slash >= 0 ? rel.slice(0, slash + 1) : "";
      const name = slash >= 0 ? rel.slice(slash + 1) : rel;
      return h_flex().id(`repo-hit-${rel}`).h(26).flex_none().px(8).gap(6).items_center().rounded(0).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.show(rel, cx))
        .child(svg("mods/files-edited/file.svg").size(13).flex_none().text_color(t.muted))
        .child(h_flex().flex_1().min_w(0).text_size(12)
          .when(Boolean(dir), el => el.child(div().text_color(t.dim).truncate().child(dir)))
          .child(div().min_w(0).truncate().text_color(t.foreground).child(name)));
    });
    return [header, ...rows];
  }

  renderTree(treeRows, repoMatches, noFilterMatches, t) {
    const marquee = this.renderMarquee(t);
    return div().id("files-tree-wrap").relative().flex_1().min_h(0).overflow_hidden()
      .on_mouse_down("left", (e, cx) => this.handleTreeMouseDown(e, cx))
      .on_window_mouse_move((e, cx) => this.handleTreeMouseMove(e, cx))
      .child(v_flex().id("files-tree").size_full().min_h(0).track_focus(this.handle)
        .track_scroll(this.treeScroll)
        .on_key_down((e, cx) => this.handleKeyDown(e, cx))
        .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.handleEmptyRightClick(e, cx); })
        .overflow_y_scrollbar().p(6).children(treeRows)
        .children(repoMatches)
        .when(noFilterMatches, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(`No matches for "${this.filterText.trim()}"`)))
        .when(!noFilterMatches && !repoMatches.length && (Boolean(this.error) || !this.entries.get("")?.length), el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.emptyStateText())))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))))
      .when(Boolean(marquee), el => el.child(marquee));
  }

  render(_cx) {
    if (key() !== this.context?.key) this.pendingVisit = true;
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    this.visiblePaths = [];
    this.visibleEntries = new Map();
    const query = this.filterOpen ? this.filterText.trim().toLowerCase() : "";
    const treeRows = !this.file ? this.rows("", 0, [], t, query) : [];
    const repoMatches = !this.file ? this.renderRepoMatches(query, t) : [];
    const noFilterMatches = Boolean(query && !treeRows.length && !repoMatches.length && !this.error && this.entries.get("")?.length);
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .when(!bare, el => el.rounded(0).bg(t.background).border_1().border_color(t.border))
      .child(this.renderHeader(t, bare))
      .when(!this.file && this.filterOpen, el => el.child(this.renderFilterBar(t)))
      .when(!this.file && this.branchMenu, el => el.child(this.renderBranchMenu(t)))
      .when(!this.file, el => el.child(this.renderTree(treeRows, repoMatches, noFilterMatches, t)))
      .when(Boolean(this.file), el => el.child(this.renderPreview(font, t)))
      .when(Boolean(this.notice), el => el.child(h_flex().id("files-notice").h(26).flex_none().px(10).gap(6).items_center().border_t(1).border_color(t.border).bg(t.popover).text_size(11.5)
        .child(div().size(6).rounded(3).flex_none().bg(this.notice.level === "error" ? t.ansi1 : t.ansi2))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.notice.text))));
  }
}
