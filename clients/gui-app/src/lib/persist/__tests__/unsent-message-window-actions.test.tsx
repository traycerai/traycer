import { act, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { nextFakeWebLocksClient } from "../test-support/fake-web-locks";
import { firstCheck, grant, reply } from "./unsent-check-support";
import { base } from "./mirrored-draft-delivery-test-support";
import {
  controls,
  harness,
  lose,
  snapshot,
  twoWindows,
} from "./unsent-window-test-support";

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
      // The ACK ends the press. Only delivery evidence can retire the offer.
      await waitFor(() =>
        expect(
          locks.heldNames().filter((n) => n.includes("retry-unsent")),
        ).toHaveLength(0),
      );
      const { messageId, clientActionId } = sends()[1];
      for (const row of [first, second]) {
        expect(row.read()).toMatchObject({
          messageId,
          unconfirmedActionId: clientActionId,
          reason: null,
        });
      }
      b.session.enableSendCheck?.();
      grant(b.session, true);
      const request = firstCheck(b.session);
      expect(request.target).toEqual({ messageId, clientActionId });
      await reply(b.session, request, "accepted");
      await waitFor(() =>
        expect([first.read(), second.read()]).toEqual([null, null]),
      );
      act(() => lose(a));
      expect(
        a.session.handle.store.getState().failedSendRestoration,
      ).toBeNull();
      expect([first.read(), second.read()]).toEqual([null, null]);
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
