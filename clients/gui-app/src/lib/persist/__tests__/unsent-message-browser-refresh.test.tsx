import { act } from "@testing-library/react";
import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { persistKey, recordMapStorageKey, STORE_KEYS } from "../keys";
import { locks, start } from "./unsent-browser-test-support";

it.each(["remove", "edit", "retry"] as const)(
  "keeps the original %s valid when a sibling removes another row before the lock grant",
  async (button) => {
    const { a, row, key } = await start("saved");
    const before = row.read();
    const release = locks.holdGrants();
    await act(() => Promise.resolve(row.press(button)));
    const other = recordMapStorageKey(
      persistKey(STORE_KEYS.unsentMessages),
      "other",
    );
    act(() => {
      localStorage.setItem(other, "null");
      window.dispatchEvent(
        new StorageEvent("storage", { key: other, newValue: "null" }),
      );
    });
    expect(row.read()).toEqual(before);
    expect(row.read()).not.toBe(before);
    await act(() => Promise.resolve(release()));
    if (button === "retry") {
      expect(a.session.sent.filter((f) => f.kind === "send")).toHaveLength(2);
    } else {
      expect(localStorage.getItem(key)).toBe("null");
      if (button === "edit") expect(row.draft()).toEqual(MESSAGE_CONTENT);
      else expect(row.draft()).not.toEqual(MESSAGE_CONTENT);
    }
  },
);

it.each(["replacement", "tombstone"] as const)(
  "does not apply consent to a %s even before its storage event arrives",
  async (change) => {
    const { a, row, key } = await start("saved");
    const consent = Promise.withResolvers<boolean>();
    row.askBeforeSending(consent.promise);
    await act(() => Promise.resolve(row.press("retry")));
    expect(row.retrying()).toBe(true);
    const replacement =
      change === "replacement"
        ? { ...row.read(), reason: "new refusal" }
        : null;
    localStorage.setItem(key, JSON.stringify(replacement));
    await act(() => {
      consent.resolve(true);
      return consent.promise;
    });
    expect(a.session.sent.filter((f) => f.kind === "send")).toHaveLength(1);
    expect(row.read()).toEqual(replacement);
  },
);

it("does not remove a replacement installed while the original Remove waits for its grant", async () => {
  const { row, key } = await start("saved");
  const release = locks.holdGrants();
  await act(() => Promise.resolve(row.press("remove")));
  const value = JSON.stringify({ ...row.read(), reason: "new refusal" });
  act(() => {
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  });
  await act(() => Promise.resolve(release()));
  expect(localStorage.getItem(key)).toBe(value);
  expect(row.read()?.reason).toBe("new refusal");
});
