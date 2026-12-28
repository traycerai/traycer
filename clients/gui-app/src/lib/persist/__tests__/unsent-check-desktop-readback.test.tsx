import { expect, it, vi } from "vitest";
import { persistKey, recordMapStorageKey, STORE_KEYS } from "../keys";
import { twoWindows } from "./unsent-window-test-support";
import { firstCheck, grant, reply } from "./unsent-check-support";

it.each(["lost", "undecided", "refused", "unreadable", "fenced"] as const)(
  "desktop reconciles the removal in the writing window (%s)",
  async (outcome) => {
    const { b, second, saved, id } = await twoWindows("desktop");
    b.session.enableSendCheck?.();
    grant(b.session, true);
    const request = firstCheck(b.session);
    const key = recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), id);
    const original = saved.read(key);
    const call = saved.store.call.bind(saved.store);
    const operations: string[] = [];
    const spy = vi
      .spyOn(saved.store, "call")
      .mockImplementation((input, caller) => {
        if (
          input.kind === "get" &&
          input.key === key &&
          caller.windowId === "w2" &&
          operations.length
        ) {
          operations.push("read");
          if (outcome === "unreadable") throw Error("read failed");
        }
        if (
          input.kind !== "write" ||
          !input.writes.some((w) => w.kind === "put" && w.key === key)
        )
          return call(input, caller);
        operations.push("write");
        if (outcome === "refused") throw Error("write failed");
        if (outcome === "fenced")
          return {
            response: { kind: "fenced", revision: input.clearRevision + 1 },
            changedKeys: [],
            evictedKeys: [],
          };
        const result = call(input, caller);
        if (outcome === "undecided")
          return {
            ...result,
            response: { kind: "undecided", reason: "unproven" },
          };
        throw Error("answer lost");
      });
    try {
      await reply(b.session, request, "changed");
      const refused = outcome === "refused" || outcome === "fenced";
      expect(saved.read(key)).toBe(refused ? original : "null");
      expect(second.canRetry()).toBe(refused || outcome === "unreadable");
      expect(second.visible()).toBe(second.canRetry());
      expect(operations).toEqual(["write", "read"]);
    } finally {
      spy.mockRestore();
    }
  },
);
