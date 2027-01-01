import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import {
  FoldContext,
  type DrawnGroup,
  type FoldScope,
  type Scope,
} from "./chat-activity-fold";

/** A split changes the key of the first assistant row. Keep the last drawn
 * window in this timeline only. An abandoned render never publishes one. */
export function ActivityFoldScope({
  children,
  turnId,
  scroller,
  canFollow,
  holdArrival,
  onExit,
}: Omit<Scope, "turnId"> & {
  turnId: string | null | undefined;
  children: ReactNode;
}) {
  const drawn = useRef<DrawnGroup | null>(null);
  const scope = useMemo<FoldScope | null>(
    () =>
      !turnId
        ? null
        : {
            read: () => drawn.current,
            remember: (group) => {
              drawn.current = group;
            },
            turnId,
            scroller,
            canFollow,
            holdArrival,
            onExit,
          },
    [turnId, scroller, canFollow, holdArrival, onExit],
  );
  useLayoutEffect(() => {
    if (!scope || !drawn.current?.node.isConnected) drawn.current = null;
  });
  return <FoldContext value={scope}>{children}</FoldContext>;
}
