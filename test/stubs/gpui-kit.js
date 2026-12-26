export class View {}
export const div = () => ({});
export const svg = () => ({});
export const image = () => ({});
export class PathBuilder {
  static fill() {
    return { move_to() {}, line_to() {}, close() {}, build() { return {}; } };
  }
}
export const Background = { linear_gradient: () => ({}) };
