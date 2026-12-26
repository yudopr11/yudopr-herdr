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

const { folder } = await import("../mods/yudopr-pane/main.js");
const { normalizeGitPath, repoName } = await import("../mods/yudopr-side/spaces.js");
const { AgentList, buildHelperTree } = await import("../mods/yudopr-side/agents.js");
const { isPathLikeTitle } = await import("../mods/yudopr-tabs/main.js");

describe("yudopr chrome mods (pane, side, tabs)", () => {
  it("yudopr-pane folder() handles Windows backslashes and empty home()", () => {
    const prev = globalThis.__testHerdr;
    try {
      globalThis.__testHerdr = { home: "C:\\Users\\alice" };
      assert.equal(folder("C:\\Users\\alice"), "~");
      assert.equal(folder("C:\\Users\\alice\\proj"), "~\\proj");
      assert.equal(folder("C:/Users/alice/proj"), "~/proj");

      globalThis.__testHerdr = { home: "" };
      assert.equal(folder("/etc/hosts"), "/etc/hosts");
    } finally {
      globalThis.__testHerdr = prev;
    }
  });

  it("yudopr-side spaces normalizes Windows CRLF and backslashes in git paths", () => {
    const top = normalizeGitPath("D:\\Project\\demo\r\n");
    const common = normalizeGitPath("D:\\Project\\demo\\.git\r\n");
    assert.equal(top, "D:/Project/demo");
    assert.equal(common, "D:/Project/demo/.git");
    assert.equal(common === `${top}/.git`, true);
    assert.equal(repoName(common), "demo");
  });

  it("AgentList.track handles undefined status and malformed entries, and buildHelperTree breaks cycles", () => {
    const list = new AgentList();
    list.persist = false;
    list.changed = { "a2": { s: "idle" } }; // malformed: missing numeric `at`
    list.track([{ address: "a1", status: undefined }, { address: "a2", status: "idle" }], 12345);
    assert.equal(list.changed.a1.at, 12345);
    assert.equal(list.changed.a2.at, 12345);

    const families = new Map([
      ["a1", [{ address: "a2", status: "working" }]],
      ["a2", [{ address: "a1", status: "working" }]],
    ]);
    const tree = buildHelperTree(families, new Map(), "a1");
    assert.equal(tree.length, 1);
    assert.equal(tree[0].terminal.address, "a2");
  });

  it("yudopr-tabs isPathLikeTitle recognizes forward-slash Windows and UNC/WSL paths", () => {
    assert.equal(isPathLikeTitle("D:/Project/demo"), true);
    assert.equal(isPathLikeTitle("D:\\Project\\demo"), true);
    assert.equal(isPathLikeTitle("\\\\wsl.localhost\\Ubuntu\\home"), true);
    assert.equal(isPathLikeTitle("~/repo"), true);
    assert.equal(isPathLikeTitle("Fix login bug"), false);
  });
});
