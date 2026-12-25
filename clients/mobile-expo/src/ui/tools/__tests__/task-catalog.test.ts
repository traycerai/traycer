import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRemote } from "../../create/__tests__/fake-remote";
import { taskCatalogs } from "../task-catalog";

const stops = vi.hoisted(() => ({ foreground: vi.fn(), stream: vi.fn() }));
vi.mock("../../../live/directory/foreground", () => ({
  whileForeground: () => stops.foreground,
}));
vi.mock("@traycer-clients/shared/host-transport/catalog-stream-client", () => ({
  subscribeCatalog: () => stops.stream,
}));

interface Answer {
  readonly scope: "cloud";
  readonly records: readonly string[];
}

function setup() {
  const reads: {
    readonly signal: AbortSignal;
    readonly answer: (answer: Answer | null) => void;
    readonly fail: () => void;
  }[] = [];
  const closed = new Set<string>();
  const catalogs = taskCatalogs<string, "cloud">({
    catalog: "browser",
    read: (_remote, _taskId, signal) =>
      new Promise((resolve, reject) => {
        reads.push({
          signal,
          answer: resolve,
          fail: () => reject(new Error("unreachable")),
        });
      }),
    withoutClosed: (_remote, _taskId, records) =>
      records.filter((record) => !closed.has(record)),
  });
  const { remote } = fakeRemote(1);
  const of = (taskId: string) => catalogs(remote, taskId);
  return { reads, closed, of };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const answer = (...records: string[]): Answer => ({ scope: "cloud", records });

describe("taskCatalogs", () => {
  beforeEach(() => {
    stops.foreground.mockReset();
    stops.stream.mockReset();
  });

  /** A catalog with one listener, holding the records of its first read. */
  async function listed() {
    const held = setup();
    const catalog = held.of("task-1");
    const leave = catalog.subscribe(() => undefined);
    held.reads[0].answer(answer("a", "b"));
    await flush();
    return { ...held, catalog, leave };
  }

  it("reads exactly once more after a read that was asked to refresh", async () => {
    const { reads, of } = setup();
    const catalog = of("task-1");
    catalog.subscribe(() => undefined);
    catalog.refresh();
    catalog.refresh();
    expect(reads).toHaveLength(1);
    reads[0].answer(answer("a"));
    await flush();
    expect(reads).toHaveLength(2);
    reads[1].answer(answer("b"));
    await flush();
    expect(reads).toHaveLength(2);
    expect(catalog.get().records).toEqual(["b"]);
  });

  it.each(["rejects", "answers null"])(
    "keeps the held records when a read %s",
    async (how) => {
      const { reads, catalog } = await listed();
      catalog.refresh();
      if (how === "rejects") reads[1].fail();
      else reads[1].answer(null);
      await flush();
      expect(catalog.get()).toEqual({
        status: "error",
        scope: "cloud",
        records: ["a", "b"],
      });
    },
  );

  it("settles what was closed without reading", async () => {
    const { reads, closed, catalog } = await listed();
    closed.add("a");
    catalog.settle();
    expect(catalog.get().records).toEqual(["b"]);
    expect(reads).toHaveLength(1);
  });

  it("aborts the read and ignores its answer once nobody listens", async () => {
    const { reads, catalog, leave } = await listed();
    catalog.refresh();
    leave();
    expect(reads[1].signal.aborted).toBe(true);
    expect(stops.foreground).toHaveBeenCalledTimes(1);
    expect(stops.stream).toHaveBeenCalledTimes(1);
    reads[1].answer(answer("late"));
    await flush();
    expect(catalog.get().records).toEqual(["a", "b"]);
  });

  it("drops the least recently used task past eight", () => {
    const { of } = setup();
    const first = Array.from({ length: 8 }, (_, index) => of(`task-${index}`));
    of("task-0");
    of("task-8");
    expect(of("task-0")).toBe(first[0]);
    expect(of("task-1")).not.toBe(first[1]);
  });
});
