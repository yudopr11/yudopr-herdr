# yudopr

Herdr's main window restyled into a sharp, monochrome workspace with `0px` corners, `1px` borders, square tabs, and an upgraded file explorer with inline editing and git status. Pairs cloned `sheet-*` and `changes` mods with the `yulog-dark` and `yulog-light` themes so Herdr's shipped files stay untouched.

![yudopr](preview.png)

## What you see

- The same core structure as Herdr's `main` layout: a 268px sidebar with spaces and agents, a 46px tab bar, a main terminal sheet, and a collapsible 368px right panel (`Files` and `Changes`).
- Sharp monochrome styling everywhere: `0px` sheet and pane corners, `1px` borders using the `border` theme token, square tabs without curved SVG connectors, and a `35px` `+` button in the tab bar.
- Paired `yulog-dark` (`#000000` canvas, `#09090b` chrome, `#ffffff` accent) and `yulog-light` (`#ffffff` canvas, `#f4f4f5` chrome, `#000000` accent) themes.
- The `files-edited` explorer in the right panel: git branch indicator & switcher, git-status color coding and folder dots, New File, New Folder, Rename (`F2`), Copy Path, Delete confirmation, empty-space right-click, `Ctrl+F` repo-wide quick filter, Windows-style marquee drag selection, auto-refreshing previews, Markdown Edit/Preview toggle, and an inline local file editor with `Ctrl+S` / `Cmd+S`.
- The `yudopr-changes` panel in the right panel: Stage/Unstage per file and bulk (`+ All` / `− All`), two-click Discard, `Fetch` / `Pull` / `Push` with live ahead/behind counts, `Stash` / `Pop`, manual refresh (`↻`), and a `History` view for the last 20 commits.

## How it behaves

- All standard Herdr `main` layout options work: `pane_gaps` (`off`, `4`, `8`, `12`), `sidebar_button` (`rail` or `hide`), `space_marks` (`color` or `letter`), and `helpers` (`show` or `folded`).
- Right-clicking files, folders, or empty space in `files-edited` opens `files-menu` as a floating overlay for context actions, New File / New Folder / Rename prompts, and Delete confirmation (Recycle Bin on local Windows, permanent delete on WSL/remote).
- Pressing `Ctrl+F` / `Cmd+F` toggles the quick filter bar in `files-edited`, searching loaded folders and matching unloaded repo files via `git ls-files`. Dragging in `files-edited` draws a Windows-style marquee rectangle to select contiguous items.
- Pressing `F2` with a single item selected opens the rename prompt. Pressing `Ctrl+S` (Windows/Linux) or `Cmd+S` (macOS) saves inside the inline file editor. Open text, Markdown, and local image previews auto-refresh when changed on disk.
- Activating `yudopr` leaves shipped Herdr layouts and mods (`main`, `sheet-*`, `files`, `changes`, `frame/`) untouched so Herdr updates and restarts never overwrite your setup.

## Built from

- `layouts/yudopr.json`: a clone of Herdr 0.1.21's `main`, with `"title": "yudopr"`, `"preview": "layouts/yudopr.svg"`, `"cloned_from": { "name": "main", "version": "0.1.21" }`, and `"theme": { "dark": "yulog-dark", "light": "yulog-light" }`. Sheet corners are set to `[0, 0, 0, 0]` and every mod reference points to the custom/cloned mods below.
- `layouts/yudopr.svg`: the layout picker wireframe SVG matching the sharp monochrome layout.
- `themes/yulog-dark.json` and `themes/yulog-light.json`: monochrome dark and light palettes derived from `yulog-v2`.
- `mods/yudopr-side`: cloned from `sheet-side` (`0.1.21`) with sharp `0px` corners and `1px` borders.
- `mods/yudopr-tabs`: cloned from `sheet-tabs` (`0.1.21`) with square tabs, no curved SVG connectors, and a `35px` `+` button.
- `mods/yudopr-pane`: cloned from `sheet-pane` (`0.1.21`) with sharp `0px` corners and `1px` borders.
- `mods/yudopr-changes`: cloned from `changes` (`0.1.21`) with sharp `0px` corners and `1px` borders.
- `mods/files-edited`: persistent file explorer with git branch/status support, file CRUD, Markdown preview toggle, and inline editing.
- `mods/files-menu`: floating context menu, prompt, and delete confirmation overlay used by `files-edited`.
- `mods/toast-edited`: archived edited `toast` mod (not referenced by `layouts/yudopr.json`).

## Watch out

- `files-edited` runs local/remote shell commands via `exec` (`git`, `powershell` on Windows, `sh` on POSIX) for directory listing, git branch/status, checkout, file creation, rename, delete, image previews, and opening files with the OS default handler.
- Keep `files-menu` installed alongside `files-edited`: right-click menus, New File/Rename prompts, and Delete confirmation open it via `openOverlay`.
- `mods/toast-edited` is included only as an archive and does not need to be loaded for `yudopr` to work.
- The `pane_gaps` choice values (`4`, `8`, `12`) retain rounded `[11, 11, 11, 11]` corner radii from `main`; the default `off` state uses sharp `[0, 0, 0, 0]` corners.
- Keep `gpui-kit.d.ts`, `herdr.d.ts`, `.preview/`, and `.state/` inside `~/.config/herdr-app/` untouched when syncing (`sync.ps1` excludes them automatically).

## Done when

- `herdr-app check` passes for `files-edited`, `files-menu`, `yudopr-changes`, `yudopr-pane`, `yudopr-side`, and `yudopr-tabs`.
- `herdr-app do layout.switch '{"name":"yudopr"}'` activates the layout with `yulog-dark` / `yulog-light` themes, sharp `0px` corners, square tabs, and no errors in `herdr-app status`.
- Opening the Files panel shows `files-edited` with git branch/status indicators, and right-clicking an item opens `files-menu`.
- Editing and saving a text file inside `files-edited` works with `Ctrl+S` / `Cmd+S`.
