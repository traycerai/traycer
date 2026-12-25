import {
  FACTORY_DASHBOARD_REQUEST_NOTE_MAX,
  type FactoryDashboardNotice,
} from "@traycer/protocol/host/factory-dashboard";
import {
  changeDay,
  clauses,
  listed,
  quoted,
} from "@/lib/factory-dashboard/dashboard-words";

type NoticeItem = FactoryDashboardNotice["items"][number];
type NoticeAction = NoticeItem["action"];

/**
 * The one notice a tab shows: the newest the person has not dismissed that
 * is about it. A set that took a tab away shows on whatever tab is open, and
 * so does one about a tab that is gone. A removed tab that is back is no
 * longer news, so its part of the set is left out.
 */
export function noticeForTab(input: {
  /** Newest first. */
  readonly notices: readonly FactoryDashboardNotice[];
  readonly dismissed: ReadonlySet<string>;
  readonly tabIds: readonly string[];
  readonly openTabId: string;
}): FactoryDashboardNotice | null {
  const { dismissed, openTabId, tabIds } = input;
  const notices = input.notices.flatMap((notice) =>
    withoutTabsThatAreBack(notice, tabIds),
  );
  return (
    notices.find(
      (notice) =>
        !dismissed.has(notice.changeSetId) &&
        (notice.items.some(
          (item) => item.tabId === openTabId || removesTab(item),
        ) ||
          notice.items.every((item) => !tabIds.includes(item.tabId))),
    ) ?? null
  );
}

/** Empty when nothing else is left to say. A copied layout names no tab. */
function withoutTabsThatAreBack(
  notice: FactoryDashboardNotice,
  tabIds: readonly string[],
): readonly FactoryDashboardNotice[] {
  if (isCopiedLayout(notice)) return [notice];
  const items = notice.items.filter(
    (item) => !removesTab(item) || !tabIds.includes(item.tabId),
  );
  if (items.length === notice.items.length) return [notice];
  return items.length === 0 ? [] : [{ ...notice, items }];
}

/** The only change by a person that gets a notice: it was made elsewhere. */
export function isCopiedLayout(notice: FactoryDashboardNotice): boolean {
  return notice.actor.kind === "person";
}

function removesTab(item: NoticeItem): boolean {
  return item.action === "removed" && item.widgetId === null;
}

/**
 * Every part of a set, after the name of the agent that made it: "removed
 * the Usage tab, and added the chart “Cost per day” here on Dec 21. The rest
 * of Usage is no longer shown."
 */
export function noticeSentence(
  notice: FactoryDashboardNotice,
  openTabId: string,
): string {
  const groups = new Map<string, NoticeItem[]>();
  for (const item of notice.items) {
    const chartsTabId = item.widgetId === null ? null : item.tabId;
    const key = JSON.stringify([item.action, chartsTabId]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  // Only a set spread over tabs has to say where each chart is.
  const saysWhere = notice.items.some((item) => item.tabId !== openTabId);
  const parts = [...groups.values()].map((items) =>
    items[0].widgetId === null
      ? tabPart(items)
      : `${chartPart(items)}${saysWhere ? place(items[0], openTabId) : ""}`,
  );
  const said = `${clauses(parts)} on ${changeDay(notice.at)}.`;
  const rest = restOfRemovedTabs(notice.items);
  return rest === null ? said : `${said} ${rest}`;
}

const VERBS: Readonly<Record<NoticeAction, string>> = {
  added: "added",
  changed: "changed",
  hidden: "hid",
  renamed: "renamed",
  moved: "moved",
  removed: "removed",
  restored: "brought back",
};

function tabPart(items: readonly NoticeItem[]): string {
  const [{ action }] = items;
  const names = listed(items.map((item) => item.tabTitle));
  if (action === "renamed")
    return `${VERBS.renamed} ${items.length === 1 ? "a tab" : "tabs"} to ${names}`;
  return `${VERBS[action]} the ${names} tab${items.length === 1 ? "" : "s"}`;
}

function chartPart(items: readonly NoticeItem[]): string {
  const [{ action }] = items;
  const names = listed(
    items.map((item) => quoted(item.widgetTitle ?? "Untitled")),
  );
  return `${VERBS[action]} the chart${items.length === 1 ? "" : "s"} ${names}`;
}

function place(item: NoticeItem, openTabId: string): string {
  if (item.tabId === openTabId) return " here";
  return item.action === "added" || item.action === "moved"
    ? ` to ${item.tabTitle}`
    : ` on ${item.tabTitle}`;
}

function restOfRemovedTabs(items: readonly NoticeItem[]): string | null {
  const removed = items.filter(removesTab);
  if (removed.length === 0) return null;
  const names = listed(removed.map((item) => item.tabTitle));
  const kept = items.some(
    (item) =>
      item.widgetId !== null &&
      (item.action === "added" || item.action === "moved"),
  );
  return kept
    ? `The rest of ${names} is no longer shown.`
    : `What ${names} showed is no longer shown.`;
}

/** The one Undo of a set, which puts all of it back. */
export function undoLabel(notice: FactoryDashboardNotice): string {
  if (isCopiedLayout(notice)) return "Undo";
  switch (notice.items.length) {
    case 1:
      return "Undo";
    case 2:
      return "Undo both";
    default:
      return "Undo all";
  }
}

/** What a person asks an agent for when a set can no longer be undone. */
export function undoRequestNote(
  notice: FactoryDashboardNotice,
  /** `null` for one this person may not read. */
  agentName: string | null,
  openTabId: string,
): string {
  if (isCopiedLayout(notice))
    return `Put the dashboard back as it was before a layout was copied here from another task on ${changeDay(notice.at)}.`;
  const agent = agentName === null ? "an agent" : `agent ${agentName}`;
  const note = `Put back what ${agent} changed: it ${noticeSentence(notice, openTabId)}`;
  return note.length <= FACTORY_DASHBOARD_REQUEST_NOTE_MAX
    ? note
    : `Put back the ${notice.items.length} changes ${agent} made to the dashboard on ${changeDay(notice.at)}.`;
}

const LAST_CHANGE_VERBS: Readonly<Record<NoticeAction, string>> = {
  added: "Added",
  changed: "Changed",
  hidden: "Hidden",
  renamed: "Renamed",
  moved: "Moved",
  removed: "Removed",
  restored: "Brought back",
};

/** Who last touched a chart, from what the dashboard still remembers. */
export function lastChangeOfChart(
  notices: readonly FactoryDashboardNotice[],
  tabId: string,
  widgetId: string,
): { readonly notice: FactoryDashboardNotice; readonly did: string } | null {
  for (const notice of notices) {
    const item = notice.items.find(
      (entry) => entry.tabId === tabId && entry.widgetId === widgetId,
    );
    if (item === undefined) continue;
    return { notice, did: LAST_CHANGE_VERBS[item.action] };
  }
  return null;
}
