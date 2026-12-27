import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { persistKey, recordMapStorageKey, STORE_KEYS } from "../keys";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
  type FakeWebLocks,
} from "../test-support/fake-web-locks";
import {
  address,
  composerDoc,
  dispatchCaptured,
  identity,
} from "./mirrored-draft-delivery-test-support";
import { snapshotStorage } from "./per-account-task-drafts-phone.fixture";
import { controls, lose, snapshot } from "./unsent-window-test-support";

let locks: FakeWebLocks;
const close: Array<() => void> = [];
beforeEach(() => {
  localStorage.clear();
  locks = installFakeWebLocks();
});
afterEach(() => {
  cleanup();
  for (const dispose of close.splice(0)) dispose();
  vi.restoreAllMocks();
  locks.releaseAll();
  nextFakeWebLocksClient();
  locks.restore();
  localStorage.clear();
});

async function openTab(userId: string) {
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: "tester" },
    profile: { userId, userName: "tester", email: "tester@example.test" },
  });
  const { draftsServedByMainProcess } = await import("../desktop-drafts");
  const { desktopLandingSends } = await import("../landing-sends-port");
  const { desktopUndeliveredSends } = await import("../undelivered-sends-port");
  expect([
    draftsServedByMainProcess(),
    desktopLandingSends(),
    desktopUndeliveredSends(),
  ]).toEqual([false, false, false]);
  const chat =
    await import("@/stores/chats/__tests__/chat-session-test-support");
  const composer = await import("@/stores/composer/composer-draft-store");
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  const session = chat.createLegacyChatSessionHarness({ ...identity, userId });
  const { requireAccountStorageLock } = await import("../account-storage-lock");
  const idle = () => requireAccountStorageLock(() => undefined);
  const tab = { chat, composer, mirror, session, idle, useAuthStore };
  close.push(() => session.handle.dispose());
  await composer.useComposerDraftStore.persist.rehydrate();
  await idle();
  snapshot(tab);
  return tab;
}

async function start() {
  const a = await openTab(identity.userId);
  const id = dispatchCaptured(a);
  lose(a);
  const row = await controls(a, id);
  expect(row.canRetry()).toBe(true);
  return {
    a,
    id,
    row,
    key: recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), id),
  };
}

it.each(["crash", "delete failure"] as const)(
  "a web Edit survives %s between draft commit and row retirement",
  async (fault) => {
    const { a, id, row, key } = await start();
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

it("keeps the saved text if the editing tab dies before a sibling releases the account grant", async () => {
  const { a, id, row, key } = await start();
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
  await act(() => Promise.resolve(row.press("edit")));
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
  expect(next.read()?.restoreContent).toEqual(MESSAGE_CONTENT);
  expect(next.draft()).not.toEqual(MESSAGE_CONTENT);
  await act(() => Promise.resolve(next.press("edit")));
  expect(next.draft()).toEqual(MESSAGE_CONTENT);
  expect(localStorage.getItem(key)).toBe("null");
  expect(locks.heldNames().filter((n) => n.includes("retry-unsent"))).toEqual(
    [],
  );
});

it.each(["uncertain", "taken back by Edit"] as const)(
  "releases custody on sign-out with a message %s and reopens only for its owner",
  async (variant) => {
    const { a, id, row, key } = await start();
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
    cleanup();
    a.session.handle.dispose();
    consent.resolve(true);
    await waitFor(() => expect(retryLocks()).toEqual([]));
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
