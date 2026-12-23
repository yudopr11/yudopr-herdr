// How notifications look (minimalist style). Anything can post one with notify({ title, body,
// level, icon, action }); replace this mod to restyle them all. Click to
// run its action (e.g. go to the agent) and dismiss it.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

export default class Toast extends View {
  render() {
    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => {
      if (p.fitHeight) return div().child(value);
      const line = typeof value === "string" ? value.split("\n", 1)[0] : value;
      return div().truncate().child(line);
    };
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(52).flex_none().py(10))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(14)
      .gap(10)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(16).h(16).flex_none() : div().size(7).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .gap(1)
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_medium().text_size(12.5).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(11.5).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(11.5).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(2).rounded(4).bg(t.raised)
              .text_size(11.5).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
