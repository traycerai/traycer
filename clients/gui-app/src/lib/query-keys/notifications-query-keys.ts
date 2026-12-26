import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import type { HostNotificationsEntityRef } from "@traycer/protocol/host/notifications/contracts";

const INDICATOR_METHOD = "host.notifications.indicatorState";

export const notificationsQueryKeys = {
  archiveScope: ["notification-archives"] as const,
  readsTaskOutcomes: (key: readonly unknown[], epicId: string | null) => {
    if (key[0] !== "host") return false;
    if (
      key[2] === "operation" &&
      key[3] === notificationsQueryKeys.archiveScope[0]
    ) {
      const params = key[5];
      return (
        epicId === null ||
        (isRecord(params) &&
          isRecord(params.chatEpicIds) &&
          Object.values(params.chatEpicIds).includes(epicId))
      );
    }
    const params = key[3];
    return (
      key[2] === INDICATOR_METHOD &&
      isRecord(params) &&
      Array.isArray(params.epicIds) &&
      (epicId === null
        ? params.epicIds.length > 0
        : params.epicIds.includes(epicId))
    );
  },
  indicatorScope: (hostId: string | null) =>
    hostQueryKeys.methodScope(hostId, INDICATOR_METHOD),
  indicatorIdentity: (userId: string) =>
    `notifications:indicator-state:${userId}`,
  isIndicatorQuery: (queryKey: readonly unknown[]) =>
    queryKey[0] === "host" && queryKey[2] === INDICATOR_METHOD,
  isIndicatorQueryForEntity: (
    queryKey: readonly unknown[],
    entity: HostNotificationsEntityRef,
  ) => {
    if (!notificationsQueryKeys.isIndicatorQuery(queryKey)) return false;
    const request = queryKey[3];
    if (!isRecord(request)) return false;
    const hasEpic =
      Array.isArray(request.epicIds) && request.epicIds.includes(entity.epicId);
    const hasChat =
      entity.chatId !== undefined &&
      Array.isArray(request.chatIds) &&
      request.chatIds.includes(entity.chatId);
    return hasEpic || hasChat;
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
