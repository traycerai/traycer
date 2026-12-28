import { act, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { nextFakeWebLocksClient } from "../test-support/fake-web-locks";
import { twoWindows } from "./unsent-window-test-support";
import { firstCheck, grant, reply } from "./unsent-check-support";
import { persistKey, recordMapStorageKey, STORE_KEYS } from "../keys";

it.each(["accepted", "changed", "failure", "sibling"] as const)(
  "desktop %s checks the original row under the shared grant",
  async (outcome) => {
    const { a, b, first, second, locks, saved, id } =
      await twoWindows("desktop");
    b.session.enableSendCheck?.();
    grant(b.session, true);
    const request = firstCheck(b.session);
    const key = recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), id);
    const original = saved.read(key);
    expect(original).toBe(JSON.stringify(first.read()));
    if (outcome === "sibling") {
      await act(() => Promise.resolve(first.press("retry")));
      expect(a.session.sent.filter((f) => f.kind === "send")).toHaveLength(2);
      nextFakeWebLocksClient();
    }
    const writes: boolean[] = [];
    const originalCall = saved.store.call.bind(saved.store);
    const spy = vi
      .spyOn(saved.store, "call")
      .mockImplementation((request, caller) => {
        if (
          request.kind === "write" &&
          request.writes.some((w) => w.kind === "put" && w.key === key)
        ) {
          writes.push(
            locks.heldNames().some((name) => name.includes("retry-unsent")),
          );
          if (outcome === "failure") throw Error("write refused");
        }
        return originalCall(request, caller);
      });
    try {
      await reply(
        b.session,
        request,
        outcome === "changed" ? "changed" : "accepted",
      );
      expect(writes).toEqual(outcome === "sibling" ? [] : [true]);
      if (outcome === "failure" || outcome === "sibling") {
        expect(saved.read(key)).toBe(original);
        expect(second.visible()).toBe(true);
      } else {
        expect(saved.read(key)).toBe("null");
        await waitFor(() =>
          expect([first.read(), second.read()]).toEqual([null, null]),
        );
      }
    } finally {
      spy.mockRestore();
    }
  },
);
