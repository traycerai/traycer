import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { visibleReviewContent } from "@/components/epic-canvas/opening/visible-review-content";
import { ReviewOpeningContext } from "@/components/epic-canvas/opening/review-opening-context";
import type { SelectedPaneProps } from "@/components/epic-canvas/opening/selected-pane";
import { GitDiffTile } from "./git-diff-tile";
import { PrDetailTile } from "./pr-detail-tile";
import { PrDiffTile } from "./pr-diff-tile";
import type { ReviewTile } from "./review-opening-resource";
import { ReviewOpening } from "./review-opening-prepare";

export function ReviewOpeningSurface(pane: SelectedPaneProps<ReviewTile>) {
  const hostId = useTabHostId();
  const matches =
    hostId === pane.node.hostId &&
    pane.request.hostId === hostId &&
    pane.request.epicId === pane.epicId;
  const { fail } = pane;
  useLayoutEffect(() => {
    if (!matches) fail();
  }, [fail, matches]);
  if (
    !matches ||
    pane.signal.aborted ||
    !pane.opening.permits() ||
    !(pane.authoritative instanceof ReviewOpening)
  )
    return null;
  return <ConfirmedReview pane={pane} review={pane.authoritative} />;
}

function ConfirmedReview(props: {
  pane: SelectedPaneProps<ReviewTile>;
  review: ReviewOpening;
}) {
  const data = useStore(props.review.store, (state) => state.data);
  const ordinaryClient = useQueryClient();
  const [queryClient] = useState(
    () =>
      new QueryClient({ defaultOptions: ordinaryClient.getDefaultOptions() }),
  );
  const { pane } = props;
  const { node } = pane;
  const {
    signal,
    dispatch,
    onPaint,
    onPaintWhen,
    onUnavailable,
    opening,
    phase,
  } = pane;
  const root = useRef<HTMLDivElement>(null);
  const reportPaint = useCallback(() => {
    if (signal.aborted) return;
    if (node.type === "pr-detail" || !onPaintWhen) {
      onPaint();
      return;
    }
    onPaintWhen(() => visibleReviewContent(root.current));
  }, [signal, node.type, onPaint, onPaintWhen]);
  const gitPathVersions = data?.kind === "git" ? data.pathVersions : undefined;
  const access = useMemo(() => {
    const permits = () => !signal.aborted && opening.permits();
    return {
      signal,
      gitPathVersions,
      permits,
      dispatch,
      onPaint: reportPaint,
      onUnavailable,
      canAct: () => permits() && phase === "live" && opening.canAct(),
    };
  }, [
    signal,
    opening,
    dispatch,
    reportPaint,
    onUnavailable,
    phase,
    gitPathVersions,
  ]);
  useLayoutEffect(() => {
    const clear = () => queryClient.clear();
    signal.addEventListener("abort", clear, { once: true });
    return () => signal.removeEventListener("abort", clear);
  }, [queryClient, signal]);
  const base = {
    epicId: pane.epicId,
    viewTabId: pane.viewTabId,
    isActive: pane.isActive,
  };
  if (!data) return null;
  return (
    <QueryClientProvider client={queryClient}>
      <ReviewOpeningContext.Provider value={access}>
        <div ref={root} className="size-full min-h-0 min-w-0">
          {data.kind === "git" && node.type === "git-diff" ? (
            <GitDiffTile
              {...base}
              node={node}
              tileId={pane.tileId}
              subscription={data.subscription}
            />
          ) : null}
          {data.kind === "pr" && node.type === "pr-detail" ? (
            <PrDetailTile
              {...base}
              node={node}
              subscription={data.subscription}
            />
          ) : null}
          {data.kind === "pr" && node.type === "pr-diff" ? (
            <PrDiffTile
              {...base}
              node={node}
              subscription={data.subscription}
              baseOid={data.baseOid}
            />
          ) : null}
        </div>
      </ReviewOpeningContext.Provider>
    </QueryClientProvider>
  );
}
