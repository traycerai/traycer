import type { ReactNode } from "react";
import { TaskAvatarSheetMenu } from "@/components/task-bots/task-avatar-sheet-menu";
import { TaskSpendLimitMenuItem } from "@/components/task-bots/task-spend-limit-menu-item";
import { TaskTypeMenu } from "@/components/task-bots/task-type-menu";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { TaskLabelsSubmenu } from "./task-labels-submenu";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { TASK_MOVING_REASON } from "@/lib/task-move/task-move-progress";
import {
  TaskMoveSubmenu,
  type TaskMoveSource,
} from "@/components/task-move/task-move-submenu";
import { historyItemIsOrganizable } from "@/components/epics/history-row-facts";
import { useOpenTaskHistoryItem } from "@/components/layout/tabs/tab-task-rights";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Tag } from "lucide-react";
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
  const showType = !useIsAssistantTask(props.taskId) && props.includeType;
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
          <TaskSpendLimitMenuItem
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

export function HistoryTaskOrganizationMenu({
  item,
  canEdit,
  dropdown,
}: {
  readonly item: HistoryItem;
  readonly canEdit: boolean;
  /** Drawn in a dropdown menu rather than a context menu. */
  readonly dropdown: boolean;
}) {
  if (!historyItemIsOrganizable(item)) return null;
  return (
    <>
      <TaskMoveSubmenu
        taskId={item.epicId}
        title={item.title}
        source={moveSourceOf(item)}
        dropdown={dropdown}
      />
      <TaskOrganizationMenu
        taskId={item.epicId}
        canEdit={canEdit}
        title={item.title}
        dropdown={dropdown}
        includeType
        rightsUnknown={false}
      />
    </>
  );
}

/** History's "Move to…" in the menu of an open task, on screen or not. */
export function OpenTaskMoveSubmenu(props: {
  readonly epicId: string;
  /** The task's name where the menu opens, which a cached lookup can trail. */
  readonly title: string | null;
  /** Drawn in a dropdown menu rather than a context menu. */
  readonly dropdown: boolean;
  /** Leaves the task on screen alone when the move starts. */
  readonly inBackground: boolean;
  /** Runs what was chosen, for a menu that has to get out of its way first. */
  readonly launch: (open: () => void) => void;
}): ReactNode {
  const { item, current } = useOpenTaskHistoryItem(props.epicId);
  if (item === null || !historyItemIsOrganizable(item)) return null;
  return (
    <TaskMoveSubmenu
      taskId={props.epicId}
      title={props.title ?? item.title}
      source={moveSourceOf(item)}
      dropdown={props.dropdown}
      openTask={{
        current,
        inBackground: props.inBackground,
        launch: props.launch,
      }}
    />
  );
}

function moveSourceOf(item: HistoryItem): TaskMoveSource {
  return {
    teamId: item.teamId ?? null,
    permissionRole: item.permissionRole,
  };
}
