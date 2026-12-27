import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { useStore } from "zustand";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import { NO_FILES } from "@/lib/composer/message-files";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
} from "../test-support/fake-web-locks";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  identity,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";

const harness = createMirroredDraftDeliveryHarness();

function snapshot(renderer: Renderer) {
  renderer.chat.emitLegacySnapshot(renderer.session.callbacks(), identity, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
}

function lose(renderer: Renderer) {
  renderer.session
    .callbacks()
    .onConnectionStatus("reconnecting", null, null, null);
  snapshot(renderer);
}

async function controls(renderer: Renderer, id: string) {
  const { useUnsentMessages, useUnsentSends } =
    await import("@/hooks/chats/use-unsent-messages");
  const { readUnsentMessage } =
    await import("@/stores/chats/unsent-message-store");
  const { handle } = renderer.session;
  const { result } = renderHook(() => {
    const state = useStore(handle.store);
    const messages = useUnsentMessages({
      state,
      ...address,
      userId: identity.userId,
    });
    return useUnsentSends({
      messages,
      handle,
      ...address,
      hostId: identity.hostId,
      canAct: true,
      draftTarget: plainRestoreTarget(address.epicId, address.chatId),
      isQueueEditOpen: () => false,
      supplyFiles: () => Promise.resolve({ kind: "supplied", files: NO_FILES }),
      send: (message, content) =>
        handle.store.getState().retryUnsentMessage(message.messageId, content),
    })?.get(id);
  });
  return {
    read: () => readUnsentMessage(id),
    draft: () => renderer.composer.readComposerDraftSnapshot(address).content,
    press: (button: "retry" | "edit" | "remove") => {
      const action = result.current?.[button];
      if (!action) throw new Error("Expected " + button);
      action();
    },
  };
}

async function twoWindows(storage: "desktop" | "browser") {
  const locks = installFakeWebLocks();
  onTestFinished(() => {
    locks.releaseAll();
    locks.restore();
  });
  const { main, ledger } = await harness.startMain();
  const saved = await UndeliveredSendsTestMain.startDefault();
  onTestFinished(() => saved.remove());
  const bridge = storage === "desktop" ? saved : null;
  const a = await harness.openRendererBeforeSnapshot(
    main,
    ledger,
    "w1",
    bridge,
  );
  snapshot(a);
  const id = dispatchCaptured(a);
  lose(a);
  const first = await controls(a, id);
  const b = await harness.openRendererBeforeSnapshot(
    main,
    ledger,
    "w2",
    bridge,
  );
  snapshot(b);
  const second = await controls(b, id);
  expect(first.read()?.messageId).toBe(id);
  expect(second.read()?.messageId).toBe(id);
  return { a, b, first, second, locks, saved, main, ledger, id };
}

it.each([
  { button: "edit", outcome: "missing" },
  { button: "remove", outcome: "missing" },
  { button: "edit", outcome: "confirmed" },
  { button: "remove", outcome: "confirmed" },
] as const)(
  "excludes a sibling $button during a retry with a $outcome answer",
  async ({ button, outcome }) => {
    const { a, b, first, second, locks, saved } = await twoWindows("desktop");
    const sends = () => a.session.sent.filter((f) => f.kind === "send");
    const before = second.draft();
    // Even after the owning window offers recovery again, its pending
    // action can still receive a late confirmation or a replacement snapshot.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      await act(() => Promise.resolve(first.press("retry")));
      expect(sends()).toHaveLength(2);
      if (outcome === "missing") {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(
          a.session.handle.store
            .getState()
            .unconfirmedSendActionIds.has(sends()[1].clientActionId),
        ).toBe(true);
      }
    } finally {
      vi.useRealTimers();
    }
    nextFakeWebLocksClient();
    await act(() => Promise.resolve(second.press(button)));
    expect(second.draft()).toEqual(before);
    expect(second.read()).not.toBeNull();
    if (outcome === "confirmed") {
      act(() =>
        a.session.callbacks().onActionAck({
          ...base,
          kind: "actionAck",
          action: "send",
          clientActionId: sends()[1].clientActionId,
          status: "accepted",
          reason: null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      await waitFor(() =>
        expect([first.read(), second.read()]).toEqual([null, null]),
      );
      expect(second.draft()).toEqual(before);
    } else {
      act(() => lose(a));
      await waitFor(() =>
        expect(
          locks.heldNames().filter((n) => n.includes("retry-unsent")),
        ).toHaveLength(0),
      );
      expect(first.read()?.restoreContent).toEqual(MESSAGE_CONTENT);
      expect(second.read()?.restoreContent).toEqual(MESSAGE_CONTENT);
      if (button === "remove") {
        await act(() => Promise.resolve(second.press("remove")));
        await waitFor(() =>
          expect([first.read(), second.read()]).toEqual([null, null]),
        );
        expect(second.draft()).toEqual(before);
      } else {
        // A second Edit can still see a stale renderer projection after the lock was freed.
        saved.hold("w2");
        await act(() => Promise.resolve(first.press("edit")));
        expect(first.draft()).toEqual(MESSAGE_CONTENT);
        const secondWrite = vi.spyOn(
          b.composer.useComposerDraftStore.getState(),
          "replaceDraft",
        );
        await act(() => Promise.resolve(second.press("edit")));
        expect(secondWrite).not.toHaveBeenCalled();
        secondWrite.mockRestore();
        act(() => saved.deliver("w2"));
        await waitFor(() =>
          expect([first.read(), second.read()]).toEqual([null, null]),
        );
        expect(first.draft()).toEqual(MESSAGE_CONTENT);
      }
    }
    expect(sends()).toHaveLength(2);
    expect(b.session.sent.filter((f) => f.kind === "send")).toHaveLength(0);
  },
);

it("orders simultaneous browser edits and keeps the saved row out of the desktop store", async () => {
  // Exercise both persistence adapters with fresh module graphs. The
  // browser's local storage has no desktop undelivered-sends bridge.
  const { first, second, main, ledger, id, saved, b } =
    await twoWindows("browser");
  const desktop = await harness.openRendererBeforeSnapshot(
    main,
    ledger,
    "w3",
    saved,
  );
  snapshot(desktop);
  expect((await controls(desktop, id)).read()).toBeNull();
  const editInSecond = vi.spyOn(
    b.composer.useComposerDraftStore.getState(),
    "replaceDraft",
  );
  onTestFinished(() => {
    editInSecond.mockRestore();
  });
  await act(() => {
    first.press("edit");
    nextFakeWebLocksClient();
    second.press("edit");
    return Promise.resolve();
  });
  expect(first.draft()).toEqual(MESSAGE_CONTENT);
  // Both renderers see the shared draft projection, but only one wrote it.
  expect(editInSecond).not.toHaveBeenCalled();
  await waitFor(() => expect(second.draft()).toEqual(MESSAGE_CONTENT));
  await act(() => Promise.resolve(second.press("retry")));
  expect(b.session.sent.filter((frame) => frame.kind === "send")).toHaveLength(
    0,
  );
  expect(second.read()).toBeNull();
});
