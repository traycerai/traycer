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
  },
  dropdown: {
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Label: DropdownMenuLabel,
    Item: DropdownMenuItem,
  },
};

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
  const { targets, offered } = taskMoveOfferForSource(source, teams);
  const available = useTaskMoveAvailable(offered ? props.taskId : null);
  const openOverview = useTaskMoveDialogStore((state) => state.openOverview);
  if (!rowAllows) return null;
  if (teams.known && (!offered || available === false)) return null;
  const { Sub, SubTrigger, SubContent, Label, Item } =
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
      </SubContent>
    </Sub>
  );
}
