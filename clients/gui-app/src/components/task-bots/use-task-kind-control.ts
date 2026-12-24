import { useEffect } from "react";
import { create } from "zustand";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import {
  factoryAppearance,
  type TaskListBadgeColor,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import {
  useEpicSetTaskKind,
  type ChangeableTaskKind,
} from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { TASK_MOVING_REASON } from "@/lib/task-move/task-move-progress";
import {
  useListedTask,
  useNextFactoryBadgeColor,
  type ListedTask,
} from "./listed-task";
import { useListedTaskFactoryBadgeColor } from "./new-conversation-actions";

/**
 * How long a written kind may take to be read back before the control can be
 * pressed again: a read that never answers does not hold it forever.
 */
const KIND_READ_BACK_MS = 15_000;

interface PendingKind {
  readonly token: number;
  readonly kind: ChangeableTaskKind;
  readonly written: boolean;
  readonly timerId: number | null;
}

let nextPendingKindToken = 0;

/**
 * In-flight task-kind writes keyed by `[hostId, taskId]` outside any menu, so
 * closing and reopening the menu cannot send a second concurrent write.
 */
const usePendingKindStore = create<{
  readonly byKey: Readonly<Record<string, PendingKind | undefined>>;
}>(() => ({ byKey: {} }));

function pendingKindKey(hostId: string, taskId: string): string {
  return JSON.stringify([hostId, taskId]);
}

function setPendingKind(key: string, pending: PendingKind | null): void {
  usePendingKindStore.setState((state) => {
    const previous: PendingKind | undefined = state.byKey[key];
    if (
      previous !== undefined &&
      previous.timerId !== null &&
      (pending === null || pending.timerId !== previous.timerId)
    ) {
      window.clearTimeout(previous.timerId);
    }
    const { [key]: _previous, ...rest } = state.byKey;
    return { byKey: pending === null ? rest : { ...rest, [key]: pending } };
  });
}

function settlePendingKindByToken(key: string, token: number): void {
  if (usePendingKindStore.getState().byKey[key]?.token === token) {
    setPendingKind(key, null);
  }
}

export interface TaskKindControlState {
  readonly kind: TaskKind | null;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly blocker: string | null;
  readonly badgeColor: TaskListBadgeColor | null;
  readonly selectKind: (targetKind: ChangeableTaskKind) => void;
}

/**
 * Standalone task Type (`Task` | `Factory`) control backed by the target host's
 * own answer (`useListedTask`) and `epic.setTaskKind` capability. `canEdit` is
 * the row's own edit right; the server decides again on the write.
 */
export function useTaskKindControl(
  taskId: string,
  canEdit: boolean,
): TaskKindControlState {
  const listed = useListedTask(taskId);
  const hostCanChange = useHostSupportsMethod(
    listed.hostId,
    "epic.setTaskKind",
  );
  const environmentColor = useListedTaskFactoryBadgeColor(taskId);
  const nextColor = useNextFactoryBadgeColor();
  const setTaskKind = useEpicSetTaskKind();
  const moving = useTaskMoveFreeze(taskId) !== null;
  const { row } = listed;
  const currentKind: TaskKind | null = row?.kind ?? null;
  const key =
    listed.hostId === null ? null : pendingKindKey(listed.hostId, taskId);
  const pending = usePendingKindStore((state) =>
    key === null ? undefined : state.byKey[key],
  );
  const caughtUp =
    pending !== undefined && pending.written && currentKind === pending.kind;
  useEffect(() => {
    if (caughtUp && key !== null) setPendingKind(key, null);
  }, [caughtUp, key]);
  const busy = pending !== undefined && !caughtUp;
  const blocker = taskKindBlocker(listed, hostCanChange, canEdit, moving);
  const effectiveKind = pending !== undefined ? pending.kind : currentKind;

  return {
    kind: effectiveKind,
    busy,
    disabled: blocker !== null || busy,
    blocker,
    badgeColor: effectiveKind === "factory" ? (row?.badgeColor ?? null) : null,
    selectKind: (targetKind: ChangeableTaskKind): void => {
      if (
        blocker !== null ||
        busy ||
        listed.hostId === null ||
        key === null ||
        currentKind === null ||
        targetKind === currentKind
      ) {
        return;
      }
      nextPendingKindToken += 1;
      const token = nextPendingKindToken;
      setPendingKind(key, {
        token,
        kind: targetKind,
        written: false,
        timerId: null,
      });
      setTaskKind
        .mutateAsync({
          hostId: listed.hostId,
          epicId: taskId,
          kind: targetKind,
          appearance:
            targetKind === "factory"
              ? factoryAppearance(environmentColor ?? nextColor)
              : null,
        })
        .then(
          () => {
            if (usePendingKindStore.getState().byKey[key]?.token !== token) {
              return;
            }
            const timerId = window.setTimeout(() => {
              settlePendingKindByToken(key, token);
            }, KIND_READ_BACK_MS);
            setPendingKind(key, {
              token,
              kind: targetKind,
              written: true,
              timerId,
            });
          },
          () => {
            settlePendingKindByToken(key, token);
          },
        );
    },
  };
}

/** Why the task's kind cannot be changed from here, or `null`. */
function taskKindBlocker(
  listed: ListedTask,
  hostCanChange: boolean,
  canEdit: boolean,
  moving: boolean,
): string | null {
  const { row } = listed;
  if (moving) return TASK_MOVING_REASON;
  if (listed.reading) return "Checking this task…";
  if (listed.failed || row === null || row.kind === null) {
    return "This task couldn't be read.";
  }
  if (row.taskType !== "epic") return "Only a task can be a factory.";
  if (row.homeLocal) {
    return "A task kept only on this computer can't be a factory.";
  }
  if (!canEdit) return "You can't edit this task.";
  if (!hostCanChange) return "This task's computer can't make factories yet.";
  return null;
}
