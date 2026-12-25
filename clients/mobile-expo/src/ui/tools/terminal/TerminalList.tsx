import { memo, useMemo, useSyncExternalStore, type ReactElement } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { PlainTerminalRecord } from "@traycer/protocol/host/terminal/plain-schemas";
import { useEnvironmentArmTerminals } from "@/hooks/environment/use-environment-arms";
import { withEnvironmentArmTerminals } from "@/lib/terminals/compose-epic-terminal-list";
import type { ComputerClient, Task } from "../../../client";
import { teamEnvironments } from "../../../live/directory/team-environments";
import { useReadable } from "../../../live/directory/use-readable";
import {
  AppText,
  ContextMenu,
  EmptyState,
  PrimaryButton,
  Row,
  SkeletonRows,
  type SwipeAction,
} from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { PanelSwipeRow } from "../PanelSwipeRow";
import { terminalActions } from "./actions";
import {
  scopeOf,
  terminalAuthority,
  type FailedCreate,
  type Remote,
  type TerminalAuthority,
  type TerminalRow,
} from "./authority";
import { remoteOf, useHostNames } from "./computers";
import { terminalName } from "./names";
import { NewTerminal } from "./NewTerminal";
import { SampleTerminals } from "./SampleTerminals";
import { likelyGrid } from "./session";
import { openTerminal, useViewer } from "./TerminalScreen";
import { useUsage, useUsageStream } from "./usage";

const nothing = () => () => undefined;

export function TerminalsPanel({
  computer,
  task,
}: {
  computer: ComputerClient;
  task: Task;
}) {
  const { remote } = computer;
  if (remote === null) return <SampleTerminals computer={computer} />;
  if (remote.hostId === POOL_HOST_ID) return <ComputerNeeded />;
  return (
    <TaskTerminals
      key={remote.hostId}
      computer={computer}
      remote={remote}
      task={task}
    />
  );
}

/** Traycer cloud runs no terminals. */
function ComputerNeeded() {
  const navigator = useNavigator();
  return (
    <View style={styles.failed}>
      <PrimaryButton
        kind="secondary"
        label="Connect a computer"
        onPress={() => navigator.openSettings("environments")}
      />
    </View>
  );
}

type Item =
  | { key: string; row: TerminalRow; failed: null }
  | { key: string; row: null; failed: FailedCreate };

function TaskTerminals({
  computer,
  remote,
  task,
}: {
  computer: ComputerClient;
  remote: Remote;
  task: Task;
}) {
  const navigator = useNavigator();
  const active = useScreenActive();
  const viewer = useViewer(computer, task.id);
  // Team terminals are read through it, whether or not the task is open.
  useReadable(teamEnvironments(computer));
  const shared = useEnvironmentArmTerminals(active ? task.id : "");
  return (
    <TerminalRows
      computer={computer}
      remote={remote}
      task={task}
      viewer={viewer}
      shared={shared}
      header={
        viewer ? undefined : (
          <Row
            symbol="plus"
            title="New terminal"
            tone="accent"
            onPress={() =>
              navigator.present({
                title: "Open a terminal",
                detents: "half",
                render: () => <NewTerminal computer={computer} task={task} />,
              })
            }
          />
        )
      }
    />
  );
}

/** One computer's terminals of a task, or of the start page without one. */
export function TerminalRows({
  computer,
  remote,
  task,
  viewer,
  shared,
  header,
}: {
  computer: ComputerClient;
  remote: Remote;
  task: Task | null;
  viewer: boolean;
  /** Terminals on the computers of the task's team environments. */
  shared: readonly PlainTerminalRecord[];
  header: ReactElement | undefined;
}) {
  const active = useScreenActive();
  const authority = terminalAuthority(remote, scopeOf(task));
  useUsageStream(remote, task?.id ?? null, active);
  const list = useSyncExternalStore(
    active ? authority.subscribe : nothing,
    authority.getState,
  );
  const rows = useMemo(
    () => withEnvironmentArmTerminals(list.rows, shared),
    [list.rows, shared],
  );
  const names = useHostNames(
    computer,
    active && rows.some((row) => row.hostId !== remote.hostId),
  );
  const items: Item[] = [
    ...rows.map((row) => ({
      key: row.hostId + "\n" + row.session.sessionId,
      row,
      failed: null,
    })),
    ...list.failedCreates.map((failed) => ({
      key: failed.terminalId,
      row: null,
      failed,
    })),
  ];
  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.key}
      contentInsetAdjustmentBehavior="automatic"
      initialNumToRender={12}
      ListHeaderComponent={header}
      ListEmptyComponent={
        list.loading ? (
          <SkeletonRows count={3} />
        ) : list.error ? (
          <EmptyState
            symbol="exclamationmark.triangle"
            title="Failed to load terminals."
            detail={list.error}
            action={{
              label: "Retry",
              onPress: () => void authority.refresh(),
            }}
          />
        ) : (
          <EmptyState symbol="terminal" title="No terminals yet." />
        )
      }
      renderItem={({ item }) =>
        item.failed ? (
          <FailedRow authority={authority} job={item.failed} />
        ) : (
          <TerminalListRow
            computer={computer}
            task={task}
            authority={authority}
            row={item.row}
            hostName={
              item.row.hostId === remote.hostId
                ? computer.name
                : (names.get(item.row.hostId) ?? null)
            }
            canMutate={list.canMutate}
            viewer={viewer}
          />
        )
      }
    />
  );
}

const TerminalListRow = memo(function TerminalListRow({
  computer,
  task,
  authority,
  row,
  hostName,
  canMutate,
  viewer,
}: {
  computer: ComputerClient;
  task: Task | null;
  authority: TerminalAuthority;
  row: TerminalRow;
  hostName: string | null;
  canMutate: boolean;
  viewer: boolean;
}) {
  const navigator = useNavigator();
  const here = row.hostId === authority.remote.hostId;
  const usage = useUsage(task?.id ?? null, row);
  const name = terminalName(row, task?.id ?? null, hostName ?? "Terminal");
  const { rename, copy, close } = terminalActions({
    authority,
    row,
    owner: () => remoteOf(computer, row.hostId),
    name,
    canMutate,
    viewer,
  });
  const swipe: SwipeAction[] = close && !close.disabled ? [close] : [];
  return (
    <PanelSwipeRow trailing={swipe}>
      <ContextMenu
        items={[
          ...(rename ? [rename] : []),
          copy,
          ...(close ? [{ title: "", inline: true, children: [close] }] : []),
        ]}
      >
        <Row
          symbol="terminal"
          title={name}
          value={usage}
          subtitle={
            row.runtimeStatus === "unknown"
              ? "Runtime status unavailable"
              : here
                ? undefined
                : (hostName ?? "On another computer")
          }
          onPress={() =>
            openTerminal(navigator, computer, task, {
              hostId: row.hostId,
              terminalId: row.session.sessionId,
              durable: row.durable,
              title: name,
            })
          }
        />
      </ContextMenu>
    </PanelSwipeRow>
  );
});

function FailedRow({
  authority,
  job,
}: {
  authority: TerminalAuthority;
  job: FailedCreate;
}) {
  return (
    <View style={styles.failed}>
      <AppText kind="body">New Terminal</AppText>
      <AppText kind="footnote" tone="error" numberOfLines={2}>
        {job.message}
      </AppText>
      <View style={styles.choices}>
        <PrimaryButton
          kind="secondary"
          label="Retry"
          busy={job.retrying}
          onPress={() => authority.retryCreate(job, likelyGrid())}
        />
        <PrimaryButton
          kind="secondary"
          label="Discard"
          disabled={job.retrying}
          onPress={() => authority.discardCreate(job)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  failed: { paddingHorizontal: 16, paddingVertical: 10, gap: 2 },
  choices: { flexDirection: "row", gap: 10, paddingTop: 8 },
});
