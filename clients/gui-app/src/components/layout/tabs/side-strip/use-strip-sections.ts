import {
  ArchivedNotificationChatsContext,
  taskIncludesOutcome,
  type ArchivedNotificationChats,
} from "@/stores/notifications/archived-notification-chats";
import { useFixedSystemItems } from "./fixed-system-items";
import { useContext, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { shallow } from "zustand/shallow";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import { SAMPLE_NEEDS_YOU_ROW } from "@/components/sample-workspace/sample-workspace-scene";
import { useNotificationIndicatorsSnapshot } from "@/components/notifications/notification-indicator-context";
import { useAccountActivityCoverage } from "@/hooks/agent/use-account-activity-coverage";
import { useEpicWaitingReasons } from "@/hooks/epic/use-epic-activity-status";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import type { HighlightUnread } from "@/lib/layout/layout-arrangement";
import { useArrangementValue } from "@/lib/layout-overrides";
import { notificationEntityFromPayload } from "@/lib/notifications";
import {
  getEpicAgentActivityWithFleetCarry,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  useMergedNotificationRows,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import type { NeedsYouItem } from "@/stores/notifications/needs-you-items";
import {
  selectNotificationIndicatorState,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";
import { withWaitingIndicator } from "../tab-waiting";
import { sideTabLiveAgentsOf } from "./side-tab-live-agents";
import {
  stripEpicIdsOf,
  stripItemTabsOf,
  type StripItemsSource,
} from "./strip-item-tabs";
import { StripNeedsYouContext } from "./strip-needs-you-context";
import {
  groupEntriesBySection,
  moreUrgentSection,
  promptEntriesOf,
  stripTaskRowOf,
  type ReviewOutcome,
  type ReviewTimes,
  type StripSectionGroup,
  type StripTabEntry,
} from "./strip-sections";

const NO_ITEMS: ReadonlyArray<NeedsYouItem> = [];
const NO_REVIEW_TIMES: ReviewTimes = { done: null, failed: null };

const OUTCOME_OF_SEVERITY: Readonly<
  Partial<Record<HostNotificationSeverity, ReviewOutcome>>
> = { done: "done", failure: "failed" };

/**
 * Per task, the time of the latest unread notification row of each outcome:
 * the moment a task in To review finished. Under "worth-reading" a skippable
 * completion gives no time, unless the task's `unreadWorthReading` is unknown:
 * the task then stands out, and no row can be ruled out as the reason.
 */
function latestUnreadTimesOf(
  rows: ReadonlyArray<MergedNotificationRow>,
  highlightUnread: HighlightUnread,
  epicIndicators: SurfaceNotificationIndicators["epics"],
  archived: ArchivedNotificationChats,
): Readonly<Record<ReviewOutcome, ReadonlyMap<string, number>>> {
  const latest: Record<ReviewOutcome, Map<string, number>> = {
    done: new Map(),
    failed: new Map(),
  };
  for (const row of rows) {
    const outcome = OUTCOME_OF_SEVERITY[row.severity];
    const entity = notificationEntityFromPayload(row.payload);
    const epicId = entity?.epicId;
    if (row.readAt !== null || outcome === undefined || epicId === undefined) {
      continue;
    }
    if (!taskIncludesOutcome(archived, epicId, entity?.chatId, row)) continue;
    if (
      highlightUnread === "worth-reading" &&
      outcome === "done" &&
      row.skippable === true &&
      epicIndicators[epicId]?.unreadWorthReading !== null
    ) {
      continue;
    }
    latest[outcome].set(
      epicId,
      Math.max(latest[outcome].get(epicId) ?? row.createdAt, row.createdAt),
    );
  }
  return latest;
}

/**
 * The strip's entries grouped into the Activity view's sections, in the order
 * Needs you, To review, Working, Idle; a section with nothing in it is left
 * out. Inside a section the entries keep the user's tab order, a split pair is
 * one entry in the section of its more urgent half, and a task that is waiting
 * on the person but has no tab in the strip follows the strip's own entries in
 * Needs you. The layout editor's sample tab is a Needs you row, so the editor
 * shows a section. Read it under the strip's `StripNeedsYouScope` and
 * `TabStripIndicatorScope`.
 *
 * A task's section comes from the indicator its row draws: the strip's
 * notification indicators merged with its warm session's own waiting reason
 * (`withWaitingIndicator`, as `useStripTabItem` does), so a row that shows an
 * Approve or Reply chip is in Needs you.
 */
export function useStripSections(
  controller: StripItemsSource,
): ReadonlyArray<StripSectionGroup> {
  const { headerItemIds, layoutItems, tabs } = controller;
  const { byEpic, rowless } = useContext(StripNeedsYouContext);
  const indicators = useNotificationIndicatorsSnapshot();
  const archived = useContext(ArchivedNotificationChatsContext);
  const highlightUnread = useArrangementValue("highlightUnread");
  const localRows = useAppLocalNotificationsStore((state) => state.byId);
  const coverage = useAccountActivityCoverage();
  const notificationRows = useMergedNotificationRows();
  const fixedSystemItems = useFixedSystemItems();
  const stripItems = useMemo(
    () =>
      stripItemTabsOf({ headerItemIds, layoutItems, tabs }).filter(
        (item) => !fixedSystemItems.has(item.itemId),
      ),
    [fixedSystemItems, headerItemIds, layoutItems, tabs],
  );
  // The waiting-reason subscriptions are keyed on the ids' identity, which
  // holds until they or their order change, though any tab's change rebuilds
  // the strip's items.
  const derivedEpicIds = useMemo(
    () => [...stripEpicIdsOf(stripItems)],
    [stripItems],
  );
  const epicIds = useStableValue(derivedEpicIds, shallow);
  const activityByEpic = useAgentActivityStore(
    useShallow(
      () =>
        new Map(
          epicIds.map((id) => [id, getEpicAgentActivityWithFleetCarry(id)]),
        ),
    ),
  );
  const waitingByEpic = useEpicWaitingReasons(epicIds);
  const unreadTimes = useMemo(
    () =>
      latestUnreadTimesOf(
        notificationRows,
        highlightUnread,
        indicators.epics,
        archived,
      ),
    [notificationRows, highlightUnread, indicators.epics, archived],
  );
  return useMemo(() => {
    const entries = stripItems.map((item): StripTabEntry => {
      const members = item.tabs.map((tab) => {
        const epicId = tab.kind === "epic" ? tab.epicId : null;
        if (tab.kind === "sample-workspace") {
          return { tab, row: SAMPLE_NEEDS_YOU_ROW };
        }
        return {
          tab,
          row: stripTaskRowOf({
            indicator: withWaitingIndicator(
              selectNotificationIndicatorState(
                { byId: localRows },
                { epicId: epicId ?? tab.id },
                null,
                { indicators, highlightUnread, archived },
              ),
              epicId === null ? null : (waitingByEpic.get(epicId) ?? null),
            ),
            agents: sideTabLiveAgentsOf(
              (epicId === null ? undefined : activityByEpic.get(epicId)) ??
                EMPTY_EPIC_AGENT_ACTIVITY,
              coverage,
            ),
            needsYou:
              epicId === null ? NO_ITEMS : (byEpic.get(epicId) ?? NO_ITEMS),
            reviewTimes:
              epicId === null
                ? NO_REVIEW_TIMES
                : {
                    done: unreadTimes.done.get(epicId) ?? null,
                    failed: unreadTimes.failed.get(epicId) ?? null,
                  },
          }),
        };
      });
      return {
        kind: "tabs",
        itemId: item.itemId,
        stripIndex: item.stripIndex,
        section: members
          .map((member) => member.row.section)
          .reduce(moreUrgentSection),
        members,
      };
    });
    return groupEntriesBySection([...entries, ...promptEntriesOf(rowless)]);
  }, [
    stripItems,
    localRows,
    indicators,
    archived,
    highlightUnread,
    activityByEpic,
    waitingByEpic,
    coverage,
    byEpic,
    rowless,
    unreadTimes,
  ]);
}
