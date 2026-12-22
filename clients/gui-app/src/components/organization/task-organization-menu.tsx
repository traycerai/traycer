import type { ReactNode } from "react";
import { TaskTypeMenu } from "@/components/task-bots/task-type-menu";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { TaskLabelsSubmenu } from "./task-labels-submenu";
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
  const MenuItem = props.dropdown ? DropdownMenuItem : ContextMenuItem;
  const MenuSeparator = props.dropdown
    ? DropdownMenuSeparator
    : ContextMenuSeparator;
  const organization = useOrganization();
  const hasView = useOrganizationView((view) => view !== undefined, Object.is);
  const isMobile = useIsMobileViewport();
  const showType = props.includeType;
  const showLabels = organization !== null && hasView;
  const showUpdatePrompt =
    organization !== null && !hasView && organization.hostSupport === false;
  const hasOrganizationEntry = showLabels || showUpdatePrompt;
  if (!showType && !hasOrganizationEntry) return null;
  // A row's context menu goes on with its own items below these; the "⋯"
  // dropdown holds these alone, and a divider would end it.
  const trailingSeparator = props.dropdown === true ? null : <MenuSeparator />;
  let labelsEntry: ReactNode = null;
  if (showLabels) {
    labelsEntry = (
      <TaskLabelsSubmenu
        taskId={props.taskId}
        canEdit={props.canEdit}
        title={props.title}
        dropdown={props.dropdown === true}
        poolLabelFallback={props.poolLabelFallback === true}
        rightsUnknown={props.rightsUnknown}
      />
    );
  } else if (showUpdatePrompt) {
    labelsEntry = (
      <MenuItem disabled>
        <Tag />
        Update this device to organize tasks
      </MenuItem>
    );
  }
  return (
    <>
      {showType ? (
        <TaskTypeMenu
          taskId={props.taskId}
          canEdit={props.canEdit}
          dropdown={props.dropdown === true}
        />
      ) : null}
      {showType && hasOrganizationEntry && isMobile ? <MenuSeparator /> : null}
      {labelsEntry}
      {trailingSeparator}
    </>
  );
}

export function TaskOrganizationDropdown(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly title: string;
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
        <TaskOrganizationMenu
          {...props}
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
    <TaskOrganizationMenu
      taskId={item.epicId}
      canEdit={canEdit}
      title={item.title}
      includeType
      rightsUnknown={false}
    />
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
    />
  );
}
