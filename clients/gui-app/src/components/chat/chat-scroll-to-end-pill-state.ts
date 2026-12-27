/**
 * Pure state resolution for the stateful scroll-to-end pill. Split from
 * `scroll-to-end-pill.tsx` so the component file only
 * exports the component (Fast Refresh boundary).
 */
export type ScrollToEndPillState =
  | { readonly kind: "hidden" }
  | { readonly kind: "plain" }
  | { readonly kind: "streaming"; readonly workingVerb: string }
  | { readonly kind: "new-activity" }
  | { readonly kind: "new-reply" };

export function resolveScrollToEndPillState(input: {
  /** Whether the pill's containing surface should show at all - free-
   *  scrolling away from the tail, or anchored to a turn whose content
   *  overflows the usable viewport. */
  readonly visible: boolean;
  /** A turn is actively streaming (the trailing assistant row has no
   *  `completedAt` yet), regardless of the reader's scroll mode. */
  readonly turnRunning: boolean;
  /** What arrived while away from the tail. A reply takes precedence. */
  readonly unseenUpdate: "completion" | "arrival" | null;
  readonly workingVerb: string;
}): ScrollToEndPillState {
  if (!input.visible) return { kind: "hidden" };
  if (input.unseenUpdate === "arrival") return { kind: "new-activity" };
  if (input.turnRunning) {
    return { kind: "streaming", workingVerb: input.workingVerb };
  }
  if (input.unseenUpdate === "completion") return { kind: "new-reply" };
  return { kind: "plain" };
}
