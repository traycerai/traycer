import { useEffect, useSyncExternalStore } from "react";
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
import {
  useHostStreamClientBindingFor,
  type HostStreamClientBinding,
} from "@/hooks/host/use-host-stream-client-for";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import {
  ownerCannotServe,
  readSelectionFleetSnapshot,
  subscribeRecordWriteRouting,
} from "@/lib/host/owner-gone-write-routing";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { queryKeys } from "@/lib/query-keys";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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
  { from: "agent", to: "thread" },
  { from: "thread", to: "bot" },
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

/** Whether the chat is a worker that the person can change. */
export function isOwnWorker(chat: ChatProjection): boolean {
  return (
    chat.chatKind === "agent" &&
    chat.threadOf === undefined &&
    chat.ownedByViewer &&
    chat.archivedAt === null &&
    !chat.pendingMove
  );
}

/** Whether the computer can make one of the changes the windows' lists offer. */
export function canChangeAny(supported: SupportedChanges): boolean {
  return OFFERED_CHANGES.some(
    ({ from, to }) =>
      from !== "thread" &&
      to !== "thread" &&
      offeredPlaces(supported, from).includes(to),
  );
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

/**
 * Whether the computer is known to have only one of the methods, or none. One
 * that is off cannot say it, so it lacks them until it is known to have both.
 */
export function useLacksRoleChange(hostId: string): boolean {
  const canAsk = useHostMethodSupport(hostId, ASK_METHOD);
  const canChange = useHostMethodSupport(hostId, CHANGE_METHOD);
  const isOff = useComputerIsOff(hostId);
  return isOff
    ? canAsk !== true || canChange !== true
    : canAsk === false || canChange === false;
}

/** Whether the computer is known to have both methods. */
export function useHasRoleChange(hostId: string | null): boolean {
  const canAsk = useHostMethodSupport(hostId, ASK_METHOD);
  const canChange = useHostMethodSupport(hostId, CHANGE_METHOD);
  return canAsk === true && canChange === true;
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
 * The connection to a computer that is asked what it can change. All it said
 * goes with it: another program can answer after a new one, also with the same
 * versions.
 */
interface Connection {
  /** The stream that tells of the next one. */
  client: HostStreamClientBinding["client"] | null;
  /** Listens to that stream no more, and ends what was said. */
  leaveStream: () => void;
  /** Aborted by the next one, or when nobody hears of one any more. */
  current: AbortController;
  holders: number;
}

/** By computer. */
const connections = new Map<string, Connection>();

/** The connection as a signal, `null` for a computer that nobody asks. */
export function connectionTo(hostId: string): AbortSignal | null {
  return connections.get(hostId)?.current.signal ?? null;
}

/** Hears of each new connection, also without the window, until it is called. */
export function holdConnection(hostId: string): () => void {
  const connection = connections.get(hostId);
  if (connection === undefined) return () => undefined;
  connection.holders += 1;
  return () => {
    connection.holders -= 1;
    if (connection.holders > 0) return;
    connections.delete(hostId);
    connection.leaveStream();
  };
}

export function watchConnection(
  hostId: string,
  { client, pin, unpin }: HostStreamClientBinding,
  queryClient: QueryClient,
): () => void {
  const connection = connections.get(hostId) ?? {
    client: null,
    leaveStream: () => undefined,
    current: new AbortController(),
    holders: 0,
  };
  connections.set(hostId, connection);
  const letGo = holdConnection(hostId);
  if (connection.client === client) return letGo;
  const renew = (): void => {
    connection.current.abort();
    connection.current = new AbortController();
    void queryClient.resetQueries({
      queryKey: hostQueryKeys.methodScope(hostId, ASK_METHOD),
    });
  };
  connection.leaveStream();
  pin();
  const stopListening = client.subscribeAvailabilityRecovered((kind) => {
    if (kind === "reconnect") renew();
  });
  connection.client = client;
  connection.leaveStream = () => {
    stopListening();
    unpin();
    renew();
  };
  return letGo;
}

/** Asks a computer what it can change in the task, once for each connection. */
export function useAskSupportedChanges(epicId: string, hostId: string): void {
  const queryClient = useQueryClient();
  const personId = useCloudChatViewerId();
  const sessionClient = useEpicSessionHostClient();
  const sessionHostId = useRequesterHostId(sessionClient);
  const namedClient = useHostClientForHostId(hostId);
  const isOff = useComputerIsOff(hostId);
  const lacksChange = useLacksRoleChange(hostId);
  const binding = useHostStreamClientBindingFor(
    useHostDirectoryEntry(hostId),
    useStreamAuthRevalidator(),
  );
  useHostQuery({
    client: sessionHostId === hostId ? sessionClient : namedClient,
    method: ASK_METHOD,
    params: { kind: "supported", epicId },
    cacheKeyIdentity: [personId],
    requiredHostMethodVersion: () => requiresAlso(CHANGE_METHOD),
    options: {
      enabled: binding !== null && !isOff && !lacksChange,
      staleTime: Infinity,
      gcTime: 0,
    },
  });
  useEffect(
    () =>
      binding === null
        ? undefined
        : watchConnection(hostId, binding, queryClient),
    [binding, hostId, queryClient],
  );
}

export function computerIsOff(hostId: string): boolean {
  return ownerCannotServe(hostId, readSelectionFleetSnapshot());
}

export function useComputerIsOff(hostId: string): boolean {
  return useSyncExternalStore(subscribeRecordWriteRouting, () =>
    computerIsOff(hostId),
  );
}
