import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { NotificationIndicatorIcon } from "@/components/notifications/notification-indicator-icon";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import type { EpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import type { TabIcon } from "@/stores/tabs/types";

/** Paints the tab's icon under its resolved activity and notification state. */
export function TabLeadingIcon(props: {
  readonly icon: TabIcon | null;
  readonly titleGenerationPending: boolean;
  readonly activityStatus: EpicActivityStatus;
  readonly indicatorState: NotificationIndicatorState;
  readonly tabId: string;
  /** The status in the icon's slot, or as the dot a task row's end draws. */
  readonly presentation: "glyph" | "dot";
}) {
  let defaultIcon: React.ReactNode = null;
  if (props.titleGenerationPending) {
    defaultIcon = (
      <AgentSpinningDots
        className="size-3.5"
        testId={`header-tab-title-generating-${props.tabId}`}
        variant="dots2"
        tone="muted"
      />
    );
  } else if (props.icon !== null) {
    const Icon = props.icon;
    defaultIcon = <Icon className="size-3.5 shrink-0" />;
  }
  return (
    <span
      data-slot="tab-status-icon"
      className="inline-flex size-3.5 shrink-0 items-center justify-center"
    >
      <NotificationIndicatorIcon
        state={props.indicatorState}
        running={props.activityStatus === "idle" ? false : props.activityStatus}
        // An EPIC-level rollup over however many machines its agents sit on,
        // so there is no single host whose coverage could be asked about. The
        // per-agent rows inside the epic are where an unserved plane is
        // reported.
        activityCoverage="indeterminate"
        subjectId={props.tabId}
        testIdPrefix="header-tab"
        className="text-muted-foreground"
        style={undefined}
        runningTitle="Task activity in progress"
        defaultIcon={defaultIcon}
        agentSurface="gui"
        presentation={props.presentation}
      />
    </span>
  );
}
