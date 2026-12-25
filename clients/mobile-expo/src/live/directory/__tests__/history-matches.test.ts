import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localMatches } from "../history/matches";
import { fakeComputer, foundContexts, worktree } from "./support";

vi.mock("react-native", async () => (await import("./support")).reactNative);

beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
afterEach(() => vi.useRealTimers());

const OWNERS = [
  { epicId: "a", ownerKind: "chat", ownerId: "c", updatedAt: 1 },
] as const;

async function searching(query: string) {
  const computer = fakeComputer();
  const matches = localMatches(computer.computer, query);
  return {
    ...computer,
    matches,
    async show() {
      const stop = matches.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(10);
      return stop;
    },
    found: () => [...matches.get().tasks.rows.keys()],
  };
}

describe("a failed worktree listing", () => {
  it("is an error for a pull request number search until it lists", async () => {
    const { fail, answer, matches, show } = await searching("#77");
    fail("worktree.listAllForHost", "No listing.");
    const stop = await show();
    expect(matches.get().error).toBe("No listing.");
    stop();

    answer("worktree.listAllForHost", () => ({
      worktrees: [],
      nextCursor: null,
    }));
    await show();
    expect(matches.get().error).toBeNull();
  });

  it("is no error for a search of words", async () => {
    const { fail, asked, matches, show } = await searching("zebra");
    fail("worktree.listAllForHost", "No listing.");
    await show();
    expect(asked("worktree.listAllForHost")).toHaveLength(1);
    expect(matches.get().error).toBeNull();
  });
});

describe("local matches", () => {
  it.each(["zebra", "#77"])(
    "finds the task whose worktree has %s",
    async (query) => {
      const { answer, show, found } = await searching(query);
      answer("worktree.listAllForHost", () => ({
        worktrees: [
          worktree("/w/one", {
            branch: "feat/zebra",
            prNumber: 77,
            owners: [...OWNERS],
          }),
        ],
        nextCursor: null,
      }));
      answer("epic.getTaskContexts", (params) => foundContexts(params, []));
      await show();
      expect(found()).toEqual(["a"]);
    },
  );

  it("reports a failed task read and clears it on refresh", async () => {
    const { answer, fail, matches, show, found } = await searching("zebra");
    answer("worktree.listAllForHost", () => ({
      worktrees: [worktree("/w/one", { branch: "zebra", owners: [...OWNERS] })],
      nextCursor: null,
    }));
    fail("epic.getTaskContexts", "No tasks.");
    await show();
    expect(matches.get().error).toBe("No tasks.");

    answer("epic.getTaskContexts", (params) => foundContexts(params, []));
    await matches.refresh();
    expect(matches.get().error).toBeNull();
    expect(found()).toEqual(["a"]);
  });
});
