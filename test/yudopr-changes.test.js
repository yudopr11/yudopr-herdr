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

const { discardCommands, parseStatusFiles } = await import("../mods/yudopr-changes/main.js");

describe("yudopr-changes parseStatusFiles & discardCommands", () => {
  it("preserves raw xy status code on parsed files", () => {
    const files = parseStatusFiles(["AD new-deleted.js", "M  mod.js", "?? temp.txt"], {});
    assert.equal(files[0].xy, "AD");
    assert.equal(files[1].xy, "M ");
    assert.equal(files[2].xy, "??");
    assert.equal(files[2].fresh, true);
  });

  it("cleans untracked files and directories with -fd", () => {
    const cmds = discardCommands({ path: "untracked.js", xy: "??", status: "A", fresh: true }, true);
    assert.deepEqual(cmds, [["clean", "-fd", "--", "untracked.js"]]);
  });

  it("unstages files without checkout when repo has no HEAD", () => {
    const cmds = discardCommands({ path: "first.js", xy: "A ", status: "A", fresh: false }, false);
    assert.deepEqual(cmds, [["rm", "--cached", "--", "first.js"]]);
  });

  it("removes staged-then-deleted new files (AD) with rm --cached instead of failing checkout HEAD", () => {
    const [file] = parseStatusFiles(["AD gone.js"], {});
    assert.deepEqual(discardCommands(file, true), [["rm", "--cached", "--", "gone.js"]]);
  });

  it("resets and cleans newly added files (A , AM) when HEAD exists", () => {
    const [staged] = parseStatusFiles(["A  added.js"], {});
    const [stagedMod] = parseStatusFiles(["AM added-mod.js"], {});
    assert.deepEqual(discardCommands(staged, true), [
      ["reset", "HEAD", "--", "added.js"],
      ["clean", "-fd", "--", "added.js"],
    ]);
    assert.deepEqual(discardCommands(stagedMod, true), [
      ["reset", "HEAD", "--", "added-mod.js"],
      ["clean", "-fd", "--", "added-mod.js"],
    ]);
  });

  it("handles merge conflicts absent from HEAD (AA, UA, DU) without failing checkout HEAD", () => {
    for (const entry of ["AA both.js", "UA theirs.js", "DU deleted-us.js"]) {
      const [file] = parseStatusFiles([entry], {});
      assert.deepEqual(discardCommands(file, true), [
        ["reset", "HEAD", "--", file.path],
        ["clean", "-fd", "--", file.path],
      ]);
    }
  });

  it("uses checkout HEAD for tracked modifications, deletions, and UU conflicts", () => {
    for (const entry of ["M  mod.js", " M work.js", "D  del.js", "UU both-mod.js"]) {
      const [file] = parseStatusFiles([entry], {});
      assert.deepEqual(discardCommands(file, true), [["checkout", "HEAD", "--", file.path]]);
    }
  });
});
