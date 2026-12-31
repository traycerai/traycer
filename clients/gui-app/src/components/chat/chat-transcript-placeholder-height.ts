import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";

/**
 * The OPENING guess at an unhydrated row's rendered height, in px.
 *
 * Use the skeleton's byteLength until row measurements can calibrate or
 * replace the estimate. When LegendList remeasures on hydration, the
 * latch keeps the tail pinned if the reader is following it.
 *
 * ## Why bytes alone are capped so hard
 *
 * Because `byteLength` on its own is a WEAK predictor of pixels, and measuring
 * a real transcript is what settled it. In a 403-row chat the two roles carried
 * almost the same bytes and rendered 39x apart:
 *
 * | role      | byteLength (p50) | renders | px per byte |
 * | --------- | ---------------- | ------- | ----------- |
 * | user      | 31,612           | 212px   | 0.0067      |
 * | assistant | 30,902           | 8,224px | 0.266       |
 *
 * A long user message is clamped to a bubble; an assistant turn of the same
 * size draws every line of it. So the linear byte model cannot be trusted far
 * from the floor without measured calibration. A higher uncalibrated cap
 * can overestimate long user rows.
 *
 * Keep these exports separate so the row component supports Fast Refresh.
 */
export const PLACEHOLDER_MIN_HEIGHT_PX = 44;
export const PLACEHOLDER_UNCALIBRATED_MAX_HEIGHT_PX = 320;
/**
 * The floor of the CALIBRATED ceiling. Once a scale factor exists the estimate
 * may reach real row heights; this is only the absurdity rail beneath which
 * that ceiling never drops, and it rises to the tallest row actually measured.
 */
export const PLACEHOLDER_MAX_HEIGHT_PX = 3200;
/** Bytes of transcript that typically render as one line at usual widths. */
const PLACEHOLDER_BYTES_PER_LINE = 80;
const PLACEHOLDER_LINE_HEIGHT_PX = 22;

/**
 * A row the skeleton has not described yet.
 *
 * Deliberately NOT the one-line floor. A hole in the skeleton means "a row
 * exists here and nothing about it has arrived", and most rows in a transcript
 * are assistant turns, so sizing it as a single line guarantees the largest
 * possible correction the moment anything lands. This is superseded by the
 * measured average as soon as the memory has samples.
 */
export const PLACEHOLDER_UNKNOWN_HEIGHT_PX = 120;

/**
 * Clamp a candidate height into the range a placeholder may occupy.
 *
 * `ceiling` lets a caller that has MEASURED taller rows raise the cap to what
 * this chat's rows actually reach. A fixed cap below the real distribution is
 * not a safety rail, it is a guaranteed jump: rows that genuinely draw 8000px
 * would be held at 3200 and correct by 5000px the moment a body landed.
 */
export function clampPlaceholderHeight(
  height: number,
  ceiling: number,
): number {
  return Math.min(
    Math.max(PLACEHOLDER_MIN_HEIGHT_PX, ceiling),
    Math.max(PLACEHOLDER_MIN_HEIGHT_PX, Math.round(height)),
  );
}

/**
 * The linear byte model, UNCLAMPED.
 *
 * The memory calibrates against this rather than the clamped result, because a
 * clamped base is flat across everything above the cap - and a scale factor
 * fitted to a flat base cannot recover the size signal the clamp destroyed.
 */
export function rawPlaceholderRowHeight(byteLength: number): number {
  const lines = Math.ceil(byteLength / PLACEHOLDER_BYTES_PER_LINE);
  return PLACEHOLDER_MIN_HEIGHT_PX + lines * PLACEHOLDER_LINE_HEIGHT_PX;
}

/**
 * The estimate with no measurements behind it - the fallback for a surface that
 * keeps no memory, and the opening guess before this chat has calibrated.
 */
export function placeholderRowHeight(entry: RowSkeletonEntry | null): number {
  if (entry === null) return PLACEHOLDER_UNKNOWN_HEIGHT_PX;
  return clampPlaceholderHeight(
    rawPlaceholderRowHeight(entry.byteLength),
    PLACEHOLDER_UNCALIBRATED_MAX_HEIGHT_PX,
  );
}
