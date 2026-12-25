import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Keyboard,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { taskAttention } from "@/components/task-bots/task-panel/task-attention-items";
import type { AttentionTone } from "@/components/task-bots/task-panel/task-attention";
import { displayTitle } from "@/lib/display-title";
import type { Chat, ComputerClient, Task } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, haptic, IconButton, Symbol } from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import { usePlaces, useTaskLive, type TaskLive } from "../../task/live";
import { Surface } from "../Chrome";
import { FindBar } from "../search/FindBar";
import { openFind, useFinding } from "../search/store";
import { Avatar, StateDot, type ChatState } from "./Avatar";
import { Switcher } from "./Switcher";
import { SyncDot } from "./SyncDot";

/**
 * The chat's own bar: the drawer, the tile that names the bot and its task and
 * opens the switcher, and the task panel. It floats over the messages and
 * takes the find field's place while the person searches the chat.
 */
export function ChatHeader({
  computer,
  task,
  chat,
  measure,
}: {
  computer: ComputerClient;
  task: Task;
  chat: Chat;
  /** Its height with the status bar's, which the messages start below. */
  measure: (height: number) => void;
}) {
  const { colors, dark } = useAppearance();
  /** The chat's own colour. */
  const ground = dark ? colors.background : colors.card;
  const inset = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const go = useNavigator();
  const { recent, attention } = useStage();
  const { live, retry } = useTaskLive(computer, task.id);
  const places = usePlaces(computer);
  const finding = useFinding(chat.id);
  const [open, setOpen] = useState(false);
  const [bar, setBar] = useState(0);
  const close = useCallback(() => setOpen(false), []);
  useEffect(close, [chat.id, close]);

  const items = useMemo(
    () =>
      taskAttention({
        chats: live.rows,
        needsYou: live.needsYou,
        failures: live.failures,
        unread: live.unreadReplies,
        artifacts: [],
      }),
    [live],
  );
  const elsewhere = items.find(({ id }) => id !== chat.id)?.tone ?? null;
  const row = live.rows.find(({ id }) => id === chat.id);
  const parent = live.rows.find(({ id }) => id === chat.threadOf);
  const title = displayTitle(
    row?.title ?? chat.title,
    chat.kind === "worker" ? "agent" : (chat.kind ?? "chat"),
  );
  const place = places.get(chat.remoteHostId ?? "");
  const under = [
    place?.away,
    parent && displayTitle(parent.title, "bot"),
    task.title,
  ]
    .filter(Boolean)
    .join(" · ");
  const state = stateOf(
    live,
    chat.id,
    items.find(({ id }) => id === chat.id)?.tone,
  );
  const spoken = [title, state && spokenStates[state], under]
    .filter(Boolean)
    .join(", ");
  const sides = {
    paddingLeft: inset.left + edge,
    paddingRight: inset.right + edge,
  };

  return (
    <View
      pointerEvents="box-none"
      style={styles.layer}
      accessibilityViewIsModal={open}
      onAccessibilityEscape={open ? close : undefined}
    >
      {open && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close the list"
          style={StyleSheet.absoluteFill}
          onPress={close}
        />
      )}
      <View
        pointerEvents="box-none"
        style={[styles.bar, sides, { paddingTop: inset.top + 3 }]}
        onLayout={({ nativeEvent }) => {
          setBar(nativeEvent.layout.height);
          measure(nativeEvent.layout.height);
        }}
      >
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View style={[styles.ground, { backgroundColor: ground }]} />
          <LinearGradient
            colors={[ground, ground + "00"]}
            style={styles.fade}
          />
        </View>
        {finding ? (
          <FindBar chatId={chat.id} />
        ) : (
          <>
            <Surface style={styles.side} interactive>
              <IconButton
                symbol="sidebar.left"
                label="Tasks and factories"
                badge={attention}
                onPress={() => {
                  close();
                  go.openDrawer();
                }}
              />
            </Surface>
            <Surface style={styles.tile} interactive>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={spoken}
                accessibilityHint="Switches bots"
                accessibilityState={{ expanded: open }}
                accessibilityActions={[
                  { name: "settings", label: "Chat settings" },
                ]}
                onAccessibilityAction={() => go.editChat(task, chat)}
                onPress={() => {
                  haptic("selection");
                  Keyboard.dismiss();
                  setOpen(!open);
                }}
                onLongPress={() => {
                  haptic("tap");
                  close();
                  go.editChat(task, chat);
                }}
                style={({ pressed }) => [
                  styles.identity,
                  pressed && styles.pressed,
                ]}
              >
                <Avatar
                  mascotId={chat.threadOf ?? chat.id}
                  appearance={
                    (parent ?? row)?.appearance ?? chat.appearance ?? null
                  }
                  worker={chat.kind === "worker"}
                  state={state}
                />
                <View style={styles.names}>
                  <AppText
                    kind="subhead"
                    weight="600"
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.3}
                  >
                    {title}
                  </AppText>
                  <AppText
                    kind="caption"
                    tone="muted"
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.3}
                  >
                    {under}
                  </AppText>
                </View>
                <Symbol
                  name="chevron.up.chevron.down"
                  size={10}
                  weight="semibold"
                  color={colors.muted}
                />
              </Pressable>
            </Surface>
            <SyncDot reading={live.artifactSync} />
            <Surface style={styles.side} interactive>
              <IconButton
                symbol="ellipsis"
                label={
                  elsewhere === null
                    ? "In this task"
                    : `In this task, ${elsewhereWords[elsewhere]}`
                }
                onPress={() => {
                  close();
                  go.openPanel(task, "bots");
                }}
              />
              {elsewhere !== null && (
                <View pointerEvents="none" style={styles.mark}>
                  <StateDot state={elsewhere} />
                </View>
              )}
            </Surface>
          </>
        )}
      </View>
      {open && (
        <View pointerEvents="box-none" style={[styles.drop, sides]}>
          <Switcher
            computer={computer}
            task={task}
            chat={chat}
            recent={recent}
            live={live}
            places={places}
            maxHeight={(height - bar) * 0.7}
            retry={retry}
            close={close}
            find={() => openFind(chat.id)}
          />
        </View>
      )}
    </View>
  );
}

function stateOf(
  { activity }: TaskLive,
  chatId: string,
  tone: AttentionTone | undefined,
): ChatState {
  if (tone === "needs-you" || tone === "failed") return tone;
  if (activity.turn.has(chatId)) return "working";
  return activity.working.has(chatId) ? "waiting" : null;
}

const spokenStates = {
  "needs-you": "needs you",
  failed: "failed",
  working: "working",
  waiting: "waiting",
  unread: "new reply",
} as const;
const elsewhereWords = {
  "needs-you": "something needs you",
  failed: "something failed",
  unread: "new replies",
} as const;

// The dropdown keeps the tile's edges: both sides give up one button and gap.
const edge = 15;
const gap = 7;
const button = 44;
const fade = 22;
const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, zIndex: 2 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap,
    paddingBottom: fade,
  },
  // Opaque behind the buttons: a dark message shows through any less.
  ground: { flex: 1 },
  fade: { height: fade },
  side: { width: button, borderRadius: button / 2 },
  mark: { position: "absolute", top: 7, right: 6 },
  tile: { flex: 1, borderRadius: 25 },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 5,
  },
  names: { flexShrink: 1 },
  pressed: { opacity: 0.45 },
  drop: { marginTop: 7 - fade, marginHorizontal: button + gap },
});
