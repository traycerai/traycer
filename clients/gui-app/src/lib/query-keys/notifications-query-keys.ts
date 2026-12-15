import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import type { HostNotificationsEntityRef } from "@traycer/protocol/host/notifications/contracts";

const INDICATOR_METHOD = "host.notifications.indicatorState";
const SECRET_REQUESTS_SCOPE = ["notifications", "secret-requests"] as const;

export const notificationsQueryKeys = {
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
  secretRequestsAll: () => SECRET_REQUESTS_SCOPE,
  // Each per-person key holds the person at index 3, which
  // `isSecretRequestsQueryOf` reads, then the auth service its read sends with.
  secretRequestsDirectory: (
    userId: string | null,
    auth: object | null,
    signIn: number,
    teamIds: readonly string[],
  ) =>
    [
      ...SECRET_REQUESTS_SCOPE,
      "directory",
      userId,
      auth,
      signIn,
      teamIds,
    ] as const,
  secretRequestsRound: (round: {
    readonly userId: string | null;
    readonly auth: object | null;
    readonly signIn: number;
    readonly environmentIds: readonly string[];
    readonly openSurface: boolean;
  }) =>
    [
      ...SECRET_REQUESTS_SCOPE,
      "round",
      round.userId,
      round.auth,
      round.signIn,
      round.environmentIds,
      round.openSurface,
    ] as const,
  secretRequestsEnvironment: (
    userId: string | null,
    auth: object | null,
    environmentId: string,
  ) => [...SECRET_REQUESTS_SCOPE, "list", userId, auth, environmentId] as const,
  isSecretRequestsQueryOf: (
    userId: string | null,
    queryKey: readonly unknown[],
  ) =>
    queryKey[0] === SECRET_REQUESTS_SCOPE[0] &&
    queryKey[1] === SECRET_REQUESTS_SCOPE[1] &&
    queryKey[3] === userId,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
