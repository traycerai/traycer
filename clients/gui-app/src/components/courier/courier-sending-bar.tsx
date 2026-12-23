import { useCallback, type ReactNode } from "react";
import {
  STATUS_ANIMATION_SMOOTH_CADENCE_MS,
  useStatusAnimation,
} from "@/lib/animation/status-animation-clock";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import "./courier-sending-bar.css";

/** One pass of the lit stretch across the bubble's bottom edge. */
const SWEEP_MS = 2400;
/** The lit stretch's width, as a share of the edge. */
const LIT_SHARE = 0.4;
/**
 * The mask's position at the start and end of a pass: with a mask
 * `LIT_SHARE` of the edge wide, a position of p% puts its left side at
 * p × (1 − LIT_SHARE) of the edge, so these take it from just off the left
 * end to just off the right.
 */
const SWEEP_FROM_PERCENT = (-LIT_SHARE / (1 - LIT_SHARE)) * 100;
const SWEEP_TO_PERCENT = (1 / (1 - LIT_SHARE)) * 100;

function writeSweep(element: HTMLSpanElement, elapsedMs: number): void {
  const progress = (elapsedMs % SWEEP_MS) / SWEEP_MS;
  const at =
    SWEEP_FROM_PERCENT + progress * (SWEEP_TO_PERCENT - SWEEP_FROM_PERCENT);
  element.style.maskImage =
    "linear-gradient(90deg, transparent, black, transparent)";
  element.style.maskSize = `${LIT_SHARE * 100}% 100%`;
  element.style.maskRepeat = "no-repeat";
  element.style.maskPosition = `${at}% 0`;
}

function clearSweep(element: HTMLSpanElement): void {
  element.style.maskImage = "";
  element.style.maskSize = "";
  element.style.maskRepeat = "";
  element.style.maskPosition = "";
}

/**
 * The person's message on its way to the model, in a bot's conversation: a
 * 1px line along the inside of the bubble's bottom edge, curving up its
 * corners, in the muted colour at low opacity, with a slow sweep. It is
 * drawn over the bubble and takes no room, so the bubble keeps its size as
 * it comes and goes. With reduced motion or the app's animation switch off
 * it is the same line, still. It says nothing to a screen reader: the row's
 * own live region names the state.
 *
 * Mounted inside a positioned bubble whose corners it inherits.
 */
export function CourierSendingBar(): ReactNode {
  const motion = useMotionEnabled();
  const sweep = useStatusAnimation(
    writeSweep,
    clearSweep,
    STATUS_ANIMATION_SMOOTH_CADENCE_MS,
  );
  // The clock's ref, or none while motion is off, which also clears a sweep
  // under way when the switch turns off.
  const ref = useCallback(
    (element: HTMLSpanElement | null) => (motion ? sweep(element) : undefined),
    [motion, sweep],
  );
  return (
    <span
      ref={ref}
      aria-hidden
      data-testid="courier-sending-bar"
      data-courier-sending-bar=""
      data-motion={motion ? "sweep" : "still"}
      className="pointer-events-none absolute inset-0 border-b border-muted-foreground/40"
    />
  );
}
