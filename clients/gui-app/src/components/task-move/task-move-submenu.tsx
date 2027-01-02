import { useAuthStore } from "@/stores/auth/auth-store";
import { useContext, type ReactNode } from "react";
import {
  TaskEnvironmentContext,
  type TaskHome,
} from "@/components/environments/task-environment-context";
import { environmentLabel } from "@/components/environments/environment-view";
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

interface TaskMoveMenuProps {
  readonly taskId: string;
  readonly title: string;
  readonly source: TaskMoveSource;
  readonly dropdown: boolean;
}

export function TaskMoveSubmenu(props: TaskMoveMenuProps): ReactNode {
  const directory = useContext(TaskEnvironmentContext);
  const source = directory?.byTask.get(props.taskId);
  const incomplete = useAuthStore(
    (state) => state.contextMetadata?.directoryIncomplete,
  );
  if (incomplete) return null;
  if (!directory) return <LegacyTaskMoveSubmenu {...props} />;
  if (!source) return null;
  return (
    <EnvironmentMoveMenu {...props} home={source} joined={directory.joined} />
  );
}

function EnvironmentMoveMenu(
  props: TaskMoveMenuProps & { home: TaskHome; joined: readonly TaskHome[] },
): ReactNode {
  const { home: source } = props;
  const open = useTaskMoveDialogStore((state) => state.openOverview);
  const openRequest = useTaskMoveDialogStore((state) => state.openRequest);
  // A team handing a task to a person still needs the recipient's acceptance.
  const teams = useTaskMoveTeams(
    !source.personal && source.capabilities.includes("moveTaskOut"),
  );
  const team = taskMoveOfferForSource(props.source, teams).toPerson;
  const ask =
    !source.personal &&
    team?.teamId === source.ownerId &&
    team.environmentId === source.id;
  const canAsk = useTaskMoveAvailable(ask ? props.taskId : null);
  const request =
    ask && canAsk === true
      ? {
          taskId: props.taskId,
          taskTitle: props.title,
          environmentId: source.id,
          teamName: source.owner,
        }
      : null;
  const destinations = props.joined.filter(
    (row) =>
      row.id !== source.id &&
      (source.personal || !row.personal) &&
      row.capabilities.includes("read"),
  );
  if (
    !source.capabilities.includes("read") ||
    (!request && destinations.length === 0)
  )
    return null;
  const { Sub, SubTrigger, SubContent, Item, Separator } =
    MENU_PARTS[props.dropdown ? "dropdown" : "context"];
  return (
    <Sub>
      <SubTrigger
        data-testid="task-move-menu"
        disabled={!source.capabilities.includes("moveTaskOut")}
      >
        <Move />
        Move to…
      </SubTrigger>
      <SubContent className="pointer-coarse:[&_[role=menuitem]]:min-h-12">
        {request ? (
          <>
            <PersonalItem target={request} Item={Item} />
            <Item
              data-testid="task-move-to-person"
              onSelect={() => openRequest(request)}
            >
              A person…
            </Item>
            {destinations.length ? <Separator /> : null}
          </>
        ) : null}
        {destinations.map((row) => (
          <Item
            key={row.id}
            disabled={
              !row.capabilities.includes("moveTaskIn") ||
              !row.capabilities.includes("useComputer")
            }
            onSelect={() => {
              // Keep the selected home even if the current task list disappears.
              const target = {
                taskId: props.taskId,
                taskTitle: props.title,
                environmentId: row.id,
                teamName: row.owner,
                sourceEnvironmentId: source.id,
              };
              open(target);
            }}
          >
            {environmentLabel(row)}
          </Item>
        ))}
      </SubContent>
    </Sub>
  );
}

function LegacyTaskMoveSubmenu(props: TaskMoveMenuProps): ReactNode {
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
  const requestTarget =
    toPerson === null
      ? null
      : {
          taskId: props.taskId,
          taskTitle: props.title,
          environmentId: toPerson.environmentId,
          teamName: toPerson.name,
        };
  const { Sub, SubTrigger, SubContent, Label, Item, Separator } =
    MENU_PARTS[props.dropdown ? "dropdown" : "context"];
  return (
    <Sub>
      <SubTrigger data-testid="task-move-menu" disabled={available !== true}>
        <Move />
        Move to…
      </SubTrigger>
      <SubContent className="pointer-coarse:[&_[role=menuitem]]:min-h-12">
        {requestTarget === null ? null : (
          <>
            <Label>You</Label>
            <PersonalItem target={requestTarget} Item={Item} />
            <Separator />
          </>
        )}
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
        {requestTarget === null ? null : (
          <>
            {targets.length === 0 ? null : <Separator />}
            <Item
              data-testid="task-move-to-person"
              onSelect={() => openRequest(requestTarget)}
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
}): ReactNode {
  const { Item } = props;
  const { viewerId, request, sending } = useSendTaskMoveRequest(
    props.target,
    props.target.taskTitle,
    null,
  );
  return (
    <Item disabled={sending} onSelect={() => request(viewerId)}>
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
