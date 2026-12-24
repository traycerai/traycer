import type { ReactNode } from "react";
import { TaskAvatarSheetMenu } from "@/components/task-bots/task-avatar-sheet-menu";
import { TaskTypeMenu } from "@/components/task-bots/task-type-menu";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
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
  /** Whether the menu offers the task's Type, which a sidebar row's does not. */
  readonly includeType: boolean;
  /** Whether the read that says if the person may change the task failed. */
  readonly rightsUnknown: boolean;
}) {
  const isDropdown = props.dropdown === true;
  const MenuSeparator = isDropdown
    ? DropdownMenuSeparator
    : ContextMenuSeparator;
  const organization = useOrganization();
  const hasView = useOrganizationView((view) => view !== undefined, Object.is);
  const moving = useTaskMoveFreeze(props.taskId) !== null;
  const isMobile = useIsMobileViewport();
  const showType = props.includeType;
  const showLabels = organization !== null && hasView;
  const showUpdatePrompt =
    organization !== null && !hasView && organization.hostSupport === false;
  const hasOrganizationEntry = showLabels || showUpdatePrompt;
  if (!showType && !hasOrganizationEntry) return null;
  // A row's context menu goes on with its own items below these; the "⋯"
  // dropdown holds these alone, and a divider would end it.
  const trailingSeparator = isDropdown ? null : <MenuSeparator />;
  const labelsEntry = organizationLabelsEntry({
    props,
    isDropdown,
    moving,
    showLabels,
    showUpdatePrompt,
  });
  return (
    <>
      {showType ? (
        <>
          <TaskTypeMenu
            taskId={props.taskId}
            canEdit={props.canEdit}
            dropdown={isDropdown}
          />
          <TaskAvatarSheetMenu
            taskId={props.taskId}
            canEdit={props.canEdit}
            dropdown={isDropdown}
          />
        </>
      ) : null}
      {showType && hasOrganizationEntry && isMobile ? <MenuSeparator /> : null}
      {labelsEntry}
      {trailingSeparator}
    </>
  );
}

function organizationLabelsEntry(input: {
  readonly props: {
    readonly taskId: string;
    readonly canEdit: boolean;
    readonly title: string | undefined;
    readonly poolLabelFallback?: boolean;
    readonly rightsUnknown: boolean;
  };
  readonly isDropdown: boolean;
  readonly moving: boolean;
  readonly showLabels: boolean;
  readonly showUpdatePrompt: boolean;
}): ReactNode {
  const MenuItem = input.isDropdown ? DropdownMenuItem : ContextMenuItem;
  if (input.showLabels) {
    return input.moving ? (
      <MenuItem disabled>
        <Tag />
        Labels · {TASK_MOVING_REASON}
      </MenuItem>
    ) : (
      <TaskLabelsSubmenu
        taskId={input.props.taskId}
        canEdit={input.props.canEdit}
        title={input.props.title}
        dropdown={input.isDropdown}
        poolLabelFallback={input.props.poolLabelFallback === true}
        rightsUnknown={input.props.rightsUnknown}
      />
    );
  }
  if (!input.showUpdatePrompt) return null;
  return (
    <MenuItem disabled>
      <Tag />
      Update this device to organize tasks
    </MenuItem>
  );
}

export function TaskOrganizationDropdown(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly title: string;
  readonly moveSource: TaskMoveSource;
}) {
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
          includeType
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
        includeType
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
