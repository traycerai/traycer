import { flushSync } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";

export interface UseMeasuredElementHeightResult {
  readonly setElement: (element: HTMLDivElement | null) => void;
  readonly element: HTMLDivElement | null;
  readonly height: number;
}

type SetHeight = (update: (current: number) => number) => void;

export interface MeasuredElement extends UseMeasuredElementHeightResult {
  readonly setHeight: SetHeight;
}

/**
 * A hold, with unrounded heights. Until its first delivery it knows only the
 * height reported when it began (`null` if nothing was reported yet); that
 * delivery is its baseline. From then on it reports `reported` plus the
 * element's change from `baseline`.
 */
type MeasuredHeightHold =
  | { readonly kind: "awaiting-baseline"; readonly reported: number | null }
  | {
      readonly kind: "tracking";
      readonly reported: number;
      readonly baseline: number;
    };

/**
 * ResizeObserver-measured height of a callback-ref'd element, rounded up to
 * the nearest pixel. A callback ref (`setElement`, not a plain `useRef`) so
 * the measuring effect re-runs precisely when the underlying DOM node
 * attaches or detaches (conditional rendering, not just a resize) - a plain
 * ref would not re-fire for that transition. A non-positive reading is
 * ignored (height keeps its last known value) rather than collapsing
 * reserved layout space to zero.
 *
 * While `held`, the height moves only by what the element changes after the
 * hold began. A hold that begins on a mounted element observes it again and
 * takes that first delivery as its baseline; one that begins as the element
 * attaches takes the attach reading. It reports the height it began with plus
 * the element's change from the baseline. Releasing it observes the element
 * again, so the next delivery reports the height it has then. Beginning and
 * releasing read nothing: every later reading comes from a delivery, after
 * that frame's layout.
 *
 * A concealed chat tile holds its dock's height. The dock drops its
 * focused-only banners in the commit that conceals it and draws them again in
 * the one that shows it, so the transcript laid out against that height moves
 * through neither. A card the dock gains or loses while concealed still moves
 * it.
 */
export function useMeasuredElementHeight(
  held: boolean,
): UseMeasuredElementHeightResult {
  const { setHeight, ...measured } = useMeasuredElement();
  useMeasureElement(measured.element, held, setHeight, "normal");
  return measured;
}

/**
 * The element and its height without the measuring, for an owner that must
 * not be drawn when `held` changes: a child of it measures, with
 * {@link useMeasureElement}.
 */
export function useMeasuredElement(): MeasuredElement {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(0);
  return { setElement, element, height, setHeight };
}

/** The measuring half of {@link useMeasuredElementHeight}. */
export function useMeasureElement(
  element: HTMLDivElement | null,
  held: boolean,
  setHeight: SetHeight,
  timing: "before-paint" | "normal",
): void {
  const observerRef = useRef<ResizeObserver | null>(null);
  // The unrounded height last reported, `null` before the first: a hold
  // begins from it.
  const reportedRef = useRef<number | null>(null);
  const holdRef = useRef<MeasuredHeightHold | null>(null);
  // Set by the commit that attaches an element, to its attach reading, and
  // taken by the hold effect in that same commit.
  const attachReadingRef = useRef<{ readonly height: number | null } | null>(
    null,
  );
  useLayoutEffect(() => {
    if (!element) return;
    const reporter = { reportedRef, setHeight };
    const attached = readHeight(element);
    attachReadingRef.current = { height: attached };
    if (attached !== null) reportHeight(attached, reporter);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      applyDelivery(element, holdRef, reporter, timing);
    });
    observer.observe(element);
    observerRef.current = observer;
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [element, setHeight, timing]);
  useLayoutEffect(() => {
    const attach = attachReadingRef.current;
    attachReadingRef.current = null;
    if (!held || element === null) return;
    if (attach === null) {
      holdRef.current = {
        kind: "awaiting-baseline",
        reported: reportedRef.current,
      };
      observeAgain(observerRef.current, element);
    } else {
      // Nothing was shown before the attach reading, so there is nothing to
      // hold against it: it is the baseline, and the attach observation still
      // to be delivered reports the element's change from it.
      holdRef.current =
        attach.height === null
          ? { kind: "awaiting-baseline", reported: null }
          : {
              kind: "tracking",
              reported: attach.height,
              baseline: attach.height,
            };
    }
    return () => {
      holdRef.current = null;
      observeAgain(observerRef.current, element);
    };
  }, [element, held]);
}

interface HeightReporter {
  readonly reportedRef: { current: number | null };
  readonly setHeight: SetHeight;
}

function reportHeight(next: number, reporter: HeightReporter): void {
  reporter.reportedRef.current = next;
  const rounded = Math.ceil(next);
  reporter.setHeight((current) => (current === rounded ? current : rounded));
}

function applyDelivery(
  element: HTMLDivElement,
  holdRef: { current: MeasuredHeightHold | null },
  reporter: HeightReporter,
  timing: "before-paint" | "normal",
): void {
  const measured = readHeight(element);
  if (measured === null) return;
  const hold = holdRef.current;
  if (hold === null) {
    // A growing dock covers the last reply unless its inset is committed
    // before this paint. Width-only notifications need no synchronous work.
    const previous = reporter.reportedRef.current;
    if (
      timing === "before-paint" &&
      (previous === null || Math.ceil(measured) !== Math.ceil(previous))
    ) {
      flushSync(() => reportHeight(measured, reporter));
    } else reportHeight(measured, reporter);
    return;
  }
  if (hold.kind === "awaiting-baseline") {
    // A hold that began before anything was reported has nothing to hold.
    const reported = hold.reported ?? measured;
    if (hold.reported === null) reportHeight(measured, reporter);
    holdRef.current = { kind: "tracking", reported, baseline: measured };
    return;
  }
  const next = hold.reported + measured - hold.baseline;
  if (next > 0) reportHeight(next, reporter);
}

function readHeight(element: HTMLDivElement): number | null {
  const height = element.getBoundingClientRect().height;
  return height > 0 ? height : null;
}

/** A fresh observation is delivered once the element has a box, whatever its
 *  size, so the next delivery reports it as it is after this commit's
 *  layout. */
function observeAgain(
  observer: ResizeObserver | null,
  element: HTMLDivElement,
): void {
  if (observer === null) return;
  observer.unobserve(element);
  observer.observe(element);
}
