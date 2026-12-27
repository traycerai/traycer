import { act, cleanup } from "@testing-library/react";
import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { identity } from "./mirrored-draft-delivery-test-support";
import { snapshotStorage } from "./per-account-task-drafts-phone.fixture";
import { controls } from "./unsent-window-test-support";
import { locks, openTab, start } from "./unsent-browser-test-support";
import { nextFakeWebLocksClient } from "../test-support/fake-web-locks";

it.each([
  { source: "live", button: "edit" },
  { source: "saved", button: "edit" },
  { source: "waiting", button: "edit" },
  { source: "refused", button: "edit" },
  { source: "live", button: "remove" },
  { source: "saved", button: "remove" },
  { source: "refused", button: "remove" },
] as const)(
  "$button on a $source message survives a crash while a sibling holds the account grant",
  async ({ source, button }) => {
    const { a, id, edit, row, key } = await start(source);
    const pending = Object.values(
      a.session.handle.store.getState().pendingActions,
    ).find((action) => action.messageId === id);
    if (source === "live") {
      expect(localStorage.getItem(key)).toBeNull();
      expect(pending?.withdrawal?.signal.aborted).toBe(false);
    }
    const hold = Promise.withResolvers<void>();
    const busy = Promise.withResolvers<void>();
    const other = navigator.locks.request(
      "traycer-account-retirement",
      async () => {
        busy.resolve();
        await hold.promise;
      },
    );
    await busy.promise;
    nextFakeWebLocksClient();
    await act(() => {
      if (button === "edit") edit();
      else row.press("remove");
      return Promise.resolve();
    });
    if (source === "live")
      expect(pending?.withdrawal?.signal.aborted).toBe(true);
    const disk = snapshotStorage(localStorage);
    cleanup();
    a.session.handle.dispose();
    locks.releaseAll();
    nextFakeWebLocksClient();
    hold.resolve();
    await other;
    localStorage.clear();
    for (const [name, value] of Object.entries(disk))
      localStorage.setItem(name, value);
    const b = await openTab(identity.userId);
    const next = await controls(b, id);
    if (button === "remove") {
      expect(next.read()).toBeNull();
      expect(next.visible()).toBe(false);
      expect(next.draft()).not.toEqual(MESSAGE_CONTENT);
      expect(b.session.sent.filter((f) => f.kind === "send")).toEqual([]);
      return;
    }
    expect(next.read()?.restoreContent).toEqual(MESSAGE_CONTENT);
    expect(next.draft()).not.toEqual(MESSAGE_CONTENT);
    await act(() => Promise.resolve(next.press("edit")));
    expect(next.draft()).toEqual(MESSAGE_CONTENT);
    expect(localStorage.getItem(key)).toBe("null");
    expect(locks.heldNames().filter((n) => n.includes("retry-unsent"))).toEqual(
      [],
    );
  },
);
