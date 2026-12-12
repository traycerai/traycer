import type { ReactNode } from "react";
import { factoryAppearance } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { ContextMenuCheckboxItem } from "@/components/ui/context-menu";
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
 * "Factory", the system label at the top of a task tab's Labels menu. It is the
 * task's kind: ticking it makes the task a factory in place, with the
 * colour a new factory in its environment takes, and unticking makes it a
 * task again, without the colour. Its bots carry on either way. It stays in
 * the menu while it can't be changed, saying why.
 */
export function FactoryLabelItem(props: {
  readonly taskId: string;
  /** Whether the person may change the task. */
  readonly canEdit: boolean;
}): ReactNode {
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
  const blocker = factoryLabelBlocker(listed, hostCanChange, props.canEdit);
  return (
    <ContextMenuCheckboxItem
      checked={factory}
      disabled={blocker !== null || setTaskKind.isPending}
      onSelect={(event) => {
        // Kept open, as a label's tick is: the change shows in place.
        event.preventDefault();
      }}
      onCheckedChange={() => {
        if (blocker !== null || listed.hostId === null) return;
        setTaskKind.mutate({
          hostId: listed.hostId,
          epicId: props.taskId,
          kind: factory ? "task" : "factory",
          appearance: factory
            ? null
            : factoryAppearance(environmentColor ?? nextColor),
        });
      }}
    >
      <FactoryBadge
        color={factory ? row.badgeColor : null}
        className={undefined}
      />
      <span className="flex min-w-0 flex-col">
        <span>Factory</span>
        {blocker === null ? null : (
          <small className="text-ui-xs text-muted-foreground">{blocker}</small>
        )}
      </span>
      <span className="ms-auto shrink-0 ps-3 text-ui-xs whitespace-nowrap text-muted-foreground">
        System
      </span>
    </ContextMenuCheckboxItem>
  );
}

/** Why the task's kind can't be changed from here, or `null`. */
function factoryLabelBlocker(
  listed: ListedTask,
  hostCanChange: boolean,
  canEdit: boolean,
): string | null {
  const { row } = listed;
  if (listed.reading) return "Checking this task…";
  if (row === null || row.kind === null) return "This task couldn't be read.";
  if (row.taskType !== "epic") return "Only a task can be a factory.";
  if (row.homeLocal) {
    return "A task kept only on this computer can't be a factory.";
  }
  if (!canEdit) return "You can't edit this task.";
  if (!hostCanChange) return "This task's computer can't make factories yet.";
  return null;
}
