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

const { default: Files } = await import("../mods/files-edited/main.js");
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
});
