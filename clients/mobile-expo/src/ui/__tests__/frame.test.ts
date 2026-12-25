import { describe, expect, it } from "vitest";
import type { Chat, Task } from "../../client";
import {
  EMPTY_FRAME,
  readFrame,
  reduceFrame,
  writeFrame,
  type Frame,
  type FrameAction,
} from "../shell/frame";

const checkout: Task = { id: "checkout", title: "Review checkout" };
const search: Task = { id: "search", title: "Review search", kind: "factory" };
const billing: Task = { id: "billing", title: "Review billing" };
const planner: Chat = { id: "planner", title: "Planner", kind: "bot" };
const worker: Chat = {
  id: "worker",
  title: "Check totals",
  kind: "worker",
  parentId: "planner",
};

function run(...actions: readonly FrameAction[]): Frame {
  return actions.reduce(reduceFrame, EMPTY_FRAME);
}
function chat(task: Task, item: Chat): FrameAction {
  return { type: "chat", task, chat: item, focus: null };
}
function open(task: Task): FrameAction {
  return { type: "open", task, chatId: null, focus: null };
}
function tabIds(frame: Frame) {
  return frame.tabs.map((tab) => tab.task.id);
}

describe("opening a task", () => {
  it("lands on the chat last opened in it", () => {
    const frame = run(
      chat(checkout, planner),
      chat(checkout, worker),
      chat(search, planner),
      open(checkout),
    );
    expect(frame.place).toEqual({
      kind: "chat",
      task: checkout,
      chat: worker,
      focus: null,
    });
  });

  it("waits on opening when no chat was opened in it", () => {
    expect(run(open(checkout)).place).toEqual({
      kind: "opening",
      task: checkout,
      chatId: null,
      focus: null,
    });
  });

  it("waits on the chat asked for when this phone has not opened it", () => {
    const frame = run(chat(checkout, planner), {
      type: "open",
      task: checkout,
      chatId: worker.id,
      focus: null,
    });
    expect(frame.place).toEqual({
      kind: "opening",
      task: checkout,
      chatId: worker.id,
      focus: null,
    });
  });
});

describe.each(["close", "gone"] as const)("%s", (type) => {
  const remove = (task: Task): FrameAction =>
    type === "close"
      ? { type, taskId: task.id }
      : { type, taskIds: new Set([task.id]) };

  it("goes back from the task on screen to the one used before it", () => {
    const frame = run(
      chat(search, planner),
      chat(checkout, worker),
      chat(billing, planner),
      open(checkout),
      remove(checkout),
    );
    expect(frame.place).toEqual({
      kind: "chat",
      task: billing,
      chat: planner,
      focus: null,
    });
    expect(tabIds(frame)).toEqual([search.id, billing.id]);
  });

  it("goes home when no task is left", () => {
    expect(run(chat(checkout, planner), remove(checkout))).toEqual(EMPTY_FRAME);
  });

  it("leaves the screen alone for a task that is not on it", () => {
    const before = run(chat(search, planner), chat(checkout, worker));
    const after = reduceFrame(before, remove(search));
    expect(after.place).toBe(before.place);
    expect(tabIds(after)).toEqual([checkout.id]);
  });
});

describe("refresh", () => {
  const before = run(chat(search, planner), chat(checkout, worker));

  it("returns the same frame when nothing is new", () => {
    const after = reduceFrame(before, {
      type: "refresh",
      tasks: [{ ...checkout }, billing],
      chats: [{ ...worker }, { id: planner.id }],
    });
    expect(after).toBe(before);
  });

  it("carries new titles to the tab and the screen", () => {
    const task = { ...checkout, title: "Ship checkout" };
    const renamed = { ...worker, title: "Fix totals" };
    const after = reduceFrame(before, {
      type: "refresh",
      tasks: [task],
      chats: [{ id: worker.id, title: renamed.title }],
    });
    expect(after.place).toEqual({
      kind: "chat",
      task,
      chat: renamed,
      focus: null,
    });
    expect(after.tabs).toEqual([
      { task: search, chats: [planner] },
      { task, chats: [renamed] },
    ]);
  });
});

it("keeps 20 tabs, dropping the least recently used", () => {
  const tasks = Array.from({ length: 21 }, (_, index) => ({
    id: `task-${index}`,
    title: `Task ${index}`,
  }));
  const frame = run(
    ...tasks.slice(0, 20).map(open),
    open(tasks[0]),
    open(tasks[20]),
  );
  expect(tabIds(frame)).toEqual(
    [...tasks.slice(2, 20), tasks[0], tasks[20]].map((task) => task.id),
  );
});

describe("saved frame", () => {
  const opened = [
    chat(search, planner),
    chat(checkout, planner),
    chat(checkout, worker),
  ];

  it.each<[string, readonly FrameAction[]]>([
    ["a chat", opened],
    [
      "a panel",
      [...opened, { type: "panel", task: checkout, panel: "artifacts" }],
    ],
    ["home", [...opened, { type: "home" }]],
  ])("restores %s and the tabs", (_, actions) => {
    const saved = { hostId: "studio", frame: run(...actions) };
    expect(readFrame(writeFrame(saved))).toEqual(saved);
  });

  it("rejects damaged JSON", () => {
    expect(readFrame('{"tabs":[')).toBeNull();
  });

  it("drops a malformed tab or chat and keeps the others", () => {
    const raw = JSON.stringify({
      hostId: "studio",
      active: null,
      tabs: [
        {
          ...checkout,
          chats: [planner, { id: 7, title: "Bad" }, null, worker],
        },
        null,
        { id: "untitled" },
        { ...search, chats: [] },
      ],
    });
    expect(readFrame(raw)?.frame.tabs).toEqual([
      { task: checkout, chats: [planner, worker] },
      { task: search, chats: [] },
    ]);
  });
});
