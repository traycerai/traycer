import type { ReactNode } from "react";
import { Move, UserRound } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
import {
  useSendTaskMoveRequest,
  useTaskMoveAvailable,
} from "@/hooks/task-move/use-task-move-calls";
import {
  rowAllowsTaskMove,
  taskMoveOfferForSource,
  useTaskMoveTeams,
  type TaskMoveSource,
} from "@/hooks/task-move/use-task-move-teams";
import {
  useTaskMoveDialogStore,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";

export type { TaskMoveSource };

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

/** What an open task's menu adds to a list row's. */
export interface OpenTaskMoveMenu {
  /** Whether `source` is a fresh answer; a move is not offered on an old one. */
  readonly current: boolean;
  /** {@link TaskMoveDialogTarget.inBackground}. */
  readonly inBackground: boolean;
  readonly launch: (open: () => void) => void;
}

const LIST_ROW: OpenTaskMoveMenu = {
  current: true,
  inBackground: false,
  launch: (open) => open(),
};

/**
 * A task menu's "Move to…": the teams the person may move the task to and,
 * for an Admin of the owning team, Personal and "A person…".
 * The server must allow a new move and no move may be under way.
 */
export function TaskMoveSubmenu(props: {
  readonly taskId: string;
  readonly title: string;
  readonly source: TaskMoveSource;
  readonly dropdown: boolean;
  /** Set by an open task's own menus; absent in a task list's. */
  readonly openTask?: OpenTaskMoveMenu;
}): ReactNode {
  const { source } = props;
  const { current, inBackground, launch } = props.openTask ?? LIST_ROW;
  const background = inBackground ? { inBackground: true as const } : {};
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
  const requestTarget =
    toPerson === null
      ? null
      : {
          taskId: props.taskId,
          taskTitle: props.title,
          environmentId: toPerson.environmentId,
          teamName: toPerson.name,
          ...background,
        };
  const { Sub, SubTrigger, SubContent, Label, Item, Separator } =
    MENU_PARTS[props.dropdown ? "dropdown" : "context"];
  return (
    <Sub>
      <SubTrigger
        data-testid="task-move-menu"
        disabled={available !== true || !current}
      >
        <Move />
        Move to…
      </SubTrigger>
      <SubContent className="pointer-coarse:[&_[role=menuitem]]:min-h-12">
        {requestTarget === null ? null : (
          <>
            <Label>You</Label>
            <PersonalItem target={requestTarget} Item={Item} launch={launch} />
            <Separator />
          </>
        )}
        {targets.length === 0 ? null : <Label>Teams</Label>}
        {targets.map((team) => (
          <Item
            key={team.environmentId}
            onSelect={() =>
              launch(() =>
                openOverview({
                  taskId: props.taskId,
                  taskTitle: props.title,
                  environmentId: team.environmentId,
                  teamName: team.name,
                  ...background,
                }),
              )
            }
          >
            {team.name}
          </Item>
        ))}
        {requestTarget === null ? null : (
          <>
            {targets.length === 0 ? null : <Separator />}
            <Item
              data-testid="task-move-to-person"
              onSelect={() => launch(() => openRequest(requestTarget))}
            >
              A person…
            </Item>
          </>
        )}
      </SubContent>
    </Sub>
  );
}

function PersonalItem(props: {
  readonly target: TaskMoveDialogTarget & { readonly taskTitle: string };
  readonly Item: typeof ContextMenuItem | typeof DropdownMenuItem;
  readonly launch: (open: () => void) => void;
}): ReactNode {
  const { Item, launch } = props;
  const { viewerId, request, sending, reset } = useSendTaskMoveRequest(
    props.target,
    props.target.taskTitle,
    null,
  );
  return (
    <Item
      disabled={sending}
      onSelect={() =>
        launch(() => {
          request(viewerId);
          // The menu may have unmounted by now, and nothing else would let go
          // of the mutation. It still answers.
          reset();
        })
      }
    >
      {sending ? (
        <AgentSpinningDots
          className="h-4 min-w-4"
          testId="task-move-personal-sending"
          variant={undefined}
        />
      ) : (
        <UserRound />
      )}
      Personal
    </Item>
  );
}
