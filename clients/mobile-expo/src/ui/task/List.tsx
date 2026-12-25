import { useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import {
  tones,
  type AttentionTone,
} from "@/components/task-bots/task-panel/task-attention";
import { displayTitle } from "@/lib/display-title";
import type { ComputerClient, Task } from "../../client";
import { readItem, removeItem, writeItem } from "../../native/storage";
import { common } from "../appearance";
import { TaskMigration } from "../inbox/migration/TaskMigration";
import { useBar, type BarButton, type MenuItem } from "../shell/bar";
import { SearchScreen } from "../search/SearchScreen";
import { WaitNote } from "../search/WaitNote";
import { AppText, Chip, EmptyState } from "../shell/controls";
import { useNavigator, useStage } from "../shell/navigator";
import { Group, SkeletonRows } from "../shell/rows";
import { useScreenActive } from "../shell/stack";
import { useRowActions } from "./actions";
import { Beat } from "./beat";
import { createUnder, freshBot, openNew, ownBots } from "./create";
import {
  botLines,
  changedChoices,
  DEFAULT_VIEW,
  filterable,
  keepLines,
  searchLines,
  taskModel,
  threadLines,
  workerLines,
  type Line,
  type ListView,
  type TaskModel,
} from "./lists";
import { usePlaces, useTaskLive, type TaskLive } from "./live";
import { MoveBar } from "./move";
import { NamesProvider, useNames } from "./published/names";
import { LineRow } from "./Row";
import { useMessageSearch, type MessageSearch } from "./search";

export type Section = "bots" | "threads" | "chats";

const TONE_WORDS: Readonly<Record<AttentionTone, string>> = {
  "needs-you": "Needs you",
  failed: "Failed",
  unread: "Unread",
};
const WORDS = {
  bots: {
    search: "Search bots and messages",
    none: "No bots yet",
    detail: "A bot keeps its own chat, threads and workers.",
    symbol: "person.crop.square",
  },
  threads: {
    search: "Search threads and messages",
    none: "No threads yet",
    detail: "A thread is a side conversation with one of the task’s bots.",
    symbol: "bubble.left.and.bubble.right",
  },
  chats: {
    search: "Search workers",
    none: "No workers yet",
    detail: "Workers appear here when a bot starts one.",
    symbol: "cpu",
  },
} as const;

/** What each task's lists were last filtered to, until the app closes. */
const views = new Map<string, ListView>();
const archivedKey = (key: string) => `lab.archived-chats.${key}`;

/** Whether the archived chats show outlives the app, as on the desktop. */
function viewOf(key: string): ListView {
  const view = views.get(key) ?? DEFAULT_VIEW;
  return { ...view, archived: readItem(archivedKey(key)) !== null };
}

function useView(taskId: string, section: Section) {
  const key = `${taskId}:${section}`;
  const [view, setView] = useState(() => viewOf(key));
  return [
    view,
    (next: ListView) => {
      if (changedChoices(next)) views.set(key, next);
      else views.delete(key);
      if (next.archived) writeItem(archivedKey(key), "1");
      else removeItem(archivedKey(key));
      setView(next);
    },
  ] as const;
}

const linesOf: Readonly<
  Record<Section, (model: TaskModel, view: ListView) => readonly Line[]>
> = { bots: botLines, threads: threadLines, chats: workerLines };

/** The task's bots, threads or workers. It holds the feed only while in front. */
export function ChatList({
  computer,
  task,
  section,
}: {
  computer: ComputerClient;
  task: Task;
  section: Section;
}) {
  const go = useNavigator();
  const { chat } = useStage();
  const active = useScreenActive();
  const { live, retry } = useTaskLive(computer, task.id);
  const places = usePlaces(computer);
  const [view, setView] = useView(task.id, section);
  const [query, setQuery] = useState("");
  const actions = useRowActions(computer, task, live, places);
  const viewerId = computer.remote?.userId ?? null;
  const model = useMemo(
    () =>
      taskModel({ taskId: task.id, live, viewerId, places, now: Date.now() }),
    [task.id, live, viewerId, places],
  );
  const searching = query.trim() !== "";
  const search = useMemo(
    () => (searching ? searchLines(model, section, view) : null),
    [searching, model, section, view],
  );
  const messages = useMessageSearch(
    computer,
    task.id,
    section === "chats" ? "" : query,
  );
  const next = useMemo(
    () =>
      search ? search(query, messages.matches) : linesOf[section](model, view),
    [search, query, messages.matches, model, section, view],
  );
  const held = useRef<readonly Line[]>([]);
  const lines = useMemo(() => {
    held.current = keepLines(held.current, next);
    return held.current;
  }, [next]);

  const nameOf = useNames(
    computer,
    task.id,
    lines.some((line) => line.type === "chat" && line.teammate),
  );
  const words = WORDS[section];
  const newBot = () =>
    void openNew(go, task, "bot", () => freshBot(computer, task));
  const canAdd = model.editable || computer.remote === null;
  const bots = ownBots(live);
  const kind = section === "threads" ? "thread" : "worker";
  const addUnder = (bot: (typeof bots)[number]) =>
    void openNew(go, task, kind, () =>
      createUnder(computer, task, kind, {
        taskId: task.id,
        chatId: bot.id,
        hostId: bot.hostId,
      }),
    );
  const label = section === "bots" ? "New bot" : `New ${kind}`;
  const add: BarButton =
    section === "bots" || bots.length < 2
      ? {
          label,
          symbol: "plus",
          onPress: section === "bots" ? newBot : () => addUnder(bots[0]),
        }
      : {
          label,
          symbol: "plus",
          menu: bots.map((bot) => ({
            title: displayTitle(bot.title, "bot"),
            onPress: () => addUnder(bot),
          })),
        };
  const changed = changedChoices(view);
  const filter: BarButton = {
    label: "Filter",
    symbol: "line.3.horizontal.decrease",
    badge: changed || undefined,
    menu: filterMenu(model, section, view, setView),
  };
  useBar({
    search: { placeholder: words.search, onChange: setQuery },
    right: [
      ...(changed > 0 || filterable(model) ? [filter] : []),
      ...(canAdd && (section === "bots" || bots.length > 0) ? [add] : []),
    ],
  });

  return (
    <NamesProvider value={nameOf}>
      <Beat
        running={
          active &&
          lines.some(
            (line) => line.type === "chat" && line.activity === "working",
          )
        }
      >
        <FlatList
          style={common.fill}
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingTop: 10, paddingBottom: 28 }}
          data={lines}
          extraData={chat?.id}
          keyExtractor={(line) => line.key}
          initialNumToRender={12}
          maxToRenderPerBatch={8}
          windowSize={7}
          ListHeaderComponent={
            <>
              <MoveBar computer={computer} task={task} live={live} />
              <Notice live={live} held={lines.length > 0} />
            </>
          }
          ListEmptyComponent={
            live.migration.status === "idle" ? (
              <Nothing
                live={live}
                section={section}
                searching={searching}
                waiting={messages.waiting}
                filtered={view.attention.length > 0}
                retry={retry}
                add={canAdd && section === "bots" ? newBot : null}
              />
            ) : (
              <TaskMigration
                computer={computer}
                taskId={task.id}
                migration={live.migration}
                onClose={() => go.closeTask(task.id)}
              />
            )
          }
          ListFooterComponent={
            searching && section !== "chats" ? (
              <SearchEnd
                computer={computer}
                query={query.trim()}
                messages={messages}
              />
            ) : undefined
          }
          renderItem={({ item, index }) => (
            <LineRow
              line={item}
              first={lines[index - 1]?.type !== "chat"}
              last={lines[index + 1]?.type !== "chat"}
              selected={item.type === "chat" && item.id === chat?.id}
              opened={messages.opened}
              actions={actions}
            />
          )}
        />
      </Beat>
    </NamesProvider>
  );
}

/** What the message half of a search still has to say, and where else to look. */
function SearchEnd({
  computer,
  query,
  messages: { state, waiting, more },
}: {
  computer: ComputerClient;
  query: string;
  messages: MessageSearch;
}) {
  const go = useNavigator();
  const failed = state?.kind === "ready" && state.moreError === "messages";
  const next =
    state?.kind === "ready" && state.results.messageNextCursor !== null;
  const note =
    state?.kind === "unsupported"
      ? `Update Traycer on ${computer.name} to search messages.`
      : state?.kind === "error"
        ? "Couldn’t search messages."
        : null;
  return (
    <View style={styles.end}>
      {waiting ? (
        <WaitNote
          key={query}
          failing={state?.kind === "loading" && state.failing}
          brief="Searching messages…"
        />
      ) : failed || next ? (
        <Chip
          label={failed ? "Couldn’t load more. Try again" : "Show more matches"}
          onPress={more}
        />
      ) : null}
      {note !== null && (
        <AppText kind="footnote" tone="muted" style={styles.note}>
          {note}
        </AppText>
      )}
      <Chip
        label="Search all tasks"
        onPress={() =>
          go.pushRoot({
            title: "Search",
            render: () => <SearchScreen query={query} />,
          })
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  end: {
    alignItems: "flex-start",
    gap: 12,
    paddingTop: 16,
    paddingHorizontal: 16,
  },
  note: { alignSelf: "center", textAlign: "center", paddingHorizontal: 8 },
});

/** One line over rows that may be out of date. */
function Notice({ live, held }: { live: TaskLive; held: boolean }) {
  const message = live.deleted
    ? "This task was deleted."
    : !held
      ? null
      : live.status === "reconnecting"
        ? "Reconnecting. These may be out of date."
        : live.error !== null
          ? "Couldn’t update this list. Trying again."
          : null;
  if (message === null) return null;
  return (
    <AppText
      kind="footnote"
      tone="muted"
      accessibilityLiveRegion="polite"
      style={{ textAlign: "center", paddingBottom: 10, paddingHorizontal: 24 }}
    >
      {message}
    </AppText>
  );
}

function Nothing({
  live,
  section,
  searching,
  waiting,
  filtered,
  retry,
  add,
}: {
  live: TaskLive;
  section: Section;
  searching: boolean;
  waiting: boolean;
  filtered: boolean;
  retry: () => void;
  add: (() => void) | null;
}) {
  const words = WORDS[section];
  if (live.status === "failed")
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load this task’s chats"
        action={{ label: "Try again", onPress: retry }}
      />
    );
  if (live.status === "loading")
    return (
      <Group>
        <SkeletonRows count={5} />
      </Group>
    );
  if (searching && waiting) return null;
  if (searching || filtered)
    return (
      <EmptyState
        symbol={searching ? "magnifyingglass" : "line.3.horizontal.decrease"}
        title={searching ? "No matches" : "Nothing matches the filter"}
      />
    );
  return (
    <View>
      <EmptyState
        symbol={words.symbol}
        title={words.none}
        detail={words.detail}
        action={add ? { label: "New bot", onPress: add } : undefined}
      />
    </View>
  );
}

function filterMenu(
  model: TaskModel,
  section: Section,
  view: ListView,
  change: (next: ListView) => void,
): readonly MenuItem[] {
  const listed = tones.filter(
    (tone) => model.counts[tone] > 0 || view.attention.includes(tone),
  );
  const group = (children: readonly MenuItem[]): MenuItem => ({
    title: "",
    inline: true,
    children,
  });
  return [
    ...(listed.length
      ? [
          group(
            listed.map((tone) => {
              const selected = view.attention.includes(tone);
              return {
                title: `${TONE_WORDS[tone]} · ${model.counts[tone]}`,
                selected,
                onPress: () =>
                  change({
                    ...view,
                    attention: selected
                      ? view.attention.filter((other) => other !== tone)
                      : [...view.attention, tone],
                  }),
              };
            }),
          ),
        ]
      : []),
    ...(section === "chats"
      ? []
      : [
          group(
            (["mine", "all"] as const).map((threads) => ({
              title: threads === "mine" ? "My threads" : "All threads",
              selected: view.threads === threads,
              onPress: () => change({ ...view, threads }),
            })),
          ),
        ]),
    group([
      {
        title: "Show archived",
        selected: view.archived,
        onPress: () => change({ ...view, archived: !view.archived }),
      },
    ]),
  ];
}
