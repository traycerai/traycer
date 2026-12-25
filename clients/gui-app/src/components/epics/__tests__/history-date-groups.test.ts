import { describe, expect, it } from "vitest";
import { groupHistoryRows } from "@/components/epics/history-date-groups";
import type {
  HistoryItem,
  HistorySortOption,
} from "@/components/home/data/home-page.data";
import { historyItem } from "./history-item-fixture";

/** Built from local parts, so the calendar days do not depend on the zone. */
function local(
  [year, month, day]: readonly [number, number, number],
  [hour, minute, second]: readonly [number, number, number],
): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

const NOW = local([2026, 6, 15], [12, 0, 0]);

function at(id: string, timeMs: number): HistoryItem {
  return historyItem({
    id,
    createdAtMs: timeMs,
    updatedAtMs: timeMs,
    recentAtMs: timeMs,
  });
}

function outline(
  items: ReadonlyArray<HistoryItem>,
  sort: HistorySortOption,
  nowMs: number,
): ReadonlyArray<readonly [string, ReadonlyArray<string>]> {
  return groupHistoryRows(items, sort, nowMs).map((group) => [
    group.label,
    group.items.map((item) => item.id),
  ]);
}

describe("groupHistoryRows", () => {
  it("splits at local midnight, seven days back and the first of the month", () => {
    const items = [
      at("after-midnight", local([2026, 6, 15], [0, 0, 1])),
      at("before-midnight", local([2026, 6, 14], [23, 59, 59])),
      at("yesterday-start", local([2026, 6, 14], [0, 0, 1])),
      at("before-yesterday", local([2026, 6, 13], [23, 59, 59])),
      at("seven-days", local([2026, 6, 8], [0, 0, 1])),
      at("eight-days", local([2026, 6, 7], [23, 59, 59])),
      at("first-of-month", local([2026, 6, 1], [0, 0, 1])),
      at("end-of-may", local([2026, 5, 31], [23, 59, 59])),
      at("april", local([2026, 4, 2], [12, 0, 0])),
    ];

    expect(outline(items, "recent", NOW)).toEqual([
      ["Today", ["after-midnight"]],
      ["Yesterday", ["before-midnight", "yesterday-start"]],
      ["Previous 7 days", ["before-yesterday", "seven-days"]],
      ["Earlier in June", ["eight-days", "first-of-month"]],
      ["May", ["end-of-may"]],
      ["April", ["april"]],
    ]);
  });

  it("names last year's months with the year on 1 January, with no empty current month", () => {
    const items = [
      at("new-years-eve", local([2026, 12, 31], [18, 0, 0])),
      at("december", local([2026, 12, 2], [12, 0, 0])),
      at("november", local([2026, 11, 20], [12, 0, 0])),
    ];

    expect(outline(items, "recent", local([2027, 1, 1], [12, 0, 0]))).toEqual([
      ["Yesterday", ["new-years-eve"]],
      ["December 2026", ["december"]],
      ["November 2026", ["november"]],
    ]);
  });

  it("dates a row by the time its sort shows, oldest first under Oldest", () => {
    const old = local([2026, 4, 2], [12, 0, 0]);
    const revived = historyItem({
      id: "revived",
      createdAtMs: old,
      updatedAtMs: NOW,
      recentAtMs: NOW,
    });

    expect(outline([revived], "recent", NOW)).toEqual([["Today", ["revived"]]]);
    expect(outline([revived], "created-desc", NOW)).toEqual([
      ["April", ["revived"]],
    ]);
    expect(outline([at("april", old), revived], "oldest", NOW)).toEqual([
      ["April", ["april"]],
      ["Today", ["revived"]],
    ]);
  });

  it.each<readonly [HistorySortOption, string]>([
    ["recent", "Today"],
    ["created-desc", "Today"],
    ["oldest", "Today"],
    ["title-asc", "Tasks"],
    ["title-desc", "Tasks"],
    ["relevance", "Tasks"],
    ["last-viewed", "Tasks"],
  ])("lists pinned tasks first under %s, then %s", (sort, heading) => {
    const items = [
      at("plain", NOW),
      historyItem({ id: "pinned", isPinned: true }),
    ];

    expect(outline(items, sort, NOW)).toEqual([
      ["Pinned", ["pinned"]],
      [heading, ["plain"]],
    ]);
  });

  it("adds a later page's rows to the groups already there", () => {
    const firstPage = [at("a", NOW), at("b", local([2026, 5, 20], [12, 0, 0]))];
    const secondPage = [
      at("c", NOW),
      at("d", local([2026, 5, 10], [12, 0, 0])),
    ];

    expect(outline([...firstPage, ...secondPage], "recent", NOW)).toEqual([
      ["Today", ["a", "c"]],
      ["May", ["b", "d"]],
    ]);
  });
});
