import { act, cleanup, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { snapshotStorage } from "./per-account-task-drafts-phone.fixture";
import { controls } from "./unsent-window-test-support";
import { locks, openTab, start } from "./unsent-browser-test-support";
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
        prepare: (dispatch) => dispatch(sendable(MESSAGE_CONTENT)),
      }),
    ).toBe(false);
    await act(() => Promise.resolve(next.press("edit")));
    await waitFor(() => expect(next.read()).toBeNull());
    expect(localStorage.getItem(key)).toBe("null");
    expect(next.draft()).toEqual(merged);
    expect(b.session.sent.filter((f) => f.kind === "send")).toEqual([]);
  },
);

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
