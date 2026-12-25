import {
  FACTORY_DASHBOARD_REQUEST_NOTE_MAX,
  type FactoryDashboardNotice,
} from "@traycer/protocol/host/factory-dashboard";
import { describe, expect, it } from "vitest";
import {
  lastChangeOfChart,
  noticeForTab,
  noticeSentence,
  undoLabel,
  undoRequestNote,
} from "@/lib/factory-dashboard/dashboard-notice";

type Item = FactoryDashboardNotice["items"][number];

const DEC_21 = new Date(2026, 11, 21, 12).getTime();
const TAB_IDS = ["overview", "work"];

function chart(
  action: Item["action"],
  tabId: string,
  tabTitle: string,
  widgetTitle: string,
): Item {
  return {
    action,
    tabId,
    tabTitle,
    widgetId: widgetTitle.toLowerCase(),
    widgetTitle,
  };
}

function wholeTab(
  action: Item["action"],
  tabId: string,
  tabTitle: string,
): Item {
  return { action, tabId, tabTitle, widgetId: null, widgetTitle: null };
}

function notice(changeSetId: string, items: Item[]): FactoryDashboardNotice {
  return {
    changeSetId,
    at: DEC_21,
    actor: { kind: "bot", agentId: "agent-canvas" },
    items,
    undoable: true,
  };
}

const onWork = notice("on-work", [chart("added", "work", "Work", "Reviews")]);
const onOverview = notice("on-overview", [
  chart("changed", "overview", "Overview", "Cost"),
]);
const removedTab = notice("removed-tab", [
  wholeTab("removed", "usage", "Usage"),
  chart("added", "overview", "Overview", "Cost per day"),
]);

function shownOn(
  openTabId: string,
  notices: readonly FactoryDashboardNotice[],
  dismissed: readonly string[],
): string | null {
  const shown = noticeForTab({
    notices,
    dismissed: new Set(dismissed),
    tabIds: TAB_IDS,
    openTabId,
  });
  return shown?.changeSetId ?? null;
}

describe("which notice a tab shows", () => {
  it("shows the newest one about the open tab", () => {
    const older = notice("older-work", [...onWork.items]);

    expect(shownOn("work", [onOverview, onWork, older], [])).toBe("on-work");
  });

  it("shows nothing about another tab", () => {
    expect(shownOn("work", [onOverview], [])).toBeNull();
  });

  it("shows a removed tab's notice on whatever tab is open", () => {
    expect(shownOn("work", [removedTab], [])).toBe("removed-tab");
  });

  it("says nothing of a removed tab that is back, only the rest of its set", () => {
    const shown = (notices: readonly FactoryDashboardNotice[]) =>
      noticeForTab({
        notices,
        dismissed: new Set(),
        tabIds: [...TAB_IDS, "usage"],
        openTabId: "overview",
      });
    const onlyRemoved = notice("only-removed", [
      wholeTab("removed", "usage", "Usage"),
    ]);

    expect(shown([onlyRemoved])).toBeNull();
    expect(shown([removedTab])?.items).toEqual([
      chart("added", "overview", "Overview", "Cost per day"),
    ]);
    expect(shownOn("overview", [onlyRemoved], [])).toBe("only-removed");
  });

  it("shows a change to a tab that is gone on the open one", () => {
    const gone = notice("gone", [chart("changed", "spend", "Spend", "Cost")]);

    expect(shownOn("work", [gone], [])).toBe("gone");
  });

  it("goes on to the next one once the newest is dismissed", () => {
    const older = notice("older-work", [...onWork.items]);

    expect(shownOn("work", [onWork, older], ["on-work"])).toBe("older-work");
    expect(
      shownOn("work", [onWork, older], ["on-work", "older-work"]),
    ).toBeNull();
  });
});

describe("what a notice says", () => {
  it("says one change to the open tab, with its day", () => {
    expect(noticeSentence(onWork, "work")).toBe(
      "added the chart “Reviews” on Dec 21.",
    );
  });

  it("says every part of a set and where each chart went", () => {
    expect(noticeSentence(removedTab, "overview")).toBe(
      "removed the Usage tab, and added the chart “Cost per day” here on Dec 21. The rest of Usage is no longer shown.",
    );
  });

  it("names like changes together and the other tab of a chart", () => {
    const set = notice("set", [
      chart("hidden", "work", "Work", "Reviews"),
      chart("hidden", "work", "Work", "Defects"),
      chart("moved", "usage", "Usage", "Cost"),
      wholeTab("renamed", "overview", "Summary"),
    ]);

    expect(noticeSentence(set, "overview")).toBe(
      "hid the charts “Reviews” and “Defects” on Work, moved the chart “Cost” to Usage, and renamed a tab to Summary on Dec 21.",
    );
  });

  it("names several renamed tabs as several", () => {
    const set = notice("set", [
      wholeTab("renamed", "usage", "Spend"),
      wholeTab("renamed", "work", "Results"),
    ]);

    expect(noticeSentence(set, "overview")).toBe(
      "renamed tabs to Spend and Results on Dec 21.",
    );
  });

  it("keeps a chart apart from a whole tab, whatever its tab's id", () => {
    const set = notice("set", [
      wholeTab("added", "spend", "Spend"),
      chart("added", "tab", "Tabs", "Reviews"),
    ]);

    expect(noticeSentence(set, "overview")).toBe(
      "added the Spend tab, and added the chart “Reviews” to Tabs on Dec 21.",
    );
  });

  it("says what a removed tab showed is gone when nothing of it was moved", () => {
    const set = notice("set", [wholeTab("removed", "usage", "Usage")]);

    expect(noticeSentence(set, "work")).toBe(
      "removed the Usage tab on Dec 21. What Usage showed is no longer shown.",
    );
  });

  it.each([
    { parts: 1, label: "Undo" },
    { parts: 2, label: "Undo both" },
    { parts: 3, label: "Undo all" },
  ])("offers “$label” for a set of $parts", ({ parts, label }) => {
    const items = ["A", "B", "C"]
      .slice(0, parts)
      .map((title) => chart("added", "work", "Work", title));

    expect(undoLabel(notice("set", items))).toBe(label);
  });

  it.each([
    { agentName: "Release notes", who: "agent Release notes" },
    { agentName: null, who: "an agent" },
  ])(
    "asks for $who to be put back once it can't be undone",
    ({ agentName, who }) => {
      expect(undoRequestNote(onWork, agentName, "work")).toBe(
        `Put back what ${who} changed: it added the chart “Reviews” on Dec 21.`,
      );
    },
  );

  it("counts the changes when naming them all is more than a request takes", () => {
    const items = Array.from({ length: 40 }, (_, index) =>
      chart("removed", "work", "Work", `${"Reviews ".repeat(8)}${index}`),
    );
    const many = notice("many", items);
    expect(noticeSentence(many, "work").length).toBeGreaterThan(
      FACTORY_DASHBOARD_REQUEST_NOTE_MAX,
    );

    expect(undoRequestNote(many, "Release notes", "work")).toBe(
      "Put back the 40 changes agent Release notes made to the dashboard on Dec 21.",
    );
  });

  it("asks for the dashboard from before a layout that was copied here", () => {
    const copied: FactoryDashboardNotice = {
      ...removedTab,
      actor: { kind: "person", agentId: null },
    };

    expect(undoRequestNote(copied, null, "work")).toBe(
      "Put the dashboard back as it was before a layout was copied here from another task on Dec 21.",
    );
  });
});

describe("who changed a chart last", () => {
  const added = notice("added", [chart("added", "work", "Work", "Cost")]);
  const hidden = notice("hidden", [chart("hidden", "work", "Work", "Cost")]);
  const elsewhere = notice("elsewhere", [
    chart("changed", "overview", "Overview", "Cost"),
  ]);

  it("takes the newest change of that chart on that tab", () => {
    expect(
      lastChangeOfChart([elsewhere, hidden, added], "work", "cost"),
    ).toEqual({ notice: hidden, did: "Hidden" });
  });

  it("says nothing for a chart no notice remembers", () => {
    expect(lastChangeOfChart([elsewhere], "work", "cost")).toBeNull();
  });
});
