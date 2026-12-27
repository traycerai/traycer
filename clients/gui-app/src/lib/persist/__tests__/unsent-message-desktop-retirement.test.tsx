import { act, cleanup, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { installFakeWebLocks } from "../test-support/fake-web-locks";
import {
  address,
  base,
  dispatchCaptured,
  target,
} from "./mirrored-draft-delivery-test-support";
import { mirroredDraft } from "./mirrored-draft-delivery.fixture";
import {
  controls,
  harness,
  lose,
  snapshot,
} from "./unsent-window-test-support";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";

it.each(["live Edit", "live Remove", "refused retry Remove"] as const)(
  "retires the desktop take and offer on %s",
  async (action) => {
    const locks = installFakeWebLocks();
    onTestFinished(() => {
      locks.releaseAll();
      locks.restore();
    });
    const { main, ledger } = await harness.startMain();
    const saved = await UndeliveredSendsTestMain.startDefault();
    onTestFinished(() => saved.remove());
    const a = await harness.openRendererBeforeSnapshot(
      main,
      ledger,
      "w1",
      saved,
    );
    snapshot(a);
    await a.mirror.applyIncomingDraftDocument(
      mirroredDraft({
        draftId: "live-take",
        kind: "chat-composer",
        chatId: address.chatId,
        content: MESSAGE_CONTENT,
      }),
    );
    await main.flush();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const id = dispatchCaptured(a);
    try {
      expect(a.port.readDesktopChatDraftTakes(target.accountId)).toMatchObject([
        { messageId: id },
      ]);
      if (action === "refused retry Remove") lose(a);
      else {
        a.session
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        await vi.advanceTimersByTimeAsync(30_000);
      }
    } finally {
      vi.useRealTimers();
    }
    const row = await controls(a, id);
    if (action === "refused retry Remove") {
      await act(() => Promise.resolve(row.press("retry")));
      const sends = a.session.sent.filter((f) => f.kind === "send");
      expect(sends).toHaveLength(2);
      act(() =>
        a.session.callbacks().onActionAck({
          ...base,
          kind: "actionAck",
          action: "send",
          clientActionId: sends[1].clientActionId,
          status: "rejected",
          code: "SEND_REFUSED",
          reason: "folder unavailable",
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      await waitFor(() => expect(row.retrying()).toBe(false));
      expect(row.read()?.reason).toBe("folder unavailable");
    } else expect(row.read()).toBeNull();
    await act(() =>
      Promise.resolve(row.press(action === "live Edit" ? "edit" : "remove")),
    );
    await act(() => main.flush());
    expect(row.visible()).toBe(false);
    cleanup();
    a.session.handle.dispose();
    ledger.closeWindow("w1");
    const b = await harness.openRendererBeforeSnapshot(
      main,
      ledger,
      "w2",
      saved,
    );
    expect(b.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
    snapshot(b);
    const reopened = await controls(b, id);
    expect(reopened.read()).toBeNull();
    if (action === "live Edit")
      expect(reopened.draft()).toEqual(MESSAGE_CONTENT);
    else expect(reopened.draft()).not.toEqual(MESSAGE_CONTENT);
    expect(b.session.sent.filter((f) => f.kind === "send")).toEqual([]);
  },
);
