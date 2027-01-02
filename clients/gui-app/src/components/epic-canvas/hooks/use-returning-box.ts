import { useMemo } from "react";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { readReturningBox } from "@/lib/composer/returning-box";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * What the tile's message box ran on when this browser last showed it: the
 * box then stands before the chat arrives. Read once for each chat.
 */
export function useReturningBox(
  epicId: string | null,
  tile: Pick<EpicCanvasTileRef, "type" | "hostId" | "id"> | null,
): ChatRunSettings | null {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const hostId = tile?.type === "chat" ? tile.hostId : null;
  const chatId = tile?.type === "chat" ? tile.id : null;
  return useMemo(
    () =>
      userId === null || epicId === null || hostId === null || chatId === null
        ? null
        : readReturningBox({ userId, hostId, epicId, chatId }),
    [chatId, epicId, hostId, userId],
  );
}
