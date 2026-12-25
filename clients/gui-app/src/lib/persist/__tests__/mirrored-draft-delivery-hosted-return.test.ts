import {
  harness,
  openRenderer,
  start,
  cleanup,
  beginSuccessorUpsert,
  hostDeleteConfirmed,
} from "./mirrored-draft-delivery.fixture";
import { expect, it, vi } from "vitest";
import { type DraftDocument } from "@traycer/protocol/host/drafts/schemas";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  dispatchCaptured,
  identity,
  target,
} from "./mirrored-draft-delivery-test-support";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";
// The first load of this module's graph can outlast a case's time limit on a
// busy machine. Loaded here, it counts against no case.
import "@/lib/epics/held-landing-sends";

it.each(["refusal", "reconnect", "accepted then reconnect"] as const)(
  "publishes a hosted draft returned after %s before deleting the old row",
  async (cause) => {
    const { main, ledger, renderer: first } = await start();
    first.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = first.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a task composer draft");
    const rows = new Map<string, DraftDocument>();
    const acknowledgeOriginal = await beginSuccessorUpsert(
      first,
      draftId,
      target.hostId,
      rows,
    );
    await acknowledgeOriginal();
    await main.flush();

    const second = await openRenderer(main, ledger, "w2");
    const acknowledgeReturn = await beginSuccessorUpsert(
      second,
      async () => {
        const messageId = dispatchCaptured(second);
        if (cause === "refusal") {
          second.port.settleDesktopChatDraftSend(
            { ...target, ...address },
            messageId,
            false,
          );
        } else {
          if (cause === "accepted then reconnect") {
            const frame = second.session.sent.find(
              (entry) => entry.kind === "send",
            );
            if (frame === undefined)
              throw new Error("expected the first Send frame");
            second.session.callbacks().onActionAck({
              ...base,
              kind: "actionAck",
              action: "send",
              status: "accepted",
              reason: null,
              code: null,
              backgroundStopTaskIds: [],
              clientActionId: frame.clientActionId,
              token: null,
            });
          }
          const callbacks = second.session.callbacks();
          callbacks.onConnectionStatus("reconnecting", null, null, null);
          second.chat.emitLegacySnapshot(callbacks, identity, {
            pendingFallback: undefined,
            pendingReturn: undefined,
          });
        }
        await main.flush();
        const returned = second.composer.readComposerDraftSnapshot(address);
        expect(returned.content).toEqual(MESSAGE_CONTENT);
        if (returned.draftId === null)
          throw new Error("expected the returned draft");
        expect(returned.draftId).not.toBe(draftId);
        return returned.draftId;
      },
      target.hostId,
      rows,
    );
    expect(ledger.view().deliveries).toEqual([]);
    await acknowledgeReturn();
    await main.flush();
    ledger.clock.advance(1_000);
    expect(ledger.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    const returned = second.composer.readComposerDraftSnapshot(address);
    if (returned.draftId === null) throw new Error("expected a returned draft");
    expect([...rows.keys()]).toEqual([draftId, returned.draftId]);
    ledger.closeWindow("w1");
    const { startHeldLandingSends } =
      await import("@/lib/epics/held-landing-sends");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    cleanup.push(() => vi.useRealTimers());
    const originalDeleted = hostDeleteConfirmed(second, draftId, target.hostId);
    const stop = startHeldLandingSends({
      clientFor: () => null,
      deleteClientFor: second.mirror.draftMirrorClientForHost,
    });
    cleanup.push(stop);
    await originalDeleted;
    expect([...rows.keys()]).toEqual([returned.draftId]);
    expect(
      ledger
        .view()
        .deliveries.every(({ deleteTarget }) => deleteTarget === null),
    ).toBe(true);

    const returnedDeleted = hostDeleteConfirmed(
      second,
      returned.draftId,
      target.hostId,
    );
    const retryId = dispatchCaptured(second);
    second.port.settleDesktopChatDraftSend(
      { ...target, ...address },
      retryId,
      true,
    );
    await main.flush();
    ledger.clock.advance(1_000);
    // The first delete's retry timer still owns the delete loop.
    await vi.advanceTimersByTimeAsync(5_000);
    await returnedDeleted;
    expect([...rows.keys()]).toEqual([]);
    expect(
      ledger
        .view()
        .deliveries.every(({ deleteTarget }) => deleteTarget === null),
    ).toBe(true);
    stop();
    await ledger.close();
    await main.quit();
    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const reader = await openRenderer(restarted, reopened, "after-retry");
    expect(
      reader.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    expect(
      reopened
        .view()
        .deliveries.every(({ deleteTarget }) => deleteTarget === null),
    ).toBe(true);
    expect(JSON.parse(savedLandingSends(main.directory))).toMatchObject({
      body: { chatSends: [] },
    });
  },
);
