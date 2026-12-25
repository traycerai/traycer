import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import type { TaskLive } from "../../../live/directory/task";
import type { Task } from "../../../client";
import { onAccountLeft } from "../../auth/account-scope";
import { useAppearance } from "../../appearance";
import { HostPicker } from "../../create/computers/HostPicker";
import { useHosts } from "../../create/computers/placement";
import { AppText, EmptyState, SkeletonRows, Symbol } from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import { useTaskLive } from "../prs/owners";
import type { Live } from "../read";
import { errorText } from "./load";

/** The computer picked for a task's folders, until the app closes. */
const picked = new Map<string, string>();
onAccountLeft(() => picked.clear());

const rowsOf = (live: TaskLive) => live.rows;

/** The editor of a file saves as its screen closes, over this connection. */
const LEAVE_MS = 30_000;
const leave = (release: () => void) => void setTimeout(release, LEAVE_MS);

type Reached =
  | { readonly hostId: string; readonly remote: Live }
  | { readonly hostId: string; readonly message: string };

/**
 * Draws a page of the task's folders on the computer the person picks. The
 * connected one to begin with; another is dialled when it is picked.
 */
export function OnTaskComputer({
  remote,
  task,
  children,
}: {
  remote: Live | null;
  task: Task;
  children: (remote: Live | null) => ReactNode;
}) {
  const { computer } = useStage();
  const [chosen, setChosen] = useState(() => picked.get(task.id) ?? null);
  const [attempt, setAttempt] = useState(0);
  const [reached, setReached] = useState<Reached | null>(null);
  const hostId = remote === null ? null : (chosen ?? remote.hostId);
  const away = remote !== null && hostId !== remote.hostId;
  useEffect(() => {
    if (!away || hostId === null) return;
    let current = true;
    let giveBack: (() => void) | null = null;
    setReached(null);
    const dialled =
      computer.borrow?.(hostId) ??
      Promise.reject(new Error("This computer isn’t reachable."));
    dialled.then(
      ({ computer: other, release }) => {
        if (!current) return release();
        giveBack = () => leave(release);
        if (other.remote !== null) setReached({ hostId, remote: other.remote });
      },
      (error: unknown) => {
        if (current)
          setReached({
            hostId,
            message: errorText(error, "This computer isn’t reachable."),
          });
      },
    );
    return () => {
      current = false;
      giveBack?.();
    };
  }, [computer, away, hostId, attempt]);
  const pick = useCallback(
    (next: string) => {
      picked.set(task.id, next);
      setChosen(next);
    },
    [task.id],
  );

  if (remote === null || hostId === null) return children(null);
  const answer = away && reached?.hostId === hostId ? reached : null;
  return (
    <>
      <ComputerButton task={task} hostId={hostId} onPick={pick} />
      {!away ? (
        children(remote)
      ) : answer === null ? (
        <SkeletonRows count={6} />
      ) : "remote" in answer ? (
        children(answer.remote)
      ) : (
        <EmptyState
          symbol="wifi.slash"
          title="Couldn’t reach this computer"
          detail={answer.message}
          action={{
            label: "Retry",
            onPress: () => setAttempt((count) => count + 1),
          }}
        />
      )}
    </>
  );
}

/** Drawn once the account has another computer to go to. */
function ComputerButton({
  task,
  hostId,
  onPick,
}: {
  task: Task;
  hostId: string;
  onPick: (hostId: string) => void;
}) {
  const { colors } = useAppearance();
  const { computer } = useStage();
  const navigator = useNavigator();
  const { hosts } = useHosts(computer);
  const rows = useTaskLive(task, rowsOf);
  const here = hosts.find((host) => host.hostId === hostId);
  if (hosts.length < 2 || here === undefined) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Computer, ${here.name}`}
      accessibilityHint="Opens the list of computers"
      onPress={() =>
        navigator.present({
          title: "Computer",
          detents: "half",
          render: () => (
            <HostPicker
              computer={computer}
              selected={hostId}
              inTask={
                new Set(rows?.flatMap((row) => row.hostId ?? []) ?? [hostId])
              }
              wakes={null}
              onPick={onPick}
            />
          ),
        })
      }
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: pressed ? colors.selected : undefined },
      ]}
    >
      <Symbol name="desktopcomputer" size={14} color={colors.muted} />
      <AppText kind="footnote" tone="muted" numberOfLines={1}>
        {here.name}
      </AppText>
      <Symbol name="chevron.up.chevron.down" size={10} color={colors.muted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    minHeight: 36,
    marginHorizontal: 12,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
});
