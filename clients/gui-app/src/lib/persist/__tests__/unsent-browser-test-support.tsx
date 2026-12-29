import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { persistKey, recordMapStorageKey, STORE_KEYS } from "../keys";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
  type FakeWebLocks,
} from "../test-support/fake-web-locks";
import {
  base,
  dispatchCaptured,
  identity,
} from "./mirrored-draft-delivery-test-support";
import {
  controls,
  lose,
  snapshot,
  waitingEdit,
} from "./unsent-window-test-support";

export let locks: FakeWebLocks;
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

export async function openTab(userId: string) {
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

export async function start(source: "live" | "saved" | "refused" | "waiting") {
  const a = await openTab(identity.userId);
  if (source === "waiting") {
    const { id, edit } = await waitingEdit(a, MESSAGE_CONTENT);
    return {
      a,
      id,
      row: await controls(a, id),
      key: recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), id),
      edit,
    };
  }
  if (source === "live")
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const id = dispatchCaptured(a);
  if (source !== "live") lose(a);
  else {
    try {
      a.session
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }
  }
  const row = await controls(a, id);
  expect(row.canRetry()).toBe(true);
  if (source === "refused") {
    await act(() => Promise.resolve(row.press("retry")));
    const retry = a.session.sent.filter((f) => f.kind === "send").at(-1);
    if (!retry) throw new Error("expected retry");
    act(() =>
      a.session.callbacks().onActionAck({
        ...base,
        kind: "actionAck",
        action: "send",
        clientActionId: retry.clientActionId,
        status: "rejected",
        code: "SEND_REFUSED",
        reason: "folder unavailable",
        backgroundStopTaskIds: [],
        token: null,
      }),
    );
    await waitFor(() => expect(row.retrying()).toBe(false));
    expect(row.read()?.reason).toBe("folder unavailable");
  }
  return {
    a,
    id,
    row,
    edit: () => row.press("edit"),
    key: recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), id),
  };
}
