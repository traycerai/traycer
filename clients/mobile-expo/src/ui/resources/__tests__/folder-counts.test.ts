import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderCounts } from "../diff/folder-counts";

/** Reads that stay under way until the test answers them. */
function reads() {
  const asked: string[] = [];
  const pending = new Map<
    string,
    { answer: (count: number) => void; fail: () => void }
  >();
  const counts = new FolderCounts(
    (path) =>
      new Promise((resolve, reject) => {
        asked.push(path);
        pending.set(path, {
          answer: resolve,
          fail: () => reject(new Error("offline")),
        });
      }),
  );
  const settle = async (path: string, count: number | null) => {
    if (count === null) pending.get(path)?.fail();
    else pending.get(path)?.answer(count);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { counts, asked, settle };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("FolderCounts", () => {
  it("reads two folders at a time and each only once", async () => {
    const { counts, asked, settle } = reads();
    counts.ask(["a", "b", "c"]);
    counts.ask(["a", "c"]);
    expect(asked).toEqual(["a", "b"]);
    await settle("a", 1);
    expect(asked).toEqual(["a", "b", "c"]);
    counts.ask(["a", "b", "c"]);
    await settle("b", 2);
    await settle("c", 3);
    expect(asked).toEqual(["a", "b", "c"]);
  });

  it("resolves once every folder is in", async () => {
    const { counts, settle } = reads();
    const done = vi.fn();
    void counts.within(["a", "b"], 1_000).then(done);
    await settle("a", 1);
    expect(done).not.toHaveBeenCalled();
    await settle("b", 2);
    expect(done).toHaveBeenCalledWith(
      new Map([
        ["a", 1],
        ["b", 2],
      ]),
    );
  });

  it("gives up at its limit and never starts the folders it did not reach", async () => {
    const { counts, asked, settle } = reads();
    const done = vi.fn();
    void counts.within(["a", "b", "c"], 1_000).then(done);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toHaveBeenCalledWith(new Map());
    await settle("a", 1);
    await settle("b", 2);
    expect(asked).toEqual(["a", "b"]);
  });

  it("drops the answers under way when closed", async () => {
    const { counts, settle } = reads();
    const listener = vi.fn();
    counts.subscribe(listener);
    counts.ask(["a"]);
    counts.close();
    await settle("a", 1);
    expect(counts.get()).toEqual(new Map());
    expect(listener).not.toHaveBeenCalled();
  });

  it("counts a failed read as asked, with no count", async () => {
    const { counts, asked, settle } = reads();
    counts.ask(["a"]);
    await settle("a", null);
    counts.ask(["a"]);
    expect(asked).toEqual(["a"]);
    expect(counts.get().has("a")).toBe(false);
  });
});
