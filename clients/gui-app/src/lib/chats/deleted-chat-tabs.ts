import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { z } from "zod";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { TILE_KIND_PUBLISHED_CHAT } from "@/stores/epics/canvas/tile-kinds";
import { appLogger, describeLogError } from "@/lib/logger";

const deletion = z.object({
  epicId: z.string().min(1),
  chatId: z.string().min(1),
  hostId: z.string().min(1),
  ownerUserId: z.string().min(1).nullable(),
  publicationChatId: z.string().min(1).nullable(),
  viewerUserId: z.string().min(1),
});
export type ChatDeletion = z.infer<typeof deletion>;

/** A delete response names a local row and, on newer peers, its publication. */
export function matchesConfirmedDeletion(
  tile: EpicCanvasTileRef,
  gone: Pick<
    ChatDeletion,
    "epicId" | "hostId" | "chatId" | "publicationChatId" | "ownerUserId"
  >,
): boolean {
  if (tile.type === "chat") {
    return (
      tile.hostId === gone.hostId &&
      tile.id === gone.chatId &&
      (tile.ownerUserId === undefined || tile.ownerUserId === gone.ownerUserId)
    );
  }
  return (
    tile.type === TILE_KIND_PUBLISHED_CHAT &&
    tile.taskId === gone.epicId &&
    tile.ownerHostId === gone.hostId &&
    tile.ownerUserId === gone.ownerUserId &&
    gone.publicationChatId !== null &&
    tile.chatId === cloudChatIdOf(gone.publicationChatId)
  );
}

const CHANNEL = "traycer-gui-app:deleted-chat:v1";

/** Only a successful mutation sends this. No replay of storage left by an earlier account. */
export function publishChatDeletion(gone: ChatDeletion): void {
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(CHANNEL);
      try {
        channel.postMessage(gone);
      } finally {
        channel.close();
      }
      return;
    }
    window.localStorage.setItem(CHANNEL, JSON.stringify(gone));
    window.localStorage.removeItem(CHANNEL);
  } catch (error) {
    appLogger.warn("Could not announce deleted chat", {
      error: describeLogError(error),
    });
  }
}

export function subscribeChatDeletions(
  receive: (gone: ChatDeletion) => void,
): () => void {
  const accept = (raw: unknown) => {
    const answer = deletion.safeParse(raw);
    if (answer.success) receive(answer.data);
  };
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => accept(event.data);
    return () => channel.close();
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CHANNEL || !event.newValue) return;
    let raw: unknown;
    try {
      raw = JSON.parse(event.newValue);
    } catch {
      return;
    }
    accept(raw);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
