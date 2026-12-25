import { memo, useMemo, useState } from "react";
import {
  LayoutAnimation,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import type {
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
  OpenChatQueueState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  isReceivedAgentResponse,
  queuePausedAfterError,
  queueWithoutPersistedPrompts,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import {
  QUEUE_PAUSED_AFTER_ERROR_TOOLTIP,
  QUEUE_PAUSED_BY_ROUTING_TOOLTIP,
} from "@/components/chat/fallback/fallback-copy";
import { isDrainingQueueItem } from "@/lib/chat/draining-queue-item";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-effective-queue";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import { queueItemsInFlight } from "@/stores/chats/queue-edit-custody";
import type { ChatSession } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, haptic, MenuButton, Symbol } from "../../parts";
import type { MenuItem } from "../../shell/bar";
import { Surface } from "../Chrome";
import { Digest } from "./Digest";
import { useChatState } from "../segments/cards/session";

export interface QueueActions {
  readonly edit: (item: OpenChatQueuedPromptItem) => void;
  readonly steer: (item: OpenChatQueuedPromptItem) => void;
  readonly remove: (item: OpenChatQueuedItem) => void;
}

const EMPTY: OpenChatQueueState = { status: "idle", items: [] };
const NO_ACTIONS: ChatSessionState["pendingActions"] = {};
const NO_MESSAGES: ChatSessionState["messages"] = [];

/**
 * The messages waiting for the chat, over its field. In the Focused view a
 * person's own waiting messages are bubbles of the conversation instead.
 */
export const QueueList = memo(function QueueList({
  session,
  focused,
  canAct,
  turnRunning,
  editing,
  actions,
}: {
  session: ChatSession | null;
  focused: boolean;
  canAct: boolean;
  turnRunning: boolean;
  /** The message open in the field. */
  editing: string | null;
  actions: QueueActions;
}) {
  const { colors } = useAppearance();
  const whole = useChatState(session, queueWithDrainingPrompts, EMPTY);
  const messages = useChatState(
    session,
    (state) => (state.queue.items.length ? state.messages : NO_MESSAGES),
    NO_MESSAGES,
  );
  const pending = useChatState(
    session,
    (state) => state.pendingActions,
    NO_ACTIONS,
  );
  const queue = useMemo(
    () =>
      splitWaitingPersonSends(
        queueWithoutPersistedPrompts(whole, messages),
        focused,
      ).panel,
    [whole, messages, focused],
  );
  const inFlight = useMemo(() => queueItemsInFlight(pending), [pending]);
  const [folded, setFolded] = useState(false);
  const { items } = queue;
  if (session === null || items.length === 0) return null;
  const agents = items.filter(isReceivedAgentResponse).length;
  const own = items.length - agents;
  const paused = queue.status === "paused";
  return (
    <Surface style={styles.panel}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !folded }}
        onPress={() => {
          LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
          setFolded(!folded);
        }}
        style={styles.head}
      >
        <AppText kind="footnote" weight="600">
          Message queue
        </AppText>
        <AppText
          kind="footnote"
          tone="muted"
          numberOfLines={1}
          style={styles.fill}
        >
          {[
            own > 0 ? (own === 1 ? "1 message" : `${own} messages`) : null,
            agents > 0
              ? agents === 1
                ? "1 from an agent"
                : `${agents} from agents`
              : null,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </AppText>
        {paused && queue.pausedReason === "user" && canAct && (
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => {
              haptic("tap");
              session.store.getState().resumeQueue();
            }}
          >
            <AppText kind="footnote" weight="600" tone="accent">
              Resume queue
            </AppText>
          </Pressable>
        )}
        <Symbol
          name={folded ? "chevron.up" : "chevron.down"}
          size={10}
          weight="semibold"
          color={colors.muted}
        />
      </Pressable>
      {!folded && (
        <>
          {queuePausedAfterError(queue) && (
            <AppText kind="caption" tone="muted" style={styles.why}>
              {queue.pausedReason === "routing"
                ? QUEUE_PAUSED_BY_ROUTING_TOOLTIP
                : QUEUE_PAUSED_AFTER_ERROR_TOOLTIP}
            </AppText>
          )}
          <ScrollView
            style={styles.list}
            alwaysBounceVertical={false}
            keyboardShouldPersistTaps="handled"
          >
            {items.map((item, index) => (
              <QueueRow
                key={item.queueItemId}
                item={item}
                above={items[index - 1]?.queueItemId ?? null}
                below={items[index + 1]?.queueItemId ?? null}
                afterBelow={items[index + 2]?.queueItemId ?? null}
                busy={inFlight.has(item.queueItemId)}
                canAct={canAct && !isDrainingQueueItem(item)}
                canSteer={turnRunning && !paused}
                editing={editing === item.queueItemId}
                session={session}
                actions={actions}
              />
            ))}
          </ScrollView>
        </>
      )}
    </Surface>
  );
});

function statusOf(item: OpenChatQueuedItem): "Steer" | "Queued" | "Paused" {
  if (isDrainingQueueItem(item)) return "Queued";
  if (item.status === "paused") return "Paused";
  return item.delivery === "same_turn" ||
    item.status === "steer_requested" ||
    item.status === "steering" ||
    item.status === "injected"
    ? "Steer"
    : "Queued";
}

function kindOf(item: OpenChatQueuedItem): string | null {
  switch (item.kind) {
    case "managed-command":
      return "Shell output";
    case "port-forward":
      return "Port forward";
    case "conversation-message":
      return "Conversation";
    case "task-checkin":
      return "Check-in";
    case "task-overdue":
      return "Overdue";
    case "notification-digest":
      return "Notifications";
    case "memory-curation":
      return null;
    case "prompt":
      return item.sender.type === "agent" ? "From an agent" : null;
  }
}

function wordsOf(item: OpenChatQueuedItem): string {
  if (item.kind !== "prompt")
    return item.description || (kindOf(item) ?? "Notice");
  const text = extractPlainTextFromComposerJSONContent(
    item.message.content,
  ).trim();
  return text || "Attachment";
}

const QueueRow = memo(function QueueRow({
  item,
  above,
  below,
  afterBelow,
  busy,
  canAct,
  canSteer,
  editing,
  session,
  actions,
}: {
  item: OpenChatQueuedItem;
  above: string | null;
  below: string | null;
  afterBelow: string | null;
  /** The computer has not answered the last change to it. */
  busy: boolean;
  canAct: boolean;
  canSteer: boolean;
  editing: boolean;
  session: ChatSession;
  actions: QueueActions;
}) {
  const { colors } = useAppearance();
  const status = statusOf(item);
  const prompt =
    item.kind === "prompt" && !isReceivedAgentResponse(item) ? item : null;
  const { queueItemId } = item;
  const moving =
    isOptimisticQueuedItem(item) ||
    item.status === "steering" ||
    item.status === "injected" ||
    busy;
  const free = canAct && !moving && item.status !== "steer_requested";
  const act = () => session.store.getState();
  const menu: MenuItem[] = [];
  if (free && prompt !== null)
    menu.push({
      title: "Edit",
      symbol: "pencil",
      onPress: () => actions.edit(prompt),
    });
  if (
    canAct &&
    !moving &&
    canSteer &&
    prompt !== null &&
    item.status !== "paused" &&
    item.status !== "steer_requested"
  )
    menu.push({
      title: "Steer now",
      symbol: "arrow.turn.down.right",
      onPress: () => actions.steer(prompt),
    });
  if (
    canAct &&
    !busy &&
    prompt?.status === "steer_requested" &&
    prompt.steerRequest?.mode === "safe_point"
  )
    menu.push({
      title: "Cancel steer",
      symbol: "arrow.uturn.backward",
      onPress: () => act().queueAbortSteer(queueItemId),
    });
  if (free && above !== null)
    menu.push({
      title: "Move up",
      symbol: "arrow.up",
      onPress: () => act().queueReorder(queueItemId, above),
    });
  if (free && below !== null)
    menu.push({
      title: "Move down",
      symbol: "arrow.down",
      onPress: () => act().queueReorder(queueItemId, afterBelow),
    });
  if (
    free &&
    (prompt !== null ||
      item.kind !== "prompt" ||
      (item.signInParked === true && item.status === "paused"))
  )
    menu.push({
      title: "Delete",
      symbol: "trash",
      destructive: true,
      onPress: () => {
        haptic("tap");
        actions.remove(item);
      },
    });
  return (
    <View
      style={[styles.row, editing && { backgroundColor: colors.fill }]}
      accessibilityState={{ busy, selected: editing }}
    >
      <View style={styles.fill}>
        {item.kind === "notification-digest" ? (
          <Digest item={item} />
        ) : (
          <AppText kind="subhead" numberOfLines={3}>
            {wordsOf(item)}
          </AppText>
        )}
        <AppText kind="caption" tone="muted" numberOfLines={2}>
          {[
            editing ? "Editing" : status,
            kindOf(item),
            item.kind === "prompt" ? item.fallbackReason : null,
          ]
            .filter((part) => part !== null && part !== "")
            .join(" · ")}
        </AppText>
      </View>
      {menu.length > 0 && (
        <MenuButton items={menu}>
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel="Queued message actions"
            style={styles.more}
          >
            <Symbol name="ellipsis" size={16} color={colors.muted} />
          </View>
        </MenuButton>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  panel: {
    borderRadius: 20,
    borderCurve: "continuous",
    marginBottom: 8,
    overflow: "hidden",
  },
  head: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
  },
  fill: { flex: 1 },
  why: { paddingHorizontal: 14, paddingBottom: 6 },
  list: { maxHeight: 190 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 14,
    paddingVertical: 7,
    gap: 6,
  },
  more: {
    width: 44,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
});
