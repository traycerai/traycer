import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { RequiredHostMethodVersion } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  ownerCannotServe,
  readSelectionFleetSnapshot,
  subscribeRecordWriteRouting,
} from "@/lib/host/owner-gone-write-routing";
import { attemptInFlightHasNotFailed } from "@/lib/host/query-invalidator";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { queryKeys } from "@/lib/query-keys";

export const ASK_METHOD = "epic.previewChatRoleChange";
export const CHANGE_METHOD = "epic.changeChatRole";

/** A computer needs both methods, so a call of the one requires the other. */
export function requiresAlso(
  method: typeof ASK_METHOD | typeof CHANGE_METHOD,
): RequiredHostMethodVersion {
  return { method, version: { major: 1, minor: 0 } };
}

/** What a computer can change in a task. */
export type SupportedChanges = Extract<
  PreviewChatRoleChangeResponse,
  { readonly kind: "supported" }
>;

/** The changes this app offers. A computer can name more. */
const OFFERED_CHANGES = [
  { from: "agent", to: "bot" },
  { from: "agent", to: "agent" },
  { from: "bot", to: "agent" },
] as const;

export type OfferedPlace = (typeof OFFERED_CHANGES)[number]["to"];

/** What a chat that is `kind` now can become. */
export function offeredPlaces(
  { changes }: SupportedChanges,
  kind: ChatKind,
): readonly OfferedPlace[] {
  return OFFERED_CHANGES.filter(
    ({ from, to }) =>
      from === kind &&
      changes.some((change) => change.from === from && change.to === to),
  ).map(({ to }) => to);
}

function supportedChangesKey(
  personId: string,
  epicId: string,
  hostId: string,
): QueryKey {
  return [
    ...queryKeys.hostMethod<HostRpcRegistry, typeof ASK_METHOD>(
      hostId,
      ASK_METHOD,
      { kind: "supported", epicId },
    ),
    personId,
  ];
}

export function readSupportedChanges(
  queryClient: QueryClient,
  personId: string,
  epicId: string,
  hostId: string,
): SupportedChanges | null {
  const answer = queryClient.getQueryData<PreviewChatRoleChangeResponse>(
    supportedChangesKey(personId, epicId, hostId),
  );
  return answer?.kind === "supported" ? answer : null;
}

/** Whether the computer is known to have only one of the methods, or none. */
export function useLacksRoleChange(hostId: string): boolean {
  const canAsk = useHostMethodSupport(hostId, ASK_METHOD);
  const canChange = useHostMethodSupport(hostId, CHANGE_METHOD);
  return canAsk === false || canChange === false;
}

/** What {@link useAskSupportedChanges} was told, `null` until then. */
export function useSupportedChanges(
  epicId: string,
  hostId: string,
): SupportedChanges | null {
  const queryClient = useQueryClient();
  const personId = useCloudChatViewerId();
  const subscribe = useQueryEntrySubscribe(
    supportedChangesKey(personId, epicId, hostId),
  );
  const supported = useSyncExternalStore(subscribe, () =>
    readSupportedChanges(queryClient, personId, epicId, hostId),
  );
  return useLacksRoleChange(hostId) ? null : supported;
}

/**
 * Asks a computer what it can change in the task, once for each connection:
 * another program can answer after a new one, also with the same versions.
 */
export function useAskSupportedChanges(epicId: string, hostId: string): void {
  const queryClient = useQueryClient();
  const personId = useCloudChatViewerId();
  const sessionClient = useEpicSessionHostClient();
  const namedClient = useHostClientForHostId(hostId);
  const isOff = useComputerIsOff(hostId);
  const lacksChange = useLacksRoleChange(hostId);
  useHostQuery({
    client:
      sessionClient?.getActiveHostId() === hostId ? sessionClient : namedClient,
    method: ASK_METHOD,
    params: { kind: "supported", epicId },
    cacheKeyIdentity: [personId],
    requiredHostMethodVersion: () => requiresAlso(CHANGE_METHOD),
    options: {
      enabled: !isOff && !lacksChange,
      staleTime: Infinity,
      // Nobody hears of a new connection once this is not mounted.
      gcTime: 0,
    },
  });

  const connection = useHostStreamClientFor(
    useHostDirectoryEntry(hostId),
    useStreamAuthRevalidator(),
  );
  const askAgain = useEffectEvent(() => {
    const queryKey = supportedChangesKey(personId, epicId, hostId);
    const query = queryClient.getQueryCache().find({ queryKey, exact: true });
    // A question without an answer yet fails when its connection goes.
    if (
      query === undefined ||
      (query.state.data === undefined && attemptInFlightHasNotFailed(query))
    )
      return;
    void queryClient.resetQueries({ queryKey, exact: true });
  });
  useEffect(() => {
    if (connection === null) return;
    const stop = connection.subscribeAvailabilityRecovered((kind) => {
      if (kind === "reconnect") askAgain();
    });
    return () => {
      stop();
      askAgain();
    };
  }, [connection]);
}

export function computerIsOff(hostId: string): boolean {
  return ownerCannotServe(hostId, readSelectionFleetSnapshot());
}

export function useComputerIsOff(hostId: string): boolean {
  return useSyncExternalStore(subscribeRecordWriteRouting, () =>
    computerIsOff(hostId),
  );
}
