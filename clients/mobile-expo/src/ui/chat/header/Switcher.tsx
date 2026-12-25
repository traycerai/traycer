import { GlassView } from "expo-glass-effect";
import type { SFSymbol } from "expo-symbols";
import { memo, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import Animated, { FadeOut, Keyframe } from "react-native-reanimated";
import { collaboratorComputer } from "@/lib/chats/collaborator-reference";
import { isEditableRole } from "@/lib/epic-permissions";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { Chat, ComputerClient, Task } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, haptic, Symbol } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { chatOf, useRowActions } from "../../task/actions";
import {
  keepLines,
  taskModel,
  type ChatLine,
  type Line,
} from "../../task/lists";
import type { Places, TaskLive } from "../../task/live";
import { useNames } from "../../task/published/names";
import { glass } from "../Chrome";
import { Avatar, type ChatState } from "./Avatar";
import { canFocus, useDetailed } from "./detailed";
import { stateOf, switcherLines } from "./switcher-lines";

// Glass stops drawing under a parent that is not opaque, so it only grows.
const unfold = new Keyframe({
  from: { transform: [{ scaleX: 0.96 }, { scaleY: 0.7 }] },
  to: { transform: [{ scaleX: 1 }, { scaleY: 1 }] },
}).duration(160);

const words: Readonly<Record<Exclude<ChatState, null>, string>> = {
  "needs-you": "Needs you",
  failed: "Failed",
  working: "Working",
  waiting: "Waiting",
  unread: "New reply",
};
const wordTones = {
  "needs-you": "notice",
  failed: "error",
  working: "muted",
  waiting: "muted",
  unread: "accent",
} as const;

/** The task's bots and open chats, as a menu hanging from the header tile. */
export function Switcher({
  computer,
  task,
  chat,
  recent,
  live,
  places,
  maxHeight,
  retry,
  close,
  find,
}: {
  computer: ComputerClient;
  task: Task;
  chat: Chat;
  recent: readonly Chat[];
  live: TaskLive;
  places: Places;
  maxHeight: number;
  retry: () => void;
  close: () => void;
  find: () => void;
}) {
  const { colors, dark } = useAppearance();
  const go = useNavigator();
  const detailed = useDetailed(chat);
  const viewerId = computer.remote?.userId ?? null;
  const held = useRef<readonly Line[]>([]);
  const lines = useMemo(() => {
    const model = taskModel({
      taskId: task.id,
      live,
      viewerId,
      places,
      now: Date.now(),
    });
    held.current = keepLines(
      held.current,
      switcherLines(model, new Set([chat.id, ...recent.map(({ id }) => id)])),
    );
    return held.current;
  }, [task.id, live, viewerId, places, chat.id, recent]);
  const nameOf = useNames(
    computer,
    task.id,
    lines.some((line) => line.type === "chat" && line.teammate),
  );
  const actions = useRowActions(computer, task, live, places);
  const latest = useRef({ live, chat });
  latest.current = { live, chat };
  const { open, edit } = useMemo(
    () => ({
      open(line: ChatLine) {
        haptic("selection");
        close();
        if (line.id !== latest.current.chat.id) actions.open(line, null);
      },
      edit(line: ChatLine) {
        haptic("tap");
        close();
        go.editChat(task, chatOf(latest.current.live, line));
      },
    }),
    [actions, close, go, task],
  );
  const body = (
    <>
      <FlatList
        data={lines}
        keyExtractor={(line) => line.key}
        keyboardShouldPersistTaps="always"
        initialNumToRender={14}
        style={styles.list}
        contentContainerStyle={styles.rows}
        ListEmptyComponent={
          live.status === "loading" ? (
            <ActivityIndicator
              accessibilityLabel="Loading bots"
              color={colors.muted}
              style={styles.nothing}
            />
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={retry}
              style={styles.nothing}
            >
              <AppText kind="subhead" tone="muted" style={styles.middle}>
                {live.status === "failed"
                  ? "Couldn’t load bots. Tap to try again."
                  : "No bots yet"}
              </AppText>
            </Pressable>
          )
        }
        renderItem={({ item }) =>
          item.type === "heading" ? (
            <AppText
              kind="caption"
              tone="muted"
              accessibilityRole="header"
              style={[styles.heading, { borderColor: colors.border }]}
            >
              {item.title}
            </AppText>
          ) : (
            <SwitcherRow
              line={item}
              selected={item.id === chat.id}
              owner={item.teammate ? nameOf(item.ownerId) : null}
              open={open}
              edit={edit}
            />
          )
        }
      />
      <View style={[styles.footer, { borderColor: colors.border }]}>
        <Cell
          symbol="plus"
          label="New bot"
          disabled={!isEditableRole(live.role)}
          onPress={() => {
            close();
            go.newChat(task, "bot");
          }}
        />
        <Cell
          symbol="magnifyingglass"
          label="Find"
          disabled={false}
          onPress={() => {
            close();
            find();
          }}
        />
        {canFocus(chat) && (
          <Cell
            symbol={detailed ? "eye.fill" : "eye"}
            label={detailed ? "Focused" : "Detailed"}
            disabled={false}
            onPress={() => {
              close();
              setCourierDetailedView(chat.id, !detailed);
            }}
          />
        )}
        <Cell
          symbol={chat.kind === "bot" ? "gearshape" : "pencil"}
          label={chat.kind === "bot" ? "Settings" : "Rename"}
          disabled={false}
          onPress={() => {
            close();
            go.editChat(task, chat);
          }}
        />
      </View>
    </>
  );
  return (
    <Animated.View
      entering={unfold}
      exiting={FadeOut.duration(120)}
      style={[styles.shadow, { maxHeight }]}
    >
      {glass ? (
        <GlassView
          colorScheme={dark ? "dark" : "light"}
          glassEffectStyle="regular"
          style={styles.menu}
        >
          {body}
        </GlassView>
      ) : (
        <View
          style={[
            styles.menu,
            styles.plain,
            { backgroundColor: colors.row, borderColor: colors.border },
          ]}
        >
          {body}
        </View>
      )}
    </Animated.View>
  );
}

function placeOf(line: ChatLine, owner: string | null): string | null {
  if (!line.teammate) return line.place === null ? null : `On ${line.place}`;
  return line.place ?? collaboratorComputer(owner);
}

const SwitcherRow = memo(function SwitcherRow({
  line,
  selected,
  owner,
  open,
  edit,
}: {
  line: ChatLine;
  selected: boolean;
  /** Whose bot it is, where that is another person. */
  owner: string | null;
  open: (line: ChatLine) => void;
  edit: (line: ChatLine) => void;
}) {
  const { colors } = useAppearance();
  const state = stateOf(line);
  const shut = line.locked || line.powers !== "full";
  const detail = [
    line.under,
    state === null ? null : words[state],
    line.away ?? placeOf(line, owner),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const editable = line.manageable && !line.moving;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        line.title,
        detail,
        line.locked ? "opens read-only" : null,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{ selected }}
      accessibilityActions={
        editable ? [{ name: "settings", label: "Settings" }] : undefined
      }
      onAccessibilityAction={() => edit(line)}
      onPress={() => open(line)}
      onLongPress={editable ? () => edit(line) : undefined}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: colors.fill },
        line.moving && styles.off,
      ]}
    >
      <Avatar
        mascotId={line.mascotId}
        appearance={line.appearance}
        worker={line.role === "agent"}
        state={state}
      />
      <View style={styles.words}>
        <AppText
          kind="callout"
          numberOfLines={1}
          maxFontSizeMultiplier={1.6}
          weight={selected || line.unread ? "600" : "400"}
        >
          {line.title}
        </AppText>
        {detail !== "" && (
          <AppText
            kind="caption"
            tone={state === null ? "muted" : wordTones[state]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.6}
          >
            {detail}
          </AppText>
        )}
      </View>
      {shut && <Symbol name="lock" size={12} color={colors.muted} />}
      {selected && (
        <Symbol
          name="checkmark"
          size={13}
          weight="semibold"
          color={colors.text}
        />
      )}
    </Pressable>
  );
});

function Cell({
  symbol,
  label,
  disabled,
  onPress,
}: {
  symbol: SFSymbol;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.cell,
        pressed && { backgroundColor: colors.fill },
        disabled && styles.off,
      ]}
    >
      <Symbol name={symbol} size={17} color={colors.text} />
      <AppText kind="caption" numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shadow: {
    transformOrigin: "top",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowRadius: 28,
    shadowOpacity: 0.2,
  },
  menu: {
    flexShrink: 1,
    borderRadius: 26,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  plain: { borderWidth: StyleSheet.hairlineWidth },
  list: { flexGrow: 0, flexShrink: 1 },
  rows: { paddingVertical: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    minHeight: 46,
    marginHorizontal: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 18,
    borderCurve: "continuous",
  },
  words: { flex: 1 },
  heading: {
    marginHorizontal: 16,
    marginTop: 6,
    paddingTop: 10,
    paddingBottom: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  nothing: { padding: 18 },
  middle: { textAlign: "center" },
  footer: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth },
  cell: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    minHeight: 56,
    paddingHorizontal: 4,
    paddingVertical: 7,
  },
  off: { opacity: 0.35 },
});
