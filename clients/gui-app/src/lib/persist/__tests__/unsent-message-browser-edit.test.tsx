import { act, cleanup, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { snapshotStorage } from "./per-account-task-drafts-phone.fixture";
import { controls } from "./unsent-window-test-support";
import { openTab, start } from "./unsent-browser-test-support";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  address,
  composerDoc,
  identity,
} from "./mirrored-draft-delivery-test-support";

it.each(["crash", "delete failure"] as const)(
  "a web Edit survives %s between draft commit and row retirement",
  async (fault) => {
    const { a, id, row, key } = await start("saved");
    const newer = composerDoc("newer");
    act(() =>
      a.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, newer, null),
    );
    await a.idle();
    const localWrite = localStorage.setItem.bind(localStorage);
    const sessionWrite = sessionStorage.setItem.bind(sessionStorage);
    const snapshots: Record<string, string>[] = [];
    const intercept = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, name, value) {
        if (name === key && value === "null") {
          snapshots.push(snapshotStorage(localStorage));
          if (fault === "delete failure")
            throw new DOMException("full", "QuotaExceededError");
        }
        if (this === sessionStorage) sessionWrite(name, value);
        else localWrite(name, value);
      });
    await act(() => Promise.resolve(row.press("edit")));
    intercept.mockRestore();
    expect(snapshots).toHaveLength(fault === "crash" ? 1 : 2);
    cleanup();
    a.session.handle.dispose();
    if (fault === "crash") {
      // Reopen exactly the bytes present before the first tombstone.
      localStorage.clear();
      for (const [name, value] of Object.entries(snapshots[0]))
        localStorage.setItem(name, value);
    }
    const b = await openTab(identity.userId);
    const next = await controls(b, id);
    const merged = {
      type: "doc",
      content: [...(MESSAGE_CONTENT.content ?? []), ...newer.content],
    };
    expect(next.draft()).toEqual(merged);
    expect(next.canRetry()).toBe(false);
    // Even a stale action captured before the transfer cannot send.
    expect(
      await b.session.handle.store.getState().recoverUnsentMessage(id, {
        kind: "retry",
        prepare: (dispatch, { settings }) =>
          dispatch(sendable(MESSAGE_CONTENT), settings, null),
      }),
    ).toBe(false);
    await act(() => Promise.resolve(next.press("edit")));
    await waitFor(() => expect(next.read()).toBeNull());
    expect(localStorage.getItem(key)).toBe("null");
    expect(next.draft()).toEqual(merged);
    expect(b.session.sent.filter((f) => f.kind === "send")).toEqual([]);
  },
);
