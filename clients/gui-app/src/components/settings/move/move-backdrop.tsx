import { useLayoutEffect, useState, type ReactNode } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";

/** Retain the covered render for just the opening that pressed Move. No
 * connection, permission or action reads are changed by this presentation. */
export function MoveBackdrop({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  const request = useOnePlanMoveStore((state) => state.request);
  const viewer = useAuthStore((state) => state.contextMetadata?.userId);
  const [held, setHeld] = useState<{
    request: typeof request;
    viewer: string;
    content: ReactNode;
  } | null>(null);
  const coveredBy = useOnePlanMoveStore((state) => state.coveredBy);
  useLayoutEffect(() => {
    if (request === null || !viewer) return;
    return useOnePlanMoveStore.subscribe((next, previous) => {
      if (next.coveredBy === request && previous.coveredBy !== request)
        setHeld({ request, viewer, content: children });
    });
  }, [children, request, viewer]);
  if (held === null) return children;
  if (
    held.request !== request ||
    coveredBy !== request ||
    held.viewer !== viewer
  ) {
    setHeld(null);
    return children;
  }
  return held.content;
}
