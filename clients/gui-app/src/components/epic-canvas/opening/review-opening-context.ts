import { createContext, use, useLayoutEffect } from "react";
import type { PaneDispatch } from "./selected-pane";

export const ReviewOpeningContext = createContext<{
  readonly signal: AbortSignal;
  readonly gitPathVersions?: ReadonlyMap<string, number> | undefined;
  readonly permits: () => boolean;
  readonly canAct: () => boolean;
  readonly dispatch: PaneDispatch;
  readonly onPaint: () => void;
  readonly onUnavailable?: (() => void) | undefined;
} | null>(null);

// A completed notice keeps the renderer and its recovery controls. It
// must not count as content, including for a mounted overscan row.
export function useReviewUnavailable(unavailable: boolean) {
  const onUnavailable = use(ReviewOpeningContext)?.onUnavailable;
  useLayoutEffect(() => {
    if (unavailable) onUnavailable?.();
  }, [unavailable, onUnavailable]);
}

export function useReviewGitVersion(path: string) {
  return use(ReviewOpeningContext)?.gitPathVersions?.get(path);
}
