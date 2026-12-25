import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import * as Clipboard from "expo-clipboard";
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";
import type { ComputerClient } from "../../../client";
import { useReadable } from "../../../live/directory/use-readable";
import { common, useAppearance } from "../../appearance";
import {
  Markdown,
  MarkdownHostProvider,
  useLinkHost,
} from "../../chat/Markdown";
import { Landing, markLanded } from "../../chat/segments/landing";
import { Bubble } from "../../chat/segments/rows/Bubble";
import { AppText, Chip, haptic, Symbol } from "../../shell/controls";
import {
  useNavigator,
  type Navigator,
  type TaskRef,
} from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { toast } from "../../shell/toast";
import { Face } from "../Face";
import { useTaskLive, type TaskLive } from "../live";
import { pairMessages, type PairMessages, type PairReader } from "./messages";
import { saidRows, type Said } from "./rows";
import { readSides, sidesKey } from "./sides";
import { whoIs, type Who } from "./who";

interface Between {
  readonly from: string;
  readonly to: string;
  /** The message to land on, by the id a chat's line names it with. */
  readonly messageId: string | null;
}

/** Shows what two chats of a task wrote to each other. It cannot be answered. */
export function openConversation(
  navigator: Navigator,
  computer: ComputerClient,
  task: TaskRef,
  between: Between,
): void {
  navigator.push({
    title: "Messages",
    render: () => <Conversation computer={computer} task={task} {...between} />,
  });
}

const NOTHING: PairMessages = {
  history: "complete",
  events: [],
  older: "none",
};
const WAITING: PairMessages = { ...NOTHING, history: "loading" };
const never = () => () => undefined;
const noRoots = () => [];

const WORDS: Readonly<Record<PairMessages["history"], string>> = {
  loading: "Loading this task’s messages…",
  unavailable: "Messages can’t be loaded right now.",
  complete: "No messages between them yet.",
};

/** Reads while the screen is in front, and keeps what it last read. */
function usePair(
  computer: ComputerClient,
  taskId: string,
  live: TaskLive,
  { from, to }: Between,
): { readonly pair: PairMessages; readonly reader: PairReader | null } {
  const active = useScreenActive();
  const { remote } = computer;
  const { census, rows, cloudChats, status } = live;
  const key = useMemo(
    () => (status === "loading" ? null : sidesKey(live, from, to)),
    // The sides move with these alone.
    [census, rows, cloudChats, status === "loading", from, to],
  );
  const reader = useMemo(
    () =>
      remote === null || remote.signal.aborted || key === null
        ? null
        : pairMessages(remote, taskId, readSides(key)),
    [remote, taskId, key],
  );
  const pair = useReadable(
    useMemo(
      () => ({
        get: reader?.get ?? (() => (remote === null ? NOTHING : WAITING)),
        subscribe: active && reader !== null ? reader.subscribe : never,
      }),
      [active, reader, remote],
    ),
  );
  const arm = useEnvironmentArmGraphEvents(active ? taskId : "");
  useEffect(() => reader?.add(arm.events), [arm.events, reader]);
  return useMemo(
    () => ({
      reader,
      pair:
        pair.history === "complete" &&
        pair.events.length === 0 &&
        !arm.historySettled
          ? { ...pair, history: "loading" }
          : pair,
    }),
    [arm.historySettled, pair, reader],
  );
}

/** Whether a chat this screen has seen in the task is no longer in it. */
function useGone(live: TaskLive, from: string, to: string): boolean {
  const seen = useRef(new Set<string>());
  const { rows, cloudChats, status } = live;
  return useMemo(() => {
    const here = new Set([
      ...rows.map(({ id }) => id),
      ...cloudChats.map(({ identity }) => identity.chatId),
    ]);
    let gone = false;
    for (const id of [from, to])
      if (here.has(id)) seen.current.add(id);
      else gone ||= status === "ready" && seen.current.has(id);
    return gone;
  }, [cloudChats, from, rows, status, to]);
}

export function Conversation({
  computer,
  task,
  ...between
}: Between & {
  readonly computer: ComputerClient;
  readonly task: TaskRef;
}) {
  const { from, to, messageId } = between;
  const navigator = useNavigator();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const { live } = useTaskLive(computer, task.id);
  const { pair, reader } = usePair(computer, task.id, live, between);
  const gone = useGone(live, from, to);

  const held = useRef<readonly Said[]>([]);
  const rows = useMemo(() => {
    held.current = saidRows(pair.events, held.current);
    return held.current;
  }, [pair.events]);

  const list = useRef<LegendListRef>(null);
  const wanted = useRef(messageId);
  const { older } = pair;
  useEffect(() => {
    if (wanted.current !== null) {
      const index = rows.findIndex((row) => row.messageId === wanted.current);
      if (index >= 0) {
        wanted.current = null;
        void list.current?.scrollToIndex({
          index,
          animated: false,
          viewPosition: 0.3,
        });
        markLanded(rows[index].key);
        return;
      }
    }
    if (older === "available" && (wanted.current !== null || !rows.length))
      reader?.loadOlder();
  }, [older, reader, rows]);

  const names = useMemo(
    () =>
      new Map(
        live.rows.flatMap(({ id, title }) =>
          title.trim() === "" ? [] : [[id, title] as const],
        ),
      ),
    [live.rows],
  );
  const links = useLinkHost({
    taskId: task.id,
    hostId: computer.remote?.hostId ?? "",
    roots: noRoots,
    folder: null,
    names,
    openChat: null,
  });

  const { census, cloudChats } = live;
  const who = useMemo(() => {
    const known = new Map<string, Who>();
    return (chatId: string) => {
      const found = known.get(chatId) ?? whoIs(live, chatId);
      known.set(chatId, found);
      return found;
    };
    // Who wrote a message changes with these alone.
  }, [census, cloudChats]);
  const renderItem = useCallback(
    ({ item }: { item: Said }) => {
      const { chatId, fullName, role, appearance } = who(item.author);
      return (
        <SaidRow
          row={item}
          chatId={chatId}
          name={fullName}
          role={role}
          appearance={appearance}
        />
      );
    },
    [who],
  );

  const empty = rows.length === 0;
  const quiet = pair.history === "complete" && !empty;
  return (
    <View style={[common.fill, { backgroundColor: colors.background }]}>
      <View style={[styles.sides, { borderColor: colors.border }]}>
        <Side who={who(from)} />
        <Symbol
          name="arrow.left.arrow.right"
          size={11}
          color={colors.muted}
          weight="medium"
        />
        <Side who={who(to)} />
      </View>
      {gone && (
        <View style={styles.gone}>
          <AppText kind="footnote" tone="muted" style={styles.shrink}>
            A bot or thread in this conversation is no longer in the task.
          </AppText>
          <Chip label="Close" onPress={() => navigator.back()} />
        </View>
      )}
      {!quiet && (
        <AppText
          kind={empty ? "subhead" : "footnote"}
          tone="muted"
          accessibilityLiveRegion="polite"
          style={[styles.notice, empty && styles.alone]}
        >
          {WORDS[pair.history]}
        </AppText>
      )}
      {!empty && (
        <MarkdownHostProvider value={links}>
          <LegendList<Said>
            ref={list}
            style={common.fill}
            data={rows}
            keyExtractor={keyOf}
            renderItem={renderItem}
            estimatedItemSize={96}
            drawDistance={500}
            initialScrollAtEnd
            alignItemsAtEnd
            maintainScrollAtEnd
            maintainVisibleContentPosition
            onStartReached={() => reader?.loadOlder()}
            onScrollBeginDrag={() => {
              wanted.current = null;
            }}
            contentContainerStyle={{
              paddingHorizontal: 14,
              paddingBottom: bottom + 20,
            }}
            ListHeaderComponent={older === "none" ? null : <Earlier />}
          />
        </MarkdownHostProvider>
      )}
    </View>
  );
}

const keyOf = (row: Said) => row.key;

/** It keeps its height while pages come in, so nothing on screen moves. */
function Earlier() {
  const { colors } = useAppearance();
  return (
    <View style={styles.earlier}>
      <ActivityIndicator
        color={colors.muted}
        accessibilityLabel="Loading earlier messages"
      />
    </View>
  );
}

function Mark({
  chatId,
  role,
  appearance,
  size,
}: Pick<Who, "chatId" | "role" | "appearance"> & { size: 16 | 24 }) {
  const { colors } = useAppearance();
  if (role === "bot")
    return <Face chatId={chatId} appearance={appearance} size={size} />;
  return (
    <Symbol
      name={role === "thread" ? "bubble.left" : "cpu"}
      size={size - 4}
      color={colors.muted}
    />
  );
}

function Side({ who }: { who: Who }) {
  return (
    <View style={styles.side}>
      <Mark
        chatId={who.chatId}
        role={who.role}
        appearance={who.appearance}
        size={16}
      />
      <AppText
        kind="subhead"
        weight="500"
        numberOfLines={1}
        style={styles.shrink}
      >
        {who.name}
      </AppText>
    </View>
  );
}

const SaidRow = memo(function SaidRow({
  row,
  chatId,
  name,
  role,
  appearance,
}: {
  row: Said;
  chatId: string;
  name: string;
  role: Who["role"];
  appearance: ChatAppearance | null;
}) {
  const copy = () =>
    void Clipboard.setStringAsync(row.text).then(() => {
      haptic("success");
      toast({ message: "Copied" });
    });
  return (
    <View>
      <Landing id={row.key} />
      {row.dated && (
        <AppText kind="caption" tone="muted" style={styles.time}>
          <AppText kind="caption" tone="muted" weight="600">
            {courierDayLabel(row.at, Date.now())}
          </AppText>{" "}
          {courierClockLabel(row.at)}
        </AppText>
      )}
      <View style={styles.row}>
        <View style={styles.face}>
          {row.opens && (
            <Mark
              chatId={chatId}
              role={role}
              appearance={appearance}
              size={24}
            />
          )}
        </View>
        <View style={styles.said}>
          {row.opens && (
            <AppText
              kind="caption"
              tone="muted"
              numberOfLines={1}
              style={styles.name}
            >
              {name}
            </AppText>
          )}
          <Bubble
            id={row.key}
            side="received"
            at={row.at}
            joinTop={!row.opens}
            joinBottom={!row.closes}
            faded={false}
            label={null}
            onHold={copy}
            above={null}
            under={null}
            bare={false}
          >
            <Markdown text={row.text} tone="received" />
          </Bubble>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  sides: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: 8,
    maxWidth: "92%",
    marginTop: 8,
    marginBottom: 6,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    borderCurve: "continuous",
  },
  side: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  gone: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 6,
  },
  notice: { textAlign: "center", paddingHorizontal: 24, paddingVertical: 4 },
  alone: { paddingTop: 48 },
  earlier: { height: 44, alignItems: "center", justifyContent: "center" },
  time: { textAlign: "center", paddingTop: 18, paddingBottom: 2 },
  row: { flexDirection: "row", gap: 8 },
  face: { width: 24, paddingTop: 10 },
  said: { flex: 1 },
  name: { paddingTop: 10, paddingHorizontal: 6, marginBottom: -6 },
});
