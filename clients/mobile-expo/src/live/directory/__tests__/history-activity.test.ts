import {
  buildHistoryItemsFromTasks,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import { withHistoryRowPeer } from "@/lib/history-composition/history-row-peer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followActivity, liftedItem, ownActivity } from "../history/activity";
import { chatUpsert, fakeComputer, listTask, recordFeed } from "./support";

vi.mock("react-native", async () => (await import("./support")).reactNative);

beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
afterEach(() => vi.useRealTimers());

function activity() {
  const computer = fakeComputer();
  const watch = ownActivity(computer.remote);
  const stop = watch.subscribe(() => undefined);
  const stream = recordFeed(computer);
  async function changed(
    taskId: string,
    at: number,
    ownerUserId: string,
    origin: "own" | "shared",
  ): Promise<void> {
    stream.emit(
      chatUpsert(taskId, at, { chatId: `${taskId}-c`, ownerUserId, origin }),
      null,
    );
    await vi.advanceTimersByTimeAsync(0);
  }
  return { ...computer, stream, watch, stop, changed };
}

describe("ownActivity", () => {
  it("records the newest of the person's changes in each task", async () => {
    const { watch, changed } = activity();
    await changed("a", 50, "me", "own");
    await changed("a", 40, "me", "own");
    expect(watch.get().changes.get("a")?.at).toBe(50);
    expect(watch.get().revision).toBe(2);
  });

  it("never records another person's chat", async () => {
    const { watch, changed } = activity();
    await changed("a", 50, "someone", "shared");
    expect(watch.get().changes.size).toBe(0);
    expect(watch.get().revision).toBe(0);
  });

  it("settles a change only once a list carries it", async () => {
    const { watch, changed } = activity();
    await changed("a", 50, "me", "own");
    watch.settle([{ epicId: "a", recentAtMs: 49 }]);
    expect(watch.get().changes.has("a")).toBe(true);
    watch.settle([{ epicId: "a", recentAtMs: 50 }]);
    expect(watch.get().changes.has("a")).toBe(false);
  });
});

describe("followActivity", () => {
  it("reads again, more slowly, until the list carries the change", async () => {
    const { remote, watch, changed } = activity();
    const reread = vi.fn(() => Promise.resolve());
    followActivity(remote, reread);

    await changed("a", 50, "me", "own");
    await vi.advanceTimersByTimeAsync(749);
    expect(reread).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reread).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(reread).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(reread).toHaveBeenCalledTimes(2);
    watch.settle([{ epicId: "a", recentAtMs: 50 }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reread).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reread).toHaveBeenCalledTimes(3);
  });

  it("reads three times after a removal", async () => {
    const { remote, stream } = activity();
    const reread = vi.fn(() => Promise.resolve());
    followActivity(remote, reread);
    stream.emit(
      {
        kind: "remove",
        hasBinaryPayload: false,
        epicId: "a",
        chatId: "c",
        ownerUserId: "me",
        originHostId: "host",
        ownerEpoch: 1,
        reason: "deleted",
        listRevision: { epoch: "e", revision: 2 },
      },
      null,
    );
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reread).toHaveBeenCalledTimes(3);
  });

  it("stops reading once it is ended", async () => {
    const { remote, changed } = activity();
    const reread = vi.fn(() => Promise.resolve());
    const end = followActivity(remote, reread);
    await changed("a", 50, "me", "own");
    end();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reread).not.toHaveBeenCalled();
  });
});

describe("liftedItem", () => {
  const [row]: readonly HistoryItem[] = buildHistoryItemsFromTasks(
    [withHistoryRowPeer(listTask("a", 50, {}), "host")],
    100,
    "me",
    new Set(),
  );

  it("moves a row up to a newer change", () => {
    expect(liftedItem(row, 60, 100).recentAtMs).toBe(60);
  });

  it("is the same row for a change the list already carries", () => {
    expect(liftedItem(row, undefined, 100)).toBe(row);
    expect(liftedItem(row, 50, 100)).toBe(row);
  });
});
