import { useEffect, type ReactNode } from "react";
import { Check } from "lucide-react";
import { create } from "zustand";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import {
  factoryAppearance,
  type TaskListBadgeColor,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ContextMenuCheckboxItem } from "@/components/ui/context-menu";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { useEpicSetTaskKind } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { FactoryBadge } from "./factory-badge";
import {
  useListedTask,
  useNextFactoryBadgeColor,
  type ListedTask,
} from "./listed-task";
import { useListedTaskFactoryBadgeColor } from "./new-conversation-actions";

/**
 * How long a written kind may take to be read back before the row can be
 * pressed again: a read that never answers does not hold it for good.
 */
const KIND_READ_BACK_MS = 15_000;

/** A change of kind sent for a task, and whether its write has succeeded. */
interface PendingKind {
  readonly kind: TaskKind;
  readonly written: boolean;
}

/**
 * The changes of kind on their way, by host and task: outside the menu, so
 * closing and reopening it does not let the same change be sent twice.
 */
const usePendingKindStore = create<{
  readonly byKey: Readonly<Record<string, PendingKind>>;
}>(() => ({ byKey: {} }));

function pendingKindKey(hostId: string, taskId: string): string {
  return JSON.stringify([hostId, taskId]);
}

function setPendingKind(key: string, pending: PendingKind | null): void {
  usePendingKindStore.setState((state) => {
    const { [key]: _previous, ...rest } = state.byKey;
    return { byKey: pending === null ? rest : { ...rest, [key]: pending } };
  });
}

/** Ends the change `kind` for `key`, unless another change has replaced it. */
function settlePendingKind(key: string, kind: TaskKind): void {
  if (usePendingKindStore.getState().byKey[key]?.kind === kind) {
    setPendingKind(key, null);
  }
}

interface FactoryLabelTarget {
  readonly taskId: string;
  /** Whether the person may change the task. */
  readonly canEdit: boolean;
  /** Whether the read that says if the person may change the task failed. */
  readonly rightsUnknown: boolean;
}

/**
 * "Factory", the system label in a task's Labels menu. It is the task's
 * kind: ticking it makes the task a factory in place, with the colour a new
 * factory in its environment takes, and unticking makes it a task again,
 * without the colour. Its bots carry on either way. A press closes the menu,
 * as the row then moves between the factories and the tasks, and the row
 * stays busy until the new kind is read back. It stays in the menu while it
 * can't be changed, saying why.
 */
export function FactoryLabelItem(
  props: FactoryLabelTarget & {
    /** Drawn in a dropdown menu rather than a context menu. */
    readonly dropdown: boolean;
  },
): ReactNode {
  const CheckboxItem = props.dropdown
    ? DropdownMenuCheckboxItem
    : ContextMenuCheckboxItem;
  const factory = useFactoryLabel(props);
  return (
    <CheckboxItem
      checked={factory.checked}
      disabled={factory.disabled}
      onCheckedChange={factory.toggle}
    >
      <FactoryLabelContent factory={factory} />
    </CheckboxItem>
  );
}

/**
 * The same Factory row on the phone's Labels sheet, which is not a menu. A
 * press closes the sheet through `onPressed`, as it closes the menu.
 */
export function FactoryLabelSheetRow(
  props: FactoryLabelTarget & {
    readonly onPressed: () => void;
  },
): ReactNode {
  const factory = useFactoryLabel(props);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={factory.checked}
      disabled={factory.disabled}
      data-labels-panel-row=""
      className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-start text-ui-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground disabled:opacity-50 pointer-coarse:min-h-11"
      onClick={() => {
        factory.toggle();
        props.onPressed();
      }}
    >
      <FactoryLabelContent factory={factory} />
      {factory.checked ? (
        <Check className="size-4 shrink-0" aria-hidden />
      ) : null}
    </button>
  );
}

interface FactoryLabelState {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly blocker: string | null;
  readonly badgeColor: TaskListBadgeColor | null;
  readonly toggle: () => void;
}

function FactoryLabelContent(props: {
  readonly factory: FactoryLabelState;
}): ReactNode {
  const { factory } = props;
  return (
    <>
      <FactoryBadge color={factory.badgeColor} className={undefined} />
      <span className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1.5">
          Factory
          {factory.busy ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </span>
        {factory.blocker === null ? null : (
          <small className="text-ui-xs text-muted-foreground">
            {factory.blocker}
          </small>
        )}
      </span>
      <span className="ms-auto shrink-0 ps-3 text-ui-xs whitespace-nowrap text-muted-foreground">
        System
      </span>
    </>
  );
}

function useFactoryLabel(props: FactoryLabelTarget): FactoryLabelState {
  const listed = useListedTask(props.taskId);
  const hostCanChange = useHostSupportsMethod(
    listed.hostId,
    "epic.setTaskKind",
  );
  const environmentColor = useListedTaskFactoryBadgeColor(props.taskId);
  const nextColor = useNextFactoryBadgeColor();
  const setTaskKind = useEpicSetTaskKind();
  const { row } = listed;
  const factory = row?.kind === "factory";
  const key =
    listed.hostId === null ? null : pendingKindKey(listed.hostId, props.taskId);
  const pending = usePendingKindStore((state) =>
    key === null ? undefined : state.byKey[key],
  );
  const caughtUp =
    pending !== undefined && pending.written && row?.kind === pending.kind;
  useEffect(() => {
    if (caughtUp && key !== null) setPendingKind(key, null);
  }, [caughtUp, key]);
  const busy = pending !== undefined && !caughtUp;
  const blocker = factoryLabelBlocker(
    listed,
    hostCanChange,
    props.canEdit,
    props.rightsUnknown,
  );
  return {
    checked: factory,
    disabled: blocker !== null || busy,
    busy,
    blocker,
    badgeColor: factory ? row.badgeColor : null,
    toggle: () => {
      if (blocker !== null || busy || listed.hostId === null || key === null)
        return;
      const kind: TaskKind = factory ? "task" : "factory";
      setPendingKind(key, { kind, written: false });
      setTaskKind
        .mutateAsync({
          hostId: listed.hostId,
          epicId: props.taskId,
          kind,
          appearance: factory
            ? null
            : factoryAppearance(environmentColor ?? nextColor),
        })
        .then(
          () => {
            if (usePendingKindStore.getState().byKey[key]?.kind !== kind)
              return;
            setPendingKind(key, { kind, written: true });
            window.setTimeout(() => {
              settlePendingKind(key, kind);
            }, KIND_READ_BACK_MS);
          },
          // The hook says why; the row can be pressed again.
          () => {
            settlePendingKind(key, kind);
          },
        );
    },
  };
}

/** Why the task's kind can't be changed from here, or `null`. */
function factoryLabelBlocker(
  listed: ListedTask,
  hostCanChange: boolean,
  canEdit: boolean,
  rightsUnknown: boolean,
): string | null {
  const { row } = listed;
  // Only a fresh answer of the computer written to can enable a change.
  if (listed.reading) return "Checking this task…";
  if (listed.failed || row === null || row.kind === null) {
    return "This task couldn't be read.";
  }
  if (row.taskType !== "epic") return "Only a task can be a factory.";
  if (row.homeLocal) {
    return "A task kept only on this computer can't be a factory.";
  }
  if (rightsUnknown) return "Couldn't check whether you can change this task.";
  if (!canEdit) return "You can't edit this task.";
  if (!hostCanChange) return "This task's computer can't make factories yet.";
  return null;
}
