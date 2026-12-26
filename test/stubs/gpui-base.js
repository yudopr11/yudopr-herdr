export const v_flex = () => ({});
export const h_flex = () => ({});
export const Button = { new: () => ({}) };
export class InputState {
  static new() {
    return {};
  }
}
export const Input = { new: () => ({}) };
export class EditorState {
  static new(opts = {}) {
    let val = opts.value ?? "";
    return {
      readOnly: Boolean(opts.readonly),
      value: () => val,
      set_value: v => { val = v; },
      selected_range: () => ({ start: 0, end: 0 }),
      on: () => {},
      release: () => {},
    };
  }
}
export const Editor = { new: () => ({}) };
export const TextView = { markdown: () => ({}) };
export class ScrollHandle {
  static new() {
    return {};
  }
}
export const Scrollbar = { vertical: () => ({}) };
export const v_virtual_list = () => ({});
