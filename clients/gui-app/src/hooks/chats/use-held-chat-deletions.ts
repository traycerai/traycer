import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ReadDeletedChatsResponse } from "@traycer/protocol/host/epic/deleted-chats";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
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

function deletedChatKey(cloudChatId: string, ownerUserId: string): string {
  return JSON.stringify([cloudChatId, ownerUserId]);
}

/** Drops each held chat that `answer` names, by its cloud id and its owner. */
function dropDeletedHeldChats(
  store: EpicStore,
  held: HeldChatSourceHosts,
  answer: ReadDeletedChatsResponse,
): void {
  const deleted = new Set(
    answer.deletedChats.map((chat) =>
      deletedChatKey(chat.chatId, chat.ownerUserId),
    ),
  );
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
 * Never asked of the computer a chat lives on. Routed account-wide: the viewer's
 * own serving computer or the server pool answers, and in a build without a
 * cloud address the session's own peer. Asked only while such chats are left
 * after a second list.
 */
export function useHeldChatDeletions(epicId: string): void {
  const store = useMaybeOpenEpicHandle()?.store ?? null;
  const client = usePoolTierHostClient(useEpicSessionHostClient());
  const held = useHeldChatSourceHosts(store);
  const secondListAnswered = useSecondListAnswered(store);
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const hostId = useReactiveHostReadiness(client).hostId;
  const supported = useHostMethodSupport(hostId, METHOD) === true;
  const { data } = useHostQuery<HostRpcRegistry, typeof METHOD>({
    cacheKeyIdentity: [viewerUserId],
    client,
    method: METHOD,
    params: { epicId },
    preflight: cloudVerdictPreflight(METHOD),
    options: {
      enabled:
        secondListAnswered &&
        Object.keys(held).length > 0 &&
        supported &&
        cloudAuthorized &&
        epicId.length > 0 &&
        viewerUserId.length > 0,
      poll: true,
      // An answer also counts for a task that is opened or moved again before
      // the next poll was due.
      staleTime: HOST_METHOD_POLL_TABLE[METHOD].poll.intervalMs,
      refetchOnWindowFocus: false,
      // The next poll asks again.
      retry: false,
    },
  });
  // A deletion is final, so an answer read for an earlier session of this task
  // still holds for this one.
  useEffect(() => {
    if (store === null || data === undefined) return;
    dropDeletedHeldChats(store, held, data);
  }, [data, held, store]);
}
