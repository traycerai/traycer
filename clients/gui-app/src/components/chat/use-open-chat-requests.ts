import { use, useCallback, useMemo, useSyncExternalStore } from "react";
import { create, useStore } from "zustand";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { weakMapMemoize } from "reselect";
import { useShallow } from "zustand/react/shallow";
import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import {
  subscribeNotificationPlanes,
  type CloudCopyRows,
  type NotificationHostPlane,
} from "@/stores/notifications/host-copy-delta";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
} from "@/lib/bots-in-tasks";
import { displayTitle } from "@/lib/display-title";
import {
  getChatSessionRegistry,
  useExistingChatSessionHandle,
} from "@/lib/registries/chat-session-registry";
import { reconcileStoreSubscriptions } from "@/lib/registries/reconcile-store-subscriptions";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  useHostNotificationsStore,
  type HostOriginSlice,
} from "@/stores/notifications/host-notifications-store";

type BarSessionSlice = Pick<
  ChatSessionState,
  "pendingRequests" | "worktreeBinding" | "messages" | "liveAssistantMessage"
>;
const noSessionSlice = create<BarSessionSlice>()(() => ({
  pendingRequests: [],
  worktreeBinding: null,
  messages: [],
  liveAssistantMessage: null,
}));

/** This tile's chat's session store, or an empty one while it has none. */
export function useScopedChatSession() {
  const scope = useChatAttachmentScope();
  const handle = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    scope?.chatId ?? "",
    scope?.hostId ?? null,
  );
  return handle === null ? noSessionSlice : handle.store;
}

/**
 * Scrolls this tile's transcript to a request's card. Only this tile's: the
 * chat may be open in another tile too.
 */
export function useRequestJump(): (blockId: string) => TakeBackJump {
  const jump = useTranscriptJump();
  return (blockId) => jump({ kind: "block", blockId });
}

/** Takes a jump back. False when the transcript is already on its way there,
 *  or arrived: it then moves no further. */
export type TakeBackJump = () => boolean;

/**
 * Scrolls this tile's transcript to `target`, through the tile's own jump: a
 * row outside the loaded window is fetched first, and the landing is
 * highlighted.
 */
export function useTranscriptJump(): (
  target: ChatTranscriptJumpTarget,
) => TakeBackJump {
  const scope = useChatAttachmentScope();
  const requestJump = useChatTranscriptJumpStore((state) => state.requestJump);
  const requestTileJump = useChatTranscriptJumpStore(
    (state) => state.requestTileJump,
  );
  const dropJump = useChatTranscriptJumpStore((state) => state.dropJump);
  const tileInstanceId = use(TileMinimapContext);
  return (target) => {
    if (scope === null) return () => false;
    const { chatId, hostId } = scope;
    const requestId =
      tileInstanceId === null
        ? requestJump(hostId, chatId, target)
        : requestTileJump(hostId, chatId, tileInstanceId, target);
    return () => dropJump(hostId, chatId, requestId);
  };
}

/**
 * This tile's chat's open requests, in the order they opened. Empty on a host
 * below `chat.subscribe@1.54`, which sends none.
 */
export function useOpenChatRequests(): ReadonlyArray<ChatRequest> {
  const store = useScopedChatSession();
  const pending = useStore(store, (state) => state.pendingRequests);
  return useMemo(
    () => pending.filter((request) => request.settlement === null),
    [pending],
  );
}

/** An agent chat under this tile's chat, at any depth, and its own host. */
export interface ChildRequestChat {
  readonly id: string;
  readonly hostId: string;
  readonly name: string;
}

/** An open permission request of a child agent, read from the child's chat. */
export interface ChildChatRequest {
  readonly request: Extract<ChatRequest, { kind: "permission" }>;
  readonly chat: ChildRequestChat;
}

const NO_CHATS: ReadonlyArray<ChildRequestChat> = [];
const noEpicSlice = create<Pick<OpenEpicState, "chats">>()(() => ({
  chats: { byId: {}, allIds: [] },
}));
const NO_REQUESTS: ReadonlyArray<ChatRequest> = [];

/** The agent chats under `rootId`, at any depth, that name a host. */
function descendantAgentChats(
  chats: ChatsSlice,
  rootId: string,
): ReadonlyArray<ChildRequestChat> {
  const census = censusOf({
    chatIds: chats.allIds,
    uncheckedChatIds: [],
  });
  const seen = new Set([rootId]);
  const found: ChildRequestChat[] = [];
  let parents = new Set([rootId]);
  while (parents.size > 0) {
    const next = new Set<string>();
    for (const id of chats.allIds) {
      if (seen.has(id) || !Object.hasOwn(chats.byId, id)) continue;
      const chat = chats.byId[id];
      if (chat.parentId === null || !parents.has(chat.parentId)) continue;
      if (classifyTaskChat(classifiableChat(chat), census) !== "agent") {
        continue;
      }
      seen.add(id);
      next.add(id);
      if (chat.hostId !== null) {
        found.push({
          id,
          hostId: chat.hostId,
          name: displayTitle(chat.title, "agent"),
        });
      }
    }
    parents = next;
  }
  return found;
}

/**
 * Reads each chat's session's `pendingRequests`, in order, returning the same
 * array while none of them changed, as `useSyncExternalStore` requires.
 */
function pendingRequestsReader(
  epicId: string,
  chats: ReadonlyArray<ChildRequestChat>,
): () => ReadonlyArray<ReadonlyArray<ChatRequest>> {
  let last: ReadonlyArray<ReadonlyArray<ChatRequest>> = [];
  return () => {
    const registry = getChatSessionRegistry();
    const next = chats.map(
      (chat) =>
        registry.peek(epicId, chat.id, chat.hostId)?.store.getState()
          .pendingRequests ?? NO_REQUESTS,
    );
    const same =
      next.length === last.length &&
      next.every((pending, index) => pending === last[index]);
    if (!same) last = next;
    return last;
  };
}

const NO_REQUEST_CHATS: ReadonlySet<string> = new Set();

// A child's live session settles its request. Keep checking every raw origin
// here, even when the center temporarily hides a copy behind a delta.
const permissionRequests = weakMapMemoize(
  (
    byId: NotificationHostPlane["hostById"],
    otherOrigins: Readonly<Record<string, HostOriginSlice>>,
    cloudRows: CloudCopyRows,
  ) => {
    const byTask = new Map<string, Set<string>>();
    const entries = [
      ...Object.values(byId),
      ...Object.values(otherOrigins).flatMap((origin) =>
        Object.values(origin.byId),
      ),
      ...Object.values(cloudRows).flatMap((row) =>
        row === undefined ? [] : [row.entry],
      ),
    ];
    for (const entry of entries) {
      if (entry.kind !== "request.opened" || entry.resolvedAt !== null)
        continue;
      const known = knownFeedPayload(entry);
      if (known?.kind !== "agent_request" || known.requestKind !== "permission")
        continue;
      const requests = byTask.get(known.epicId) ?? new Set<string>();
      requests.add(known.chatId);
      byTask.set(known.epicId, requests);
    }
    return byTask;
  },
);

/**
 * The open permission requests of the agents under this tile's chat, which
 * the person answers from here. A child's questions go to its parent agent, so
 * only its permissions reach the person.
 *
 * `asking` is the children an unresolved `request.opened` notification names
 * for a permission, in any feed this window holds: only those get a session
 * (`ChildRequestSessions`), never every child. The request itself is read from
 * the child's own session, which a child tile shown elsewhere shares.
 */
export function useChildChatRequests(): {
  readonly asking: ReadonlyArray<ChildRequestChat>;
  readonly requests: ReadonlyArray<ChildChatRequest>;
} {
  const scope = useChatAttachmentScope();
  const epicId = scope?.epicId ?? "";
  const chatId = scope?.chatId ?? null;
  const chats = useStore(
    useMaybeOpenEpicHandle()?.store ?? noEpicSlice,
    (state) => state.chats,
  );
  const select = useShallow(
    () =>
      permissionRequests(
        useHostNotificationsStore.getState().byId,
        useHostNotificationsStore.getState().otherOrigins,
        useCloudNotificationsStore.getState().rows,
      ).get(epicId) ?? NO_REQUEST_CHATS,
  );
  const named = useSyncExternalStore(
    subscribeNotificationPlanes,
    () => select(undefined),
    () => NO_REQUEST_CHATS,
  );
  const asking = useMemo(() => {
    if (chatId === null || named.size === 0) return NO_CHATS;
    return descendantAgentChats(chats, chatId).filter((chat) =>
      named.has(chat.id),
    );
  }, [chatId, chats, named]);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const registry = getChatSessionRegistry();
      const subscriptions = new Map<ChatSessionStoreHandle, () => void>();
      const reconcile = (): void => {
        reconcileStoreSubscriptions(
          asking.flatMap((chat) => {
            const handle = registry.peek(epicId, chat.id, chat.hostId);
            return handle === null ? [] : [handle];
          }),
          subscriptions,
          (handle) =>
            handle.store.subscribe((state, previous) => {
              if (state.pendingRequests !== previous.pendingRequests) {
                onChange();
              }
            }),
        );
      };
      const unsubscribeRegistry = registry.subscribe(() => {
        reconcile();
        onChange();
      });
      reconcile();
      return () => {
        unsubscribeRegistry();
        for (const unsubscribe of subscriptions.values()) unsubscribe();
        subscriptions.clear();
      };
    },
    [asking, epicId],
  );
  const getSnapshot = useMemo(
    () => pendingRequestsReader(epicId, asking),
    [asking, epicId],
  );
  const pending = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const requests = useMemo(
    () =>
      asking.flatMap((chat, index) =>
        (pending.at(index) ?? NO_REQUESTS).flatMap((request) =>
          request.kind === "permission" && request.settlement === null
            ? [{ request, chat }]
            : [],
        ),
      ),
    [asking, pending],
  );
  return { asking, requests };
}
