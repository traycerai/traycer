import { describe, expect, it } from "vitest";
import type { DraftImagePrepare } from "../../../ipc-contracts/draft-image-types";
import {
  DraftImageRootPolls,
  type DraftImagePollWindow,
} from "../draft-image-root-polls";

interface Harness {
  readonly polls: DraftImageRootPolls;
  readonly sent: Map<string, DraftImagePrepare[]>;
  readonly windows: DraftImagePollWindow[];
  expire(): void;
}

function harness(windowIds: readonly string[]): Harness {
  const sent = new Map<string, DraftImagePrepare[]>();
  const timers: Array<() => void> = [];
  const windows: DraftImagePollWindow[] = windowIds.map((windowId) => ({
    windowId,
    send: (prepare) => {
      sent.set(windowId, [...(sent.get(windowId) ?? []), prepare]);
      return true;
    },
  }));
  const polls = new DraftImageRootPolls({
    windows: () => windows,
    timeoutMs: 10_000,
    schedule: (_delay, callback) => {
      timers.push(callback);
      return { cancel: () => timers.splice(timers.indexOf(callback), 1) };
    },
  });
  return {
    polls,
    sent,
    windows,
    expire: () => {
      for (const timer of [...timers]) timer();
    },
  };
}

const candidates = new Set(["a", "b", "c"]);

describe("DraftImageRootPolls", () => {
  it("answers the union of every window's roots once all have answered", async () => {
    const { polls, sent } = harness(["w1", "w2"]);

    const { id, result } = polls.open(candidates);
    expect(sent.get("w1")).toEqual([{ id, candidates: ["a", "b", "c"] }]);
    expect(sent.get("w2")).toEqual([{ id, candidates: ["a", "b", "c"] }]);
    polls.answer("w1", { id, rooted: ["a"] });
    polls.answer("w2", { id, rooted: ["c"] });

    const answer = await result;
    expect(answer?.rooted).toEqual(new Set(["a", "c"]));
    expect(answer?.current()).toBe(true);
  });

  it("marks a finished answer stale once the windows change", async () => {
    const { polls } = harness(["w1"]);

    const { id, result } = polls.open(candidates);
    polls.answer("w1", { id, rooted: [] });
    const answer = await result;
    polls.windowsChanged();

    expect(answer?.current()).toBe(false);
  });

  it("holds with no window to ask", async () => {
    const { polls, sent } = harness([]);

    expect(await polls.open(candidates).result).toBeNull();
    expect(sent.size).toBe(0);
  });

  it("holds when a window answers unknown", async () => {
    const { polls, sent } = harness(["w1", "w2"]);

    const { id, result } = polls.open(candidates);
    expect(sent.get("w2")).toEqual([{ id, candidates: ["a", "b", "c"] }]);
    polls.answer("w1", { id, rooted: [] });
    polls.answer("w2", { id, rooted: null });

    expect(await result).toBeNull();
  });

  it("holds when a window does not answer in time", async () => {
    const { polls, expire } = harness(["w1", "w2"]);

    const { id, result } = polls.open(candidates);
    polls.answer("w1", { id, rooted: [] });
    expire();

    expect(await result).toBeNull();
  });

  it("holds when the windows change or a document is lost mid-pass", async () => {
    const { polls } = harness(["w1"]);

    const { id, result } = polls.open(candidates);
    polls.windowsChanged();
    polls.answer("w1", { id, rooted: [] });

    expect(await result).toBeNull();
  });

  it("ignores an answer to an earlier pass", async () => {
    const { polls, expire } = harness(["w1"]);
    const first = polls.open(candidates);
    const second = polls.open(candidates);
    expect(await first.result).toBeNull();

    polls.answer("w1", { id: first.id, rooted: [] });
    expire();

    expect(await second.result).toBeNull();
  });

  it("holds when a window cannot be asked", async () => {
    const { polls, windows } = harness(["w1"]);
    windows.push({ windowId: "w2", send: () => false });

    expect(await polls.open(candidates).result).toBeNull();
  });
});
