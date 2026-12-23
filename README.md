# yudopr-herdr

Custom mods, layout, and themes for [Herdr](https://herdr.dev) (`~/.config/herdr-app`).

All shipped Herdr files stay untouched; these are cloned/custom mods referenced by the `yudopr` layout so updates and restarts won't overwrite them.

## Contents

See [RECIPE.md](RECIPE.md) for the full layout specification, behavior, and verification checklist.

### Preview

- `preview.png` — Live screenshot of the `yudopr` layout.
- `layouts/yudopr.svg` — Wireframe preview shown in Herdr's layout picker.

### Layout

- `layouts/yudopr.json` — Active layout (cloned from `main`), sharp `0px` sheet corners, wired to `yulog-dark` / `yulog-light` themes and the cloned mods below.

### Themes

- `themes/yulog-dark.json` — Sharp monochrome dark theme derived from `yulog-v2`.
- `themes/yulog-light.json` — Sharp monochrome light theme derived from `yulog-v2`.

### Mods

- `mods/files-edited/` — Enhanced persistent file explorer (git branch indicator & switcher, git-status color coding & folder dots, New File / New Folder, Rename `F2`, Copy Path, Delete confirm, empty-space right-click, `Ctrl+F` repo-wide quick filter, Windows-style marquee drag selection, auto-refreshing text/Markdown/image previews, Markdown Edit/Preview toggle, inline local file editor with `Ctrl+S`/`Cmd+S`, sharp monochrome UI).
- `mods/files-menu/` — Floating context menu, prompt (New File / New Folder / Rename), and delete confirmation overlay (Recycle Bin on local Windows, permanent-delete warning on WSL/remote) for `files-edited`.
- `mods/yudopr-changes/` — Cloned `changes` mod with sharp `0px` corners, `1px` borders, Stage/Unstage per file & bulk (`+ All` / `− All`), two-click Discard, `Fetch` / `Pull` / `Push` with ahead/behind counts, `Stash` / `Pop`, manual refresh, and a `History` view for the last 20 commits.
- `mods/yudopr-pane/` — Cloned `sheet-pane` mod with sharp `0px` corners and `1px` borders.
- `mods/yudopr-side/` — Cloned `sheet-side` mod with sharp `0px` corners and `1px` borders.
- `mods/yudopr-tabs/` — Cloned `sheet-tabs` mod with square tabs, no curved SVG connectors, and `35px` `+` button.
- `mods/toast-edited/` — Archived copy of edited `toast` mod (not currently referenced by `yudopr.json`).

## Apply with an Agent

Paste this prompt into an AI coding agent (such as `pi` or any agent with terminal access):

> Read `~/.config/herdr-app/AGENTS.md`, then add this layout: https://github.com/yudopr11/yudopr-herdr

Or use the explicit step-by-step prompt below:

> Clone `https://github.com/yudopr11/yudopr-herdr.git` (or use the local repo if already present) and apply it to my Herdr config (`~/.config/herdr-app`):
>
> 1. Run `.\sync.ps1 -Direction push` on Windows (or copy `layouts/yudopr.json`, `layouts/yudopr.svg`, `themes/yulog-dark.json`, `themes/yulog-light.json`, and all folders under `mods/` into `~/.config/herdr-app/`, keeping any existing `gpui-kit.d.ts`, `herdr.d.ts`, `.preview/`, and `.state/`).
> 2. Leave shipped Herdr files (`main`, `sheet-*`, `files`, `changes`, `frame/`) untouched.
> 3. Run `herdr-app check` on each copied mod (`files-edited`, `files-menu`, `yudopr-changes`, `yudopr-pane`, `yudopr-side`, `yudopr-tabs`).
> 4. Activate the layout with `herdr-app do layout.switch '{"name":"yudopr"}'` so the `yulog-dark` / `yulog-light` themes, sharp `0px` corners, and custom mods take effect.
> 5. Report any errors from `herdr-app check` or `layout.error`.

If you only want the **colors** without the custom layout or mods:

> Copy `themes/yulog-dark.json` and `themes/yulog-light.json` from `https://github.com/yudopr11/yudopr-herdr.git` into `~/.config/herdr-app/themes/`, then select `yulog-dark` or `yulog-light` in Herdr's theme picker (or set `"theme": { "dark": "yulog-dark", "light": "yulog-light" }` in your cloned layout).

## Usage

Pull latest changes from `~/.config/herdr-app` into this repo:

```powershell
.\sync.ps1 -Direction pull
```

Push changes from this repo back into `~/.config/herdr-app`:

```powershell
.\sync.ps1 -Direction push
```

`gpui-kit.d.ts`, `herdr.d.ts`, `.preview/`, and `.state/` are excluded by `.gitignore` and preserved inside `~/.config/herdr-app` when syncing.
