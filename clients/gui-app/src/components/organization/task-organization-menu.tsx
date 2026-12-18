import { TaskLabelsSubmenu } from "./task-labels-submenu";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { TASK_MOVING_REASON } from "@/lib/task-move/task-move-progress";
import {
  TaskMoveSubmenu,
  type TaskMoveSource,
} from "@/components/task-move/task-move-submenu";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { MoreHorizontal, Tag } from "lucide-react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  useOrganization,
  useOrganizationView,
} from "@/hooks/organization/organization-context";

export function TaskOrganizationMenu(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly title: string | undefined;
  readonly dropdown?: boolean;
  readonly poolLabelFallback?: boolean;
  /** Whether the read that says if the person may change the task failed. */
  readonly rightsUnknown: boolean;
}) {
  const MenuItem = props.dropdown ? DropdownMenuItem : ContextMenuItem;
  const MenuSeparator = props.dropdown
    ? DropdownMenuSeparator
    : ContextMenuSeparator;
  const organization = useOrganization();
  const hasView = useOrganizationView((view) => view !== undefined, Object.is);
  const moving = useTaskMoveFreeze(props.taskId) !== null;
  // A row's context menu goes on with its own items below these; the "⋯"
  // dropdown holds these alone, and a divider would end it.
  const trailingSeparator = props.dropdown === true ? null : <MenuSeparator />;
  if (organization === null) return null;
  // A host that has answered and does not have the RPC is the one case worth
  // saying out loud. Everything else - no handshake yet, a readiness flap, a
  // momentary loss of cloud authorization - keeps the account's cached labels
  // on screen and only stops them being changed.
  if (!hasView)
    return organization.hostSupport === false ? (
      <>
        <MenuItem disabled>
          <Tag />
          Update this device to organize tasks
        </MenuItem>
        {trailingSeparator}
      </>
    ) : null;
  if (moving)
    return (
      <>
        <MenuItem disabled>
          <Tag />
          Labels · {TASK_MOVING_REASON}
        </MenuItem>
        {trailingSeparator}
      </>
    );
  return (
    <>
      <TaskLabelsSubmenu
        taskId={props.taskId}
        canEdit={props.canEdit}
        title={props.title}
        dropdown={props.dropdown === true}
        poolLabelFallback={props.poolLabelFallback === true}
        rightsUnknown={props.rightsUnknown}
      />
      {trailingSeparator}
    </>
  );
}

export function TaskOrganizationDropdown(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly title: string;
  readonly moveSource: TaskMoveSource;
}) {
  const organization = useOrganization();
  const hasView = useOrganizationView((view) => view !== undefined, Object.is);
  // The same availability question the menu inside answers, asked the same
  // way. Hiding the trigger on `supported` alone threw away everything that
  // change was for: a readiness or authorization flap would take the
  // account's cached labels off screen, and a host too old for the RPC
  // would show nothing at all rather than saying so. The trigger appears
  // when the menu has something to put behind it, and not otherwise.
  if (organization === null) return null;
  if (!hasView && organization.hostSupport !== false) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Organize ${props.title}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max min-w-40">
        <TaskMoveSubmenu
          taskId={props.taskId}
          title={props.title}
          source={props.moveSource}
          dropdown
        />
        <TaskOrganizationMenu
          taskId={props.taskId}
          canEdit={props.canEdit}
          title={props.title}
          dropdown
          rightsUnknown={false}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function HistoryTaskOrganizationMenu({
  item,
  canEdit,
}: {
  readonly item: HistoryItem;
  readonly canEdit: boolean;
}) {
  if (item.taskType === "phase" || item.isLocalHome || item.isPreservedOrphan)
    return null;
  return (
    <>
      <TaskMoveSubmenu
        taskId={item.epicId}
        title={item.title}
        source={moveSourceOf(item)}
        dropdown={false}
      />
      <TaskOrganizationMenu
        taskId={item.epicId}
        canEdit={canEdit}
        title={item.title}
        rightsUnknown={false}
      />
    </>
  );
}

export function HistoryOrganizationDropdown({
  item,
  canEdit,
}: {
  readonly item: HistoryItem;
  readonly canEdit: boolean;
}) {
  if (item.taskType === "phase" || item.isLocalHome || item.isPreservedOrphan)
    return null;
  return (
    <TaskOrganizationDropdown
      taskId={item.epicId}
      canEdit={canEdit}
      title={item.title}
      moveSource={moveSourceOf(item)}
    />
  );
}

function moveSourceOf(item: HistoryItem): TaskMoveSource {
  return {
    teamId: item.teamId ?? null,
    permissionRole: item.permissionRole,
  };
}
