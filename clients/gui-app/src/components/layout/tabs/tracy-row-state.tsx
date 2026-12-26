import { ArchivedNotificationChatsContext } from "@/stores/notifications/archived-notification-chats";
import { useContext, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  useEpicActivityStatus,
  useEpicWaitingReason,
  type EpicActivityStatus,
} from "@/hooks/epic/use-epic-activity-status";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import { useArrangementValue } from "@/lib/layout-overrides";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  notificationIndicatorStateOf,
  selectUnreadLocalFailures,
  type NotificationIndicatorState,
} from "@/stores/notifications/notification-indicator-state";
import type { SideTabLiveAgents } from "./side-strip/agent-meter";
import type { TaskCounts } from "./side-strip/count-ping";
import { useSideTabLiveAgents } from "./side-strip/side-tab-live-agents";
import type { SideTabRowStatus } from "./side-strip/side-tab-row";
import { taskStatusOf } from "./side-strip/strip-section-row";
import { FLAGGED_FAILURE } from "./side-strip/task-failures";
import { useTaskNeedsYouReading } from "./side-strip/task-needs-you-reading";
import { withWaitingIndicator } from "./tab-waiting";

const NO_CHAT_IDS: ReadonlyArray<string> = [];

/** What Tracy's row says of its task: the readings a task's own row draws. */
export interface TracyRowState {
  readonly indicator: NotificationIndicatorState;
  readonly activityStatus: EpicActivityStatus;
  readonly agents: SideTabLiveAgents;
  readonly counts: TaskCounts;
}

/** Asks for its own indicators: the row stands with no tab open, outside the strip's scopes. */
export function useTracyRowState(epicId: string): TracyRowState {
  const epicIds = useMemo(() => [epicId], [epicId]);
  const indicators = useNotificationIndicators({
    hostId: null,
    epicIds,
    chatIds: NO_CHAT_IDS,
    enabled: true,
  });
  const archived = useContext(ArchivedNotificationChatsContext);
  const localFailures = useAppLocalNotificationsStore(
    useShallow((state) =>
      selectUnreadLocalFailures(
        { byId: state.byId, archived },
        { epicId },
        null,
      ),
    ),
  );
  const indicator = withWaitingIndicator(
    notificationIndicatorStateOf(localFailures, { epicId }, null, {
      indicators,
      highlightUnread: useArrangementValue("highlightUnread"),
    }),
    useEpicWaitingReason(epicId),
  );
  const activityStatus = useEpicActivityStatus(epicId);
  const agents = useSideTabLiveAgents(epicId);
  const needsYou = useTaskNeedsYouReading(epicId, indicator);
  const failed = hasUnreadNonTerminalFailure(indicator)
    ? FLAGGED_FAILURE
    : null;
  return { indicator, activityStatus, agents, counts: { needsYou, failed } };
}

/** The row's trailing status: a task row's, or the spinner while Tracy opens. */
export function tracyRowStatusOf(
  epicId: string,
  state: TracyRowState,
  isPending: boolean,
): SideTabRowStatus | null {
  if (isPending) {
    return {
      node: (
        <AgentSpinningDots
          className="size-3.5"
          testId="tracy-opening"
          variant="dots2"
          tone="muted"
        />
      ),
      yieldsToClose: false,
    };
  }
  return taskStatusOf({
    row: null,
    tabId: epicId,
    indicator: state.indicator,
    agents: state.agents,
    needsYou: state.counts.needsYou,
    failed: state.counts.failed,
    activityStatus: state.activityStatus,
    titleGenerating: false,
    group: null,
    half: false,
  });
}
