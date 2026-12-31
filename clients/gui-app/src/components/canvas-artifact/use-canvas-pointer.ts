import { useEffect, useMemo } from "react";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import type { CanvasRecordsPresencePort } from "./canvas-layout-store";
import { createCursorThrottle, type CanvasPoint } from "./canvas-model";

export interface UseCanvasPointerOptions {
  readonly presence: CanvasRecordsPresencePort;
  readonly page: string;
  readonly user: CollabUser;
}

export function useCanvasPointer({
  presence,
  page,
  user,
}: UseCanvasPointerOptions) {
  const publisher = useMemo(
    () =>
      createCursorThrottle<CanvasPoint>((point) => {
        presence.publishCursor(page, point.x, point.y, user);
      }),
    [presence, page, user],
  );
  const clear = useMemo(
    () => (): void => {
      publisher.cancel();
      presence.clearCursor();
    },
    [publisher, presence],
  );
  useEffect(() => clear, [clear]);
  return { publish: publisher.push, clear };
}
