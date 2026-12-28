import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  identity,
  dispatchCaptured,
} from "./mirrored-draft-delivery-test-support";
import { controls, lose } from "./unsent-window-test-support";
import { openTab, start } from "./unsent-browser-test-support";
import { checks, firstCheck, grant, reply } from "./unsent-check-support";

it.each(["accepted", "changed", "unknown", "silent", "blocked"] as const)(
  "checks a saved row once on a late grant (%s)",
  async (status) => {
    const { a, row, id, key } = await start("saved");
    const { session } = a;
    expect(checks(session)).toEqual([]);
    const original = localStorage.getItem(key);
    expect(original).toBeTruthy();
    grant(session, false);
    session.enableSendCheck?.();
    grant(session, false);
    expect(checks(session)).toEqual([]);
    grant(session, true);
    grant(session, true);
    const check = firstCheck(session);
    expect(check.target).toEqual({
      messageId: id,
      clientActionId: row.read()?.unconfirmedActionId,
    });
    const write = localStorage.setItem.bind(localStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((k, v) => {
        if (status === "blocked" && k === key) throw Error("full");
        write(k, v);
      });
    if (status !== "silent")
      await reply(session, check, status === "blocked" ? "accepted" : status);
    if (status === "unknown") await reply(session, check, "accepted");
    const retired = status === "accepted" || status === "changed";
    expect(localStorage.getItem(key)).toBe(retired ? "null" : original);
    expect(row.visible()).toBe(!retired);
    expect(spy.mock.calls.filter(([k]) => k === key)).toHaveLength(
      retired || status === "blocked" ? 1 : 0,
    );
    expect(checks(session)).toHaveLength(1);
  },
);

it("does not check a healthy send or ask a pre-1.79 host", async () => {
  const a = await openTab(identity.userId);
  const id = dispatchCaptured(a);
  const row = await controls(a, id);
  expect(row.visible()).toBe(false);
  expect(checks(a.session)).toHaveLength(0);
  act(() => lose(a));
  expect(row.visible()).toBe(true);
  expect(checks(a.session)).toHaveLength(0);
});
