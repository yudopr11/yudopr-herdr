import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const STUB_URLS = new Map([
  ["gpui-kit", new URL("./stubs/gpui-kit.js", import.meta.url).href],
  ["gpui-base", new URL("./stubs/gpui-base.js", import.meta.url).href],
  ["herdr", new URL("./stubs/herdr.js", import.meta.url).href],
]);

let currentPlatform = "windows";
let currentSettings = { wsl: false };
let lastOverlay = null;

globalThis.__testHerdr = {
  get platform() { return currentPlatform; },
  get settings() { return currentSettings; },
  set lastOverlay(v) { lastOverlay = v; },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stubUrl = STUB_URLS.get(specifier);
    if (stubUrl) return { url: stubUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const {
  default: Files,
  branchMenuLayout,
  parseIgnoredOutput,
  chunkIgnorePaths,
  isPdfFile,
  clampPdfPage,
  parsePdfRenderMeta,
  formatPdfMeta,
  isValidEntryName,
  parseWindowsCmdDir,
} = await import("../mods/files-edited/main.js");
const { default: FilesMenu } = await import("../mods/files-menu/main.js");

const menuBus = globalThis[Symbol.for("herdr.filesMenu.v1")];

function makeCx() {
  const clipboard = [];
  let notified = 0;
  return {
    clipboard,
    get notified() { return notified; },
    write_to_clipboard(text) { clipboard.push(text); },
    notify() { notified += 1; },
  };
}

function makeAsyncCx() {
  /** @type {Promise<unknown>[]} */
  const pending = [];
  return Object.assign(makeCx(), {
    pending,
    spawn(fn) {
      const p = Promise.resolve(fn(this));
      pending.push(p);
      return p;
    },
  });
}

function makeFiles({ root = "D:\\Project\\demo", on = undefined, selected = [], visiblePaths = [] } = {}) {
  const f = new Files();
  f.handle = { focus() {} };
  f.root = root;
  f.on = on;
  f.selected = new Set(selected);
  f.anchor = null;
  f.cursor = null;
  f.visiblePaths = visiblePaths;
  f.folders = new Set();
  f.branchMenu = false;
  f.pendingAction = null;
  f.notice = null;
  f.noticeDirty = false;
  f.file = null;
  f.mdText = null;
  f.mdRaw = false;
  f.mdSelection = "";
  f.code = null;
  return f;
}

const labels = items => items.filter(i => !i.sep).map(i => i.label);

describe("Files + FilesMenu integration", () => {
  beforeEach(() => {
    currentPlatform = "windows";
    currentSettings = { wsl: false };
    lastOverlay = null;
    menuBus.clear();
  });

  it("formats absPath for Windows local vs WSL/remote", () => {
    const win = makeFiles({ root: "D:\\Project\\demo" });
    assert.equal(win.absPath("mods/files-edited/main.js"), "D:\\Project\\demo\\mods\\files-edited\\main.js");

    const remote = makeFiles({ root: "/home/dev/repo", on: "ssh:box" });
    assert.equal(remote.absPath("src/index.js"), "/home/dev/repo/src/index.js");

    currentSettings = { wsl: true };
    const wsl = makeFiles({ root: "/mnt/d/Project/demo" });
    assert.equal(wsl.absPath("README.md"), "/mnt/d/Project/demo/README.md");
  });

  it("row right-click on a file builds tree menu and copies absolute/relative paths via pendingAction", () => {
    const f = makeFiles({
      root: "D:\\Project\\demo",
      visiblePaths: ["mods/files-edited/main.js"],
    });
    const menu = new FilesMenu();
    const cx = makeCx();

    f.handleRowRightClick("mods/files-edited/main.js", { dir: false }, { position: { x: 10, y: 20 } }, cx);
    assert.ok(lastOverlay);
    const data = menuBus.get(lastOverlay.props.token);
    assert.equal(typeof data.preview, "string");
    assert.equal(data.previewMenu, undefined);

    const items = menu.menuItems(data);
    assert.deepEqual(labels(items), [
      "Edit File",
      "Rename",
      "Copy Path",
      "Copy Relative Path",
      "Delete",
    ]);

    items.find(i => i.id === "copy-abs").run({});
    assert.equal(f.pendingAction.kind, "copy-paths");
    f.runPendingAction(f.pendingAction, cx);
    assert.deepEqual(cx.clipboard, ["D:\\Project\\demo\\mods\\files-edited\\main.js"]);
    assert.equal(f.notice.text, "Copied path");

    items.find(i => i.id === "copy-rel").run({});
    f.runPendingAction(f.pendingAction, cx);
    assert.deepEqual(cx.clipboard, [
      "D:\\Project\\demo\\mods\\files-edited\\main.js",
      "mods/files-edited/main.js",
    ]);
    assert.equal(f.notice.text, "Copied rel path");
  });

  it("row right-click on a folder shows Expand/Collapse and New File/Folder", () => {
    const f = makeFiles({ visiblePaths: ["mods"] });
    const menu = new FilesMenu();
    f.handleRowRightClick("mods", { dir: true }, null, makeCx());
    const data = menuBus.get(lastOverlay.props.token);
    const items = menu.menuItems(data);
    assert.deepEqual(labels(items), [
      "Expand",
      "New File",
      "New Folder",
      "Rename",
      "Copy Path",
      "Copy Relative Path",
      "Delete",
    ]);
  });

  it("empty-space right-click shows New File and New Folder", () => {
    const f = makeFiles();
    const menu = new FilesMenu();
    f.handleEmptyRightClick(null, makeCx());
    const data = menuBus.get(lastOverlay.props.token);
    assert.deepEqual(labels(menu.menuItems(data)), ["New File", "New Folder"]);
  });

  it("preview right-click uses previewMenu flag and runs Copy/Copy All/Select All/Copy Path in own cx", () => {
    let focused = false;
    let selectedRange = null;
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.file = "README.md";
    f.code = {
      value: () => "hello world",
      selected_range: () => ({ start: 0, end: 5 }),
      focus: () => { focused = true; },
      set_selected_range: r => { selectedRange = r; },
    };

    const menu = new FilesMenu();
    const cx = makeCx();
    let stopped = false;
    f.handlePreviewRightClick({ position: { x: 5, y: 5 } }, { stop_propagation: () => { stopped = true; } });
    assert.equal(stopped, true);

    const data = menuBus.get(lastOverlay.props.token);
    assert.equal(data.previewMenu, true);

    const items = menu.menuItems(data);
    assert.deepEqual(labels(items), [
      "Copy",
      "Copy All",
      "Select All",
      "Copy Path",
      "Copy Relative Path",
    ]);

    items.find(i => i.id === "copy-sel").run({});
    f.runPendingAction(f.pendingAction, cx);
    assert.equal(cx.clipboard.at(-1), "hello");

    items.find(i => i.id === "copy-all").run({});
    f.runPendingAction(f.pendingAction, cx);
    assert.equal(cx.clipboard.at(-1), "hello world");

    items.find(i => i.id === "select-all").run({});
    f.runPendingAction(f.pendingAction, cx);
    assert.equal(focused, true);
    assert.deepEqual(selectedRange, { start: 0, end: 11 });

    items.find(i => i.id === "copy-abs").run({});
    f.runPendingAction(f.pendingAction, cx);
    assert.equal(cx.clipboard.at(-1), "D:\\Project\\demo\\README.md");

    items.find(i => i.id === "copy-rel").run({});
    f.runPendingAction(f.pendingAction, cx);
    assert.equal(cx.clipboard.at(-1), "README.md");
  });

  it("markdown preview omits Select All and copies selection/full text", () => {
    const f = makeFiles();
    f.file = "README.md";
    f.mdText = "# Title\nBody";
    f.mdRaw = false;
    f.mdSelection = "Title";

    const menu = new FilesMenu();
    const cx = makeCx();
    f.handlePreviewRightClick(null, { stop_propagation: () => {} });
    const items = menu.menuItems(menuBus.get(lastOverlay.props.token));
    assert.deepEqual(labels(items), [
      "Copy",
      "Copy All",
      "Copy Path",
      "Copy Relative Path",
    ]);

    items.find(i => i.id === "copy-sel").run({});
    f.runPendingAction(f.pendingAction, cx);
    assert.equal(cx.clipboard.at(-1), "Title");
  });

  it("queueDelete captures original root and machine so folder switch cannot delete wrong file", async () => {
    const execCalls = [];
    globalThis.__testHerdr.exec = async (cmd, args, opts) => {
      execCalls.push({ cmd, args, opts });
      return { code: 0, stdout: "", stderr: "" };
    };
    try {
      const f = makeFiles({ root: "D:\\FolderA", selected: ["notes.txt"], visiblePaths: ["notes.txt"] });
      f.context = { key: "A", cwd: "D:\\FolderA", on: undefined };
      f.current = ctx => f.context === ctx;
      f.refresh = () => {};
      f.pendingDelete = null;
      f.deleting = false;
      f.entries = new Map();

      f.queueDelete(["notes.txt"]);

      // Simulate user switching terminal folder to FolderB before flushPending runs
      f.context = { key: "B", cwd: "D:\\FolderB", on: "ssh:other" };
      f.root = "D:\\FolderB";
      f.on = "ssh:other";

      let pending = Promise.resolve();
      const cx = { spawn: fn => { pending = fn(cx); }, notify: () => {} };
      f.deleteSelected(f.pendingDelete, cx);
      await pending;

      assert.equal(execCalls.length, 1);
      assert.equal(execCalls[0].opts.on, undefined);
      const joined = execCalls[0].args.join(" ");
      assert.ok(joined.includes("FolderA"), `expected FolderA in ${joined}`);
      assert.ok(!joined.includes("FolderB"), `unexpected FolderB in ${joined}`);
    } finally {
      delete globalThis.__testHerdr.exec;
    }
  });

  it("saveFile keeps fileDirty true if user types while save is in flight", async () => {
    let text = "v1";
    let releaseSave;
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.file = "app.js";
    f.fileOriginal = "v0";
    f.fileDirty = true;
    f.fileSaving = false;
    f.fileTruncated = false;
    f.code = { value: () => text };

    globalThis.__testHerdr.writeTextFile = () => new Promise(resolve => { releaseSave = resolve; });
    try {
      let pending = Promise.resolve();
      const cx = { spawn: fn => { pending = fn(cx); }, notify: () => {} };
      f.saveFile(cx);
      // User keeps typing while writeTextFile("v1") is still running
      text = "v2";
      releaseSave();
      await pending;

      assert.equal(f.fileOriginal, "v1");
      assert.equal(f.fileDirty, true);
    } finally {
      delete globalThis.__testHerdr.writeTextFile;
    }
  });

  it("execDelete guards each path with Test-Path and skips children of deleted folders", async () => {
    const calls = [];
    globalThis.__testHerdr.exec = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { code: 0, stdout: "", stderr: "" };
    };
    try {
      const f = makeFiles({ root: "D:\\Project\\demo" });
      await f.execDelete(["D:\\Project\\demo\\sub", "D:\\Project\\demo\\sub\\a.txt"], undefined, true);
      assert.equal(calls.length, 1);
      const script = calls[0].args[2];
      assert.ok(script.includes("Test-Path -LiteralPath"), "should guard DeleteFile/DeleteDirectory with Test-Path");
      assert.ok(!script.includes("sub\\a.txt"), "should prune child inside deleted folder");
    } finally {
      delete globalThis.__testHerdr.exec;
    }
  });

  it("loadRepoFiles runs git ls-files in this.root (not repoRoot) so subfolder results open", async () => {
    const calls = [];
    globalThis.__testHerdr.exec = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { code: 0, stdout: "a.js\0sub/b.js\0", stderr: "" };
    };
    try {
      const f = makeFiles({ root: "D:\\Repo\\packages\\app" });
      f.repoRoot = "D:\\Repo";
      f.repoFiles = null;
      f.repoFilesLoading = false;
      f.context = { key: "k", cwd: f.root, on: undefined };
      f.current = ctx => f.context === ctx;
      let pending = Promise.resolve();
      const cx = { spawn: fn => { pending = fn(cx); }, notify: () => {} };
      f.loadRepoFiles(cx);
      await pending;
      assert.equal(calls[0].opts.cwd, "D:\\Repo\\packages\\app");
      assert.deepEqual(f.repoFiles, ["a.js", "sub/b.js"]);
    } finally {
      delete globalThis.__testHerdr.exec;
    }
  });

  it("switchBranch uses git switch so a tag with the same name never detaches HEAD", async () => {
    const calls = [];
    globalThis.__testHerdr.exec = async (cmd, args) => {
      calls.push([cmd, args]);
      return { code: 0, stdout: "", stderr: "" };
    };
    try {
      const f = makeFiles({ root: "D:\\Repo" });
      f.repoRoot = "D:\\Repo";
      f.branch = "main";
      f.branchLoading = false;
      f.context = { key: "k", cwd: "D:\\Repo", on: undefined };
      f.current = ctx => f.context === ctx;
      f.refresh = () => {};
      let pending = Promise.resolve();
      const cx = { spawn: fn => { pending = fn(cx); }, notify: () => {} };
      f.switchBranch("v1.0", cx);
      await pending;
      assert.deepEqual(calls[0], ["git", ["switch", "v1.0"]]);
    } finally {
      delete globalThis.__testHerdr.exec;
    }
  });

  it("execRename performs a two-step rename for case-only changes on Windows", async () => {
    const calls = [];
    globalThis.__testHerdr.exec = async (cmd, args) => {
      calls.push([cmd, args]);
      return { code: 0, stdout: "", stderr: "" };
    };
    try {
      const f = makeFiles({ root: "D:\\Repo" });
      await f.execRename("D:\\Repo\\docs", "D:\\Repo\\Docs", "Docs", undefined, true);
      const script = calls[0][1][2];
      const count = (script.match(/Rename-Item/g) || []).length;
      assert.equal(count, 2, `expected two-step Rename-Item in: ${script}`);
    } finally {
      delete globalThis.__testHerdr.exec;
    }
  });

  it("resetForVisit saves and restores unsaved editor draft when switching folders and back", () => {
    const f = makeFiles({ root: "D:\\FolderA" });
    f.saved = new Map();
    f.context = { key: "A", cwd: "D:\\FolderA", on: undefined };
    f.file = "notes.txt";
    f.fileOriginal = "saved text";
    f.fileDirty = true;
    f.code = { value: () => "unsaved draft", release: () => {} };
    f.mdRaw = false;
    f.isImageFile = () => false;

    const restored = [];
    f.createEditorState = (path, value, readonly) => {
      restored.push({ path, value, readonly });
      return { value: () => value, release: () => {} };
    };

    const cx = { spawn: () => {}, notify: () => {} };
    // Leave FolderA -> FolderB
    f.resetForVisit("B", "D:\\FolderB", undefined, cx);
    assert.equal(f.saved.get("A").draft.value, "unsaved draft");
    assert.equal(f.file, null);

    // Return FolderB -> FolderA
    f.resetForVisit("A", "D:\\FolderA", undefined, cx);
    assert.equal(f.file, "notes.txt");
    assert.equal(f.fileDirty, true);
    assert.equal(f.fileOriginal, "saved text");
    assert.equal(f.code.value(), "unsaved draft");
    assert.deepEqual(restored, [{ path: "notes.txt", value: "unsaved draft", readonly: false }]);
  });

  it("restores mdText when restoring a markdown draft so Edit/Preview button stays visible", () => {
    const f = makeFiles({ root: "D:\\Repo" });
    f.context = { key: "k", cwd: "D:\\Repo", on: undefined };
    f.createEditorState = (_p, value) => ({ value: () => value, release: () => {} });
    const cx = { notify: () => {} };
    f.show("README.md", cx, { path: "README.md", value: "# Edited", original: "# Old", mdRaw: true });
    assert.equal(f.mdText, "# Edited");
    assert.equal(f.mdRaw, true);
    assert.equal(f.fileDirty, true);
  });

  it("clears confirmBackFile on save and expires after timeout so back button warns again", async () => {
    const f = makeFiles({ root: "D:\\Repo" });
    f.file = "app.js";
    f.fileOriginal = "v0";
    f.fileDirty = true;
    f.fileSaving = false;
    f.fileTruncated = false;
    f.code = { value: () => "v1", release: () => {} };
    f.confirmBackFile = null;
    f.confirmBackUntil = 0;

    let pending = Promise.resolve();
    const cx = { notify: () => {}, spawn: fn => { pending = fn(cx); } };
    // First back click warns and sets timeout
    f.handleBackClick(cx);
    assert.equal(f.file, "app.js");
    assert.equal(f.confirmBackFile, "app.js");
    assert.ok(f.confirmBackUntil > Date.now());

    // Saving clears confirmBackFile so editing again warns on next back click
    f.saveFile(cx);
    await pending;
    assert.equal(f.confirmBackFile, null);
    assert.equal(f.confirmBackUntil, 0);

    // Expired confirmation warns again instead of discarding
    f.fileDirty = true;
    f.confirmBackFile = "app.js";
    f.confirmBackUntil = Date.now() - 1;
    f.handleBackClick(cx);
    assert.equal(f.file, "app.js");

    // Second click within timeout discards
    f.handleBackClick(cx);
    assert.equal(f.file, null);
  });

  it("sizes branch menu for single branch, multi-line git errors, and overflow scrolling", () => {
    assert.deepEqual(
      branchMenuLayout({ branchCount: 1, branchError: null, branchLoading: false }),
      { height: 35, scrollable: false, showLoading: false, showEmpty: false },
    );

    const err = [
      "error: Your local changes to the following files would be overwritten by checkout:",
      "a.txt",
      "b.txt",
      "Please commit your changes or stash them before you switch branches.",
      "Aborting",
    ].join("\n");
    const withErr = branchMenuLayout({ branchCount: 2, branchError: err, branchLoading: false });
    assert.equal(withErr.height, 2 * 26 + (5 * 18 + 8) + 9);
    assert.equal(withErr.scrollable, true);

    const overflow = branchMenuLayout({ branchCount: 20, branchError: null, branchLoading: false });
    assert.equal(overflow.height, 360);
    assert.equal(overflow.scrollable, true);
  });

  it("keeps ignored paths muted when a submodule folder is open", async () => {
    const f = new Files();
    f.current = () => true;
    f.entries = new Map([
      ["", [{ name: "node_modules", dir: true }, { name: "sub", dir: true }]],
      ["sub", [{ name: "f.txt", dir: false }]],
    ]);
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async (_cmd, args) => args.includes("sub/f.txt")
        ? { code: 128, stdout: "", stderr: "fatal: Pathspec 'sub/f.txt' is in submodule 'sub'" }
        : { code: 0, stdout: "node_modules/\n", stderr: "" },
    };
    try {
      await f.refreshIgnored("C:/repo", null, "C:/repo", false, {});
    } finally {
      globalThis.__testHerdr = previous;
    }
    assert.deepEqual([...f.ignored], ["node_modules"]);
  });

  it("keeps the ignored files of a folder opened during a refresh", async () => {
    const f = new Files();
    f.current = () => true;
    f.entries = new Map([["", [{ name: "a.log", dir: false }]]]);
    f.ignored = new Set(["old.log"]);
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async () => {
        f.entries.set("src", [{ name: "b.log", dir: false }]);
        f.ignored.add("src/b.log");
        return { code: 0, stdout: "a.log\n", stderr: "" };
      },
    };
    try {
      await f.refreshIgnored("C:/repo", null, "C:/repo", false, {});
    } finally {
      globalThis.__testHerdr = previous;
    }
    assert.deepEqual([...f.ignored].sort(), ["a.log", "src/b.log"]);
  });

  it("parses and chunks gitignored paths and mutes ignored rows", () => {
    const parsed = parseIgnoredOutput("test.log\r\n.preview/\nnode_modules\\pkg/\n\n");
    assert.deepEqual([...parsed], ["test.log", ".preview", "node_modules/pkg"]);

    const chunks = chunkIgnorePaths(["aaaa", "bbbb", "cccc", "dddd"], 10, 10);
    assert.deepEqual(chunks, [["aaaa", "bbbb"], ["cccc", "dddd"]]);

    const f = makeFiles();
    assert.equal(f.isPathIgnored("app.js"), false);
    f.ignored = parsed;
    assert.equal(f.isPathIgnored("test.log"), true);
    assert.equal(f.isPathIgnored(".preview"), true);
    assert.equal(f.isPathIgnored(".preview/out.png"), true);
    assert.equal(f.isPathIgnored("src/index.js"), false);

    const t = { foreground: "#fff", muted: "#aaa", dim: "#666", ansi3: "#fa0" };
    assert.deepEqual(
      f.rowMarkStyle({ dir: false }, null, false, t, true),
      { tint: null, iconName: "file", iconColor: "#666", nameColor: "#666" },
    );
    assert.deepEqual(
      f.rowMarkStyle({ dir: true }, null, true, t, true),
      { tint: null, iconName: "folder", iconColor: "#fff", nameColor: "#666" },
    );
    assert.deepEqual(
      f.rowMarkStyle({ dir: false }, "M", false, t, true),
      { tint: "#fa0", iconName: "file", iconColor: "#fa0", nameColor: "#fa0" },
    );
  });

  it("handles PDF helper parsing, clamping, and metadata formatting", () => {
    assert.equal(isPdfFile("slides.pdf"), true);
    assert.equal(isPdfFile("docs/SPEC.PDF"), true);
    assert.equal(isPdfFile("notes.md"), false);
    assert.equal(isPdfFile(null), false);

    assert.equal(clampPdfPage(0, 5), 1);
    assert.equal(clampPdfPage(3, 5), 3);
    assert.equal(clampPdfPage(9, 5), 5);
    assert.equal(clampPdfPage(4, 0), 4);
    assert.equal(clampPdfPage(-2, 0), 1);

    assert.deepEqual(parsePdfRenderMeta("12|45678|170000:45678\n"), {
      pages: 12,
      size: 45678,
      stamp: "170000:45678",
    });
    assert.deepEqual(parsePdfRenderMeta("0|1024|"), {
      pages: 0,
      size: 1024,
      stamp: null,
    });
    assert.deepEqual(parsePdfRenderMeta(""), { pages: 0, size: 0, stamp: null });

    assert.equal(formatPdfMeta(2, 12, 2048), "PDF · Page 2 / 12 · 2.0 KB");
    assert.equal(formatPdfMeta(1, 0, 512), "PDF · Page 1 · 512 B");
  });

  it("loads local PDF preview, paginates, and ignores stale rapid page-flip responses", async () => {
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.context = { key: "k1", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    const cx = makeAsyncCx();

    const resolvers = [];
    let readTextCalled = false;
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      readTextFile: async () => { readTextCalled = true; return "%PDF-1.4\0"; },
      exec: async () => new Promise(resolve => resolvers.push(resolve)),
    };

    try {
      f.show("docs/manual.pdf", cx);
      assert.equal(readTextCalled, false);
      assert.equal(resolvers.length, 1);
      resolvers[0]({ code: 0, stdout: "5|20480|100:20480\n", stderr: "" });
      await cx.pending.at(-1);

      assert.ok(f.pdfSrc && f.pdfSrc.endsWith(".png"));
      assert.equal(f.pdfPage, 1);
      assert.equal(f.pdfPageCount, 5);
      assert.equal(f.pdfStamp, "100:20480");
      assert.equal(f.fileError, null);

      // Rapid page flip: request page 2 then immediately page 3; page 2 resolves AFTER page 3
      f.goPdfPage(2, cx);
      f.goPdfPage(3, cx);
      assert.equal(resolvers.length, 3);
      resolvers[2]({ code: 0, stdout: "5|20480|100:20480\n", stderr: "" });
      await cx.pending[2];
      assert.equal(f.pdfPage, 3);
      const page3Src = f.pdfSrc;

      resolvers[1]({ code: 0, stdout: "5|20480|100:20480\n", stderr: "" });
      await cx.pending[1];
      assert.equal(f.pdfPage, 3);
      assert.equal(f.pdfSrc, page3Src);
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("renders remote Linux/SSH PDF via base64 stdout and writes PNG locally", async () => {
    currentPlatform = "windows";
    const f = makeFiles({ root: "/home/dev/repo", on: "ssh:box" });
    f.context = { key: "k-remote", cwd: f.root, on: "ssh:box" };
    f.current = ctx => ctx === f.context;
    const written = [];
    f.writeLocalPreviewBase64 = async (dir, name, b64) => {
      written.push({ dir, name, bytes: Buffer.from(b64, "base64") });
    };
    const cx = makeAsyncCx();

    const execCalls = [];
    const fakePngB64 = Buffer.from([137, 80, 78, 71]).toString("base64");
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async (cmd, args, opts) => {
        execCalls.push({ cmd, args, opts });
        return { code: 0, stdout: `3|4096|1700:4096\n${fakePngB64}\n`, stderr: "" };
      },
    };

    try {
      f.show("spec.pdf", cx);
      await cx.pending.at(-1);

      assert.equal(execCalls.length, 1);
      assert.equal(execCalls[0].cmd, "sh");
      assert.equal(execCalls[0].opts.on, "ssh:box");
      assert.equal(written.length, 1);
      assert.deepEqual([...written[0].bytes], [137, 80, 78, 71]);
      assert.ok(f.pdfSrc.endsWith(".png"));
      assert.equal(f.pdfPage, 1);
      assert.equal(f.pdfPageCount, 3);
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("falls back to pdftotext when no visual renderer is installed and keeps PDF text read-only", async () => {
    currentPlatform = "linux";
    const f = makeFiles({ root: "/home/dev/repo" });
    f.context = { key: "k-linux", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    const cx = makeAsyncCx();

    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async (cmd, args) => {
        if (cmd === "sh" && args[1]?.includes("NO_RENDERER")) {
          return { code: 2, stdout: "", stderr: "NO_RENDERER" };
        }
        return { code: 0, stdout: "Extracted PDF text\nPage 1", stderr: "" };
      },
    };

    try {
      f.show("notes.pdf", cx);
      await cx.pending.at(-1);

      assert.equal(f.pdfSrc, null);
      assert.equal(f.pdfRaw, true);
      assert.equal(f.fileError, null);
      assert.ok(f.code);
      assert.equal(f.code.readOnly, true);
      assert.equal(f.code.value(), "Extracted PDF text\nPage 1");
      assert.equal(f.fileDirty, false);
      assert.deepEqual(f.getPreviewSelection(), {
        selected: "",
        full: "Extracted PDF text\nPage 1",
        canSelectAll: true,
      });
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("toggles between visual PDF preview and lazy read-only Text mode", async () => {
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.context = { key: "k-toggle", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    const cx = makeAsyncCx();

    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async cmd => {
        if (cmd === "pdftotext") return { code: 0, stdout: "Hello PDF text", stderr: "" };
        return { code: 0, stdout: "2|1024|55:1024\n", stderr: "" };
      },
    };

    try {
      f.show("guide.pdf", cx);
      await cx.pending.at(-1);
      assert.equal(f.pdfRaw, false);
      assert.deepEqual(f.getPreviewSelection(), { selected: "", full: "", canSelectAll: false });

      f.togglePdfMode(cx);
      await cx.pending.at(-1);
      assert.equal(f.pdfRaw, true);
      assert.equal(f.code.readOnly, true);
      assert.equal(f.code.value(), "Hello PDF text");
      assert.equal(f.getPreviewSelection().full, "Hello PDF text");

      f.togglePdfMode(cx);
      assert.equal(f.pdfRaw, false);
      assert.deepEqual(f.getPreviewSelection(), { selected: "", full: "", canSelectAll: false });
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("refreshOpenFile keeps unchanged PDF, reloads modified PDF, and clears deleted PDF", async () => {
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.context = { key: "k-ref", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    f.file = "report.pdf";
    f.fileError = null;
    f.pdfSrc = "mods/files-edited/.preview/pdf-1.png";
    f.pdfPage = 2;
    f.pdfPageCount = 4;
    f.pdfStamp = "100:20480";
    const cx = makeAsyncCx();

    let readTextCalled = false;
    let stampOut = "100:20480\n";
    let renderCalls = 0;
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      readTextFile: async () => { readTextCalled = true; return "\0binary"; },
      exec: async (_cmd, args) => {
        const script = args[args.length - 1] || "";
        if (script.includes("LastWriteTimeUtc.Ticks, $i.Length")) {
          return { code: 0, stdout: stampOut, stderr: "" };
        }
        renderCalls += 1;
        return { code: 0, stdout: "4|22000|200:22000\n", stderr: "" };
      },
    };

    try {
      // Unchanged stamp: skips reload
      f.refreshOpenFile(f.context, f.root, null, cx);
      await cx.pending.at(-1);
      assert.equal(readTextCalled, false);
      assert.equal(renderCalls, 0);
      assert.equal(f.fileError, null);
      assert.equal(f.pdfPage, 2);

      // Modified stamp: reloads current page
      stampOut = "200:22000\n";
      f.refreshOpenFile(f.context, f.root, null, cx);
      await cx.pending.at(-1);
      assert.equal(renderCalls, 1);
      assert.equal(f.pdfStamp, "200:22000");
      assert.equal(f.pdfPage, 2);

      // Deleted file: clears preview cleanly
      stampOut = "";
      f.refreshOpenFile(f.context, f.root, null, cx);
      await cx.pending.at(-1);
      assert.equal(f.pdfSrc, null);
      assert.equal(f.fileError, "This file is no longer available");
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("refreshOpenPdf in text-fallback mode avoids visual retries and clears pdfRaw on delete", async () => {
    currentPlatform = "linux";
    const f = makeFiles({ root: "/home/dev/repo" });
    f.context = { key: "k-fb", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    const cx = makeAsyncCx();

    let visualCalls = 0;
    let textCalls = 0;
    let stampOut = "500:1024\n";
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async (cmd, args) => {
        if (cmd === "pdftotext") {
          textCalls += 1;
          return { code: 0, stdout: `Text v${textCalls}`, stderr: "" };
        }
        if (args[2] === "files-stat") {
          return { code: 0, stdout: stampOut, stderr: "" };
        }
        visualCalls += 1;
        return { code: 2, stdout: "", stderr: "NO_RENDERER" };
      },
    };

    try {
      f.show("notes.pdf", cx);
      await cx.pending.at(-1);
      assert.equal(visualCalls, 1);
      assert.equal(textCalls, 1);
      assert.equal(f.pdfRaw, true);
      assert.equal(f.pdfStamp, "500:1024");

      // Refresh with same stamp: neither visual nor text should re-run
      f.refreshOpenFile(f.context, f.root, null, cx);
      await cx.pending.at(-1);
      assert.equal(visualCalls, 1);
      assert.equal(textCalls, 1);

      // Refresh with changed stamp: re-extracts text without retrying visual renderer
      stampOut = "600:2048\n";
      f.refreshOpenFile(f.context, f.root, null, cx);
      await cx.pending.at(-1);
      assert.equal(visualCalls, 1);
      assert.equal(textCalls, 2);
      assert.equal(f.code.value(), "Text v2");

      // Deleted while in Text mode: clears pdfRaw so fileError is shown
      stampOut = "";
      f.refreshOpenFile(f.context, f.root, null, cx);
      await cx.pending.at(-1);
      assert.equal(f.pdfRaw, false);
      assert.equal(f.code, null);
      assert.equal(f.fileError, "This file is no longer available");
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("togglePdfMode deduplicates in-flight pdftotext calls", async () => {
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.context = { key: "k-dedup", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    f.file = "guide.pdf";
    f.pdfSrc = "mods/files-edited/.preview/pdf-1.png";
    f.pdfRaw = false;
    f.pdfTextLoaded = false;
    const cx = makeAsyncCx();

    const resolvers = [];
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async () => new Promise(resolve => resolvers.push(resolve)),
    };

    try {
      f.togglePdfMode(cx); // -> Text (starts extraction)
      f.togglePdfMode(cx); // -> Preview
      f.togglePdfMode(cx); // -> Text again while first extraction is still in flight
      assert.equal(resolvers.length, 1);
      resolvers[0]({ code: 0, stdout: "Deduped text", stderr: "" });
      await cx.pending.at(-1);
      assert.equal(f.code.value(), "Deduped text");
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("validates entry names and rejects path traversal in create/rename", () => {
    assert.equal(isValidEntryName("hello.txt"), true);
    assert.equal(isValidEntryName(".env"), true);
    assert.equal(isValidEntryName(""), false);
    assert.equal(isValidEntryName("."), false);
    assert.equal(isValidEntryName(".."), false);
    assert.equal(isValidEntryName("a/b.txt"), false);
    assert.equal(isValidEntryName("a\\b.txt"), false);

    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.context = { key: "k-val", cwd: f.root, on: null };
    const cx = makeAsyncCx();
    let execCalled = false;
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = { ...previous, exec: async () => { execCalled = true; return { code: 0, stdout: "", stderr: "" }; } };
    try {
      f.createNewFile("", "../evil.txt", cx);
      assert.equal(execCalled, false);
      assert.equal(f.notice.level, "error");

      f.notice = null;
      f.renameItem("a/b.txt", "..", cx);
      assert.equal(execCalled, false);
      assert.equal(f.notice.level, "error");
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("saveFile ignores completion and preserves fileSaving after switching context", async () => {
    const f = makeFiles({ root: "D:\\Project\\repoA" });
    const ctxA = { key: "repoA", cwd: "D:\\Project\\repoA", on: null };
    const ctxB = { key: "repoB", cwd: "D:\\Project\\repoB", on: null };
    f.context = ctxA;
    f.current = ctx => ctx === f.context;
    f.file = "README.md";
    f.fileOriginal = "old A";
    f.fileDirty = true;
    f.code = { value: () => "new A", release() {} };
    const cx = makeAsyncCx();

    let resolveWrite;
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      writeTextFile: () => new Promise(r => { resolveWrite = r; }),
    };

    try {
      f.saveFile(cx);
      assert.equal(f.fileSaving, true);

      f.context = ctxB;
      f.root = ctxB.cwd;
      f.file = "README.md";
      f.fileOriginal = "old B";
      f.fileDirty = true;
      f.fileSaving = true;
      f.code = { value: () => "new B", release() {} };

      resolveWrite();
      await cx.pending.at(-1);

      assert.equal(f.fileOriginal, "old B");
      assert.equal(f.fileDirty, true);
      assert.equal(f.fileSaving, true);
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("loadText ignores stale response after re-opening with a dirty draft", async () => {
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.context = { key: "k-load", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    const cx = makeAsyncCx();

    let resolveRead;
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      readTextFile: () => new Promise(r => { resolveRead = r; }),
    };

    try {
      f.show("app.js", cx);
      f.show("app.js", cx, { value: "unsaved edit", original: "disk old", mdRaw: false });
      assert.equal(f.code.value(), "unsaved edit");

      resolveRead("stale disk content");
      await cx.pending[0];
      assert.equal(f.code.value(), "unsaved edit");
      assert.equal(f.fileDirty, true);
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("Files.close releases native handles, cancels watch, and removes active menuBus token", () => {
    const f = makeFiles({ root: "D:\\Project\\demo" });
    let released = 0;
    let watchCancelled = false;
    f.code = { release() { released += 1; } };
    f.filterInput = { release() { released += 1; } };
    f.treeScroll = { release() { released += 1; } };
    f.context = { key: "k-close", cwd: f.root, on: null, watch: { pending: { cancel() { watchCancelled = true; } } } };
    f.activeMenuToken = "tok-leak";
    menuBus.set("tok-leak", { preview: "x" });

    f.close();
    assert.equal(released, 3);
    assert.equal(watchCancelled, true);
    assert.equal(menuBus.has("tok-leak"), false);
  });

  it("uses base64 staging for PDF in Windows+WSL mode", async () => {
    currentPlatform = "windows";
    currentSettings = { wsl: true };
    const f = makeFiles({ root: "/mnt/d/Project/demo" });
    f.context = { key: "k-wsl", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    const cx = makeAsyncCx();

    const written = [];
    f.writeLocalPreviewBase64 = async (dir, name, b64) => {
      written.push({ dir, name, b64 });
    };
    const fakePngB64 = Buffer.from([137, 80, 78, 71]).toString("base64");
    const execCalls = [];
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: async (cmd, args) => {
        execCalls.push({ cmd, args });
        return { code: 0, stdout: `2|1024|10:1024\n${fakePngB64}\n`, stderr: "" };
      },
    };

    try {
      f.show("doc.pdf", cx);
      await cx.pending.at(-1);
      assert.equal(written.length, 1);
      assert.equal(execCalls[0].cmd, "sh");
      assert.ok(f.pdfSrc.endsWith(".png"));
    } finally {
      globalThis.__testHerdr = previous;
    }
  });

  it("parseWindowsCmdDir parses dirs and files from fast cmd output and skips .git", () => {
    const items = parseWindowsCmdDir(".git\r\nmods\r\ntest\r\n__HERDR_FILES__\r\nREADME.md\r\nsync.ps1\r\n");
    assert.deepEqual(items, [
      { name: "mods", dir: true },
      { name: "test", dir: true },
      { name: "README.md", dir: false },
      { name: "sync.ps1", dir: false },
    ]);
  });

  it("toggle renders folder rows before git check-ignore finishes and keeps entries cached on collapse", async () => {
    const f = makeFiles({ root: "D:\\Project\\demo" });
    f.context = { key: "k-fast", cwd: f.root, on: null };
    f.current = ctx => ctx === f.context;
    f.repoRoot = f.root;
    f.pending = new Set();
    f.entries = new Map([["", [{ name: "src", dir: true }]]]);
    f.loadFolder = async path => {
      f.entries.set(path, [{ name: "index.js", dir: false }, { name: "app.log", dir: false }]);
    };
    const cx = makeAsyncCx();

    let resolveIgnore;
    const previous = globalThis.__testHerdr;
    globalThis.__testHerdr = {
      ...previous,
      exec: () => new Promise(r => { resolveIgnore = r; }),
    };

    try {
      f.toggle("src", cx);
      // Let loadFolder resolve while git check-ignore is still pending
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(f.entries.has("src"));
      assert.ok(cx.notified >= 2); // initial toggle + immediate notify after loadFolder

      resolveIgnore({ code: 0, stdout: "src/app.log\n", stderr: "" });
      await cx.pending.at(-1);
      assert.equal(f.isPathIgnored("src/app.log"), true);

      // Collapse must keep cached entries so re-expanding is instant
      f.toggle("src", cx);
      assert.equal(f.folders.has("src"), false);
      assert.ok(f.entries.has("src"));
    } finally {
      globalThis.__testHerdr = previous;
    }
  });
});
