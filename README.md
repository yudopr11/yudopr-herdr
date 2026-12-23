# yudopr-herdr

A sharp, monochrome custom layout, themes, and mod suite for [Herdr](https://herdr.dev) (`~/.config/herdr-app`).

Every shipped Herdr file stays untouched — all customizations live in cloned/custom mods referenced by the `yudopr` layout, so updates and restarts won't overwrite them.

![yudopr layout preview](preview.png)

## Quick Install

Paste this prompt into an AI coding agent (such as `pi` or any agent with terminal access):

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/yudopr11/yudopr-herdr
```

### Step-by-step install

> Clone `https://github.com/yudopr11/yudopr-herdr.git` (or use the local repo if already present) and apply it to my Herdr config (`~/.config/herdr-app`):
>
> 1. Run `.\sync.ps1 -Direction push` on Windows (or copy `layouts/yudopr.json`, `layouts/yudopr.svg`, `themes/yulog-dark.json`, `themes/yulog-light.json`, and all folders under `mods/` into `~/.config/herdr-app/`, keeping any existing `gpui-kit.d.ts`, `herdr.d.ts`, `.preview/`, and `.state/`).
> 2. Leave shipped Herdr files (`main`, `sheet-*`, `files`, `changes`, `frame/`) untouched.
> 3. Run `herdr-app check` on each copied mod (`files-edited`, `files-menu`, `yudopr-changes`, `yudopr-pane`, `yudopr-side`, `yudopr-tabs`).
> 4. Activate the layout with `herdr-app do layout.switch '{"name":"yudopr"}'` so the `yulog-dark` / `yulog-light` themes, sharp `0px` corners, and custom mods take effect.
> 5. Report any errors from `herdr-app check` or `layout.error`.

### Colors only (no custom layout or mods)

> Copy `themes/yulog-dark.json` and `themes/yulog-light.json` from `https://github.com/yudopr11/yudopr-herdr.git` into `~/.config/herdr-app/themes/`, then select `yulog-dark` or `yulog-light` in Herdr's theme picker (or set `"theme": { "dark": "yulog-dark", "light": "yulog-light" }` in your cloned layout).

## Highlights

- **Sharp Monochrome Chrome** — `0px` corners, `1px` borders, square tabs without curved SVG connectors, paired with `yulog-dark` and `yulog-light` themes.
- **Persistent File Explorer (`files-edited` + `files-menu`)**
  - Git branch indicator & switcher, git-status coloring, and folder change dots.
  - Full file operations: New File / New Folder, Rename (`F2`), Delete confirmation (Recycle Bin on local Windows, permanent-delete prompt on WSL/remote), and empty-space right-click.
  - `Ctrl+F` repo-wide quick filter and Windows-style marquee drag selection.
  - Auto-refreshing text, Markdown (Edit/Preview toggle), and image previews, plus inline local editing (`Ctrl+S` / `Cmd+S`).
  - Context menus for both the file tree (`Edit File`, `Rename`, `Copy Path`, `Copy Relative Path`, `Delete`) and file previews (`Copy`, `Copy All`, `Select All` in Editor, `Copy Path`, `Copy Relative Path`).
  - Batched folder listings across Windows (`powershell`) and Linux/WSL/macOS/SSH (`sh`) with idle-poll skipping when folder watching is active.
- **Source Control (`yudopr-changes`)**
  - Scoped toolbar hierarchy: `Changes` / `History` tabs and animated refresh button in the header, conditional bulk stage/unstage bar (`+ All` / `− All`), and branch sync bar (`Stash`, `Pop`, `Fetch`, `Pull ↓N`, `Push ↑N`).
  - Per-file staging, two-click discard, commit input, and `History` view for the last 20 commits.
  - Cached repo root, lazy-loaded commit history, and unchanged-status poll skipping.

## What's Inside

See [RECIPE.md](RECIPE.md) for the full layout specification, behavior, and verification checklist.

| Path | Description |
| --- | --- |
| `layouts/yudopr.json` | Active layout (cloned from `main`), sharp `0px` corners, wired to `yulog-dark` / `yulog-light` and custom mods |
| `layouts/yudopr.svg` | Wireframe preview shown in Herdr's layout picker |
| `themes/yulog-dark.json` | Sharp monochrome dark theme derived from `yulog-v2` |
| `themes/yulog-light.json` | Sharp monochrome light theme derived from `yulog-v2` |
| `mods/files-edited/` | Enhanced file explorer with git integration, previews, and local inline editor |
| `mods/files-menu/` | Floating context menu, prompt overlay, and delete confirmation for `files-edited` |
| `mods/yudopr-changes/` | Source control panel with stage, discard, sync, stash, and commit history |
| `mods/yudopr-pane/` | Cloned `sheet-pane` mod with sharp `0px` corners and `1px` borders |
| `mods/yudopr-side/` | Cloned `sheet-side` mod with sharp `0px` corners and `1px` borders |
| `mods/yudopr-tabs/` | Cloned `sheet-tabs` mod with square tabs and `35px` `+` button |
| `mods/toast-edited/` | Archived copy of edited `toast` mod (not referenced by `yudopr.json`) |

## Sync & Development

Sync between this repo and `~/.config/herdr-app`:

```powershell
# Pull from ~/.config/herdr-app into this repo
.\sync.ps1 -Direction pull

# Push from this repo into ~/.config/herdr-app
.\sync.ps1 -Direction push
```

`gpui-kit.d.ts`, `herdr.d.ts`, `.preview/`, and `.state/` are excluded by `.gitignore` and preserved inside `~/.config/herdr-app`.

Run the unit & integration tests (zero dependencies, built-in `node:test`):

```powershell
node --test
```

See [AGENTS.md](AGENTS.md) for contributor conventions, TDD workflow, and Herdr mod gotchas.
