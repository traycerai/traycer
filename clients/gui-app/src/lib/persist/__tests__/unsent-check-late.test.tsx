import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { start, locks } from "./unsent-browser-test-support";
import { lose } from "./unsent-window-test-support";
import { checks, firstCheck, grant, reply } from "./unsent-check-support";

async function checking() {
  const tab = await start("saved");
  const { session } = tab.a;
  session.enableSendCheck?.();
  grant(session, true);
  return { ...tab, session, check: firstCheck(session) };
}

it.each(["edit", "remove", "retry"] as const)(
  "keeps a receipt from preempting %s",
  async (button) => {
    const { session, check, key, row } = await checking();
    const consent = Promise.withResolvers<boolean>();
    if (button === "retry") row.askBeforeSending(consent.promise);
    await act(() => Promise.resolve(row.press(button)));
    const after = localStorage.getItem(key);
    const spy = vi.spyOn(Storage.prototype, "setItem");
    await reply(session, check, "accepted");
    expect(spy.mock.calls.filter(([k]) => k === key)).toEqual([]);
    expect(localStorage.getItem(key)).toBe(after);
    if (button === "retry") {
      expect(row.retrying()).toBe(true);
      expect(after).not.toBe("null");
      await act(() => {
        consent.resolve(false);
        return consent.promise;
      });
      expect(row.visible()).toBe(false);
      expect(localStorage.getItem(key)).toBe("null");
    } else {
      expect(after).toBe("null");
      if (button === "edit") expect(row.draft()).toEqual(MESSAGE_CONTENT);
      else expect(row.draft()).not.toEqual(MESSAGE_CONTENT);
    }
  },
);

it("discards an earlier connection's answer even for the same wire IDs", async () => {
  const { a, session, check, row } = await checking();
  act(() => lose(a));
  const second = checks(session)[1];
  expect(second.target).toEqual(check.target);
  expect(second.requestId).not.toBe(check.requestId);
  await reply(session, check, "changed");
  expect(row.visible()).toBe(true);
  await reply(session, second, "changed");
  expect(row.visible()).toBe(false);
});

it("does not spend the previous account's answer after switching accounts", async () => {
  const { a, session, check, key } = await checking();
  const before = localStorage.getItem(key);
  act(() => {
    a.useAuthStore.getState().setSignedOut();
    a.useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "other", username: "other" },
      profile: {
        userId: "other",
        userName: "other",
        email: "other@example.test",
      },
    });
  });
  await reply(session, check, "accepted");
  expect(localStorage.getItem(key)).toBe(before);
});

it("compares the entire saved row under the grant before removing", async () => {
  const { session, check, row, key } = await checking();
  const release = locks.holdGrants();
  await reply(session, check, "accepted");
  const replacement = JSON.stringify({ ...row.read(), sentAt: 123 });
  localStorage.setItem(key, replacement);
  await act(() => Promise.resolve(release()));
  expect(localStorage.getItem(key)).toBe(replacement);
  expect(row.read()?.sentAt).toBe(123);
});

it("does not apply a revoked reply after access returns", async () => {
  const { session, check, row, key } = await checking();
  const original = localStorage.getItem(key);
  grant(session, false);
  grant(session, true);
  await reply(session, check, "accepted");
  expect(localStorage.getItem(key)).toBe(original);
  expect(row.visible()).toBe(true);
  expect(checks(session)).toHaveLength(1);
});
