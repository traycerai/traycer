import { createContext } from "react";
import { unreadCountsForTask } from "@traycer/protocol/host/notifications/contracts";

export type ArchivedNotificationChats = ReadonlyMap<
  string,
  ReadonlySet<string>
>;
export const ArchivedNotificationChatsContext =
  createContext<ArchivedNotificationChats>(new Map());

export function notificationTaskKey(
  epicId: string,
  hostId: string | null,
): string {
  return JSON.stringify([epicId, hostId]);
}

export function taskIncludesOutcome(
  archived: ArchivedNotificationChats | undefined,
  epicId: string,
  chatId: string | null | undefined,
  {
    originHostId,
    payload,
  }: { originHostId?: string | null | undefined; payload: unknown },
): boolean {
  if (!archived?.size) return true;
  // A different computer can mint the notification on the chat's behalf.
  const hostId =
    payload &&
    typeof payload === "object" &&
    "hostId" in payload &&
    typeof payload.hostId === "string"
      ? payload.hostId
      : (originHostId ?? null);
  return unreadCountsForTask(
    chatId,
    archived.get(notificationTaskKey(epicId, hostId)),
  );
}
