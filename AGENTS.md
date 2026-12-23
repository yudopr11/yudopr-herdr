# AGENTS.md

Custom Herdr layout repo (`yudopr-herdr`). Changes live here and are pushed to `~/.config/herdr-app`.

## Structure

- `layouts/` — `yudopr.json`, `yudopr.svg`
- `themes/` — `yulog-dark.json`, `yulog-light.json`
- `mods/` — custom/edited Herdr mods (`files-edited`, `files-menu`, `yudopr-changes`, `yudopr-pane`, `yudopr-side`, `yudopr-tabs`, `toast-edited`)
- `test/` — zero-dependency unit & contract tests using Node's built-in `node:test`
- `sync.ps1` — pushes/pulls listed mods, layouts, and themes between this repo and `~/.config/herdr-app` (excludes `gpui-kit.d.ts`, `herdr.d.ts`, `.preview/`, `.state/`)

## Rules

- Never edit shipped Herdr files outside the synced custom mods/layouts/themes.
- Leave `mods/*/jsconfig.json` and `mods/toast-edited/` intact unless explicitly requested.
- Keep sharp monochrome styling (`0px` corners, `1px` borders, `t.solid` / `t.raised` / `t.border` tokens).
- Keep functions simple (cyclomatic complexity `< 15`, no nested ternaries).
- Ensure file operations and performance optimizations work on both Windows (local/remote) and Linux/WSL/macOS/SSH.

## TDD & Verification Workflow

For bug fixes and new behavior:
1. Write or update a failing test in `test/` first (Red).
2. Make the minimal fix in `mods/` (Green).
3. Run all checks below before finishing:

```powershell
node --test
node --check mods/files-edited/main.js
node --check mods/files-menu/main.js
powershell -NoProfile -ExecutionPolicy Bypass -File ./sync.ps1 -Direction push
herdr-app check "$env:USERPROFILE\.config\herdr-app\mods\files-edited"
herdr-app check "$env:USERPROFILE\.config\herdr-app\mods\files-menu"
herdr-app status
```

Note: `herdr-app check` requires the synced path under `~/.config/herdr-app/mods/<name>`. A `WARN ... stranded script tasks` line on reload is expected as long as the check prints `check passed`.

## Mod Gotchas

- **Overlay `cx` isolation (`files-menu` → `files-edited`):** Do not call `files-edited` focus/selection/clipboard mutations directly from `files-menu`'s closing `on_click` callback. Queue them on `this.pendingAction` in `files-edited` so `runPendingAction(action, cx)` runs in `files-edited`'s own context after the popup closes.
- **Menu payload flags:** In `menuBus` payloads, `preview` is the delete-confirmation filename string. Use `previewMenu: true` to select the file-preview right-click menu.
- **Markdown preview:** `TextView.markdown(...)` has no programmatic `set_selected_range` / `select_all` API in `gpui-kit.d.ts`, so **Select All** is only shown in Editor mode.
- **Remote saving:** `writeTextFile` in `herdr.d.ts` is local-only (no `on` parameter), so inline file saving stays disabled on remote targets.
