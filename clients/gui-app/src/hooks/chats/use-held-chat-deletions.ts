import { useQueryClient } from "@tanstack/react-query";
import {
  type OwnerCheck,
  deletedChatKey,
  deletionSession,
  observeDeletedChatTiles,
} from "./deleted-chat-tile-observer";
import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReadDeletedChatsResponse } from "@traycer/protocol/host/epic/deleted-chats";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { HOST_METHOD_POLL_TABLE } from "@/lib/host-rpc-policy/host-method-policy-table";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const METHOD = "epic.readDeletedChats" as const;

type EpicStore = OpenEpicStoreHandle["store"];
type HeldChatSourceHosts = Readonly<Record<string, string | null>>;

const NONE_HELD: HeldChatSourceHosts = {};

/** Drops each held chat that the cloud names, by its cloud id and its owner. */
function dropDeletedHeldChats(
  store: EpicStore,
  held: HeldChatSourceHosts,
  deleted: ReadonlySet<string>,
): void {
  const { chats, applyConfirmedChatMutation } = store.getState();
  for (const [chatId, originHostId] of Object.entries(held)) {
    const ownerUserId = Object.hasOwn(chats.byId, chatId)
      ? chats.byId[chatId].userId
      : null;
    if (originHostId === null || ownerUserId === null) continue;
    if (!deleted.has(deletedChatKey(cloudChatIdOf(chatId), ownerUserId))) {
      continue;
    }
    applyConfirmedChatMutation({
      kind: "remove",
      chatId,
      ownerUserId,
      originHostId,
    });
  }
}

/** The order of the last chat list answer `store` applied; 0 before the first. */
function useAppliedListAnswer(store: EpicStore | null): number {
  const answers = store?.getState().chatRecordListAnswerSequence ?? null;
  return useSyncExternalStore(
    useCallback(
      (onChange) => answers?.subscribe(onChange) ?? (() => undefined),
      [answers],
    ),
    () => answers?.getState() ?? 0,
  );
}

function useHeldChatSourceHosts(store: EpicStore | null): HeldChatSourceHosts {
  return useSyncExternalStore(
    useCallback(
      (onChange) => store?.subscribe(onChange) ?? (() => undefined),
      [store],
    ),
    () =>
      store?.getState().recordStandIns.provisionalChatSourceHosts ?? NONE_HELD,
  );
}

function deletedIds(answer: ReadDeletedChatsResponse | undefined) {
  return new Set(
    (answer?.deletedChats ?? []).map((chat) =>
      deletedChatKey(chat.chatId, chat.ownerUserId),
    ),
  );
}

/**
 * Whether the session has applied a chat list after its first one. The list
 * that follows a switch often leaves out chats the next one names.
 */
function useSecondListAnswered(store: EpicStore | null): boolean {
  const latest = useAppliedListAnswer(store);
  const [first, setFirst] = useState<{
    readonly store: EpicStore;
    readonly answer: number;
  } | null>(null);
  if (store !== null && latest > 0 && first?.store !== store) {
    setFirst({ store, answer: latest });
  }
  return first !== null && first.store === store && latest > first.answer;
}

/**
 * Drops the chats this session only holds from the one it replaced
 * (`provisional-record-rows.ts`) once the cloud names them deleted. While a
 * chat's own computer is off, no list says so: a list names live chats only.
 *
 * The viewer's serving computer or the pool answers the cloud list. In
 * builds without a cloud address the session's peer answers. Ask only for
 * chats still held after a second list or a tab with a known publication.
 * For an unresolved local tab, CheckLocalChat separately asks its own computer.
 */
export function HeldChatDeletions({ epicId }: { readonly epicId: string }) {
  const [checks, setChecks] = useState<readonly OwnerCheck[]>([]);
  const handle = useMaybeOpenEpicHandle();
  const session = useMemo(() => handle && deletionSession(handle), [handle]);
  const store = handle?.store ?? null;
  const queryClient = useQueryClient();
  const [demand, setDemand] = useState<OpenEpicStoreHandle | null>(null);
  const client = usePoolTierHostClient(useEpicSessionHostClient());
  const held = useHeldChatSourceHosts(store);
  const secondListAnswered = useSecondListAnswered(store);
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const hostId = useReactiveHostReadiness(client).hostId;
  const supported = useHostMethodSupport(hostId, METHOD) === true;
  const pollHeld = secondListAnswered && Object.keys(held).length > 0;
  const enabled =
    supported &&
    cloudAuthorized &&
    epicId.length > 0 &&
    viewerUserId.length > 0;
  const { data } = useHostQuery<HostRpcRegistry, typeof METHOD>({
    cacheKeyIdentity: [viewerUserId],
    client,
    method: METHOD,
    params: { epicId },
    preflight: cloudVerdictPreflight(METHOD),
    options: {
      enabled: enabled && (pollHeld || (handle !== null && demand === handle)),
      poll: pollHeld,
      // An answer also counts for a task that is opened or moved again before
      // the next poll was due.
      staleTime: HOST_METHOD_POLL_TABLE[METHOD].poll.intervalMs,
      refetchOnWindowFocus: false,
      // The next poll asks again.
      retry: false,
    },
  });
  const deleted = useMemo(
    () => deletedIds(enabled ? data : undefined),
    [data, enabled],
  );
  useEffect(() => {
    if (store !== null && pollHeld && deleted.size > 0)
      dropDeletedHeldChats(store, held, deleted);
  }, [deleted, held, store, pollHeld]);
  useEffect(() => {
    if (!session || session.handle.epicId !== epicId || !viewerUserId) return;
    return observeDeletedChatTiles({
      ...session,
      viewer: viewerUserId,
      client: queryClient,
      deleted,
      onOwnerChecks: setChecks,
      onDemand: (needed) => setDemand(needed ? session.handle : null),
    });
  }, [session, epicId, viewerUserId, queryClient, deleted]);
  if (
    !session ||
    session.handle.epicId !== epicId ||
    viewerUserId !== session.handle.userId
  )
    return null;
  return checks.map((check) =>
    createElement(CheckLocalChat, {
      key: check.key,
      check,
      epicId,
      viewerUserId,
    }),
  );
}

// A missing row merely prompts a read. Only a positive tombstone from
// this exact computer can retire a never-published thread. No fork polling.
function CheckLocalChat({
  check,
  epicId,
  viewerUserId,
}: {
  readonly check: OwnerCheck;
  readonly epicId: string;
  readonly viewerUserId: string;
}) {
  const method = "epic.chatPublicationState";
  const client = useHostClientForHostId(check.hostId);
  const ready = useReactiveHostReadiness(client);
  const supported = useHostMethodSupport(check.hostId, method);
  const enabled =
    supported === true &&
    ready.canExecute &&
    ready.hostId === check.hostId &&
    ready.requestContextUserId === viewerUserId;
  const query = useHostQuery<HostRpcRegistry, typeof method>({
    client,
    method,
    params: { epicId, chatId: check.chatId },
    cacheKeyIdentity: [viewerUserId, check.key],
    options: {
      enabled,
      poll: false,
      refetchOnWindowFocus: false,
      refetchOnMount: "always",
    },
  });
  const deleted =
    enabled &&
    query.isSuccess &&
    query.isFetchedAfterMount &&
    !query.isFetching &&
    query.data.definitive === "chat-deleted";
  useEffect(() => {
    if (deleted) check.confirm();
  }, [deleted, check]);
  return null;
}
