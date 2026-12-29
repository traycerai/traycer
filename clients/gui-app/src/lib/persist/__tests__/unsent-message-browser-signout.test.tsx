import { act, cleanup, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { identity } from "./mirrored-draft-delivery-test-support";
import { controls } from "./unsent-window-test-support";
import { locks, openTab, start } from "./unsent-browser-test-support";

it.each(["uncertain", "taken back by Edit"] as const)(
  "releases custody on sign-out with a message %s and reopens only for its owner",
  async (variant) => {
    const { a, id, row, key } = await start("saved");
    const retryLocks = () =>
      locks.heldNames().filter((name) => name.includes("retry-unsent"));
    const consent = Promise.withResolvers<boolean>();
    if (variant === "uncertain") {
      row.askBeforeSending(consent.promise);
      await act(() => Promise.resolve(row.press("retry")));
      expect(retryLocks()).toHaveLength(1);
    } else {
      await act(() => Promise.resolve(row.press("edit")));
      expect(row.draft()).toEqual(MESSAGE_CONTENT);
    }
    act(() => a.useAuthStore.getState().setSignedOut());
    await waitFor(() => expect(retryLocks()).toEqual([]));
    cleanup();
    a.session.handle.dispose();
    consent.resolve(true);
    expect(a.session.sent.filter((f) => f.kind === "send")).toHaveLength(1);
    expect(localStorage.getItem(key) === "null").toBe(variant !== "uncertain");
    const other = await openTab("other");
    const hidden = await controls(other, id);
    expect(hidden.visible()).toBe(false);
    expect(hidden.draft()).not.toEqual(MESSAGE_CONTENT);
    cleanup();
    other.session.handle.dispose();
    const owner = await openTab(identity.userId);
    const restored = await controls(owner, id);
    if (variant === "uncertain") {
      expect(restored.read()?.restoreContent).toEqual(MESSAGE_CONTENT);
      expect(restored.canRetry()).toBe(true);
      expect(restored.draft()).not.toEqual(MESSAGE_CONTENT);
    } else {
      expect(restored.read()).toBeNull();
      expect(restored.draft()).toEqual(MESSAGE_CONTENT);
    }
    expect(owner.session.sent.filter((f) => f.kind === "send")).toEqual([]);
  },
);
