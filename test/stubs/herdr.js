export const spaces = () => [];
export const panes = () => [];
export const focused = () => null;
export const exec = async (...args) => {
  if (globalThis.__testHerdr?.exec) return globalThis.__testHerdr.exec(...args);
  return { code: 0, stdout: "", stderr: "" };
};
export const readTextFile = async (...args) => {
  if (globalThis.__testHerdr?.readTextFile) return globalThis.__testHerdr.readTextFile(...args);
  return "";
};
export const writeTextFile = async (...args) => {
  if (globalThis.__testHerdr?.writeTextFile) return globalThis.__testHerdr.writeTextFile(...args);
};
export const watchFolder = () => ({ cancel() {} });
export const theme = () => ({});
export const settings = () => globalThis.__testHerdr?.settings ?? { wsl: false };
export const window = () => ({
  platform: globalThis.__testHerdr?.platform ?? "windows",
  active: true,
});
export const props = () => ({});
export const openOverlay = opts => {
  if (globalThis.__testHerdr) globalThis.__testHerdr.lastOverlay = opts;
};
export const closeOverlay = () => {};
export const notify = () => {};
export const home = () => globalThis.__testHerdr?.home ?? "C:/Users/test";
export const appHome = () => "C:/Users/test/.config/herdr-app";
export const checking = () => Boolean(globalThis.__testHerdr?.checking);
export const run = () => null;
export const hc = async () => ({ code: 0, stdout: "", stderr: "" });
export const agents = () => [];
export const terminals = () => [];
export const machines = () => [];
export const shared = () => undefined;
export const setShared = () => {};
export const setAgentOrder = () => {};
export const layout = () => null;
export const layoutOptions = () => ({});
export const keys = () => [];
export const updates = () => null;
