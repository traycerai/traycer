import type { SFSymbol } from "expo-symbols";
import { memo, type ReactNode } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import type {
  FocusAgentRow,
  FocusBackgroundRow,
  FocusBrowserRow,
  FocusPromptRow,
} from "@/lib/home-focus/focus-model";
import {
  focusAgentDisplayName,
  focusTaskTitleOf,
} from "@/lib/home-focus/focus-row-labels";
import {
  taskGroupCounts,
  taskGroupNeedsYou,
  type FocusTaskGroup,
} from "@/lib/home-focus/focus-task-groups";
import { createPlane } from "../../../live/directory/plane";
import { useReadable } from "../../../live/directory/use-readable";
import { useAppearance } from "../../appearance";
import { KINDS } from "../../chat/composer/work/background";
import {
  age,
  AppText,
  ContextMenu,
  Dot,
  SwipeRow,
  swipeAccessibility,
  Symbol,
  type MenuItem,
  type SwipeAction,
  type Tone,
} from "../../parts";
import type { Depth, HomeLine } from "./lines";
import { rootsOf, type Stops } from "./stop";

export interface HomeActions extends Pick<Stops, "stopAgents" | "stopJob"> {
  readonly toggle: (key: string) => void;
  readonly openTask: (taskId: string, title: string | null) => void;
  readonly openAgent: (
    taskId: string,
    title: string | null,
    chatId: string,
  ) => void;
  readonly openPrompt: (row: FocusPromptRow) => void;
  readonly openBrowser: (row: FocusBrowserRow) => void;
}

const clock = createPlane(Date.now(), (plane) => {
  plane.set(Date.now());
  const timer = setInterval(() => plane.set(Date.now()), 30_000);
  return () => clearInterval(timer);
});

function Since({ at, before }: { at: number; before: string }) {
  useReadable(clock);
  return `${before} · ${age(at)}`;
}

const count = (value: number, one: string, many: string) =>
  value === 0 ? [] : [`${value} ${value === 1 ? one : many}`];

/** What is happening in the task, in the order a person acts on it. */
function summary(group: FocusTaskGroup): string {
  const { needsYou, active, jobs, browsers } = taskGroupCounts(group);
  const { task } = group;
  const idle = group.agents.length - active;
  return [
    ...(needsYou > 0
      ? [`${needsYou} need${needsYou === 1 ? "s" : ""} you`]
      : task?.needsYou
        ? ["Needs you"]
        : []),
    ...count(active, "agent working", "agents working"),
    // An agent that only hosts a job is that job.
    ...(jobs === 0
      ? count(idle, "agent in the background", "agents in the background")
      : count(jobs, "background job", "background jobs")),
    ...count(browsers, "browser", "browsers"),
  ].join(" · ");
}

export const HomeRow = memo(function HomeRow({
  line,
  stopping,
  hostNames,
  actions,
}: {
  line: Exclude<HomeLine, { readonly kind: "host" }>;
  stopping: ReadonlySet<string>;
  hostNames: ReadonlyMap<string, string>;
  actions: HomeActions;
}) {
  switch (line.kind) {
    case "task":
      return (
        <TaskLine
          line={line}
          stopping={stopping}
          hostNames={hostNames}
          actions={actions}
        />
      );
    case "chat": {
      const { chat, taskId, taskTitle } = line;
      const { agent } = chat;
      // The rows under it are what is running, and carry their own Stop.
      const hostsOnly = agent.tier === "background" && chat.jobs.length > 0;
      const works = agent.tier === "turn" ? "Working" : "In the background";
      return (
        <Line
          depth={1}
          symbol="bubble.left"
          tone="muted"
          title={focusAgentDisplayName(agent)}
          detail={chat.via === null ? works : `${works} · from ${chat.via}`}
          working={agent.tier === "turn"}
          onOpen={() => actions.openAgent(taskId, taskTitle, agent.agentId)}
          stop={
            hostsOnly || !agent.stoppable
              ? null
              : {
                  title: "Stop",
                  busy: stopping.has(agent.agentId),
                  run: () => actions.stopAgents(taskId, [agent]),
                }
          }
        />
      );
    }
    case "prompt": {
      const { row, depth } = line;
      return (
        <Line
          depth={depth}
          symbol={row.kind === "browser" ? "globe" : promptSymbols[row.kind]}
          tone="notice"
          title={row.body ? `${row.title} — ${row.body}` : row.title}
          detail={
            <Since
              at={row.createdAt}
              before={[
                "Needs you",
                row.browserTabTitle,
                depth === 0 && row.taskTitle !== row.title
                  ? row.taskTitle
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          }
          working={false}
          onOpen={() => actions.openPrompt(row)}
          stop={null}
        />
      );
    }
    case "job":
      return (
        <JobLine
          row={line.row}
          depth={line.depth}
          stopping={stopping}
          actions={actions}
        />
      );
    case "browser": {
      const { row, depth } = line;
      return (
        <Line
          depth={depth}
          symbol="globe"
          tone="muted"
          title={row.title}
          detail={[
            row.status === "live" ? null : browserWords[row.status],
            row.urlHost,
            row.drivenByAgentName && `Used by ${row.drivenByAgentName}`,
          ]
            .filter(Boolean)
            .join(" · ")}
          working={false}
          onOpen={() => actions.openBrowser(row)}
          stop={null}
        />
      );
    }
  }
});

const promptSymbols = {
  approval: "exclamationmark.bubble",
  interview: "questionmark.bubble",
} as const;
const browserWords = { dormant: "Asleep", crashed: "Crashed" } as const;

function JobLine({
  row,
  depth,
  stopping,
  actions,
}: {
  row: FocusBackgroundRow;
  depth: Depth;
  stopping: ReadonlySet<string>;
  actions: HomeActions;
}) {
  const place =
    depth < 2 && row.chatTitle ? `Running in ${row.chatTitle}` : "Running";
  return (
    <Line
      depth={depth}
      symbol={row.itemKind === null ? "terminal" : KINDS[row.itemKind].symbol}
      tone="muted"
      title={row.label}
      detail={
        row.startedAtMs === null ? (
          place
        ) : (
          <Since at={row.startedAtMs} before={place} />
        )
      }
      working={false}
      onOpen={() => actions.openAgent(row.epicId, row.taskTitle, row.chatId)}
      stop={
        row.stoppable
          ? {
              title: "Stop",
              busy: stopping.has(row.key),
              run: () => actions.stopJob(row),
            }
          : null
      }
    />
  );
}

function TaskLine({
  line: { key, slice, open },
  stopping,
  hostNames,
  actions,
}: {
  line: Extract<HomeLine, { readonly kind: "task" }>;
  stopping: ReadonlySet<string>;
  hostNames: ReadonlyMap<string, string>;
  actions: HomeActions;
}) {
  const { colors } = useAppearance();
  const { group, hostId, splitAcrossHosts } = slice;
  const title = focusTaskTitleOf(group.taskTitle);
  const needsYou = taskGroupNeedsYou(group);
  const roots = rootsOf(group.agents);
  const working = group.agents.some(({ tier }) => tier === "turn");
  const place = splitAcrossHosts ? (hostNames.get(hostId) ?? null) : null;
  return (
    <Line
      depth={0}
      symbol={needsYou ? "exclamationmark.bubble" : "square.stack.3d.up"}
      tone={needsYou ? "notice" : "muted"}
      title={title}
      detail={summary(group)}
      working={working && !needsYou}
      onOpen={() => actions.openTask(group.epicId, group.taskTitle)}
      stop={
        group.agents.length === 0 || group.task?.stoppable !== true
          ? null
          : {
              title: group.agents.length === 1 ? "Stop" : "Stop all",
              busy: roots.some(({ agentId }) => stopping.has(agentId)),
              run: () => {
                const stop = () => actions.stopAgents(group.epicId, roots);
                if (group.agents.length === 1) stop();
                else confirmStopAll(title, place, group.agents, stop);
              },
            }
      }
    >
      {open !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`What is running in ${title}`}
          accessibilityState={{ expanded: open }}
          hitSlop={8}
          onPress={() => actions.toggle(key)}
          style={styles.fold}
        >
          <Symbol
            name={open ? "chevron.down" : "chevron.right"}
            size={13}
            weight="semibold"
            color={colors.muted}
          />
        </Pressable>
      )}
    </Line>
  );
}

const NAMED = 5;

function confirmStopAll(
  title: string,
  place: string | null,
  agents: readonly FocusAgentRow[],
  stop: () => void,
) {
  const names = agents.slice(0, NAMED).map(focusAgentDisplayName);
  if (agents.length > NAMED) names.push(`and ${agents.length - NAMED} more`);
  Alert.alert(
    `Stop all agents in ${title}?`,
    `This stops these agents${place === null ? "" : ` on ${place}`} and anything they started:\n\n${names.join("\n")}`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Stop all", style: "destructive", onPress: stop },
    ],
  );
}

function Line({
  depth,
  symbol,
  tone,
  title,
  detail,
  working,
  onOpen,
  stop,
  children,
}: {
  depth: Depth;
  symbol: SFSymbol;
  tone: Tone;
  title: string;
  detail: ReactNode;
  working: boolean;
  onOpen: () => void;
  stop: {
    readonly title: string;
    readonly busy: boolean;
    readonly run: () => void;
  } | null;
  children?: ReactNode;
}) {
  const { colors } = useAppearance();
  const swipes: SwipeAction[] =
    stop && !stop.busy
      ? [
          {
            title: stop.title,
            symbol: "stop.fill",
            destructive: true,
            onPress: stop.run,
          },
        ]
      : [];
  const menu: MenuItem[] = [
    { title: "Open", symbol: "arrow.up.forward", onPress: onOpen },
    ...(stop
      ? [
          {
            title: stop.busy ? "Stopping…" : stop.title,
            symbol: "stop.fill" as const,
            destructive: true,
            disabled: stop.busy,
            onPress: stop.run,
          },
        ]
      : []),
  ];
  return (
    <SwipeRow trailing={swipes}>
      <ContextMenu items={menu}>
        <View style={[styles.row, { backgroundColor: colors.background }]}>
          <Pressable
            accessibilityRole="button"
            onPress={onOpen}
            {...swipeAccessibility(swipes)}
            style={({ pressed }) => [
              styles.body,
              { paddingLeft: 16 + depth * 26 },
              stop?.busy && styles.stopping,
              pressed && { backgroundColor: colors.selected },
            ]}
          >
            <View style={styles.icon}>
              <Symbol
                name={symbol}
                size={depth === 0 ? 18 : 15}
                color={colors[tone]}
              />
            </View>
            <View style={styles.words}>
              <AppText
                kind={depth === 0 ? "body" : "callout"}
                weight={depth === 0 ? "500" : undefined}
                numberOfLines={depth === 0 ? 1 : 2}
              >
                {title}
              </AppText>
              <View style={styles.line}>
                {working && <Dot tone="accent" />}
                <AppText
                  kind="footnote"
                  tone="muted"
                  numberOfLines={1}
                  style={styles.detail}
                >
                  {stop?.busy ? "Stopping…" : detail}
                </AppText>
              </View>
            </View>
          </Pressable>
          {children}
        </View>
      </ContextMenu>
    </SwipeRow>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  body: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingRight: 16,
    paddingVertical: 8,
  },
  icon: { width: 24, alignItems: "center" },
  words: { flex: 1, gap: 2 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  detail: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  fold: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  stopping: { opacity: 0.55 },
});
