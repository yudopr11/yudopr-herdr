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

const { default: FilesMenu } = await import("../mods/files-menu/main.js");

const labels = items => items.filter(i => !i.sep).map(i => i.label);
const ids = items => items.filter(i => !i.sep).map(i => i.id);

describe("FilesMenu.menuItems", () => {
  it("returns empty array when data is null", () => {
    const menu = new FilesMenu();
    assert.deepEqual(menu.menuItems(null), []);
  });

  it("shows file tree menu (Edit File, Rename, Copy Path, Delete) when data.preview is a delete-preview string", () => {
    const menu = new FilesMenu();
    const calls = [];
    const data = {
      count: 1,
      preview: "mods/files-edited/main.js",
      recycleBin: true,
      single: { path: "mods/files-edited/main.js", dir: false, open: false },
      onOpen: () => calls.push("open"),
      onToggle: () => calls.push("toggle"),
      onCopy: relative => calls.push(["copy", relative]),
    };

    const items = menu.menuItems(data);
    assert.deepEqual(labels(items), [
      "Edit File",
      "Rename",
      "Copy Path",
      "Copy Relative Path",
      "Delete",
    ]);

    items.find(i => i.id === "open").run({});
    items.find(i => i.id === "copy-abs").run({});
    items.find(i => i.id === "copy-rel").run({});
    assert.deepEqual(calls, ["open", ["copy", false], ["copy", true]]);
  });

  it("shows folder menu with Expand/Collapse and New File/Folder when data.preview is a string", () => {
    const menu = new FilesMenu();
    const closed = menu.menuItems({
      count: 1,
      preview: "mods/files-edited",
      single: { path: "mods/files-edited", dir: true, open: false },
      onToggle: () => {},
      onCopy: () => {},
    });
    assert.deepEqual(labels(closed), [
      "Expand",
      "New File",
      "New Folder",
      "Rename",
      "Copy Path",
      "Copy Relative Path",
      "Delete",
    ]);

    const open = menu.menuItems({
      count: 1,
      preview: "mods/files-edited",
      single: { path: "mods/files-edited", dir: true, open: true },
      onToggle: () => {},
      onCopy: () => {},
    });
    assert.equal(open.find(i => i.id === "toggle").label, "Collapse");
  });

  it("shows multi-select menu with counts when multiple items have a multiline preview string", () => {
    const menu = new FilesMenu();
    const items = menu.menuItems({
      count: 3,
      preview: "a.js\nb.js\nc.js",
      single: null,
      onCopy: () => {},
    });
    assert.deepEqual(labels(items), [
      "New File",
      "New Folder",
      "Copy Paths (3)",
      "Copy Relative Paths (3)",
      "Delete (3 items)",
    ]);
  });

  it("shows New File and New Folder for empty-space right-click", () => {
    const menu = new FilesMenu();
    const items = menu.menuItems({ count: 0, empty: true, single: null });
    assert.deepEqual(labels(items), ["New File", "New Folder"]);
  });

  it("shows preview menu only when data.previewMenu is true (and invokes onCopyPath)", () => {
    const menu = new FilesMenu();
    const calls = [];
    const items = menu.menuItems({
      previewMenu: true,
      hasSelection: true,
      onCopySelection: () => calls.push("sel"),
      onCopyAll: () => calls.push("all"),
      onSelectAll: () => calls.push("select-all"),
      onCopyPath: relative => calls.push(["path", relative]),
    });

    assert.deepEqual(ids(items), ["copy-sel", "copy-all", "select-all", "copy-abs", "copy-rel"]);
    items.find(i => i.id === "copy-abs").run({});
    items.find(i => i.id === "copy-rel").run({});
    assert.deepEqual(calls, [["path", false], ["path", true]]);
  });

  it("omits Copy and Select All in preview menu when unavailable", () => {
    const menu = new FilesMenu();
    const items = menu.menuItems({
      previewMenu: true,
      hasSelection: false,
      onCopySelection: () => {},
      onCopyAll: () => {},
      onSelectAll: null,
      onCopyPath: () => {},
    });

    assert.deepEqual(ids(items), ["copy-all", "copy-abs", "copy-rel"]);
  });
});

describe("FilesMenu.deleteCopy", () => {
  it("uses Recycle Bin copy when recycleBin is true", () => {
    const menu = new FilesMenu();
    assert.match(menu.deleteCopy(1, true).heading, /Recycle Bin/);
    assert.match(menu.deleteCopy(3, true).heading, /3 items.*Recycle Bin/);
  });

  it("uses permanent delete copy when recycleBin is false", () => {
    const menu = new FilesMenu();
    assert.match(menu.deleteCopy(1, false).heading, /Permanently delete/);
    assert.match(menu.deleteCopy(2, false).heading, /Permanently delete 2 items/);
  });

  it("releases input on dismiss/close and host close() does not re-close overlay", () => {
    const menu = new FilesMenu();
    let released = 0;
    menu.input = { release() { released += 1; } };
    menu.close();
    assert.equal(released, 1);
    assert.equal(menu.input, null);

    menu.input = { release() { released += 1; } };
    menu.dismiss();
    assert.equal(released, 2);
    assert.equal(menu.input, null);
  });
});
