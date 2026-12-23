# yudopr-herdr

Custom mods, layout, and themes for [Herdr](https://herdr.dev) (`~/.config/herdr-app`).

All shipped Herdr files stay untouched; these are cloned/custom mods referenced by the `yudopr` layout so updates and restarts won't overwrite them.

## Contents

### Layout
- `layouts/yudopr.json` — Active layout (cloned from `main`), sharp `0px` sheet corners, wired to `yulog-dark` / `yulog-light` themes and the cloned mods below.

### Themes
- `themes/yulog-dark.json` — Sharp monochrome dark theme derived from `yulog-v2`.
- `themes/yulog-light.json` — Sharp monochrome light theme derived from `yulog-v2`.

### Mods
- `mods/files-edited/` — Enhanced persistent file explorer (git branch indicator, git-status color coding & folder dots, New File, Rename `F2`, Copy Path, Delete confirm, Markdown Edit/Preview toggle, inline local file editor with `Ctrl+S`/`Cmd+S`, sharp monochrome UI).
- `mods/files-menu/` — Floating context menu, prompt (New File / Rename), and delete confirmation overlay for `files-edited`.
- `mods/yudopr-changes/` — Cloned `changes` mod with sharp `0px` corners and `1px` borders.
- `mods/yudopr-pane/` — Cloned `sheet-pane` mod with sharp `0px` corners and `1px` borders.
- `mods/yudopr-side/` — Cloned `sheet-side` mod with sharp `0px` corners and `1px` borders.
- `mods/yudopr-tabs/` — Cloned `sheet-tabs` mod with square tabs, no curved SVG connectors, and `35px` `+` button.
- `mods/toast-edited/` — Archived copy of edited `toast` mod (not currently referenced by `yudopr.json`).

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
