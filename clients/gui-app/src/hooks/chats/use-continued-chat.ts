import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useChatLookupVerdict,
  useHoldChat,
} from "@/hooks/chats/use-chat-lookups";
import {
  hasWholeChatList,
  useRequireWholeChatListFor,
  wholeChatListDemand,
} from "@/hooks/chats/use-whole-chat-list-demand";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import { publicIdOfHeldChat } from "@/lib/chats/held-chat-public-id";
import type { ChatLookupVerdict } from "@/lib/chats/ensure-chats-held";
import { nextRecordObservation } from "@/lib/chats/record-stream-coverage";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

const PUBLICATION_TARGETS_METHOD = "epic.listChatPublicationTargets" as const;

interface ContinuedLookup {
  readonly after: number;
  readonly viewer: number;
  /** Undefined while waiting, null once the host finds no first ID. */
  readonly firstId?: string | null;
}

type ContinuedLookups = ReadonlyMap<string, ContinuedLookup>;
const lookupsOf = new WeakMap<
  OpenEpicStoreHandle["store"],
  StoreApi<ContinuedLookups>
>();
const noLookups = createStore<ContinuedLookups>(() => new Map());

function continuedLookups(
  handle: OpenEpicStoreHandle | null,
): StoreApi<ContinuedLookups> {
  if (handle === null) return noLookups;
  const held = lookupsOf.get(handle.store);
  if (held !== undefined) return held;
  const state = createStore<ContinuedLookups>(() => new Map());
  lookupsOf.set(handle.store, state);
  return state;
}

/** The open task's chats, as much of its handle as this asks. */
export interface ListedChats {
  readonly epicId: string;
  readonly store: {
    readonly getState: () => {
      readonly chats: { readonly byId: Readonly<Record<string, unknown>> };
    };
    readonly subscribe: (onChange: () => void) => () => void;
  };
}

/**
 * The chat of the open task that carried on under the cloud id `chatId`, or
 * `null`. Such an id is not a chat of its own: a link or a tab naming it means
 * the chat under its first id. Asked only for an id the task does not list.
 * `waiting` while the question is out: until then `null` does not mean the id
 * is no chat's second one. A failed lookup is not waiting.
 */
export function useContinuedChatFirstId(
  handle: ListedChats | null,
  chatId: string | null,
): { readonly firstId: string | null; readonly waiting: boolean } {
  const client = useEpicSessionHostClient();
  const viewerUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? "",
  );
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const readListed = useCallback((): string => {
    if (handle === null || chatId === null) return "";
    const chats = handle.store.getState().chats.byId;
    if (Object.hasOwn(chats, chatId)) return "";
    return Object.keys(chats).sort().join("\n");
  }, [handle, chatId]);
  const listed = useSyncExternalStore(subscribe, readListed, readListed);
  const epicId = handle?.epicId ?? "";
  const params = useMemo(
    () => ({ epicId, chatIds: listed.length === 0 ? [] : listed.split("\n") }),
    [epicId, listed],
  );
  const query = useHostQuery<
    HostRpcRegistry,
    typeof PUBLICATION_TARGETS_METHOD
  >({
    cacheKeyIdentity: [viewerUserId],
    client,
    method: PUBLICATION_TARGETS_METHOD,
    params,
    options: { enabled: listed.length > 0 && viewerUserId.length > 0 },
  });
  return {
    firstId:
      query.data?.redirected.find((entry) => entry.publicationChatId === chatId)
        ?.chatId ?? null,
    // A lookup that is off, as when the host cannot be asked, stays pending.
    waiting: query.isEnabled && query.isPending,
  };
}

interface ContinuedResult {
  readonly firstId: string | null;
  readonly waiting: boolean;
}

function continuedResult(input: {
  readonly redirect: ContinuedResult;
  readonly entry: ContinuedLookup | undefined;
  readonly asked: boolean;
  readonly omitted: boolean;
  readonly verdict: ChatLookupVerdict;
}) {
  const { redirect, entry, asked, omitted, verdict } = input;
  const needsWhole =
    omitted &&
    verdict !== "unknown" &&
    verdict !== "held" &&
    redirect.firstId === null &&
    !redirect.waiting;
  const recovering = asked || needsWhole || (omitted && verdict === "unknown");
  return {
    firstId: entry?.firstId ?? redirect.firstId,
    waiting: redirect.waiting || recovering,
    recovering,
    needsWhole,
  };
}

function useRememberContinuedLookup(input: {
  readonly lookups: StoreApi<ContinuedLookups>;
  readonly chatId: string | null;
  readonly viewer: number | undefined;
  readonly entry: ContinuedLookup | undefined;
  readonly needsWhole: boolean;
  readonly complete: boolean;
  readonly redirect: ContinuedResult;
}): void {
  const { lookups, chatId, viewer, entry, needsWhole, complete, redirect } =
    input;
  const { firstId, waiting } = redirect;
  useEffect(() => {
    if (!needsWhole || chatId === null || viewer === undefined) return;
    lookups.setState((current) => {
      if (current.get(chatId)?.viewer === viewer) return current;
      return new Map(current).set(chatId, {
        viewer,
        after: nextRecordObservation(),
      });
    }, true);
  }, [chatId, lookups, needsWhole, viewer]);
  useEffect(() => {
    if (!complete || waiting || chatId === null || entry === undefined) return;
    lookups.setState((current) => {
      if (current.get(chatId) !== entry) return current;
      return new Map(current).set(chatId, { ...entry, firstId });
    }, true);
  }, [chatId, complete, entry, firstId, lookups, waiting]);
}

/** A saved tab or link can ask once for worker IDs needed to reverse a continuation. */
export function useExplicitContinuedChat(
  handle: OpenEpicStoreHandle | null,
  chatId: string | null,
  explicit: boolean,
): ContinuedResult & { readonly recovering: boolean } {
  const lookups = continuedLookups(handle);
  const store = handle?.store ?? null;
  const { viewer, short, hasWhole } = useStore(
    store ?? emptyTask,
    useShallow((state) => ({
      viewer: state?.chatRecordRefs.viewerGeneration,
      short: state?.chatRecordListWithoutAgents === true,
      hasWhole:
        state !== null &&
        !state.chatRecordListWithoutAgents &&
        hasWholeChatList(state),
    })),
  );
  const demand = wholeChatListDemand(store);
  const wholeRequestedAt = useSyncExternalStore(
    demand.subscribeAnsweredAt,
    demand.readAnsweredAt,
    demand.readAnsweredAt,
  );
  const entry = useStore(lookups, (state) => {
    const item = chatId === null ? undefined : state.get(chatId);
    return item?.viewer === viewer ? item : undefined;
  });
  const openId = explicit ? chatId : null;
  const verdict = useChatLookupVerdict(openId);
  useHoldChat(openId);
  const asked = entry !== undefined && entry.firstId === undefined;
  const complete = asked && hasWhole && wholeRequestedAt > entry.after;
  const redirect = useContinuedChatFirstId(
    handle,
    continuationToRead(chatId, entry, asked, complete),
  );
  const { needsWhole, ...result } = continuedResult({
    redirect,
    entry,
    asked,
    omitted: short && entry === undefined && openId !== null,
    verdict,
  });
  useRequireWholeChatListFor(store, asked);
  useRememberContinuedLookup({
    lookups,
    chatId,
    viewer,
    entry,
    needsWhole,
    complete,
    redirect,
  });
  useHoldChat(result.firstId);
  return result;
}

function continuationToRead(
  chatId: string | null,
  entry: ContinuedLookup | undefined,
  asked: boolean,
  complete: boolean,
): string | null {
  return entry?.firstId !== undefined || (asked && !complete) ? null : chatId;
}

const emptyTask = createStore<OpenEpicState | null>(() => null);

/** Puts a chat tab opened under a chat's second id onto the chat itself. */
export function useReopenContinuedChatTab(tab: {
  readonly chatId: string | null;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}): boolean {
  const { chatId, viewTabId, paneId, instanceId } = tab;
  const handle = useMaybeOpenEpicHandle();
  const { firstId, recovering } = useExplicitContinuedChat(
    handle,
    chatId,
    true,
  );
  useEffect(() => {
    if (handle === null || firstId === null) return;
    const { chats, chatRecordRefs } = handle.store.getState();
    if (!Object.hasOwn(chats.byId, firstId)) return;
    const chat = chats.byId[firstId];
    const address = {
      taskId: handle.epicId,
      chatId: firstId,
      ownerHostId: chat.hostId,
      ownerUserId: chat.userId,
    };
    useEpicCanvasStore.getState().replacePublishedChatTileInTab(
      viewTabId,
      paneId,
      instanceId,
      makeChatOpenTileRef({
        ...address,
        publicId: publicIdOfHeldChat(address, chatRecordRefs),
        name: chat.title,
        ownerIsUnreachable: false,
        ownerRefusesStore: false,
        sessionHostId: handle.hostId,
      }),
    );
  }, [handle, firstId, viewTabId, paneId, instanceId]);
  return recovering;
}
