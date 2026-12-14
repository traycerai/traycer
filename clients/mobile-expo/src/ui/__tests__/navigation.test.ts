import { expect, it } from "vitest";
import {
  closeTask,
  groupByDay,
  mergeRows,
  visit,
  type Page,
} from "../navigation";

const history: Page = { type: "history" };
const settings: Page = { type: "settings" };
const composer: Page = { type: "create", kind: "task", task: null };
const first = { id: "a", title: "First" };
const second = { id: "b", title: "Second" };
const bots: Page = { type: "task", task: first, chat: null, panel: "bots" };
const artifacts: Page = { ...bots, task: second, panel: "artifacts" };
const createWorker: Page = { type: "create", kind: "worker", task: first };

it("keeps the current panel and forward history when another task closes", () => {
  const pages = [history, bots, artifacts, createWorker, settings];
  expect(closeTask({ pages, index: 2 }, first.id)).toEqual({
    pages: [history, artifacts, settings],
    index: 1,
  });
});

it("returns to the most recent remaining task, skipping intervening settings", () => {
  const older: Page = { ...bots, task: { id: "c", title: "Older" } };
  const pages = [older, artifacts, settings, bots];
  const next = closeTask({ pages, index: 3 }, first.id);
  expect(next.pages[next.index]).toEqual(artifacts);
});

it("selects a remaining task in forward history when none precedes the closed task", () => {
  const pages = [history, bots, settings, artifacts];
  const next = closeTask({ pages, index: 1 }, first.id);
  expect(next.pages[next.index]).toEqual(artifacts);
});

it("leaves only a fresh composer when the last task closes, even with history", () => {
  const pages: Page[] = [
    history,
    { ...bots, panel: "threads" },
    bots,
    createWorker,
  ];
  expect(closeTask({ pages, index: 2 }, first.id)).toEqual({
    pages: [composer],
    index: 0,
  });
});

it.each([settings, history, bots])(
  "keeps the task draft reachable via Back after opening $type",
  (destination) => {
    expect(visit({ pages: [composer], index: 0 }, destination)).toEqual({
      pages: [composer, destination],
      index: 1,
    });
  },
);

it.each([
  createWorker,
  { ...createWorker, kind: "bot" },
  { type: "create", kind: "factory", task: null },
] satisfies Page[])(
  "removes the completed $kind form so Back cannot submit it again",
  (form) => {
    const trail = visit({ pages: [history], index: 0 }, form);
    expect(visit(trail, bots)).toEqual({ pages: [history, bots], index: 1 });
  },
);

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
