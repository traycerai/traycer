import type { ReactNode } from "react";
import type { EpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import { TabLeadingIcon } from "../tab-leading-icon";

/**
 * A task's status as the dot the desktop's tabs draw (running, background,
 * done, a failure, a request), or the spinner while its title generates, and
 * nothing at all when the task is idle: it collapses, so an idle active row
 * keeps no gap before its close.
 */
export function SideTabStatusGlyph(props: {
  readonly tabId: string;
  readonly indicatorState: NotificationIndicatorState;
  readonly activityStatus: EpicActivityStatus;
  readonly titleGenerating: boolean;
}): ReactNode {
  return (
    <span className="flex has-[[data-slot=tab-status-icon]:empty]:hidden">
      <TabLeadingIcon
        icon={null}
        titleGenerationPending={props.titleGenerating}
        activityStatus={props.activityStatus}
        indicatorState={props.indicatorState}
        tabId={props.tabId}
        presentation="dot"
      />
    </span>
  );
}
