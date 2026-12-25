import { useIsFocused } from "@react-navigation/native";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  VirtualizedList,
  type VirtualizedListInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import { createManagedCommandOutputFindAdapter } from "@/components/epic-canvas/renderers/managed-command-output-find-adapter";
import { useEffectiveTerminalFont } from "@/hooks/settings/use-effective-terminal-font";
import {
  MANAGED_COMMAND_OUTPUT_WINDOW_TITLE,
  managedCommandStatusLabel,
  managedCommandStatusTone,
  managedCommandTitle,
  relaunchOnHostRestartLabel,
} from "@/lib/managed-commands/managed-command-copy";
import {
  isShellOutputPanelReplacement,
  shellOutputStreamAvailability,
  type ShellOutputPanelAvailability,
} from "@/lib/managed-commands/shell-output-availability";
import type {
  ManagedCommandOutputStoreHandle,
  ManagedCommandTimelineLine,
} from "@/stores/managed-commands/managed-command-output-store";
import type { ComputerClient } from "../../../../client";
import { openTask } from "../../../../live/directory/task";
import { useReadable } from "../../../../live/directory/use-readable";
import { common, useAppearance } from "../../../appearance";
import {
  AppText,
  Dot,
  EmptyState,
  Group,
  PrimaryButton,
  Row,
} from "../../../parts";
import { useBar } from "../../../shell/bar";
import { useNavigator, useStage } from "../../../shell/navigator";
import type { Remote } from "../authority";
import { useOwner } from "../computers";
import { FindBar } from "../FindBar";
import { useKeyboardHeight } from "../keyboard";
import { useShellActions } from "./actions";
import {
  lineTime,
  markedText,
  useLogState,
  useShellLog,
  useSlowed,
  type Mark,
} from "./output";

export interface ShellOutputProps {
  taskId: string;
  /** The chat whose agent started it. */
  chatId: string;
  commandId: string;
  /** The computer it runs on. Null is the chat's own. */
  hostId: string | null;
}

/** A command an agent runs in the background: its log, live, and its controls. */
export function ShellOutput(props: ShellOutputProps) {
  const stage = useStage();
  // The stage can move on behind this screen. The shell stays where it is.
  const [computer] = useState(stage.computer);
  if (computer.remote === null)
    return <EmptyState symbol="apple.terminal" title="No output yet." />;
  return (
    <Located
      {...props}
      computer={computer}
      connectedHostId={computer.remote.hostId}
    />
  );
}

function Located({
  computer,
  connectedHostId,
  ...props
}: ShellOutputProps & { computer: ComputerClient; connectedHostId: string }) {
  const { rows } = useReadable(openTask(computer, props.taskId));
  const chat = rows.find((row) => row.id === props.chatId);
  const chatHostId = chat?.hostId ?? connectedHostId;
  const shell = useOwner(computer, props.hostId ?? chatHostId);
  const chatOwner = useOwner(computer, chatHostId);
  if (shell.unreachable)
    return (
      <EmptyState
        symbol="desktopcomputer.trianglebadge.exclamationmark"
        title="Its computer is unreachable, so this output cannot be read."
        detail="The shell and its log are kept on that computer."
        action={{ label: "Try again", onPress: shell.retry }}
      />
    );
  if (!shell.owner?.remote) return <Waiting text="Connecting…" />;
  return (
    <Log
      remote={shell.owner.remote}
      chatRemote={chatOwner.owner?.remote ?? shell.owner.remote}
      chatTitle={chat?.title ?? null}
      taskId={props.taskId}
      chatId={props.chatId}
      commandId={props.commandId}
    />
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <View style={[common.fill, styles.waiting]}>
      <ActivityIndicator />
      <AppText kind="subhead" tone="muted">
        {text}
      </AppText>
    </View>
  );
}

interface LogProps {
  remote: Remote;
  chatRemote: Remote;
  chatTitle: string | null;
  taskId: string;
  chatId: string;
  commandId: string;
}
function Log(props: LogProps) {
  const { handle, following, setFollowing, reopen } = useShellLog({
    remote: props.remote,
    taskId: props.taskId,
    commandId: props.commandId,
    focused: useIsFocused(),
  });
  if (handle === null) return <Waiting text="Opening stream…" />;
  return (
    <Timeline
      key={props.commandId}
      {...props}
      handle={handle}
      following={following}
      setFollowing={setFollowing}
      reopen={reopen}
    />
  );
}

const gone: Record<
  Exclude<ShellOutputPanelAvailability["kind"], "bootstrapping" | "gone">,
  string
> = {
  "unsupported-host": "This host is too old to show shells.",
  "unreachable-host": "Its computer is unreachable.",
  unauthorized: "You no longer have access to this task’s shells.",
};

const FOLLOW_SLACK = 24;
const SEARCH_MS = 500;
const NO_LINES: readonly ManagedCommandTimelineLine[] = [];
const NO_MARKS: readonly Mark[] = [];

function Timeline({
  remote,
  chatRemote,
  chatTitle,
  taskId,
  chatId,
  handle,
  following,
  setFollowing,
  reopen,
}: LogProps & {
  handle: ManagedCommandOutputStoreHandle;
  following: boolean;
  setFollowing: (following: boolean) => void;
  reopen: () => void;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const navigator = useNavigator();
  const { task } = useStage();
  const keyboard = useKeyboardHeight();
  const { fontSize } = useEffectiveTerminalFont();
  const state = useLogState(handle);
  const { command, lines } = state;
  const list = useRef<VirtualizedListInstance>(null);
  const [finding, setFinding] = useState(false);
  const [finder] = useState(() =>
    createManagedCommandOutputFindAdapter({ tileInstanceId: "shell" }),
  );
  const found = useSyncExternalStore(finder.subscribe, finder.getSnapshot);
  const actions = useShellActions({
    remote,
    chat: { remote: chatRemote, chatId },
    taskId,
    command,
  });
  const availability = shellOutputStreamAvailability({
    streamSupport: null,
    connectionStatus: state.connectionStatus,
    snapshotArrived: command !== null,
    hasLines: lines.length > 0,
    deleted: state.deleted,
    fatalClose: state.fatalClose,
  });
  const replaced = isShellOutputPanelReplacement(availability);

  function follow(next: boolean) {
    if (next !== following) setFollowing(next);
    state.setFollowing(next);
  }
  // A whole new window of lines starts at its newest line.
  useLayoutEffect(() => {
    if (state.timelineGeneration === 0) return;
    setFollowing(true);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [handle, setFollowing, state.timelineGeneration]);
  // A search goes through every line, so a loud shell must not start one a frame.
  const searched = useSlowed(finding ? lines : NO_LINES, SEARCH_MS);
  const shown = useRef(lines);
  useLayoutEffect(() => {
    shown.current = lines;
  }, [lines]);
  useEffect(() => {
    if (!finding) return;
    finder.updateEnvironment({
      lines: searched,
      available: !replaced,
      reachedStart: state.reachedStart,
      detached: state.detached,
      revealMatch: (match) => {
        const at = shown.current.findIndex(({ seq }) => seq === match.seq);
        if (at === -1) return;
        follow(false);
        list.current?.scrollToIndex({
          index: shown.current.length - 1 - at,
          viewPosition: 0.5,
          animated: false,
        });
      },
    });
  }, [finding, finder, searched, replaced, state.reachedStart, state.detached]);
  const marks = useMemo(() => {
    const bySeq = new Map<number, Mark[]>();
    finder.getMatches().forEach((match, index) => {
      const line = bySeq.get(match.seq) ?? [];
      line.push({
        start: match.startCol,
        end: match.startCol + match.length,
        active: index === found.current - 1,
      });
      bySeq.set(match.seq, line);
    });
    return bySeq;
  }, [finder, found]);

  useBar({
    title: command
      ? managedCommandTitle(command)
      : MANAGED_COMMAND_OUTPUT_WINDOW_TITLE,
    right:
      command && actions && !replaced
        ? [
            actions.main,
            {
              label: "Shell actions",
              symbol: "ellipsis",
              menu: [
                {
                  title: "Find",
                  symbol: "magnifyingglass",
                  onPress: () => setFinding(true),
                },
                {
                  title: "Details",
                  symbol: "info.circle",
                  onPress: () =>
                    navigator.present({
                      title: "Details",
                      detents: "half",
                      render: () => (
                        <Details
                          command={command}
                          chatTitle={chatTitle}
                          openChat={() =>
                            navigator.openChatId(
                              task?.id === taskId
                                ? task
                                : { id: taskId, title: "" },
                              command.chatId,
                              null,
                            )
                          }
                        />
                      ),
                    }),
                },
                ...actions.menu,
                { title: "", inline: true, children: [actions.remove] },
              ],
            },
          ]
        : undefined,
  });

  if (replaced) {
    if (availability.kind === "bootstrapping")
      return <Waiting text="Connecting…" />;
    return (
      <EmptyState
        symbol="apple.terminal"
        title={
          availability.kind === "gone"
            ? availability.cause === "deleted"
              ? "This shell was deleted."
              : "This shell is no longer on this host."
            : gone[availability.kind]
        }
      />
    );
  }
  return (
    <View style={[common.fill, { paddingBottom: keyboard }]}>
      {command && (
        <View style={styles.status}>
          <Dot
            tone={
              {
                running: "success" as const,
                failed: "error" as const,
                idle: "muted" as const,
              }[managedCommandStatusTone(command.status)]
            }
          />
          <AppText kind="footnote" tone="muted" style={common.fill}>
            {managedCommandStatusLabel(command.status)}
          </AppText>
          {availability.kind === "stale" && (
            <AppText kind="footnote" tone="muted">
              Reconnecting…
            </AppText>
          )}
        </View>
      )}
      {availability.kind === "stream-error" && (
        <View style={styles.status}>
          <AppText kind="footnote" tone="error" style={common.fill}>
            The output stream failed.
          </AppText>
          <PrimaryButton kind="secondary" label="Retry" onPress={reopen} />
        </View>
      )}
      {availability.kind === "empty" && (
        <AppText kind="subhead" tone="muted" style={styles.note}>
          No output yet.
        </AppText>
      )}
      <View style={common.fill}>
        {/* Newest first and upside down: the end of the log stays put as lines
            arrive, and older pages load without moving what is on screen. */}
        <VirtualizedList
          ref={list}
          inverted
          data={lines}
          getItemCount={() => lines.length}
          getItem={(_, index: number) => lines[lines.length - 1 - index]}
          keyExtractor={(line: ManagedCommandTimelineLine) => String(line.seq)}
          renderItem={({ item }: { item: ManagedCommandTimelineLine }) => (
            <OutputLine
              line={item}
              fontSize={fontSize}
              marks={marks.get(item.seq) ?? NO_MARKS}
            />
          )}
          initialNumToRender={40}
          maxToRenderPerBatch={40}
          windowSize={5}
          accessibilityLabel={MANAGED_COMMAND_OUTPUT_WINDOW_TITLE}
          contentContainerStyle={{
            paddingHorizontal: 12,
            paddingTop: finding || keyboard ? 8 : Math.max(8, bottom),
          }}
          maintainVisibleContentPosition={
            following ? undefined : { minIndexForVisible: 0 }
          }
          scrollEventThrottle={32}
          onScroll={({ nativeEvent }) => {
            const next = nativeEvent.contentOffset.y <= FOLLOW_SLACK;
            if (!state.resyncPending && next !== following) follow(next);
          }}
          onEndReached={state.loadOlder}
          onEndReachedThreshold={0.5}
          onScrollToIndexFailed={({ index, averageItemLength }) =>
            list.current?.scrollToOffset({
              offset: index * averageItemLength,
              animated: false,
            })
          }
          ListFooterComponent={
            state.loadingOlder ? (
              <ActivityIndicator style={styles.note} color={colors.muted} />
            ) : state.reachedStart && lines.length ? (
              <AppText kind="caption" tone="muted" style={styles.note}>
                Start of the retained log
              </AppText>
            ) : undefined
          }
        />
        {(!following || state.resyncPending) && (
          <PrimaryButton
            kind="secondary"
            symbol="arrow.down.to.line"
            label={
              state.resyncPending
                ? "Loading live output…"
                : state.newOutputAvailable
                  ? "New output available"
                  : "Jump to live"
            }
            busy={state.resyncPending}
            onPress={() => {
              follow(true);
              if (!state.detached)
                list.current?.scrollToOffset({ offset: 0, animated: true });
            }}
            style={[styles.jump, { bottom: Math.max(12, bottom) }]}
          />
        )}
      </View>
      {finding && (
        <>
          <FindBar
            placeholder="Find in output"
            found={{ index: found.current - 1, total: found.total }}
            search={(query) =>
              query
                ? finder.search({ requestId: 0, query, matchCase: false })
                : finder.clear()
            }
            step={(_, forward) => (forward ? finder.next() : finder.previous())}
            close={() => setFinding(false)}
          />
          {found.coverageMessage && found.query && (
            <AppText kind="caption" tone="muted" style={styles.note}>
              {found.coverageMessage}
            </AppText>
          )}
        </>
      )}
    </View>
  );
}

const OutputLine = memo(function OutputLine({
  line,
  fontSize,
  marks,
}: {
  line: ManagedCommandTimelineLine;
  fontSize: number;
  marks: readonly Mark[];
}) {
  const { colors } = useAppearance();
  const { channel, text } = line;
  const mono = { fontFamily, fontSize, lineHeight: Math.ceil(fontSize * 1.5) };
  return (
    <View style={styles.line}>
      <Text style={[mono, { color: colors.muted, opacity: 0.7 }]}>
        {lineTime(line.atMs)}
      </Text>
      <Text
        selectable
        style={[
          mono,
          common.fill,
          {
            color:
              channel === "stderr"
                ? colors.error
                : channel === "stdout"
                  ? colors.text
                  : colors.muted,
          },
          channel === "lifecycle" && styles.lifecycle,
        ]}
      >
        {marks.length
          ? markedText(text, marks).map((piece, index) =>
              piece.mark ? (
                <Text
                  key={index}
                  style={piece.mark.active ? styles.activeMark : styles.mark}
                >
                  {piece.text}
                </Text>
              ) : (
                piece.text
              ),
            )
          : text}
      </Text>
    </View>
  );
});

function Details({
  command,
  chatTitle,
  openChat,
}: {
  command: ManagedCommand;
  chatTitle: string | null;
  openChat: () => void;
}) {
  const { cadence, status } = command;
  const span = (ms: number) => (ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`);
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic">
      <Group title="Command">
        <View style={styles.command}>
          <Text selectable style={{ fontFamily, fontSize: 13 }}>
            <AppText kind="footnote" style={{ fontFamily }}>
              {command.command ?? "—"}
            </AppText>
          </Text>
        </View>
      </Group>
      <Group>
        <Row title="Directory" subtitle={command.cwd ?? "—"} />
        {status.state === "running" && (
          <Row title="PID" value={String(status.pid)} />
        )}
        {cadence && (
          <Row
            title="Notifies"
            subtitle={`On output · ${span(cadence.debounceMs)} quiet · ${span(cadence.maxWaitMs)} max wait · ${span(cadence.throttleMs)} min gap`}
          />
        )}
        <Row
          title="Host restart"
          subtitle={relaunchOnHostRestartLabel(command.relaunchOnHostRestart)}
        />
        <Row
          title="Started by"
          value={chatTitle ?? "Open chat"}
          trailing="chevron"
          onPress={openChat}
        />
      </Group>
    </ScrollView>
  );
}

const fontFamily = Platform.OS === "ios" ? "Menlo" : "monospace";
const styles = StyleSheet.create({
  waiting: { alignItems: "center", justifyContent: "center", gap: 10 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  note: { textAlign: "center", paddingVertical: 8 },
  line: { flexDirection: "row", gap: 8 },
  lifecycle: { fontStyle: "italic" },
  mark: { backgroundColor: "#854d0e", color: "#fafaf9" },
  activeMark: { backgroundColor: "#facc15", color: "#1c1917" },
  jump: { position: "absolute", alignSelf: "center" },
  command: { paddingHorizontal: 16, paddingVertical: 12 },
});
