import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { notificationEntityFromPayload } from "@/lib/notifications/notification-entity";
import type {
  RequestedChatTile,
  RequestedTile,
} from "@/lib/canvas/tile-open/intent";
import { recordedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { useRouter } from "@tanstack/react-router";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { v4 as uuidv4 } from "uuid";
import { useShallow } from "zustand/react/shallow";
import { useActivePaneEffect } from "@/components/epic-tabs/pane-visibility-context";
import {
  useChatFailures,
  useNotificationIndicatorsSnapshot,
  useChatUnreadReplies,
} from "@/components/notifications/notification-indicator-context";
import { PanelSectionFoldedContext } from "@/components/epic-canvas/sidebar/panel-section-folded";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import { isTaskBotOrThread } from "@/components/task-bots/chat-rows";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
} from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useOpenTaskChatRows, useTaskNeedsYou } from "./use-task-bots";
import { revealListedChat } from "./task-panel-reveal";
import {
  AttentionContext,
  AttentionPreviewContext,
  ChooserAttentionItems,
  orderAttention,
  nextAttention,
  type AttentionItem,
  type AttentionFilter,
  matchesAttention,
} from "./task-attention";
import { taskAttention } from "./task-attention-items";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";

const NO_CHATS: ReadonlyArray<ChatProjection> = [];

function useTaskAttention(epicId: string) {
  const rows = useOpenTaskChatRows();
  const prompts = useTaskNeedsYou(epicId, rows);
  const indicators = useNotificationIndicatorsSnapshot();
  const local = useAppLocalNotificationsStore((state) => state.byId);
  // Start with notifications so reopening a task never scans its archive.
  // The per-host readers below resolve same-id chats across computers.
  const candidateIds = useMemo(() => {
    const ids = new Set(prompts.keys());
    for (const scope of [
      indicators,
      ...Object.values(indicators.byOriginHostId ?? {}),
    ]) {
      for (const [id, signal] of Object.entries(scope.chats)) {
        if (signal.unreadDone || signal.unreadFailure) ids.add(id);
      }
    }
    for (const entry of Object.values(local)) {
      if (entry.readAt !== null) continue;
      const entity = notificationEntityFromPayload(entry.payload);
      if (entity?.epicId === epicId && entity.chatId !== undefined)
        ids.add(entity.chatId);
    }
    return Array.from(ids);
  }, [epicId, indicators, local, prompts]);
  // Only these chats are read, so the rest of the task can change without
  // drawing every row that reads the attention again.
  const candidates = useMaybeEpicStore<ReadonlyArray<ChatProjection>>(
    useShallow((state) =>
      candidateIds.flatMap((id) =>
        Object.hasOwn(state.chats.byId, id) ? [state.chats.byId[id]] : [],
      ),
    ),
    NO_CHATS,
  );
  const entities = useMemo(
    () =>
      candidates.flatMap((chat) =>
        chat.hostId === null
          ? []
          : [{ epicId, chatId: chat.id, originHostId: chat.hostId }],
      ),
    [epicId, candidates],
  );
  const failures = useChatFailures(entities);
  const unread = useChatUnreadReplies(entities);
  return useMemo(() => {
    const items = taskAttention({
      chats: candidates,
      needsYou: prompts,
      failures,
      unread,
      // The app keeps no artifact read state, so no artifact is unread.
      artifacts: [],
    });
    const terminals = new Map<string, AttentionItem>();
    const converted = new Set(
      entities.map((entity) =>
        chatFailureKey(entity.originHostId, entity.chatId),
      ),
    );
    for (const entry of Object.values(local)) {
      const payload = entry.payload;
      if (
        entry.readAt !== null ||
        payload?.kind !== "terminal" ||
        payload.epicId !== epicId
      )
        continue;
      const key = chatFailureKey(entry.originHostId ?? "", payload.terminalId);
      if (
        converted.has(key) ||
        (terminals.get(key)?.updatedAt ?? -1) >= entry.updatedAt
      )
        continue;
      terminals.set(key, {
        kind: "terminal",
        tone: "failed",
        id: entry.id,
        updatedAt: entry.updatedAt,
      });
    }
    return terminals.size === 0
      ? items
      : orderAttention([...items, ...terminals.values()]);
  }, [entities, epicId, local, candidates, prompts, failures, unread]);
}

/** The tile of a chat the attention list names by its id alone. */
function attentionChatTile(
  handle: OpenEpicStoreHandle,
  state: OpenEpicState,
  chat: ChatProjection,
): RequestedChatTile {
  const { epicId: taskId, hostId: sessionHostId } = handle;
  const { id, hostId: ownerHostId } = chat;
  return taskChatTileRef({
    taskId,
    chatId: id,
    name: chat.title,
    ownerHostId,
    ownerUserId: recordedChatOwner(state, {
      id,
      hostId: ownerHostId ?? sessionHostId,
    }),
    sessionHostId,
  });
}

interface Props {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}
/**
 * The task's attention, given to `children` at one place in the tree whether
 * or not the task's session is open: a new task's column is mounted before its
 * session, and must not be built again when the session opens. Until then
 * there are no chats or artifacts to list, and nothing of the task's to open.
 */
export function TaskAttentionScope({ epicId, tabId, children }: Props) {
  const handle = useMaybeOpenEpicHandle();
  // Its panel lists no chats to reveal one in.
  const assistantTask = useIsAssistantTask(epicId);
  const items = useTaskAttention(epicId);
  const { counts, chats } = useMemo(() => {
    const counts = { "needs-you": 0, failed: 0, unread: 0 };
    const chats = new Map<string, AttentionItem>();
    for (const item of items) {
      if (item.kind !== "chat") continue;
      chats.set(item.id, item);
      counts[item.tone]++;
    }
    return { counts, chats };
  }, [items]);
  const [filter, setFilter] = useState<AttentionFilter>([]);
  const close = useTaskPanelDrawerClose();
  const mobileTarget = use(MobileTileOpenTargetContext);
  const router = useRouter({ warn: false });
  const current = useRef<AttentionItem | null>(null);
  const open = useCallback(
    (item: AttentionItem) => {
      const { id } = item;
      if (item.kind === "terminal") {
        if (!openTerminal(id, router.navigate)) return false;
        current.current = item;
        close?.();
        return true;
      }
      if (handle === null) return false;
      const state = taskAsDrawn(handle.store.getState());
      let tile: RequestedTile;
      if (item.kind === "artifact") {
        const artifact = state.artifacts.byId[id];
        if (
          !Object.hasOwn(state.artifacts.byId, id) ||
          !isOpenableEpicNodeKind(artifact.kind)
        )
          return false;
        tile = {
          node: makeOpenableNodeRef({
            id,
            instanceId: uuidv4(),
            type: artifact.kind,
            name: artifact.title,
            hostId: handle.hostId,
          }),
          chatOwnerUserId: null,
        };
      } else {
        const chat = state.chats.byId[id];
        if (!Object.hasOwn(state.chats.byId, id) || chat.pendingMove)
          return false;
        tile = attentionChatTile(handle, state, chat);
        if (!assistantTask && isTaskBotOrThread(state, id))
          revealListedChat(tabId, id);
      }
      const paneId =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
      openTileWithNavigation(
        {
          ...tile,
          target: { tabId },
          gesture: "single",
          modifiers: null,
          placement: paneId ? { kind: "tab", paneId, index: null } : null,
          dedupe: true,
          source: "direct_ui",
        },
        readNestedFocusNavigation() ?? commitWithoutNavigation,
        { ...MANUAL_TILE_OPEN, mobileTarget, provenance: "user" },
      );
      current.current = item;
      close?.();
      return true;
    },
    [assistantTask, close, handle, tabId, router, mobileTarget],
  );
  useActivePaneEffect(
    useCallback(() => {
      function move(direction: 1 | -1, wanted: AttentionFilter) {
        const matches =
          wanted.length === 0
            ? items
            : items.filter((item) => matchesAttention(item, wanted));
        let cursor = current.current;
        for (let remaining = matches.length; remaining > 0; remaining--) {
          const match = nextAttention(matches, cursor, direction);
          if (!match) return;
          if (!open(match)) {
            cursor = match;
            continue;
          }
          if (
            filter.length > 0 &&
            match.kind === "chat" &&
            !matchesAttention(match, filter)
          )
            setFilter([...filter, match.tone]);
          return;
        }
      }
      const cleanups = [
        registerDynamicActionHandler("attention.next", () => move(1, filter)),
        registerDynamicActionHandler("attention.prev", () => move(-1, filter)),
        registerDynamicActionHandler("attention.unread", () =>
          move(1, ["unread"]),
        ),
        registerDynamicActionHandler("attention.needsYou", () =>
          move(1, ["needs-you"]),
        ),
      ];
      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    }, [items, open, filter]),
  );
  const value = useMemo(
    () => ({ filter, setFilter, items, open, chats, counts }),
    [filter, items, open, chats, counts],
  );
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  const preview = useCallback((chatId: string): boolean => {
    const attention = latest.current;
    const item = attention.chats.get(chatId);
    if (item === undefined || !matchesAttention(item, attention.filter))
      return false;
    attention.open(item);
    return true;
  }, []);
  return (
    <AttentionContext value={value}>
      <AttentionPreviewContext value={preview}>
        {children}
      </AttentionPreviewContext>
    </AttentionContext>
  );
}

// Both mobile choosers need the dots without registering a second set of shortcuts.
export function TaskAttentionDots(props: Pick<Props, "epicId" | "children">) {
  return useMaybeOpenEpicHandle() === null ? (
    props.children
  ) : (
    <ReadyAttentionDots {...props} />
  );
}

function ReadyAttentionDots({
  epicId,
  children,
}: {
  epicId: string;
  children: ReactNode;
}) {
  const items = useTaskAttention(epicId);
  return (
    <ChooserAttentionItems value={items}>{children}</ChooserAttentionItems>
  );
}

export function ArtifactAttentionCount() {
  const folded = use(PanelSectionFoldedContext);
  const count = use(AttentionContext).items.filter(
    (item) => item.kind === "artifact",
  ).length;
  return folded && count > 0 ? (
    <span className="shrink-0 text-ui-xs text-info-foreground">
      {count} new
    </span>
  ) : null;
}

function openTerminal(
  id: string,
  navigate: import("@tanstack/react-router").UseNavigateResult<string>,
): boolean {
  const { byId } = useAppLocalNotificationsStore.getState();
  if (!Object.hasOwn(byId, id)) return false;
  const entry = byId[id];
  if (entry.payload?.kind !== "terminal") return false;
  const host = entry.originHostId ?? null;
  return routeNotificationForHost(navigate, entry.payload, Date.now(), {
    originHostId: host,
    effectiveHostId: host,
  });
}
