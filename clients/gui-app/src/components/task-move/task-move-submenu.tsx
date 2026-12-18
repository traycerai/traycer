import type { ReactNode } from "react";
import { Move } from "lucide-react";
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useTaskMoveAvailable } from "@/hooks/task-move/use-task-move-calls";
import { useTaskMoveTeams } from "@/hooks/task-move/use-task-move-teams";
import type { PermissionRole } from "@/lib/epic-collaborator-roles";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

/** Who owns the task now, as the task list row says. */
export interface TaskMoveSource {
  /** The owning team, or `null` for a person's own task. */
  readonly teamId: string | null;
  readonly permissionRole: PermissionRole | null;
}

/**
 * A task menu's "Move to…": the teams the person may move the task to. Shown
 * only when the server offers moves, no move of the task is under way, and
 * the person may move it: its owner for their own task, an Admin of the team
 * for a team's task.
 */
export function TaskMoveSubmenu(props: {
  readonly taskId: string;
  readonly title: string;
  readonly source: TaskMoveSource;
  /** Drawn in a dropdown menu rather than a context menu. */
  readonly dropdown: boolean;
}): ReactNode {
  const { source } = props;
  // Decided from the row at first paint; the seats and the server's answer
  // only take the item away or enable it.
  const rowAllows =
    source.teamId === null
      ? source.permissionRole === "owner"
      : source.permissionRole !== null;
  const teams = useTaskMoveTeams(rowAllows);
  const mayMove = source.teamId === null || teams.adminOf.has(source.teamId);
  const targets = teams.targets.filter((team) => team.teamId !== source.teamId);
  const offered = teams.known && mayMove && targets.length > 0;
  const available = useTaskMoveAvailable(offered ? props.taskId : null);
  const openOverview = useTaskMoveDialogStore((state) => state.openOverview);
  if (!rowAllows) return null;
  if (teams.known && (!offered || available === false)) return null;
  const Sub = props.dropdown ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = props.dropdown
    ? DropdownMenuSubTrigger
    : ContextMenuSubTrigger;
  const SubContent = props.dropdown
    ? DropdownMenuSubContent
    : ContextMenuSubContent;
  const Label = props.dropdown ? DropdownMenuLabel : ContextMenuLabel;
  const Item = props.dropdown ? DropdownMenuItem : ContextMenuItem;
  return (
    <Sub>
      <SubTrigger data-testid="task-move-menu" disabled={available !== true}>
        <Move />
        Move to…
      </SubTrigger>
      <SubContent>
        <Label>Teams</Label>
        {targets.map((team) => (
          <Item
            key={team.environmentId}
            onSelect={() =>
              openOverview({
                taskId: props.taskId,
                taskTitle: props.title,
                environmentId: team.environmentId,
                teamName: team.name,
              })
            }
          >
            {team.name}
          </Item>
        ))}
      </SubContent>
    </Sub>
  );
}
