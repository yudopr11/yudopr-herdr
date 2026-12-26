// Floating context menu, prompt (new file / new folder / rename), and delete confirmation for Herdr's Files explorer.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";

const bus = globalThis[Symbol.for("herdr.filesMenu.v1")] ??= new Map();

export default class FilesMenu extends View {
  init(_props, cx) {
    this.index = 0;
    this.confirming = false;
    this.promptMode = null;
    this.text = "";
    this.input = null;
    this.handle = cx.focus_handle();
    const p = props() ?? {};
    if (p.mode === "new-file" || p.mode === "new-folder" || p.mode === "rename") {
      this.startPrompt(p.mode, p.value ?? "", cx);
    } else {
      this.handle.focus();
    }
  }

  startPrompt(mode, initialValue, cx) {
    this.promptMode = mode;
    this.text = initialValue;
    this.input?.release?.();
    const placeholders = { "new-file": "filename.ext", "new-folder": "folder-name", rename: "New name" };
    this.input = InputState.new({ value: initialValue, placeholder: placeholders[mode] ?? "Name" });
    if (initialValue) {
      const dot = mode === "rename" ? initialValue.lastIndexOf(".") : -1;
      const end = dot > 0 ? dot : initialValue.length;
      this.input.set_selected_range({ start: 0, end });
    }
    this.input.on("change", (_e, innerCx) => { this.text = this.input.value(); innerCx.notify(); });
    this.input.on("submit", () => this.submitPrompt());
    this.input.focus();
    cx.timer.after(120, () => this.input?.focus());
    cx.notify();
  }

  releaseInput() {
    this.input?.release?.();
    this.input = null;
  }

  submitPrompt() {
    const trimmed = this.text.trim();
    if (!trimmed) return;
    const p = props() ?? {};
    const data = this.payload();
    const mode = this.promptMode ?? p.mode;
    const handlers = { "new-file": data?.onNewFile, "new-folder": data?.onNewFolder, rename: data?.onRename };
    const fn = handlers[mode];
    this.releaseInput();
    if (p.token) bus.delete(p.token);
    if (p.overlay) closeOverlay(p.overlay);
    if (fn) fn(trimmed);
  }

  payload() {
    const p = props() ?? {};
    return bus.get(p.token) ?? null;
  }

  dismiss() {
    const p = props() ?? {};
    this.releaseInput();
    if (p.token && !p.keepToken) bus.delete(p.token);
    if (p.overlay) closeOverlay(p.overlay);
  }

  close() {
    const p = props() ?? {};
    this.releaseInput();
    if (p.token && !p.keepToken) bus.delete(p.token);
  }

  previewMenuItems(data) {
    const items = [];
    if (data.hasSelection) {
      items.push({ id: "copy-sel", label: "Copy", run: actionCx => data.onCopySelection(actionCx) });
    }
    items.push({ id: "copy-all", label: "Copy All", run: actionCx => data.onCopyAll(actionCx) });
    if (data.onSelectAll) {
      items.push({ id: "select-all", label: "Select All", run: actionCx => data.onSelectAll(actionCx) });
    }
    items.push({ sep: true });
    items.push({ id: "copy-abs", label: "Copy Path", run: actionCx => data.onCopyPath(false, actionCx) });
    items.push({ id: "copy-rel", label: "Copy Relative Path", run: actionCx => data.onCopyPath(true, actionCx) });
    return items;
  }

  menuItems(data) {
    if (!data) return [];
    if (data.previewMenu) return this.previewMenuItems(data);
    if (data.empty) {
      return [
        { id: "new-file", label: "New File", keepOpen: true, run: actionCx => this.startPrompt("new-file", "", actionCx) },
        { id: "new-folder", label: "New Folder", keepOpen: true, run: actionCx => this.startPrompt("new-folder", "", actionCx) },
      ];
    }
    const items = [];
    const isFile = Boolean(data.single && !data.single.dir);
    if (data.single) {
      if (data.single.dir) {
        items.push({ id: "toggle", label: data.single.open ? "Collapse" : "Expand", run: actionCx => data.onToggle(actionCx) });
      } else {
        items.push({ id: "open", label: "Edit File", run: actionCx => data.onOpen(actionCx) });
      }
      items.push({ sep: true });
    }
    if (!isFile) {
      items.push({ id: "new-file", label: "New File", keepOpen: true, run: actionCx => this.startPrompt("new-file", "", actionCx) });
      items.push({ id: "new-folder", label: "New Folder", keepOpen: true, run: actionCx => this.startPrompt("new-folder", "", actionCx) });
    }
    if (data.single) {
      const base = data.single.path.includes("/") ? data.single.path.slice(data.single.path.lastIndexOf("/") + 1) : data.single.path;
      items.push({ id: "rename", label: "Rename", keepOpen: true, run: actionCx => this.startPrompt("rename", base, actionCx) });
    }
    items.push({ sep: true });
    items.push({ id: "copy-abs", label: data.count > 1 ? `Copy Paths (${data.count})` : "Copy Path", run: actionCx => data.onCopy(false, actionCx) });
    items.push({ id: "copy-rel", label: data.count > 1 ? `Copy Relative Paths (${data.count})` : "Copy Relative Path", run: actionCx => data.onCopy(true, actionCx) });
    items.push({ sep: true });
    items.push({
      id: "delete",
      label: data.count > 1 ? `Delete (${data.count} items)` : "Delete",
      danger: true,
      keepOpen: true,
      run: actionCx => {
        this.confirming = true;
        actionCx.notify();
      },
    });
    return items;
  }

  renderMenuItem(item, selectable, runItem, t) {
    if (item.sep) return div().h(1).my(4).mx(6).bg(t.border);
    const si = selectable.indexOf(item);
    const active = si === this.index;
    return h_flex()
      .id(`ctx-${item.id}`)
      .h(28)
      .mx(4)
      .px(10)
      .items_center()
      .rounded(0)
      .cursor_pointer()
      .when(active, el => el.bg(t.hover))
      .hover(s => s.bg(t.hover))
      .on_hover((hovered, cx) => {
        if (hovered && this.index !== si) {
          this.index = si;
          cx.notify();
        }
      })
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        runItem(item, clickCx);
      })
      .child(div().flex_1().min_w(0).truncate().text_color(item.danger ? t.ansi1 : t.foreground).child(item.label));
  }

  renderMenu() {
    const t = theme();
    const data = this.payload();
    const items = this.menuItems(data);
    const selectable = items.filter(i => !i.sep);
    const runItem = (item, actionCx) => {
      if (!item) return;
      if (item.keepOpen) {
        item.run(actionCx);
        return;
      }
      const p = props() ?? {};
      item.run(actionCx);
      if (p.token) bus.delete(p.token);
      if (p.overlay) closeOverlay(p.overlay);
    };
    const onKey = (e, keyCx) => {
      if (!selectable.length) return;
      if (e.key === "escape") this.dismiss();
      else if (e.key === "down") { this.index = (this.index + 1) % selectable.length; keyCx.notify(); }
      else if (e.key === "up") { this.index = (this.index - 1 + selectable.length) % selectable.length; keyCx.notify(); }
      else if (e.key === "enter") runItem(selectable[this.index], keyCx);
      else return;
      keyCx.stop_propagation();
    };

    return v_flex()
      .id("files-ctx-menu")
      .track_focus(this.handle)
      .on_mouse_down_out(() => this.dismiss())
      .on_key_down(onKey)
      .w(210)
      .py(4)
      .rounded(0)
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .text_size(12.5)
      .children(items.map(item => this.renderMenuItem(item, selectable, runItem, t)));
  }

  deleteCopy(count, recycleBin) {
    if (recycleBin) {
      return {
        heading: count > 1 ? `Move ${count} items to Recycle Bin?` : "Move to Recycle Bin?",
        fallback: count === 1 ? "This item will be moved to the Recycle Bin." : `${count} items will be moved to the Recycle Bin.`,
      };
    }
    return {
      heading: count > 1 ? `Permanently delete ${count} items?` : "Permanently delete?",
      fallback: count === 1 ? "This item will be permanently deleted." : `${count} items will be permanently deleted.`,
    };
  }

  renderConfirmDelete() {
    const t = theme();
    const data = this.payload();
    const count = data?.count ?? 0;
    const { heading, fallback } = this.deleteCopy(count, data?.recycleBin !== false);
    const detail = data?.preview ?? fallback;
    const confirm = actionCx => {
      const p = props() ?? {};
      const fn = data?.onDelete;
      if (p.token) bus.delete(p.token);
      if (p.overlay) closeOverlay(p.overlay);
      if (fn) fn(actionCx);
    };
    const btn = (id, label, bg, fg, onClick) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(0).border_1().border_color(id === "del-cancel" ? t.border : bg).bg(bg).text_color(fg).cursor_pointer().hover(s => s.opacity(0.88)).on_click(onClick).child(label);

    const isDialog = (props() ?? {}).mode === "confirm-delete";
    return v_flex()
      .id("files-confirm-delete")
      .track_focus(this.handle)
      .on_mouse_down_out(() => this.dismiss())
      .on_key_down((e, keyCx) => {
        if (e.key === "enter") confirm(keyCx);
        else if (e.key === "escape") this.dismiss();
        else return;
        keyCx.stop_propagation();
      })
      .when(isDialog, el => el.size_full())
      .when(!isDialog, el => el.w(280).border_1().border_color(t.border))
      .min_h(0)
      .p(14)
      .gap(10)
      .rounded(0)
      .bg(t.popover)
      .text_size(12.5)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(13.5).font_semibold().text_color(t.foreground).child(heading))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().max_h(120).overflow_y_scrollbar().text_size(11.5).text_color(t.muted).child(detail))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(btn("del-cancel", "Cancel", t.raised, t.foreground, () => this.dismiss()))
        .child(btn("del-yes", "Delete", t.ansi1, t.background, (_e, clickCx) => confirm(clickCx))));
  }

  renderPrompt() {
    const t = theme();
    const p = props() ?? {};
    const isDialog = p.mode === "new-file" || p.mode === "new-folder" || p.mode === "rename";
    const meta = {
      "new-file": { title: "New File", actionLabel: "Create" },
      "new-folder": { title: "New Folder", actionLabel: "Create" },
      rename: { title: "Rename", actionLabel: "Rename" },
    };
    const { title, actionLabel } = meta[this.promptMode ?? p.mode] ?? meta.rename;
    const btn = (id, label, bg, fg, onClick) =>
      h_flex().id(id).h(30).px(12).items_center().rounded(0).border_1().border_color(id === "pm-cancel" ? t.border : bg).bg(bg).text_color(fg).cursor_pointer().hover(s => s.opacity(0.88)).on_click(onClick).child(label);

    return v_flex()
      .id("files-prompt")
      .track_focus(this.handle)
      .on_mouse_down_out(() => this.dismiss())
      .on_key_down((e, keyCx) => {
        if (e.key === "escape") { this.dismiss(); keyCx.stop_propagation(); }
      })
      .when(isDialog, el => el.size_full())
      .when(!isDialog, el => el.w(280).border_1().border_color(t.border))
      .p(14)
      .gap(10)
      .rounded(0)
      .bg(t.popover)
      .text_size(12.5)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(13.5).font_semibold().text_color(t.foreground).child(title))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(Input.new(this.input).h(32).px(9).rounded(0).border_1().border_color(t.accent).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(btn("pm-cancel", "Cancel", t.raised, t.foreground, () => this.dismiss()))
        .child(btn("pm-save", actionLabel, t.solid, t.solid_foreground, () => this.submitPrompt())));
  }

  render() {
    const p = props() ?? {};
    if (this.promptMode || p.mode === "new-file" || p.mode === "new-folder" || p.mode === "rename") return this.renderPrompt();
    return (p.mode === "confirm-delete" || this.confirming) ? this.renderConfirmDelete() : this.renderMenu();
  }
}
