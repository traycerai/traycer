import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useMemo, useState } from "react";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import { displayTitle } from "@/lib/display-title";
import { useSampledNowWhen } from "@/lib/relative-time";
import { displayPersonName, namesOf } from "@/lib/task-move/task-move-overview";
import {
  taskMoveEndedLine,
  taskMoveFreezes,
  type TaskMoveSlowSteps,
  type TaskMoveSurroundings,
} from "@/lib/task-move/task-move-progress";
import type { ComputerClient, Task } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { useCell } from "../../settings/machine/cell";
import { fleetOf } from "../../settings/machine/fleet";
import { toast } from "../../shell/toast";
import { readTask, refreshTask, useHosts, type TaskLive } from "../live";
import { moveCell, moveIn, peopleCell } from "./calls";
import { settleSetup } from "./setup-state";

function placeName(
  move: TaskMove,
  names: ReadonlyMap<string, string>,
  viewerId: string,
): string {
  const { to } = move;
  if (to.kind === "personal")
    return to.userId === viewerId
      ? "Personal"
      : (displayPersonName(names.get(to.userId)) ?? "a teammate");
  if (to.kind === "team") return names.get(to.environmentId) ?? "the team";
  return "the team";
}

function surroundingsOf(
  move: TaskMove,
  known: {
    readonly live: TaskLive;
    readonly viewerId: string;
    readonly people: EpicCollaboratorsView | null;
    readonly environments: readonly SettingsEnvironment[];
    readonly hosts: readonly HostScopeOption[];
  },
): TaskMoveSurroundings {
  const { live, viewerId, environments } = known;
  const names = namesOf(known.people ?? undefined, environments);
  return {
    toName: placeName(move, names, viewerId),
    agentTitles: new Map(
      live.rows.map((row) => [row.id, displayTitle(row.title, "chat")]),
    ),
    agentAppearances: new Map(
      live.rows.map((row) => [row.id, row.appearance ?? null]),
    ),
    agentHosts: new Map(
      live.rows.map((row) => [row.id, row.hostId ?? live.sessionHostId]),
    ),
    busyChatIds: live.activity.turn,
    hostLabels: new Map(known.hosts.map((host) => [host.hostId, host.name])),
    names,
    viewer: {
      userId: viewerId,
      adminOfEnvironmentIds: new Set(
        environments
          .filter((environment) => environment.effectiveRole === "admin")
          .map((environment) => environment.environmentId),
      ),
    },
  };
}

const NO_ENVIRONMENTS: readonly SettingsEnvironment[] = [];

export function useSurroundings(
  computer: ComputerClient,
  taskId: string,
  live: TaskLive,
  move: TaskMove | null,
): TaskMoveSurroundings | null {
  const needed = move !== null;
  const people = useCell(needed ? peopleCell(computer, taskId) : null).data;
  const environments =
    useCell(needed ? fleetOf(computer).environments : null).data ??
    NO_ENVIRONMENTS;
  const hosts = useHosts(computer);
  const viewerId = computer.remote?.userId ?? "";
  return useMemo(
    () =>
      move &&
      surroundingsOf(move, { live, viewerId, people, environments, hosts }),
    [move, live, viewerId, people, environments, hosts],
  );
}

const SLOW_MS = 2 * 60 * 1000;

/** Which steps of the move have been on screen for more than two minutes. */
export function useSlowSteps(move: TaskMove): TaskMoveSlowSteps {
  const undoing = move.state === "rolling_back";
  const finishing =
    !undoing &&
    move.chats.length > 0 &&
    move.chats.every(({ state }) => state === "copied" || state === "rekeyed");
  const waiting = move.chats
    .filter(({ state }) => state === "pending")
    .map(({ chatId }) => chatId);
  const steps = [
    ...waiting,
    ...(undoing ? ["undo"] : []),
    ...(finishing ? ["finish"] : []),
  ];
  const key = [move.moveId, ...steps].join("\n");
  const [seen, setSeen] = useState<{
    readonly key: string;
    readonly since: ReadonlyMap<string, number>;
  }>({ key: "", since: new Map() });
  if (seen.key !== key)
    setSeen({
      key,
      since: new Map(
        steps.map((step) => [step, seen.since.get(step) ?? Date.now()]),
      ),
    });
  const now = useSampledNowWhen(steps.length > 0);
  const slow = (step: string) => {
    const at = seen.since.get(step);
    return at !== undefined && now - at > SLOW_MS;
  };
  return {
    waitingChatIds: new Set(waiting.filter(slow)),
    undoingLong: undoing && slow("undo"),
    finishingLong: finishing && slow("finish"),
  };
}

const followed = new Set<string>();

/**
 * Says how a move ended, whatever is on screen by then, and reads the task
 * again: its chats have a new owner and may be on another computer.
 */
export function followMove(
  computer: ComputerClient,
  task: Pick<Task, "id" | "title">,
  moveId: string,
  open: (task: Pick<Task, "id" | "title">) => void,
): void {
  const key = `${task.id}\n${moveId}`;
  if (followed.has(key)) return;
  followed.add(key);
  const cell = moveCell(computer, task.id);
  let ended = false;
  let stop: (() => void) | null = null;
  const end = () => {
    ended = true;
    stop?.();
    followed.delete(key);
  };
  const check = () => {
    if (ended) return;
    const move = moveIn(cell.getSnapshot().data);
    if (move === null || (move.moveId === moveId && taskMoveFreezes(move)))
      return;
    end();
    if (move.moveId === moveId) tellEnd(computer, task, move, open);
  };
  stop = cell.subscribe(check);
  if (ended) stop();
  computer.remote?.signal.addEventListener("abort", end, { once: true });
  check();
}

function tellEnd(
  computer: ComputerClient,
  task: Pick<Task, "id" | "title">,
  move: TaskMove,
  open: (task: Pick<Task, "id" | "title">) => void,
): void {
  const people = peopleCell(computer, task.id);
  const { toName } = surroundingsOf(move, {
    live: readTask(computer, task.id),
    viewerId: computer.remote?.userId ?? "",
    people: people.getSnapshot().data,
    environments:
      fleetOf(computer).environments.getSnapshot().data ?? NO_ENVIRONMENTS,
    hosts: hostDirectory(computer).getSnapshot().hosts,
  });
  settleSetup(computer.remote?.userId ?? "", task.id, move);
  void people.reread();
  refreshTask(computer, task.id);
  if (move.state === "done")
    toast({
      message: `Moved to ${toName}`,
      action: { label: "Open", onPress: () => open(task) },
    });
  else if (move.state === "cancelled")
    toast({ message: taskMoveEndedLine(move, toName) });
}
