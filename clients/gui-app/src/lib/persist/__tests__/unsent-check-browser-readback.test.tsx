import { expect, it, vi } from "vitest";
import { start } from "./unsent-browser-test-support";
import { firstCheck, grant, reply } from "./unsent-check-support";

it.each(["lost", "absent", "refused", "unreadable"] as const)(
  "browser reads back the original key without a second write (%s)",
  async (outcome) => {
    const { a, row, key } = await start("saved");
    a.session.enableSendCheck?.();
    grant(a.session, true);
    const request = firstCheck(a.session);
    const read = localStorage.getItem.bind(localStorage);
    const write = localStorage.setItem.bind(localStorage);
    const original = read(key);
    const writes: string[] = [];
    let checked = false;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation((k) => {
      if (k === key && writes.length) {
        checked = true;
        if (outcome === "unreadable") throw Error("read failed");
      }
      return read(k);
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((k, value) => {
      if (k !== key) return write(k, value);
      writes.push(value);
      if (outcome === "refused") throw Error("quota exceeded");
      write(k, value);
      // Storage gives no acknowledgement. The key can already be gone
      // when the writer looks for its tombstone.
      if (outcome === "absent") localStorage.removeItem(k);
      else throw Error("answer lost");
    });
    await reply(a.session, request, "accepted");
    expect(writes).toEqual(["null"]);
    const removed = outcome === "absent" ? null : "null";
    expect(read(key)).toBe(outcome === "refused" ? original : removed);
    expect(row.canRetry()).toBe(
      outcome === "refused" || outcome === "unreadable",
    );
    expect(row.visible()).toBe(row.canRetry());
    expect(checked).toBe(true);
  },
);
