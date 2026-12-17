import { useCallback, type ReactNode } from "react";
import {
  STATUS_ANIMATION_SMOOTH_CADENCE_MS,
  useStatusAnimation,
} from "@/lib/animation/status-animation-clock";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { cn } from "@/lib/utils";

/** One trip of the lit stretch from one end of the track to the other. */
const TRIP_MS = 1400;
/**
 * How far the stretch travels, in its own width: it is two fifths of the
 * track, so this takes it from the left end to the right and never off it.
 */
const TRAVEL_PERCENT = 150;

/** Out and back, slowing into each turn: a cosine, whose period is two trips. */
function writeTravel(element: HTMLSpanElement, elapsedMs: number): void {
  const along = 0.5 - 0.5 * Math.cos((Math.PI * elapsedMs) / TRIP_MS);
  element.style.transform = `translateX(${along * TRAVEL_PERCENT}%)`;
}

function clearTravel(element: HTMLSpanElement): void {
  element.style.transform = "";
}

/**
 * A person's message the bot has not taken yet, in the corner of its bubble: a
 * short track with a lit stretch that travels from end to end and back. It is
 * driven by the shared status clock, since a message can wait for minutes and
 * several can wait at once. With reduced motion or the app's animation switch
 * off the whole track is lit, fainter and still. It says nothing to a screen
 * reader: the row's own live region names the state.
 */
export function CourierWaitingBar(): ReactNode {
  const motion = useMotionEnabled();
  const travel = useStatusAnimation(
    writeTravel,
    clearTravel,
    STATUS_ANIMATION_SMOOTH_CADENCE_MS,
  );
  // The clock's ref, or none while motion is off, which also clears a trip
  // under way when the switch turns off.
  const ref = useCallback(
    (element: HTMLSpanElement | null) => (motion ? travel(element) : undefined),
    [motion, travel],
  );
  return (
    <span
      aria-hidden
      data-testid="courier-waiting-bar"
      data-motion={motion ? "travel" : "still"}
      className="inline-block h-1 w-7 overflow-hidden rounded-full bg-foreground/15 align-middle"
    >
      <span
        ref={ref}
        className={cn(
          "block h-full rounded-full bg-foreground/60",
          motion ? "w-2/5" : "w-full opacity-45",
        )}
      />
    </span>
  );
}
