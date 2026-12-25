import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ComputerClient, Task } from "../../../client";
import { common } from "../../appearance";
import { HostRead, useHostRead } from "../../create/read";
import {
  AppText,
  EmptyState,
  haptic,
  PrimaryButton,
  Row,
  SkeletonRows,
} from "../../parts";
import {
  matchRoots,
  rootLabel,
  rootStateLabel,
} from "../../resources/files/roots";
import { rootUsable, taskRoots } from "../../resources/files/roots";
import { HostOrNewPicker } from "../../create/computers/HostPicker";
import { useHosts } from "../../create/computers/placement";
import {
  restingSandbox,
  SandboxTerminal,
} from "../../create/sandbox/SandboxTerminal";
import {
  startKey,
  type TerminalSandbox,
  useTerminalStarts,
} from "../../create/sandbox/terminal-start";
import { openTask } from "../../../live/directory/task";
import { useReadable } from "../../../live/directory/use-readable";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { scopeOf, terminalAuthority } from "./authority";
import { useOwner } from "./computers";
import { likelyGrid } from "./session";
import { openTerminal } from "./TerminalScreen";

const taskFolders = new HostRead("worktree.listBindingsForEpic", undefined);

type Place =
  | { readonly kind: "computer"; readonly hostId: string }
  | Extract<TerminalSandbox, { kind: "new" }>;

/** Where the terminal starts. The computer keeps it for its lifetime. */
export function NewTerminal({
  computer,
  task,
}: {
  computer: ComputerClient;
  task: Task;
}) {
  const navigator = useNavigator();
  const { hosts } = useHosts(computer);
  const { rows } = useReadable(openTask(computer, task.id));
  const inTask = useMemo(
    () => new Set(rows.flatMap(({ hostId }) => (hostId ? [hostId] : []))),
    [rows],
  );
  const [picked, pick] = useState<Place | null>(null);
  const start = useTerminalStarts(({ running }) => running[startKey(task)]);
  // A task that lives in one sandbox opens its terminals there.
  const own =
    inTask.size === 1
      ? hosts.find(({ hostId, sandbox }) => inTask.has(hostId) && sandbox)
      : undefined;
  const hostId =
    picked?.kind === "computer"
      ? picked.hostId
      : (own?.hostId ?? computer.remote?.hostId ?? "");
  const host = hosts.find((option) => option.hostId === hostId);
  const sandbox = picked?.kind === "new" ? picked : restingSandbox(host);
  const header = (
    <Row
      symbol={sandbox === null ? "desktopcomputer" : "cloud"}
      title={
        start?.name ??
        (sandbox?.kind === "new"
          ? sandbox.choice.name
          : (host?.name ?? computer.name))
      }
      subtitle="The terminal lives on the computer you pick, for its lifetime."
      trailing={start === undefined ? "chevron" : undefined}
      disabled={start !== undefined}
      onPress={() =>
        navigator.push({
          title: "Computer",
          render: () => (
            <HostOrNewPicker
              computer={computer}
              selected={hostId}
              inTask={inTask}
              wakes="Opening the terminal wakes this sandbox."
              chosen={picked?.kind === "new" ? picked.choice : null}
              onPick={(next) => pick({ kind: "computer", hostId: next })}
              onChoose={(choice) => pick({ kind: "new", choice })}
            />
          ),
        })
      }
    />
  );
  return start !== undefined || sandbox !== null ? (
    <SandboxTerminal
      computer={computer}
      task={task}
      sandbox={sandbox}
      host={sandbox?.kind === "resting" ? (host ?? null) : null}
      header={header}
    />
  ) : (
    <Launcher
      key={hostId}
      computer={computer}
      task={task}
      hostId={hostId}
      header={header}
    />
  );
}

/** The folders of a computer that is running. */
function Launcher({
  computer,
  task,
  hostId,
  header,
}: {
  computer: ComputerClient;
  task: Task;
  hostId: string;
  header: ReactElement;
}) {
  const navigator = useNavigator();
  const { bottom } = useSafeAreaInsets();
  const { owner, unreachable, retry } = useOwner(computer, hostId);
  const remote = owner?.remote ?? null;
  const { data, error, loading, refresh } = useHostRead(taskFolders, remote, {
    epicId: task.id,
    purpose: "directory",
  });
  const [picked, pick] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const launched = useRef(false);
  // A folder can be deleted or finish its setup between two visits.
  useEffect(() => void refresh(), [refresh]);

  const folderless = data !== null && !data.rows.length;
  const roots =
    data && remote && !folderless ? taskRoots(data, remote.hostId, picked) : [];
  const usable = roots.filter(rootUsable);
  const selected =
    usable.find((root) => root.path === picked) ??
    usable.find((root) => root.isPrimary) ??
    usable[0] ??
    null;
  const cwd = folderless ? data.folderlessCwd : (selected?.path ?? null);
  const unchecked = roots.some((root) => root.state === "checking");
  useBar({
    search:
      roots.length > 6
        ? { placeholder: "Search folders", onChange: setQuery }
        : undefined,
  });

  function launch() {
    if (launched.current || !remote || cwd === null) return;
    launched.current = true;
    haptic("tap");
    const authority = terminalAuthority(remote, scopeOf(task));
    openTerminal(navigator, computer, task, {
      hostId: remote.hostId,
      terminalId: authority.create(cwd, likelyGrid()),
      durable: true,
      title: "New Terminal",
    });
  }

  return (
    <View style={common.fill}>
      <FlatList
        data={matchRoots(roots, query)}
        keyExtractor={(root) => root.path}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        ListEmptyComponent={
          unreachable ? (
            <EmptyState
              symbol="desktopcomputer.trianglebadge.exclamationmark"
              title="This computer isn’t reachable."
              action={{ label: "Try again", onPress: retry }}
            />
          ) : data === null && error ? (
            <EmptyState
              symbol="exclamationmark.triangle"
              title="Failed to load folders."
              detail={error.message}
              action={{
                label: "Retry",
                busy: loading,
                onPress: () => void refresh(),
              }}
            />
          ) : data === null ? (
            <SkeletonRows count={3} />
          ) : folderless && cwd === null ? (
            <EmptyState
              symbol="folder.badge.questionmark"
              title="Couldn’t resolve terminal directory."
            />
          ) : folderless ? undefined : (
            <EmptyState
              symbol="folder"
              title={
                query
                  ? "No folders found."
                  : "No folders available. Add a folder to this task first."
              }
            />
          )
        }
        renderItem={({ item }) => (
          <Row
            symbol={item.isGitRepo ? "arrow.triangle.branch" : "folder"}
            title={rootLabel(item)}
            subtitle={item.path}
            value={rootStateLabel[item.state] ?? undefined}
            disabled={!rootUsable(item)}
            trailing={item.path === selected?.path ? "check" : undefined}
            onPress={() => {
              haptic("selection");
              pick(item.path);
            }}
          />
        )}
      />
      <View style={[styles.foot, { paddingBottom: Math.max(12, bottom) }]}>
        {unchecked && !loading && (
          <View style={styles.checking}>
            <AppText kind="footnote" tone="muted" style={common.fill}>
              Some folders are still being checked.
            </AppText>
            <PrimaryButton
              kind="secondary"
              label="Retry"
              onPress={() => void refresh()}
            />
          </View>
        )}
        <PrimaryButton
          label="Launch"
          disabled={cwd === null}
          onPress={launch}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  foot: { paddingHorizontal: 16, paddingTop: 10, gap: 10 },
  checking: { flexDirection: "row", alignItems: "center", gap: 10 },
});
