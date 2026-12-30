import type { ReactZoomPanPinchRef } from "react-zoom-pan-pinch";

/** Apply an absolute scale through the same bounded, centre-anchored API as +/-.
 * Button steps are additive even when wheel smoothing is enabled.
 */
export function zoomInstanceTo(
  instance: ReactZoomPanPinchRef,
  scale: number,
  animationMs: number,
): void {
  if (instance.instance.wrapperComponent === null) return;
  const { setup, state } = instance.instance;
  const target = Math.min(Math.max(scale, setup.minScale), setup.maxScale);
  const step = target - state.scale;
  if (step >= 0) void instance.zoomIn(step, animationMs);
  else void instance.zoomOut(-step, animationMs);
}
