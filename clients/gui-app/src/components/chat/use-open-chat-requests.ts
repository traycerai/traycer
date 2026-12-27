import { use, useCallback, useMemo, useSyncExternalStore } from "react";
import { create, useStore } from "zustand";
import type {
  ChatApprovalState,
  ChatFileEditApprovalState,
  ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { weakMapMemoize } from "reselect";
import { useShallow } from "zustand/react/shallow";
import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import {
  subscribeNotificationPlanes,
  type CloudCopyRows,
  type NotificationHostPlane,
} from "@/stores/notifications/host-copy-delta";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { humanActionableApprovals } from "@/components/epic-canvas/renderers/chat-approval-visibility";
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
  type TakeBackJump,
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
  const tileInstanceId = use(TileMinimapContext);
  return (target) => {
    if (scope === null) return () => false;
    const { chatId, hostId } = scope;
    return tileInstanceId === null
      ? requestJump(hostId, chatId, target)
      : requestTileJump(hostId, chatId, tileInstanceId, target);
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

/** An approval a child agent's turn waits on, read from the child's chat. */
export type ChildChatApproval = {
  readonly chat: ChildRequestChat;
} & (
  | { readonly kind: "tool"; readonly card: ChatApprovalState }
  | { readonly kind: "fileEdit"; readonly card: ChatFileEditApprovalState }
);

/** What a child's session holds that the person may answer. */
type ChildPending = Pick<
  ChatSessionState,
  "pendingRequests" | "pendingApprovals" | "pendingFileEditApprovals"
>;

const NO_CHATS: ReadonlyArray<ChildRequestChat> = [];
const noEpicSlice = create<Pick<OpenEpicState, "chats">>()(() => ({
  chats: { byId: {}, allIds: [] },
}));
const NOTHING_PENDING: ChildPending = {
  pendingRequests: [],
  pendingApprovals: [],
  pendingFileEditApprovals: [],
};

const noPending = create<ChildPending>()(() => NOTHING_PENDING);

/** Whether a chat's session holds a permission the person can answer. */
function holdsPermission(held: ChildPending): boolean {
  return (
    held.pendingRequests.some(
      (request) => request.kind === "permission" && request.settlement === null,
    ) ||
    humanActionableApprovals(held.pendingApprovals).length > 0 ||
    held.pendingFileEditApprovals.length > 0
  );
}

function samePending(a: ChildPending, b: ChildPending): boolean {
  return (
    a.pendingRequests === b.pendingRequests &&
    a.pendingApprovals === b.pendingApprovals &&
    a.pendingFileEditApprovals === b.pendingFileEditApprovals
  );
}

/** The agent chats under `rootId`, at any depth, that name a host. */
export function descendantAgentChats(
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
 * Reads what each chat's session holds for the person, in order, returning the
 * same array while none of it changed, as `useSyncExternalStore` requires.
 */
function childPendingReader(
  epicId: string,
  chats: ReadonlyArray<ChildRequestChat>,
): () => ReadonlyArray<ChildPending> {
  let last: ReadonlyArray<ChildPending> = [];
  return () => {
    const registry = getChatSessionRegistry();
    const next = chats.map(
      (chat): ChildPending =>
        registry.peek(epicId, chat.id, chat.hostId)?.store.getState() ??
        NOTHING_PENDING,
    );
    const same =
      next.length === last.length &&
      next.every((pending, index) => samePending(pending, last[index]));
    if (!same) {
      last = next.map(
        ({ pendingRequests, pendingApprovals, pendingFileEditApprovals }) => ({
          pendingRequests,
          pendingApprovals,
          pendingFileEditApprovals,
        }),
      );
    }
    return last;
  };
}

const NO_REQUEST_CHATS: ReadonlySet<string> = new Set();

// A child's live session settles its request. Keep checking every raw origin
// here, even when the center temporarily hides a copy behind a delta.
const permissionPrompts = weakMapMemoize(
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
      if (
        (entry.kind !== "request.opened" &&
          entry.kind !== "approval.requested") ||
        entry.resolvedAt !== null
      ) {
        continue;
      }
      const known = knownFeedPayload(entry);
      const asksPermission =
        known?.kind === "approval" ||
        (known?.kind === "agent_request" && known.requestKind === "permission");
      if (!asksPermission) continue;
      const requests = byTask.get(known.epicId) ?? new Set<string>();
      requests.add(known.chatId);
      byTask.set(known.epicId, requests);
    }
    return byTask;
  },
);

/**
 * The task's chats an unresolved `request.opened` or `approval.requested`
 * notification names for a permission, in any feed this window holds.
 */
export function useChatsAskingPermission(epicId: string): ReadonlySet<string> {
  const select = useShallow(
    () =>
      permissionPrompts(
        useHostNotificationsStore.getState().byId,
        useHostNotificationsStore.getState().otherOrigins,
        useCloudNotificationsStore.getState().rows,
      ).get(epicId) ?? NO_REQUEST_CHATS,
  );
  return useSyncExternalStore(
    subscribeNotificationPlanes,
    () => select(undefined),
    () => NO_REQUEST_CHATS,
  );
}

/**
 * Whether the chat above `chatId` lists it as asking for a permission, as
 * {@link useChildChatRequests} does: a notification names it, or its session,
 * open in this window, holds what it asks, which is known seconds earlier.
 */
export function useChatAsksPermission(
  epicId: string,
  chatId: string,
  hostId: string | null,
): boolean {
  const named = useChatsAskingPermission(epicId).has(chatId);
  const handle = useExistingChatSessionHandle(epicId, chatId, hostId);
  const store = handle === null ? noPending : handle.store;
  return useStore(store, holdsPermission) || named;
}

/**
 * What the agents under this tile's chat wait on the person's permission for,
 * answered from here: their open permission requests, and the approvals their
 * turns have stopped for. A child's questions go to its parent agent, so only
 * its permissions reach the person. A plan is answered in the child's chat.
 *
 * `asking` is the children an unresolved `request.opened` or
 * `approval.requested` notification names for a permission, in any feed this
 * window holds, and those whose session is open here already and holds one:
 * only those get a session (`ChildRequestSessions`), never every child. What
 * they ask is read from the child's own session, which a child tile shown
 * elsewhere shares.
 */
export function useChildChatRequests(): {
  readonly asking: ReadonlyArray<ChildRequestChat>;
  readonly requests: ReadonlyArray<ChildChatRequest>;
  readonly approvals: ReadonlyArray<ChildChatApproval>;
} {
  const scope = useChatAttachmentScope();
  const epicId = scope?.epicId ?? "";
  const chatId = scope?.chatId ?? null;
  const chats = useStore(
    useMaybeOpenEpicHandle()?.store ?? noEpicSlice,
    (state) => state.chats,
  );
  const named = useChatsAskingPermission(epicId);
  const children = useMemo(
    () => (chatId === null ? NO_CHATS : descendantAgentChats(chats, chatId)),
    [chatId, chats],
  );
  const subscribe = useCallback(
    (onChange: () => void) => {
      const registry = getChatSessionRegistry();
      const subscriptions = new Map<ChatSessionStoreHandle, () => void>();
      const reconcile = (): void => {
        reconcileStoreSubscriptions(
          children.flatMap((chat) => {
            const handle = registry.peek(epicId, chat.id, chat.hostId);
            return handle === null ? [] : [handle];
          }),
          subscriptions,
          (handle) =>
            handle.store.subscribe((state, previous) => {
              if (!samePending(state, previous)) onChange();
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
    [children, epicId],
  );
  const getSnapshot = useMemo(
    () => childPendingReader(epicId, children),
    [children, epicId],
  );
  const held = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const { asking, pending } = useMemo(() => {
    const listed = children.flatMap((chat, index) => {
      const its = held.at(index) ?? NOTHING_PENDING;
      return named.has(chat.id) || holdsPermission(its) ? [{ chat, its }] : [];
    });
    return {
      asking: listed.map(({ chat }) => chat),
      pending: listed.map(({ its }) => its),
    };
  }, [children, held, named]);
  const requests = useMemo(
    () =>
      asking.flatMap((chat, index) =>
        (pending.at(index) ?? NOTHING_PENDING).pendingRequests.flatMap(
          (request) =>
            request.kind === "permission" && request.settlement === null
              ? [{ request, chat }]
              : [],
        ),
      ),
    [asking, pending],
  );
  const approvals = useMemo(
    () =>
      asking.flatMap((chat, index): ReadonlyArray<ChildChatApproval> => {
        const held = pending.at(index) ?? NOTHING_PENDING;
        return [
          ...humanActionableApprovals(held.pendingApprovals).map((card) => ({
            chat,
            kind: "tool" as const,
            card,
          })),
          ...held.pendingFileEditApprovals.map((card) => ({
            chat,
            kind: "fileEdit" as const,
            card,
          })),
        ];
      }),
    [asking, pending],
  );
  return { asking, requests, approvals };
}
