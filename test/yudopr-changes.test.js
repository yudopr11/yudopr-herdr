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

const { default: Changes, discardCommands, parseStatusFiles } = await import("../mods/yudopr-changes/main.js");

describe("yudopr-changes parseStatusFiles & discardCommands", () => {
  it("preserves raw xy status code on parsed files and does not mark conflicts as staged", () => {
    const files = parseStatusFiles(["AD new-deleted.js", "M  mod.js", "?? temp.txt", "UU conflict.js", "AA both.js"], {});
    assert.equal(files[0].xy, "AD");
    assert.equal(files[0].staged, true);
    assert.equal(files[1].xy, "M ");
    assert.equal(files[1].staged, true);
    assert.equal(files[2].xy, "??");
    assert.equal(files[2].fresh, true);
    assert.equal(files[2].staged, false);
    assert.equal(files[3].status, "U");
    assert.equal(files[3].staged, false);
    assert.equal(files[4].status, "U");
    assert.equal(files[4].staged, false);
  });

  it("cleans untracked files and directories with -fd", () => {
    const cmds = discardCommands({ path: "untracked.js", xy: "??", status: "A", fresh: true }, true);
    assert.deepEqual(cmds, [["clean", "-fd", "--", "untracked.js"]]);
  });

  it("unstages files without checkout when repo has no HEAD", () => {
    const cmds = discardCommands({ path: "first.js", xy: "A ", status: "A", fresh: false }, false);
    assert.deepEqual(cmds, [["rm", "--cached", "-f", "--", "first.js"]]);
  });

  it("removes staged-then-deleted new files (AD) with rm --cached -f instead of failing checkout HEAD", () => {
    const [file] = parseStatusFiles(["AD gone.js"], {});
    assert.deepEqual(discardCommands(file, true), [["rm", "--cached", "-f", "--", "gone.js"]]);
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

  it("handles merge conflicts absent from HEAD (UA, DU) without failing checkout HEAD", () => {
    for (const entry of ["UA theirs.js", "DU deleted-us.js"]) {
      const [file] = parseStatusFiles([entry], {});
      assert.deepEqual(discardCommands(file, true), [
        ["reset", "HEAD", "--", file.path],
        ["clean", "-fd", "--", file.path],
      ]);
    }
  });

  it("uses checkout HEAD for AA conflicts since our version exists in HEAD", () => {
    const [file] = parseStatusFiles(["AA both.js"], {});
    assert.deepEqual(discardCommands(file, true), [["checkout", "HEAD", "--", "both.js"]]);
  });

  it("uses checkout HEAD for tracked modifications, deletions, and UU conflicts", () => {
    for (const entry of ["M  mod.js", " M work.js", "D  del.js", "UU both-mod.js"]) {
      const [file] = parseStatusFiles([entry], {});
      assert.deepEqual(discardCommands(file, true), [["checkout", "HEAD", "--", file.path]]);
    }
  });
});

describe("yudopr-changes runGitAction", () => {
  it("passes --literal-pathspecs to git so filenames with glob characters only hit themselves", async () => {
    const calls = [];
    globalThis.__testHerdr = {
      exec: async (cmd, args) => {
        calls.push([cmd, args]);
        return { code: 0, stdout: "", stderr: "" };
      },
    };
    try {
      const changes = new Changes();
      changes.root = "D:\\Project\\demo";
      changes.on = null;
      changes.busy = false;
      changes.loading = false;
      changes.context = { key: JSON.stringify({ on: null }) };
      changes.current = () => true;
      changes.refresh = () => {};

      let pending = Promise.resolve();
      const cx = {
        spawn: fn => { pending = fn(cx); },
        notify: () => {},
      };

      changes.runGitAction("discard", "Discard", [["clean", "-fd", "--", "[ab].txt"]], "Discarded", cx);
      await pending;

      assert.deepEqual(calls, [["git", ["--literal-pathspecs", "clean", "-fd", "--", "[ab].txt"]]]);
    } finally {
      delete globalThis.__testHerdr;
    }
  });

  it("omits --literal-pathspecs for commands without a file path separator like stash push -u", async () => {
    const calls = [];
    globalThis.__testHerdr = {
      exec: async (cmd, args) => {
        calls.push([cmd, args]);
        return { code: 0, stdout: "", stderr: "" };
      },
    };
    try {
      const changes = new Changes();
      changes.root = "D:\\Project\\demo";
      changes.on = null;
      changes.busy = false;
      changes.loading = false;
      changes.context = { key: JSON.stringify({ on: null }) };
      changes.current = () => true;
      changes.refresh = () => {};

      let pending = Promise.resolve();
      const cx = {
        spawn: fn => { pending = fn(cx); },
        notify: () => {},
      };

      changes.runGitAction("stash", "Stash", [["stash", "push", "-u"]], "Stashed", cx);
      await pending;

      assert.deepEqual(calls, [["git", ["stash", "push", "-u"]]]);
    } finally {
      delete globalThis.__testHerdr;
    }
  });

  it("unstageAll refuses to run git reset HEAD during merge conflicts", () => {
    const calls = [];
    globalThis.__testHerdr = {
      exec: async (cmd, args) => {
        calls.push([cmd, args]);
        return { code: 0, stdout: "", stderr: "" };
      },
    };
    try {
      const changes = new Changes();
      changes.root = "D:\\Project\\demo";
      changes.on = null;
      changes.hasHead = true;
      changes.files = parseStatusFiles(["UU conflict.js"], {});
      changes.context = { key: JSON.stringify({ on: null }) };
      changes.runGitAction = (_k, _l, cmds) => { calls.push(cmds); };

      const cx = { notify: () => {} };
      changes.unstageAll(cx);
      assert.deepEqual(calls, []);
      assert.match(changes.note ?? "", /conflict/i);
    } finally {
      delete globalThis.__testHerdr;
    }
  });

  it("toggleStage in unborn repo uses rm --cached -f so edited staged files unstage", () => {
    const calls = [];
    const changes = new Changes();
    changes.hasHead = false;
    changes.runGitAction = (_k, _l, cmds) => { calls.push(cmds); };
    const [file] = parseStatusFiles(["AM draft.js"], {});
    changes.toggleStage(file, { notify: () => {} });
    assert.deepEqual(calls, [[["rm", "--cached", "-f", "--", "draft.js"]]]);
  });

  it("applyStatusEntries does not overwrite commit diff while viewing History", async () => {
    let loadedDiff = false;
    const changes = new Changes();
    changes.viewMode = "history";
    changes.open = "a.js";
    changes.setLines = () => {};
    changes.current = () => true;
    changes.load = async () => { loadedDiff = true; };
    const syncInfo = { hasHead: true, branch: "main", ahead: 0, behind: 0, hasUpstream: false, stashCount: 0 };
    const git = async () => ({ code: 0, stdout: "", stderr: "" });
    await changes.applyStatusEntries("D:\\Repo", null, git, "M  a.js\0", syncInfo, { key: "k" });
    assert.equal(loadedDiff, false);
  });

  it("commit refuses to run git add -A and commit while merge conflicts remain", () => {
    const calls = [];
    const changes = new Changes();
    changes.message = "bad commit";
    changes.files = parseStatusFiles(["UU conflict.js"], {});
    changes.runGitAction = (_k, _l, cmds) => { calls.push(cmds); };
    changes.commit({ notify: () => {} });
    assert.deepEqual(calls, []);
    assert.match(changes.note ?? "", /conflict/i);
  });

  it("unstageAll uses reset HEAD -- . so MERGE_HEAD is preserved after resolving conflicts", () => {
    const calls = [];
    const changes = new Changes();
    changes.hasHead = true;
    changes.files = parseStatusFiles(["M  resolved.js"], {});
    changes.runGitAction = (_k, _l, cmds) => { calls.push(cmds); };
    changes.unstageAll({ notify: () => {} });
    assert.deepEqual(calls, [[["reset", "HEAD", "--", "."]]]);
  });

  it("load() does not overwrite History view when viewMode switches mid-flight", async () => {
    const changes = new Changes();
    const ctx = { key: "k1", on: null, dirtyAt: 0 };
    changes.context = ctx;
    changes.root = "D:\\Repo";
    changes.hasHead = true;
    changes.viewMode = "changes";
    changes.open = "a.js";
    changes.files = parseStatusFiles(["M  a.js"], {});
    changes.current = c => c === ctx;
    changes.rows = [{ kind: "", text: "commit diff" }];
    changes.setLines = lines => { changes.rows = lines; };

    let resolveDiff;
    globalThis.__testHerdr = {
      exec: () => new Promise(r => { resolveDiff = r; }),
    };
    try {
      const p = changes.load("a.js", ctx, changes.diffSeq);
      changes.viewMode = "history";
      changes.rows = [{ kind: "", text: "commit diff" }];
      resolveDiff({ code: 0, stdout: "@@ -1,1 +1,1 @@\n-old\n+new\n", stderr: "" });
      await p;
      assert.deepEqual(changes.rows, [{ kind: "", text: "commit diff" }]);
    } finally {
      delete globalThis.__testHerdr;
    }
  });

  it("setViewMode('history') reloads the previously selected commit instead of leaving diff blank", () => {
    const changes = new Changes();
    changes.viewMode = "changes";
    changes.commitsLoaded = true;
    changes.commits = [{ hash: "abc123", short: "abc123", subject: "init", ago: "1m" }];
    changes.selectedCommit = "abc123";
    changes.setLines = () => {};
    const picked = [];
    changes.pickCommit = hash => { picked.push(hash); };

    changes.setViewMode("history", { notify: () => {} });
    assert.deepEqual(picked, ["abc123"]);
  });

  it("resetForVisit clears busy/action state so switching repos during push does not lock the new repo", () => {
    const changes = new Changes();
    changes.input = { set_value: () => {} };
    changes.setLines = () => {};
    changes.context = { key: "repoA", on: null, dirtyAt: 0, busy: true, action: "push" };
    changes.busy = true;
    changes.action = "push";

    changes.resetForVisit("repoB", null);
    assert.equal(changes.busy, false);
    assert.equal(changes.action, null);
  });
});
