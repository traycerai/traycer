import { useAuthStore } from "@/stores/auth/auth-store";
import { useContext, type ReactNode } from "react";
import {
  TaskEnvironmentContext,
  type TaskHome,
} from "@/components/environments/task-environment-context";
import { environmentLabel } from "@/components/environments/environment-view";
import { Move, UserRound } from "lucide-react";
import { moveDestinations } from "./environment-move-disclosure";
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

function moveMenuOptions(menu: OpenTaskMoveMenu | undefined) {
  const { current, launch, inBackground } = menu ?? LIST_ROW;
  return {
    current,
    launch,
    background: inBackground ? { inBackground: true as const } : {},
  };
}

interface TaskMoveMenuProps {
  readonly openTask?: OpenTaskMoveMenu;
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
  if (!source) {
    const { teamId } = props.source;
    const canMoveFromDefault = directory.joined.some(
      (row) =>
        row.isDefault &&
        (teamId === null
          ? row.personal
          : !row.personal && row.ownerId === teamId) &&
        row.capabilities.includes("moveTaskOut"),
    );
    if (!canMoveFromDefault) return null;
    return <LegacyTaskMoveSubmenu {...props} joined={directory.joined} />;
  }
  return (
    <EnvironmentMoveMenu {...props} home={source} joined={directory.joined} />
  );
}

function personalDefault(homes: readonly TaskHome[]) {
  return homes.find((row) => row.personal && row.isDefault)?.id;
}

function EnvironmentMoveMenu(
  props: TaskMoveMenuProps & { home: TaskHome; joined: readonly TaskHome[] },
): ReactNode {
  const { home: source } = props;
  const { current, launch, background } = moveMenuOptions(props.openTask);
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
          ...background,
          environmentId: source.id,
          teamName: source.owner,
          sourceEnvironmentId: source.id,
        }
      : null;
  const personalDestinationId = request
    ? personalDefault(props.joined)
    : undefined;
  const destinations = moveDestinations(
    props.joined,
    source,
    personalDestinationId,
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
        disabled={!current || !source.capabilities.includes("moveTaskOut")}
      >
        <Move />
        Move to…
      </SubTrigger>
      <SubContent className="pointer-coarse:[&_[role=menuitem]]:min-h-12">
        {request ? (
          <>
            <Item
              data-testid="task-move-to-person"
              onSelect={() => launch(() => openRequest(request))}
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
                ...background,
                environmentId: row.id,
                teamName: row.owner,
                sourceEnvironmentId: source.id,
                personalDestinationId,
              };
              launch(() => open(target));
            }}
          >
            {environmentLabel(row)}
          </Item>
        ))}
      </SubContent>
    </Sub>
  );
}

function LegacyTaskMoveSubmenu(
  props: TaskMoveMenuProps & { joined?: readonly TaskHome[] },
): ReactNode {
  const { source, joined } = props;
  const { current, launch, background } = moveMenuOptions(props.openTask);
  // Decided from the row at first paint; the seats and the server's answer
  // only take the item away or enable it.
  const rowAllows = rowAllowsTaskMove(source);
  const teams = useTaskMoveTeams(rowAllows);
  const { targets, toPerson, offered } = taskMoveOfferForSource(
    source,
    joined
      ? {
          ...teams,
          targets: teams.targets.filter((team) =>
            joined.some(
              (row) =>
                !row.personal &&
                row.isDefault &&
                row.id === team.environmentId &&
                row.ownerId === team.teamId &&
                row.role === "Editor" &&
                row.capabilities.includes("moveTaskIn"),
            ),
          ),
        }
      : teams,
  );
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
          ...background,
          environmentId: toPerson.environmentId,
          teamName: toPerson.name,
        };
  const { Sub, SubTrigger, SubContent, Label, Item, Separator } =
    MENU_PARTS[props.dropdown ? "dropdown" : "context"];
  return (
    <Sub>
      <SubTrigger
        data-testid="task-move-menu"
        disabled={!current || available !== true}
      >
        <Move />
        Move to…
      </SubTrigger>
      <SubContent className="pointer-coarse:[&_[role=menuitem]]:min-h-12">
        {requestTarget === null ? null : (
          <>
            <Label>You</Label>
            <Item
              onSelect={() =>
                launch(() =>
                  openRequest({ ...requestTarget, preselectSelf: true }),
                )
              }
            >
              <UserRound />
              Personal
            </Item>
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
                  ...background,
                  environmentId: team.environmentId,
                  teamName: team.name,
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
