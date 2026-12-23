import type { ReactNode } from "react";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import { SideTabMeter, type SideTabLiveAgents } from "./agent-meter";
import { railBadgeOf } from "./rail-badge-kind";
import type { SideTabRowStatus } from "./side-tab-row";
import { TaskCountPings } from "./count-ping";
import type { TaskFailures } from "./task-failures";
import type { NeedsYouReading } from "./task-needs-you-counts";
import { sideTabAgentsAreFloor } from "./side-tab-live-agents";

/**
 * The one status a task row's trailing edge shows, the first of these that
 * holds: the desktop task row's pings, amber with how many conversations wait
 * on the person and red with the row's one failure reading (counted for a
 * task open here, else one, saying "Failed"), several live agents or a floor
 * (the meter), and
 * then the shared glyph for everything below (running, background, done,
 * terminal failure, generating), which draws nothing for an idle task. The
 * caller leaves an unread reply out of the glyph's indicator: the row's bold
 * title says it. The
 * glyph is the one that yields its place to the close; a chip and the meter
 * stay, except on the Activity view's one-line rows (`meterYields`), where the
 * meter yields too.
 */
export function sideTabStatusOf(input: {
  readonly indicator: NotificationIndicatorState;
  readonly agents: SideTabLiveAgents;
  /** The row's amber reading (`useTaskNeedsYouReading`); `null` for none. */
  readonly needsYou: NeedsYouReading | null;
  /** The row's one failure reading (`TaskFailedRead`); `null` for none. */
  readonly failed: TaskFailures | null;
  /** The meter gives its place to the close, as a glyph does. */
  readonly meterYields: boolean;
  readonly glyph: ReactNode;
}): SideTabRowStatus {
  const { indicator, agents, needsYou, failed } = input;
  if (needsYou !== null || failed !== null) {
    return {
      yieldsToClose: false,
      node: (
        <span className="flex shrink-0 items-center gap-1.5">
          <TaskCountPings
            needsYou={needsYou}
            failed={failed}
            dotOnly={false}
            testIdPrefix="side-tab"
          />
        </span>
      ),
    };
  }
  const several =
    agents.turn + agents.background > 1 || sideTabAgentsAreFloor(agents);
  if (several) {
    const badge = railBadgeOf(indicator);
    return {
      yieldsToClose: input.meterYields,
      node: (
        <SideTabMeter
          agents={agents}
          // An unread reply is the row's bold title, not a pip.
          attention={badge === "unread" ? null : badge}
          size="row"
        />
      ),
    };
  }
  return { yieldsToClose: true, node: input.glyph };
}
