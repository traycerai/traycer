import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

const observers = vi.hoisted(() => ({
  marks: [] as ((stage: "useful-paint") => void)[],
  composers: [] as ((stage: "draft-editable" | "actions") => void)[],
}));
vi.mock("../task-open-paint", () => ({
  observeContent: (
    _root: HTMLElement,
    _kind: string,
    _anchor: unknown,
    mark: (stage: "useful-paint") => void,
  ) => {
    observers.marks.push(mark);
    return () => {};
  },
  observeComposer: (
    _root: HTMLElement,
    mark: (stage: "draft-editable" | "actions") => void,
  ) => {
    observers.composers.push(mark);
    return () => {};
  },
}));

import {
  abandonTaskOpen,
  commitOpeningEditor,
  commitOpeningPane,
  confirmEmptyLanding,
  noteLocalEdit,
  retryTaskOpen,
  selectRoute,
  taskOpenStage,
} from "../task-open";
import { createDialGate } from "@traycer-clients/shared/host-transport/ws-dial-gate";

interface Event {
  name: string;
  fields: {
    journeyId: string;
    generation: number;
    stage: string;
    dial: number | null;
    elapsedMs: number;
    attemptMs: number;
  };
}
let warn: MockInstance;
function events(): Event[] {
  return warn.mock.calls.map(
    ([line]) =>
      JSON.parse(String(line).slice("[traycer-perf] ".length)) as Event,
  );
}
function pane(id: string): () => void {
  const element = document.createElement("div");
  document.body.append(element);
  const dispose = commitOpeningPane({
    element,
    epicId: "private-epic",
    tabId: "private-tab",
    node: { id, instanceId: "private-slot", type: "chat" },
  });
  if (!dispose) throw new Error("Expected pane observer");
  return dispose;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem("traycer:perf:telemetry", "1");
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  observers.marks.length = 0;
  observers.composers.length = 0;
});
afterEach(({ task }) => {
  abandonTaskOpen();
  // A local Vitest reporter can extract the controlled traces at run time.
  Object.assign(task.meta, { opening: events() });
  vi.useRealTimers();
  localStorage.clear();
  warn.mockRestore();
});

describe("task opening journeys", () => {
  it("does nothing when disabled, including pane observation", () => {
    localStorage.setItem("traycer:perf:telemetry", "0");
    selectRoute({ epicId: "private-epic", tabId: "private-tab" }, "link");
    const element = document.createElement("div");
    expect(
      commitOpeningPane({
        element,
        epicId: "private-epic",
        tabId: "private-tab",
        node: {
          id: "private-resource",
          instanceId: "private-slot",
          type: "chat",
        },
      }),
    ).toBeUndefined();
    taskOpenStage("private-epic", "task-role");
    expect(events()).toEqual([]);
    expect(observers.marks).toEqual([]);
  });

  it("observes opening and interactive gate dials, but excludes background", async () => {
    selectRoute({ epicId: "private-epic", tabId: "private-tab" }, "link");
    const gate = createDialGate();
    const tickets = [
      gate.acquire("opening", () => {}),
      gate.acquire("interactive", () => {}),
      gate.acquire("background", () => {}),
    ];

    try {
      await Promise.all(tickets.map((ticket) => ticket.granted));
      const dials = events()
        .filter((event) => event.fields.stage.startsWith("dial-"))
        .map(({ fields }) => ({ stage: fields.stage, dial: fields.dial }));
      expect(dials).toEqual([
        { stage: "dial-enqueue", dial: 1 },
        { stage: "dial-enqueue", dial: 2 },
        { stage: "dial-grant", dial: 1 },
        { stage: "dial-grant", dial: 2 },
      ]);
    } finally {
      for (const ticket of tickets) ticket.release();
    }
  });

  it("waits for the landing owner to confirm an empty seeded pane", () => {
    selectRoute({ epicId: "private-epic", tabId: "private-tab" }, "link");
    const element = document.createElement("div");
    document.body.append(element);
    const dispose = commitOpeningPane({
      element,
      epicId: "private-epic",
      tabId: "private-tab",
      seeded: true,
      node: { id: "private-group", instanceId: "private-group", type: "blank" },
    });
    expect(events().map((event) => event.fields.stage)).toEqual(["intent"]);

    const emptyDisposers: (() => void)[] = [];
    try {
      const wrongEpic = confirmEmptyLanding(
        "another-epic",
        "private-tab",
        "private-group",
      );
      if (wrongEpic) emptyDisposers.push(wrongEpic);
      const wrongTab = confirmEmptyLanding(
        "private-epic",
        "another-tab",
        "private-group",
      );
      if (wrongTab) emptyDisposers.push(wrongTab);
      const wrongGroup = confirmEmptyLanding(
        "private-epic",
        "private-tab",
        "another-group",
      );
      if (wrongGroup) emptyDisposers.push(wrongGroup);
      expect(events().map((event) => event.fields.stage)).toEqual(["intent"]);

      const disposeEmptyLanding = confirmEmptyLanding(
        "private-epic",
        "private-tab",
        "private-group",
      );
      if (disposeEmptyLanding) emptyDisposers.push(disposeEmptyLanding);
      expect(events().map((event) => event.fields.stage)).toEqual([
        "intent",
        "shell",
      ]);
    } finally {
      for (const disposeEmptyLanding of emptyDisposers) {
        disposeEmptyLanding();
      }
      dispose?.();
      element.remove();
    }
  });

  it("does not count an edit in a stale sibling draft for the selected pane", () => {
    selectRoute(
      {
        epicId: "private-epic",
        tabId: "private-tab",
        resource: "private-resource",
        instance: "selected-slot",
      },
      "link",
    );
    const sibling = document.createElement("div");
    const siblingEditor = document.createElement("div");
    siblingEditor.dataset.chatComposer = "true";
    siblingEditor.setAttribute("contenteditable", "true");
    Object.defineProperty(siblingEditor, "isContentEditable", {
      value: true,
    });
    sibling.append(siblingEditor);
    document.body.append(sibling);
    const disposeSibling = commitOpeningEditor({
      element: sibling,
      epicId: "private-epic",
      tabId: "private-tab",
      node: {
        id: "private-resource",
        instanceId: "sibling-slot",
        type: "chat",
      },
    });
    siblingEditor.focus();
    noteLocalEdit(siblingEditor);
    expect(events().map((event) => event.fields.stage)).toEqual(["intent"]);
    disposeSibling?.();
    sibling.remove();

    const selected = document.createElement("div");
    const selectedEditor = document.createElement("div");
    selectedEditor.dataset.chatComposer = "true";
    selectedEditor.setAttribute("contenteditable", "true");
    Object.defineProperty(selectedEditor, "isContentEditable", {
      value: true,
    });
    selected.append(selectedEditor);
    document.body.append(selected);
    const disposeSelected = commitOpeningEditor({
      element: selected,
      epicId: "private-epic",
      tabId: "private-tab",
      node: {
        id: "private-resource",
        instanceId: "selected-slot",
        type: "chat",
      },
    });
    selectedEditor.focus();
    noteLocalEdit(selectedEditor);
    expect(events().map((event) => event.fields.stage)).toEqual([
      "intent",
      "local-edit",
    ]);
    disposeSelected?.();
    selected.remove();
  });

  it("retains the journey clock through a 64 second hold, reconnect and retry", () => {
    selectRoute(
      {
        epicId: "private-epic",
        tabId: "private-tab",
        resource: "private-resource",
      },
      "link",
    );
    const dispose = pane("private-resource");
    taskOpenStage("private-epic", "task-request");
    vi.advanceTimersByTime(64_000);
    taskOpenStage("private-epic", "reconnect");
    retryTaskOpen("private-epic", "private-slot");
    expect(observers.marks).toHaveLength(2);
    const stale = observers.marks[0];
    const current = observers.marks[1];
    stale("useful-paint");
    vi.advanceTimersByTime(20);
    current("useful-paint");
    current("useful-paint");
    const rows = events().map((event) => event.fields);
    expect(rows.map((row) => row.stage)).toEqual([
      "intent",
      "shell",
      "task-request",
      "reconnect",
      "retry",
      "shell",
      "useful-paint",
    ]);
    expect(rows.at(-1)).toMatchObject({
      generation: 2,
      elapsedMs: 64020,
      attemptMs: 20,
    });
    expect(new Set(rows.map((row) => row.journeyId)).size).toBe(1);
    expect(JSON.stringify(events())).not.toMatch(
      /private-(epic|tab|resource|slot)/,
    );
    dispose();
  });

  it("ends superseded, refused and unsupported selections once", () => {
    selectRoute({ epicId: "a", tabId: "one" }, "link");
    selectRoute({ epicId: "b", tabId: "two" }, "history");
    taskOpenStage("a", "refused");
    taskOpenStage("b", "refused");
    taskOpenStage("b", "refused");
    selectRoute({ epicId: "c", tabId: "three" }, "link");
    taskOpenStage("c", "unsupported");
    expect(events().map((event) => event.fields.stage)).toEqual([
      "intent",
      "superseded",
      "intent",
      "refused",
      "intent",
      "unsupported",
    ]);
    expect(
      new Set(
        events()
          .filter((event) => event.fields.stage === "intent")
          .map((event) => event.fields.journeyId),
      ).size,
    ).toBe(3);
  });

  it("does not attach a wrong resource and expires a held journey only at 90 seconds", () => {
    selectRoute(
      { epicId: "private-epic", tabId: "private-tab", resource: "right" },
      "link",
    );
    const dispose = pane("wrong");
    vi.advanceTimersByTime(64_000);
    expect(events().map((event) => event.fields.stage)).toEqual(["intent"]);
    expect(observers.marks).toEqual([]);
    vi.advanceTimersByTime(26_000);
    expect(events().map((event) => event.fields.stage)).toEqual([
      "intent",
      "observation-end",
    ]);
    dispose();
  });
});
