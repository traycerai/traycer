import { setStringAsync } from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import type { SFSymbol } from "expo-symbols";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  courierSendKey,
  VIEWER_REACTION_KEY,
  type CourierReactions,
} from "@/components/courier/courier-reaction-pairing";
import { forkableAssistantMessageId } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  isUnstoredLocalSend,
  type ChatMessage,
} from "@/stores/composer/chat-store";
import type { PersonReactionEmoji } from "@traycer/protocol/host/courier/person-reaction";
import { useAppearance } from "../appearance";
import { AppText, haptic, PrimaryButton, Symbol, toast } from "../parts";
import { useNavigator, useStage } from "../shell/navigator";
import { openTask } from "../../live/directory/task";
import { openThreadAt, ownBots } from "../task/create";
import { ForkChat } from "../task/place/ForkChat";
import { mayEditMessage } from "./composer/editing";
import { Markdown, MarkdownSelection, PlainSelection } from "./Markdown";
import { askToDelete } from "./delete-message";
import { MessageDetails } from "./MessageDetails";
import { plainText } from "./parse-markdown";
import { canReadAloud, isRead, readAloud, stopReading } from "./read-aloud";
import { ReactionPicker } from "./segments/cards";
import {
  useCarryTranscript,
  useTranscript,
  useTranscriptState,
} from "./segments/context";
import type { HeldMessage, ReplyTarget } from "./segments/types";

interface Entry {
  readonly title: string;
  readonly symbol: SFSymbol;
  readonly destructive?: true;
  readonly run: () => void;
}

const TITLE_KINDS = {
  bot: "bot",
  thread: "thread",
  worker: "agent",
} as const;

/** What a reply to the held message, or to a part of it, quotes. */
function replyTo(held: HeldMessage, text: string): ReplyTarget {
  const { message, segment } = held;
  return {
    author: held.author,
    text,
    messageId: segment === null ? message.persistentMessageId : null,
    blockId: segment?.id ?? null,
    mine: isMine(held),
  };
}

function isMine({ message, segment }: HeldMessage): boolean {
  return (
    segment === null &&
    message.senderUserId === undefined &&
    message.externalMessage === undefined
  );
}

/**
 * What a long press opens: the message lifted over the dimmed chat, reactions
 * above it and its actions below.
 */
export function MessageMenu({
  held,
  reactions,
  close,
  onReply,
  onReact,
  onEdit,
  onDetailed,
}: {
  held: HeldMessage;
  reactions: CourierReactions;
  close: () => void;
  onReply: ((target: ReplyTarget) => void) | null;
  onReact:
    | ((
        target: { readonly messageId: string; readonly blockId: string },
        emoji: PersonReactionEmoji | null,
      ) => void)
    | null;
  onEdit: ((message: ChatMessage) => void) | null;
  onDetailed: (() => void) | null;
}) {
  const { dark } = useAppearance();
  const { fontScale, height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const navigator = useNavigator();
  const stage = useStage();
  const { computer, taskId, chat, thread } = useTranscript();
  const { canAct, focused } = useTranscriptState();
  const carry = useCarryTranscript();
  const [size, measure] = useState(0);
  const shown = useRef(new Animated.Value(0)).current;
  const leaving = useRef(false);
  const still = useReducedMotion();

  useEffect(() => {
    if (size === 0) return;
    const show = still
      ? Animated.timing(shown, {
          toValue: 1,
          duration: 140,
          useNativeDriver: true,
        })
      : Animated.spring(shown, {
          toValue: 1,
          useNativeDriver: true,
          speed: 22,
          bounciness: 5,
        });
    show.start();
  }, [shown, size, still]);

  /** Closes the menu, then acts: iOS drops a sheet opened over a closing one. */
  function leave(then: (() => void) | null) {
    if (leaving.current) return;
    leaving.current = true;
    Animated.timing(shown, {
      toValue: 0,
      duration: 140,
      useNativeDriver: true,
    }).start(() => {
      close();
      if (then !== null) requestAnimationFrame(then);
    });
  }

  const { message, segment, reactTo } = held;
  const { remote } = computer;
  const task = { id: taskId, title: stage.task?.title ?? "" };
  const sent = isMine(held);
  const stored = segment !== null || !isUnstoredLocalSend(message);
  const own =
    reactTo === null
      ? null
      : (reactions.personReactionsBySend
          .get(courierSendKey(reactTo.messageId, reactTo.blockId))
          ?.get(VIEWER_REACTION_KEY) ?? null);

  const copy = () => {
    void setStringAsync(
      segment === null ? held.text : plainText(held.text),
    ).then(
      () => haptic("success"),
      () => toast({ message: "Couldn’t copy.", tone: "error" }),
    );
  };
  const entries: Entry[] = [];
  const answerable =
    onReply !== null && stored && (segment === null || reactTo !== null);
  if (answerable)
    entries.push({
      title: "Reply",
      symbol: "arrowshape.turn.up.left",
      run: () => onReply(replyTo(held, held.text)),
    });
  if (answerable && canAct && chat.kind === "bot" && remote !== null) {
    const own = ownBots(openTask(computer, taskId).get());
    if (own.some((bot) => bot.id === chat.id))
      entries.push({
        title: "Reply in thread",
        symbol: "bubble.left.and.text.bubble.right",
        run: () =>
          void openThreadAt(
            navigator,
            stage.computer,
            task,
            { taskId, chatId: chat.id, hostId: remote.hostId },
            {
              messageId: segment?.id ?? message.id,
              at: held.at,
              text: held.text,
            },
          ),
      });
  }
  entries.push({ title: "Copy", symbol: "doc.on.doc", run: copy });
  if (segment !== null)
    entries.push({
      title: "Copy as Markdown",
      symbol: "chevron.left.forwardslash.chevron.right",
      run: () =>
        void setStringAsync(held.text).then(
          () => haptic("success"),
          () => toast({ message: "Couldn’t copy.", tone: "error" }),
        ),
    });
  if (segment !== null && canReadAloud)
    entries.push(
      isRead(segment.id)
        ? { title: "Stop reading", symbol: "stop.fill", run: stopReading }
        : {
            title: "Read aloud",
            symbol: "speaker.wave.2",
            run: () => void readAloud(segment.id, held.text),
          },
    );
  entries.push({
    title: "Select text",
    symbol: "text.cursor",
    run: () =>
      navigator.present({
        title: "Select text",
        detents: "half",
        render: () => carry(<SelectText held={held} quotable={answerable} />),
      }),
  });
  const live = thread();
  const rewritable =
    live !== null &&
    segment === null &&
    mayEditMessage(live.session.store.getState(), message);
  if (rewritable && onEdit !== null)
    entries.push({
      title: "Edit",
      symbol: "pencil",
      run: () => onEdit(message),
    });
  const forkAt = canAct ? forkableAssistantMessageId(message) : null;
  if (forkAt !== null && remote !== null)
    entries.push({
      title: "Fork conversation",
      symbol: "arrow.triangle.branch",
      run: () =>
        navigator.present({
          title: "Fork conversation",
          detents: "full",
          render: () => (
            <ForkChat
              source={{
                computer: stage.computer,
                task,
                chat,
                kind: chat.kind === undefined ? "chat" : TITLE_KINDS[chat.kind],
                hostId: remote.hostId,
              }}
              boundary={{
                sourceChatId: chat.id,
                assistantMessageId: forkAt,
                interviewBlockId: null,
                carriedInterviews: "settled",
              }}
              initialHostId={remote.hostId}
              onlyHostIds={null}
            />
          ),
        }),
    });
  if (stored)
    entries.push({
      title: "Message details",
      symbol: "info.circle",
      run: () =>
        navigator.present({
          title: "Message details",
          detents: "fit",
          render: () => <MessageDetails held={held} onDetailed={onDetailed} />,
        }),
    });
  // Focused leaves out some of what a delete would take with the message.
  if (rewritable && !focused)
    entries.push({
      title: "Delete",
      symbol: "trash",
      destructive: true,
      run: () => askToDelete(live, message),
    });

  const limit = height - insets.top - insets.bottom - 24;
  const above = onReact !== null && reactTo !== null ? 64 : 0;
  const top = Math.max(
    insets.top + 12,
    Math.min(held.pageY - above - 30, height - insets.bottom - size - 12),
  );
  const align = sent ? "flex-end" : "flex-start";
  const raised = dark ? styles.raisedDark : styles.raised;

  return (
    <Modal
      visible
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={() => leave(null)}
    >
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={() => leave(null)}
        style={styles.fill}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              opacity: shown,
              backgroundColor: dark ? "#050506f2" : "#dfdfe4f2",
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={() => leave(null)}
            style={styles.fill}
          />
        </Animated.View>
        <Animated.View
          pointerEvents="box-none"
          onLayout={(event) => measure(event.nativeEvent.layout.height)}
          style={[
            styles.stack,
            {
              top,
              maxHeight: limit,
              alignItems: align,
              opacity: shown,
              transformOrigin: sent ? "top right" : "top left",
              transform: [
                {
                  scale: shown.interpolate({
                    inputRange: [0, 1],
                    outputRange: [still ? 1 : 0.92, 1],
                  }),
                },
              ],
            },
          ]}
        >
          {onReact !== null && reactTo !== null && (
            <View style={[styles.reactions, raised]}>
              <ReactionPicker
                own={own}
                onPick={(emoji) =>
                  leave(() => onReact(reactTo, emoji === own ? null : emoji))
                }
              />
            </View>
          )}
          <Preview held={held} sent={sent} room={limit * 0.45} />
          <ScrollView
            alwaysBounceVertical={false}
            style={[
              styles.actions,
              raised,
              { width: Math.min(width * (fontScale > 1.4 ? 0.88 : 0.64), 340) },
            ]}
          >
            {entries.map(({ title, symbol, destructive, run }, index) => (
              <Action
                key={title}
                title={title}
                symbol={symbol}
                destructive={destructive ?? false}
                first={index === 0}
                onPress={() => leave(run)}
              />
            ))}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

function Action({
  title,
  symbol,
  destructive,
  first,
  onPress,
}: {
  title: string;
  symbol: SFSymbol;
  destructive: boolean;
  first: boolean;
  onPress: () => void;
}) {
  const { colors, dark } = useAppearance();
  const color = destructive ? colors.danger : colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        !first && {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: dark ? "#ffffff24" : "#0000001c",
        },
        pressed && { backgroundColor: colors.fill },
      ]}
    >
      <AppText kind="body" style={[styles.title, { color }]}>
        {title}
      </AppText>
      <Symbol name={symbol} size={18} color={color} />
    </Pressable>
  );
}

/** The held bubble. A long one is cut: the menu is for acting, not reading. */
function Preview({
  held,
  sent,
  room,
}: {
  held: HeldMessage;
  sent: boolean;
  room: number;
}) {
  const { dark } = useAppearance();
  const text = held.text.trim();
  if (text === "") return null;
  const backgroundColor = sent ? "#505054" : dark ? "#2a2a2d" : "#ffffff";
  return (
    <View
      style={[styles.preview, { backgroundColor, maxHeight: room }]}
      accessible
      accessibilityLabel={`${held.author}, ${plainText(text.slice(0, 1200))}`}
    >
      <View pointerEvents="none">
        {held.segment === null ? (
          <AppText kind="body" style={sent ? styles.sent : undefined}>
            {text.slice(0, 1200)}
          </AppText>
        ) : (
          <Markdown text={text.slice(0, 1600)} tone="received" />
        )}
      </View>
    </View>
  );
}

/** The whole message to select from, and a reply to just what is selected. */
function SelectText({
  held,
  quotable,
}: {
  held: HeldMessage;
  quotable: boolean;
}) {
  const { bottom } = useSafeAreaInsets();
  const navigator = useNavigator();
  const { reply } = useTranscript();
  const { canAct } = useTranscriptState();
  const quotes = useSettingsStore((state) => state.quoteReplyEnabled);
  const [selected, select] = useState("");
  const quote = plainPart(selected);
  return (
    <View style={styles.selecting}>
      <ScrollView
        contentContainerStyle={[styles.sheet, { paddingBottom: bottom + 84 }]}
      >
        {held.segment === null ? (
          <PlainSelection text={held.text} tone="plain" onSelect={select} />
        ) : (
          <MarkdownSelection text={held.text} tone="plain" onSelect={select} />
        )}
      </ScrollView>
      {quotable && canAct && quotes && quote !== "" && (
        <View style={[styles.quote, { bottom: bottom + 14 }]}>
          <PrimaryButton
            label="Reply to selection"
            onPress={() => {
              navigator.back();
              reply(replyTo(held, quote));
            }}
          />
        </View>
      )}
    </View>
  );
}

/** A selection without the blank lines at either end. */
function plainPart(selected: string): string {
  return selected.replace(/^\s*\n|\s+$/g, "").trimStart();
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  stack: { position: "absolute", left: 14, right: 14, gap: 9 },
  preview: {
    maxWidth: "88%",
    borderRadius: 21,
    borderCurve: "continuous",
    overflow: "hidden",
    flexShrink: 1,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  sent: { color: "#ffffff" },
  reactions: { borderRadius: 27, borderCurve: "continuous" },
  actions: {
    flexGrow: 0,
    flexShrink: 1,
    borderRadius: 24,
    borderCurve: "continuous",
  },
  /** Solid, so that no message shows through what stands over it. */
  raised: {
    backgroundColor: "#ffffff",
    boxShadow: "0 8px 28px #0000001f",
  },
  raisedDark: { backgroundColor: "#2a2a2d" },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 46,
    paddingVertical: 9,
    paddingHorizontal: 18,
  },
  title: { flex: 1 },
  sheet: { paddingHorizontal: 20, paddingTop: 12, gap: 14 },
  selecting: { flex: 1 },
  quote: { position: "absolute", left: 20, right: 20 },
});
