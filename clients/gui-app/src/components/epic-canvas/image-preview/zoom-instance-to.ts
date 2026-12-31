import type { ReactZoomPanPinchRef } from "react-zoom-pan-pinch";
import { ZOOM_STEP } from "./image-preview-transform";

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

/** Keep button zoom proportional to the live scale, even mid-animation. */
export function zoomInstanceByStep(
  instance: ReactZoomPanPinchRef | null,
  direction: "in" | "out",
  animationMs: number,
): void {
  if (instance === null) return;
  const factor = Math.exp(direction === "in" ? ZOOM_STEP : -ZOOM_STEP);
  zoomInstanceTo(instance, instance.instance.state.scale * factor, animationMs);
}
