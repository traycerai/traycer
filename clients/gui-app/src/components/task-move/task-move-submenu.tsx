import type { ReactNode } from "react";
import { Move } from "lucide-react";
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useTaskMoveAvailable } from "@/hooks/task-move/use-task-move-calls";
import {
  rowAllowsTaskMove,
  taskMoveOfferForSource,
  useTaskMoveTeams,
  type TaskMoveSource,
} from "@/hooks/task-move/use-task-move-teams";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

export type { TaskMoveSource };

/** The menu parts of one kind of menu: a context menu or a dropdown. */
const MENU_PARTS = {
  context: {
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    Label: ContextMenuLabel,
    Item: ContextMenuItem,
    Separator: ContextMenuSeparator,
  },
  dropdown: {
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Label: DropdownMenuLabel,
    Item: DropdownMenuItem,
    Separator: DropdownMenuSeparator,
  },
};

/**
 * A task menu's "Move to…": the teams the person may move the task to and,
 * for an Admin of the team that owns it, "A person…" (a member of that team,
 * who must accept). Shown only when the server offers moves, no move of the
 * task is under way, and the person may move it: its owner for their own
 * task, an Admin of the team for a team's task.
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
  const rowAllows = rowAllowsTaskMove(source);
  const teams = useTaskMoveTeams(rowAllows);
  const { targets, toPerson, offered } = taskMoveOfferForSource(source, teams);
  const available = useTaskMoveAvailable(offered ? props.taskId : null);
  const openOverview = useTaskMoveDialogStore((state) => state.openOverview);
  const openRequest = useTaskMoveDialogStore((state) => state.openRequest);
  if (!rowAllows) return null;
  if (teams.known && (!offered || available === false)) return null;
  const { Sub, SubTrigger, SubContent, Label, Item, Separator } =
    MENU_PARTS[props.dropdown ? "dropdown" : "context"];
  return (
    <Sub>
      <SubTrigger data-testid="task-move-menu" disabled={available !== true}>
        <Move />
        Move to…
      </SubTrigger>
      <SubContent className="pointer-coarse:[&_[role=menuitem]]:min-h-12">
        {targets.length === 0 ? null : <Label>Teams</Label>}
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
        {toPerson === null ? null : (
          <>
            {targets.length === 0 ? null : <Separator />}
            <Item
              data-testid="task-move-to-person"
              onSelect={() =>
                openRequest({
                  taskId: props.taskId,
                  taskTitle: props.title,
                  environmentId: toPerson.environmentId,
                  teamName: toPerson.name,
                })
              }
            >
              A person…
            </Item>
          </>
        )}
      </SubContent>
    </Sub>
  );
}
