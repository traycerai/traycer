import { useEffect, useMemo } from "react";
import type { Awareness } from "y-protocols/awareness";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import { holdEditorPresence } from "@/editor-core/awareness/editor-presence";
import type { CanvasRecordsPresencePort } from "./canvas-layout-store";
import { createCursorThrottle, type CanvasPoint } from "./canvas-model";

export interface UseCanvasPointerOptions {
  readonly awareness: Awareness | null;
  readonly presence: CanvasRecordsPresencePort | null;
  readonly artifactId: string;
  readonly page: string;
  readonly user: CollabUser;
}

export function useCanvasPointer({
  awareness,
  presence,
  artifactId,
  page,
  user,
}: UseCanvasPointerOptions) {
  const publisher = useMemo(
    () =>
      createCursorThrottle<CanvasPoint>((point) => {
        if (presence !== null) {
          presence.publishCursor(page, point.x, point.y, user);
          return;
        }
        awareness?.setLocalStateField("canvasCursor", {
          ...point,
          artifactId,
          page,
          user,
        });
      }),
    [awareness, presence, artifactId, page, user],
  );
  const clear = useMemo(
    () => (): void => {
      publisher.cancel();
      if (presence !== null) {
        presence.clearCursor();
        return;
      }
      awareness?.setLocalStateField("canvasCursor", null);
    },
    [publisher, awareness, presence],
  );
  useEffect(() => clear, [clear]);
  // The open canvas is presence for as long as it is mounted, whether or not
  // the pointer is over it. The cursor field above only says where the
  // pointer is.
  useEffect(() => {
    if (presence !== null || awareness === null) return;
    return holdEditorPresence(awareness, user);
  }, [awareness, presence, user]);
  return { publish: publisher.push, clear };
}
