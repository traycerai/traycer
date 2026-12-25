import type { EpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import type { SideTabLiveAgents } from "./agent-meter";
import type { SideRowSection, SideTabRowStatus } from "./side-tab-row";
import { withoutPillStates } from "./pill-owned-states";
import { sideTabStatusOf } from "./side-tab-status";
import type { TaskFailures } from "./task-failures";
import type { NeedsYouReading } from "./task-needs-you-counts";
import { SideTabStatusGlyph } from "./side-tab-status-glyph";
import {
  NeedsYouDetail,
  SectionTime,
  ToReviewDetail,
} from "./strip-section-detail";
import {
  needsYouRowOf,
  type NeedsYouRow,
  type StripTaskRow,
  type ToReviewRow,
} from "./strip-sections";
import { stripGroupSays, type StripTaskGroup } from "./strip-task-group";

/**
 * The Needs you line a task's row draws: its requests, less those its expanded
 * agents below say themselves, or `null` when they say them all.
 */
export function needsYouLineOf(
  row: NeedsYouRow,
  group: StripTaskGroup | null,
): NeedsYouRow | null {
  const undrawn = group?.undrawnNeedsYou ?? null;
  if (undrawn === null) return row;
  return undrawn.length === 0 ? null : needsYouRowOf(undrawn, row.reason);
}

/**
 * How a section styles a row: a Needs you or failed To review row is a
 * two-line row, a Working row one line, an Idle row one line of muted text.
 * An unread reply's To review row is one line: its bold title says it. An
 * expanded Needs you row whose agents below say every request is one line
 * too. A split pair's half draws no second line: its pair's row carries that.
 * No section makes a title bold; only an unread reply does.
 */
export function sectionStyleOf(
  row: StripTaskRow,
  half: boolean,
  group: StripTaskGroup | null,
): SideRowSection {
  switch (row.section) {
    case "needs-you": {
      const line = half ? null : needsYouLineOf(row, group);
      return {
        title: "normal",
        detail: line === null ? null : <NeedsYouDetail row={line} />,
      };
    }
    case "to-review":
      return {
        title: "normal",
        detail:
          half || row.outcome === "done" ? null : <ToReviewDetail row={row} />,
      };
    case "working":
      return { title: "normal", detail: null };
    case "idle":
      return { title: "muted", detail: null };
  }
}

/** The row when it is a two-line one (Needs you, To review), else `null`. */
export function twoLineRowOf(
  row: StripTaskRow | null,
): NeedsYouRow | ToReviewRow | null {
  return row?.section === "needs-you" || row?.section === "to-review"
    ? row
    : null;
}

/**
 * The trailing status of a two-line row: the time since the request or the
 * finish. It stays when the row is hovered, and the close joins after it.
 * `null` when there is nothing to show (a Needs you row with no loaded prompt
 * has no wait).
 */
export function twoLineStatusOf(
  row: NeedsYouRow | ToReviewRow,
): SideTabRowStatus | null {
  const since = row.section === "needs-you" ? row.createdAt : row.at;
  if (since === null) return null;
  return {
    yieldsToClose: false,
    node: (
      <SectionTime
        since={since}
        needsYou={row.section === "needs-you"}
        className={undefined}
      />
    ),
  };
}

/** A row with nothing of its own to say once its every bot and thread is drawn. */
function leftToRows(input: {
  readonly needsYou: NeedsYouReading | null;
  readonly failed: TaskFailures | null;
  readonly titleGenerating: boolean;
  readonly group: StripTaskGroup | null;
}): boolean {
  return (
    stripGroupSays(input.group).working &&
    input.needsYou === null &&
    input.failed === null &&
    !input.titleGenerating
  );
}

/**
 * A task row's one trailing status. In the Activity view (`row` set) a Needs
 * you or To review row says what a chip would on its second line, so its
 * trailing edge is the time; a Working or Idle row draws the glyph or the
 * meter, and the meter yields to the close as a glyph does. While its agents
 * are drawn under it, a Working or Idle row draws neither: they show those
 * states themselves, so it keeps only a title still generating. A list with no
 * sections (`row` null) draws the chip, meter or glyph of the flush-title row. A split
 * pair's half has room for its compact glyph alone (the spinner, the needs-you
 * dot, the failed glyph); a chip's words are its card's and its pair's second
 * line's. No status draws the done mark: the row's bold title says an unread
 * reply.
 */
export function taskStatusOf(input: {
  readonly row: StripTaskRow | null;
  readonly tabId: string;
  readonly indicator: NotificationIndicatorState;
  readonly agents: SideTabLiveAgents;
  /** The row's amber reading; `null` for none. */
  readonly needsYou: NeedsYouReading | null;
  /** The row's one failure reading; `null` for none. */
  readonly failed: TaskFailures | null;
  readonly activityStatus: EpicActivityStatus;
  readonly titleGenerating: boolean;
  /** The agents drawn under the row, which say their own states and waits. */
  readonly group: StripTaskGroup | null;
  readonly half: boolean;
}): SideTabRowStatus | null {
  const { row, tabId } = input;
  const seen = input.indicator.unreadDone
    ? { ...input.indicator, unreadDone: false }
    : input.indicator;
  // A plain row's pills own its requests and its unread failure, so its
  // glyph and meter leave them out, and a late bit cannot outlive the pill.
  const indicator =
    row === null && !input.half ? withoutPillStates(seen) : seen;
  const glyph = (
    <SideTabStatusGlyph
      tabId={tabId}
      indicatorState={indicator}
      activityStatus={input.activityStatus}
      titleGenerating={input.titleGenerating}
    />
  );
  if (input.half) return { yieldsToClose: true, node: glyph };
  const twoLine = twoLineRowOf(row);
  if (twoLine !== null) {
    return twoLineStatusOf(
      twoLine.section === "needs-you"
        ? // The oldest request no agent row below holds; none when they hold all.
          (needsYouLineOf(twoLine, input.group) ?? {
            ...twoLine,
            createdAt: null,
          })
        : twoLine,
    );
  }
  const drawn = input.group?.rows ?? [];
  if (row !== null && drawn.length > 0 && !input.titleGenerating) return null;
  if (row === null && leftToRows(input)) return null;
  return sideTabStatusOf({
    indicator,
    agents: input.agents,
    needsYou: input.needsYou,
    failed: input.failed,
    meterYields: row !== null,
    glyph,
  });
}
