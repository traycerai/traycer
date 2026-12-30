import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  authorIsGone,
  authorOfEditHere,
  inSendTurn,
  renewAuthor,
  seenAsAuthor,
  thisPage,
} from "@/lib/persist/draft-author";

let locks: FakeWebLocks;

beforeEach(() => {
  locks = installFakeWebLocks();
});

afterEach(() => {
  locks.releaseAll();
  locks.restore();
});

it("holds nothing for a page nobody typed in", () => {
  renewAuthor();
  expect(thisPage()).not.toBe("");
  expect(locks.heldNames()).toEqual([]);
});

it("counts every author as there without Web Locks, and gives no turn", async () => {
  locks.remove();
  const gone = vi.fn();

  expect(await authorIsGone("someone", "draft", gone)).toBe(false);
  expect(await authorIsGone(undefined, "draft", gone)).toBe(false);
  expect(await seenAsAuthor()).toBe(true);
  const run = vi.fn(() => Promise.resolve());
  expect(await inSendTurn("draft", run)).toBe("no turn");
  expect(run).not.toHaveBeenCalled();
});

it("waits with a send until the page's new name is held", async () => {
  authorOfEditHere();
  await seenAsAuthor();
  const grant = locks.holdGrants();
  renewAuthor();
  const seen = vi.fn();
  const waiting = seenAsAuthor().then(seen);
  await Promise.resolve();
  expect(seen).not.toHaveBeenCalled();

  grant();
  await waiting;

  expect(seen).toHaveBeenCalledWith(true);
  expect(locks.heldNames()).toEqual([`traycer-draft-author:${thisPage()}`]);
});

it("gives a turn that was granted too late to nobody", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const grant = locks.holdGrants();
  const run = vi.fn(() => Promise.resolve());
  const turn = inSendTurn("draft", run);
  await vi.advanceTimersByTimeAsync(80_000);
  expect(await turn).toBe("no turn");

  grant();
  expect(await inSendTurn("draft", () => Promise.resolve("next"))).toBe("next");
  expect(run).not.toHaveBeenCalled();
});

it("passes on what a send in its turn fails with", async () => {
  await expect(
    inSendTurn("draft", () => Promise.reject(new Error("offline"))),
  ).rejects.toThrow("offline");
});
