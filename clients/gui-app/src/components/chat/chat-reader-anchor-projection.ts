import { useInsertionEffect, useMemo, useRef } from "react";
import type { LegendListReaderAnchor } from "@legendapp/list/react";
import type { ChatTimelineFollowLatch } from "./chat-timeline-follow-latch";

/** Fence a superseded projection before the list's next layout publication. */
export function useCommittedReaderAnchor(input: {
  readonly anchor: LegendListReaderAnchor | undefined;
  readonly sourceIsCurrent: boolean;
  readonly canHold: ChatTimelineFollowLatch["canHoldReaderAnchor"];
  readonly noteSupplied: ChatTimelineFollowLatch["noteReaderAnchorSupplied"];
}): LegendListReaderAnchor | undefined {
  const { anchor, sourceIsCurrent, canHold, noteSupplied } = input;
  const current = useRef<LegendListReaderAnchor | undefined>(undefined);
  const projection = useMemo(() => {
    if (anchor === undefined || !sourceIsCurrent) return undefined;
    const next: LegendListReaderAnchor = {
      ...anchor,
      canHold: () => current.current === next && canHold(anchor.generation),
    };
    return next;
  }, [anchor, canHold, sourceIsCurrent]);

  useInsertionEffect(() => {
    current.current = projection;
    noteSupplied(
      projection?.generation ?? null,
      projection?.candidates.map((candidate) => ({
        key: candidate.key,
        captureKey: candidate.captureKey ?? candidate.key,
      })),
      projection,
    );
    return () => {
      if (current.current === projection) current.current = undefined;
    };
  }, [noteSupplied, projection]);
  return projection;
}
