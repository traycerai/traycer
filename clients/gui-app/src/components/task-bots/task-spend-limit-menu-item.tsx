import type { ReactNode } from "react";
import { CircleDollarSign } from "lucide-react";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useTaskSpendLimitDialogStore } from "@/stores/task-spend-limit-dialog-store";
import { useListedTask } from "./listed-task";

/**
 * A task menu's "Spending limit" entry. Offered to a person who may edit the
 * task, for a task the cloud holds, on a computer that has the call; the
 * server decides again on the read and the write. The computer is asked about
 * the task as the menu opens: the entry holds its place until the answer, so
 * that the ones below it do not move under a finger.
 */
export function TaskSpendLimitMenuItem(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly dropdown: boolean;
}): ReactNode {
  const { hostId, row, keptLocally } = useListedTask(props.taskId);
  const hostCanSet = useHostSupportsMethod(hostId, "epic.setSpendLimit");
  const open = useTaskSpendLimitDialogStore((state) => state.open);
  if (!props.canEdit || !hostCanSet || hostId === null || keptLocally) {
    return null;
  }
  const MenuItem = props.dropdown ? DropdownMenuItem : ContextMenuItem;
  return (
    <MenuItem
      disabled={row === null}
      onSelect={() => open({ hostId, taskId: props.taskId })}
      data-testid={`task-spend-limit-item-${props.taskId}`}
    >
      <CircleDollarSign />
      Spending limit
    </MenuItem>
  );
}
