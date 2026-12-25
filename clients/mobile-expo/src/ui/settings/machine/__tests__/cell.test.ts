import type { AppStateStatus } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cell, watchInFront } from "../cell";

const app = vi.hoisted(() => {
  const state: {
    currentState: AppStateStatus;
    readonly listeners: Set<(next: AppStateStatus) => void>;
  } = { currentState: "active", listeners: new Set() };
  return state;
});
vi.mock("@react-navigation/native", () => ({}));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return app.currentState;
    },
    addEventListener: (
      _type: string,
      listener: (next: AppStateStatus) => void,
    ) => {
      app.listeners.add(listener);
      return { remove: () => app.listeners.delete(listener) };
    },
  },
}));

const EVERY_MS = 60_000;
const watcher = () => undefined;

function report(next: AppStateStatus) {
  app.currentState = next;
  for (const listener of app.listeners) listener(next);
}

interface PendingRead {
  readonly resolve: (answer: string) => void;
  readonly reject: (error: Error) => void;
}

/** A cell whose reads end only when the test ends them. */
function held(every: number | null) {
  const reads: PendingRead[] = [];
  const load = vi.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        reads.push({ resolve, reject });
      }),
  );
  const cell = new Cell(load, every);
  const answer = async (value: string) => {
    reads[reads.length - 1].resolve(value);
    await vi.advanceTimersByTimeAsync(0);
  };
  const fail = async (error: Error) => {
    reads[reads.length - 1].reject(error);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { cell, load, answer, fail };
}

/** A screen that is covered and uncovered only when the test says so. */
function screenIn(front: boolean) {
  const listeners = {
    focus: new Set<() => void>(),
    blur: new Set<() => void>(),
  };
  return {
    isFocused: () => front,
    addListener: (type: "focus" | "blur", listener: () => void) => {
      listeners[type].add(listener);
      return () => {
        listeners[type].delete(listener);
      };
    },
    turn: (next: boolean) => {
      front = next;
      for (const listener of listeners[next ? "focus" : "blur"]) listener();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  app.currentState = "active";
  app.listeners.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Cell", () => {
  it("reads once for two watchers and stops when the last one leaves", async () => {
    const { cell, load, answer } = held(EVERY_MS);
    const leaveFirst = cell.subscribe(watcher);
    const leaveSecond = cell.subscribe(() => undefined);
    expect(load).toHaveBeenCalledTimes(1);
    await answer("one");

    leaveFirst();
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    expect(load).toHaveBeenCalledTimes(2);
    await answer("two");

    leaveSecond();
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    expect(load).toHaveBeenCalledTimes(2);
    expect(app.listeners.size).toBe(0);
  });

  it("reuses an answer for five seconds when a page mounts", async () => {
    const { cell, load, answer } = held(null);
    const leave = cell.subscribe(watcher);
    await answer("one");
    leave();

    await vi.advanceTimersByTimeAsync(5_000);
    cell.subscribe(watcher)();
    expect(load).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    cell.subscribe(watcher);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(["answer", "failure"])(
    "keeps a value set during a read over that read's %s",
    async (ending) => {
      const { cell, answer, fail } = held(null);
      const read = cell.refresh();
      cell.set(() => "written");
      if (ending === "answer") await answer("stale");
      else await fail(new Error("stale"));
      await read;

      expect(cell.getSnapshot()).toMatchObject({
        data: "written",
        failed: false,
        error: null,
        loading: false,
      });
    },
  );

  it("reads again after the running read on reread", async () => {
    const { cell, load, answer } = held(null);
    void cell.refresh();
    const again = cell.reread();
    expect(load).toHaveBeenCalledTimes(1);

    await answer("before the write");
    expect(load).toHaveBeenCalledTimes(2);
    await answer("after the write");
    await again;
    expect(cell.getSnapshot().data).toBe("after the write");
  });

  it("keeps the last answer when a read fails", async () => {
    const { cell, answer, fail } = held(null);
    void cell.refresh();
    await answer("one");
    const error = new Error("No answer");
    void cell.refresh();
    await fail(error);

    expect(cell.getSnapshot()).toMatchObject({
      data: "one",
      failed: true,
      error,
    });
    await expect(cell.value()).resolves.toBe("one");
  });

  it("throws the read's error from value when there never was an answer", async () => {
    const { cell, fail } = held(null);
    const error = new Error("No answer");
    const thrown = expect(cell.value()).rejects.toBe(error);
    await fail(error);
    await thrown;
  });

  it("drops the scheduled read in the background and reads once on return", async () => {
    const { cell, load, answer } = held(EVERY_MS);
    cell.subscribe(watcher);
    await answer("one");

    report("background");
    await vi.advanceTimersByTimeAsync(EVERY_MS * 2);
    expect(load).toHaveBeenCalledTimes(1);

    report("active");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("schedules nothing after a read that ends in the background", async () => {
    const { cell, load, answer } = held(EVERY_MS);
    cell.subscribe(watcher);
    report("background");
    await answer("one");

    await vi.advanceTimersByTimeAsync(EVERY_MS * 2);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps the same answer, and the parts of a new one that are the same", async () => {
    const answers = [
      { rows: [{ id: "a" }, { id: "b" }] },
      { rows: [{ id: "a" }, { id: "b" }] },
      { rows: [{ id: "a" }, { id: "c" }] },
    ];
    const cell = new Cell(async () => answers.shift() ?? { rows: [] }, null);
    const first = await cell.value();

    await cell.refresh();
    expect(cell.getSnapshot().data).toBe(first);

    await cell.refresh();
    const { data } = cell.getSnapshot();
    expect(data?.rows[0]).toBe(first.rows[0]);
    expect(data?.rows[1]).toEqual({ id: "c" });
  });
});

describe("watchInFront", () => {
  it("asks for nothing while covered and at once when a read is due", async () => {
    const { cell, load, answer } = held(EVERY_MS);
    const screen = screenIn(true);
    const drawn = vi.fn();
    const leave = watchInFront(screen, [cell], drawn);
    await answer("one");

    screen.turn(false);
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    expect(load).toHaveBeenCalledTimes(1);

    screen.turn(true);
    expect(load).toHaveBeenCalledTimes(2);
    await answer("two");

    leave();
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    expect(load).toHaveBeenCalledTimes(2);
    expect(app.listeners.size).toBe(0);
  });

  it("waits out the rest of the interval after a short cover", async () => {
    const { cell, load, answer } = held(EVERY_MS);
    const screen = screenIn(true);
    watchInFront(screen, [cell], watcher);
    await answer("one");

    screen.turn(false);
    await vi.advanceTimersByTimeAsync(EVERY_MS / 2);
    screen.turn(true);
    expect(load).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(EVERY_MS / 2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("hears another page's answer while covered", async () => {
    const { cell, answer } = held(null);
    const drawn = vi.fn();
    watchInFront(screenIn(false), [cell], drawn);
    cell.subscribe(watcher);
    drawn.mockClear();

    await answer("one");
    expect(drawn).toHaveBeenCalled();
  });

  it("reads what is never polled again only if the app returned meanwhile", async () => {
    const { cell, load, answer } = held(null);
    const screen = screenIn(true);
    watchInFront(screen, [cell], watcher);
    await answer("one");

    screen.turn(false);
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    screen.turn(true);
    expect(load).toHaveBeenCalledTimes(1);

    screen.turn(false);
    report("background");
    report("active");
    expect(load).toHaveBeenCalledTimes(1);
    screen.turn(true);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
