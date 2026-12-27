import { act, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { nextFakeWebLocksClient } from "../test-support/fake-web-locks";
import { lose, twoWindows } from "./unsent-window-test-support";

it.each(["retry", "edit", "remove"] as const)(
  "never spends a delayed second retry on a replacement offer before the sibling presses %s",
  async (button) => {
    const { a, b, first, second, locks, saved } = await twoWindows("desktop");
    const original = first.draft();
    const consent = Promise.withResolvers<boolean>();
    const owns = () =>
      locks.heldNames().some((name) => name.includes("retry-unsent"));
    const sends = () => a.session.sent.filter((f) => f.kind === "send");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      await act(() => Promise.resolve(first.press("retry")));
      expect(sends()).toHaveLength(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(first.retrying()).toBe(false);
      first.askBeforeSending(consent.promise);
      await act(() => Promise.resolve(first.press("retry")));
      expect(first.retrying()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await act(() => Promise.resolve(lose(a)));
    await act(() => {
      consent.resolve(true);
      return consent.promise;
    });
    expect(sends()).toHaveLength(2);
    nextFakeWebLocksClient();
    const effects: boolean[] = [];
    // Observe the actual writes, not the grant request or the prepared callback.
    const write = saved.store.call.bind(saved.store);
    const intercepted = vi
      .spyOn(saved.store, "call")
      .mockImplementation((request, caller) => {
        if (
          request.kind === "write" &&
          request.writes.some((w) => w.kind === "put" && w.value === "null")
        )
          effects.push(owns());
        return write(request, caller);
      });
    const call = b.landingSends.call.bind(b.landingSends);
    const restore = vi
      .spyOn(b.landingSends, "call")
      .mockImplementation((request) => {
        if (request.kind === "restore-draft") effects.push(owns());
        return call(request);
      });
    const frames = b.session.sent;
    if (!Array.isArray(frames)) throw new Error("Expected captured frames");
    const push = vi
      .spyOn(frames, "push")
      .mockImplementation((...values: unknown[]) => {
        effects.push(owns());
        return Array.prototype.push.apply(frames, values);
      });
    onTestFinished(() => {
      intercepted.mockRestore();
      restore.mockRestore();
      push.mockRestore();
    });
    await act(() => Promise.resolve(second.press(button)));
    expect(effects).toEqual(button === "edit" ? [true, true] : [true]);
    if (button === "retry") {
      expect(b.session.sent.filter((f) => f.kind === "send")).toHaveLength(1);
      expect(owns()).toBe(true);
    } else {
      await waitFor(() => expect(first.read()).toBeNull());
      act(() => lose(a));
      expect([first.read(), second.read()]).toEqual([null, null]);
      expect(second.draft()).toEqual(
        button === "edit" ? MESSAGE_CONTENT : original,
      );
    }
    expect(sends()).toHaveLength(2);
  },
);

it("finishes the same desktop Edit after both deletion attempts fail", async () => {
  const { first, second, saved, main } = await twoWindows("desktop");
  const write = saved.store.call.bind(saved.store);
  let failures = 0;
  const intercepted = vi
    .spyOn(saved.store, "call")
    .mockImplementation((request, caller) => {
      if (
        request.kind === "write" &&
        request.writes.some((w) => w.kind === "put" && w.value === "null")
      ) {
        failures++;
        return {
          response: { kind: "unavailable", reason: "disk full" },
          changedKeys: [],
          evictedKeys: [],
        };
      }
      return write(request, caller);
    });
  await act(() => Promise.resolve(first.press("edit")));
  intercepted.mockRestore();
  expect(failures).toBe(2);
  expect(first.draft()).toEqual(MESSAGE_CONTENT);
  await act(() => main.flush());
  await waitFor(() => expect(second.read()?.editing).toBe(true));
  expect(second.canRetry()).toBe(false);
  nextFakeWebLocksClient();
  await act(() => Promise.resolve(second.press("edit")));
  await act(() => main.flush());
  await waitFor(() =>
    expect([first.read(), second.read()]).toEqual([null, null]),
  );
  expect(second.draft()).toEqual(MESSAGE_CONTENT);
});
