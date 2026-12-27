/** The renderer and the reader must agree before either can omit message bodies. */
export function outsideActivityView(
  worker: boolean,
  focused: boolean,
): "worker" | "focused" | undefined {
  if (worker) return "worker";
  return focused ? "focused" : undefined;
}
