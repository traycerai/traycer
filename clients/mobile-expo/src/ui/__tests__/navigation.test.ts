import { expect, it } from "vitest";
import { groupByDay, mergeRows } from "../navigation";

const first = { id: "a", title: "First" };
const second = { id: "b", title: "Second" };

it("groups pinned tasks first and splits local days at midnight across New Year", () => {
  const now = new Date(2026, 0, 1, 12).getTime();
  const midnight = new Date(2026, 0, 1).getTime();
  const previous = new Date(2025, 11, 31).getTime();
  const pinned = { ...first, pinned: true, recentAt: now };
  const today = { ...second, recentAt: midnight, updatedAt: previous };
  const late = { id: "c", title: "Late", updatedAt: midnight - 1 };
  const early = { id: "d", title: "Early", updatedAt: previous };
  const older = { id: "e", title: "Older", updatedAt: previous - 1 };
  expect(groupByDay([older, late, today, pinned, early], now)).toEqual([
    { title: "Pinned", data: [pinned] },
    { title: "Today", data: [today] },
    { title: "Yesterday", data: [late, early] },
    { title: "Earlier", data: [older] },
  ]);
});

it("updates overlapping rows by id in place and appends new ids", () => {
  const renamed = { ...first, title: "Updated" };
  const third = { id: "c", title: second.title };
  expect(mergeRows([first, second], [renamed, third])).toEqual([
    renamed,
    second,
    third,
  ]);
});
