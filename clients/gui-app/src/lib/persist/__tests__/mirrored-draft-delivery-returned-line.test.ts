import {
  cleanup,
  editedContent,
  installFifoTakeLocks,
  openRecoveryDrafts,
  openRendererBeforeSnapshot,
  seedMirroredModalDraft,
  start,
} from "./mirrored-draft-delivery.fixture";
import { expect, it } from "vitest";
import { FaultyLandingSendsFs } from "./landing-sends-test-main";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { ReturnedPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import {
  address,
  holdComposerProjections,
  target,
} from "./mirrored-draft-delivery-test-support";

/**
 * A desktop message that waits for its sandbox, with its task's New bot box
 * emptied by the handoff, ready to be returned. `record` is the line's writer.
 */
async function waitingSend() {
  const { main, ledger } = await start();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock: ledger.clock,
    fs: new FaultyLandingSendsFs(),
  });
  cleanup.push(() => void sends.close());
  // Wraps the window's bridge, so it goes in before the window opens.
  const notices = holdComposerProjections(main, "returned-line");
  cleanup.push(() => notices.release());
  const renderer = await openRendererBeforeSnapshot(
    main,
    ledger,
    "returned-line",
    sends,
  );
  const draft = await seedMirroredModalDraft(renderer, "sandbox-modal");
  await main.flush();
  const sendId = crypto.randomUUID();
  const draftDeliveries = [{ ...draft, sandboxSendId: sendId }];
  expect(
    renderer.port.reserveDesktopSandboxDraft(
      sendId,
      address.epicId,
      target.accountId,
      draftDeliveries,
    ),
  ).toBe(true);
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: sendId,
      userId: target.accountId,
      epicId: address.epicId,
      request: { kind: "chat", parentId: null, placement: null },
      draftDeliveries,
    }),
  );
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const newBot = modal.useNewConversationModalStore;
  newBot.getState().clearDraft(address.epicId, null);
  await main.flush();
  const { window } = await openRecoveryDrafts(ledger, "returned-line");
  renderer.port.installDesktopLandingSends(window.landingSends);
  renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  cleanup.push(installFifoTakeLocks().restore);
  const { holdPendingSandboxSendOwnership } =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const owner = holdPendingSandboxSendOwnership(sendId);
  cleanup.push(owner.release);
  await owner.ready;

  const lines: Array<{
    readonly returned: ReturnedPendingSandboxSend;
    readonly stillPending: boolean;
  }> = [];
  const firstLine = Promise.withResolvers<void>();
  const record = (returned: ReturnedPendingSandboxSend): void => {
    lines.push({
      returned,
      stillPending: Object.hasOwn(
        usePendingSandboxSendStore.getState().sends,
        sendId,
      ),
    });
    firstLine.resolve();
  };
  return {
    main,
    ledger,
    notices,
    sendId,
    newBot,
    record,
    lines,
    firstLine: firstLine.promise,
    returns: await import("@/lib/sandboxes/pending-sandbox-send"),
  };
}

it.each([
  "returnPendingSandboxSend",
  "returnPendingSandboxSendToDraft",
] as const)(
  "writes the line of a message %s put away in Drafts once, after its send is gone",
  async (by) => {
    const o = await waitingSend();
    o.newBot.getState().setContent(address.epicId, editedContent);
    const draftId = o.returns.pendingSandboxRecoveryDraftId(o.sendId);

    const returned = o.returns[by](o.sendId);
    expect(returned).toEqual({ kind: "landing-draft", draftId });
    o.returns.afterSandboxReturn(o.sendId, returned, o.record);
    await o.firstLine;
    await o.main.flush();
    await o.ledger.disk.flush();

    expect(o.lines).toEqual([{ returned, stillPending: false }]);
  },
);

/** The message goes back to the free New bot box while main's copy is held. */
async function returnedToHeldBox() {
  const o = await waitingSend();
  o.notices.hold();
  const returned = o.returns.returnPendingSandboxSend(o.sendId);
  expect(returned).toMatchObject({ kind: "task" });
  o.returns.afterSandboxReturn(o.sendId, returned, o.record);
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  expect(o.lines).toEqual([]);
  return o;
}

it("writes the line of a message back in the New bot box once main's copy arrives, naming that draft", async () => {
  const o = await returnedToHeldBox();
  const { newChatDraftSlotId } =
    await import("@/lib/persist/draft-take-source");

  o.notices.release();
  await o.main.flush();

  const box = o.newBot.getState().draftPatchesByEpicId[address.epicId];
  expect(box?.content).toEqual(MESSAGE_CONTENT);
  expect(o.lines).toMatchObject([
    {
      returned: {
        kind: "task",
        draftId: newChatDraftSlotId(target.accountId, address.epicId, box),
      },
      stillPending: false,
    },
  ]);
});

it("writes no line when the account signs out before main's copy arrives", async () => {
  const o = await returnedToHeldBox();
  const { useAuthStore } = await import("@/stores/auth/auth-store");

  useAuthStore.getState().setSignedOut();
  o.notices.release();
  await o.main.flush();

  expect(o.lines).toEqual([]);
});
