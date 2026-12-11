import {
  openRenderer,
  start,
  editedContent,
  readSuccessor,
  beginSuccessorUpsert,
  queueWithPrompt,
  submitTrackedQueueEdit,
  windowedProofSnapshot,
  startWindowedQueueEdit,
  unrelatedTailMessage,
} from "./mirrored-draft-delivery.fixture";
import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  dispatchCaptured,
  target,
} from "./mirrored-draft-delivery-test-support";

it.each(["Clear with an unacknowledged upsert", "unread send ledger"])(
  "routes a confirmed queue edit to its successor owner after %s",
  async (fault) => {
    const { main, ledger, renderer: first } = await start();
    first.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = first.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a draft");
    await main.flush();
    const firstId = dispatchCaptured(first);
    await main.flush();
    const second = await openRenderer(main, ledger, "w2");
    second.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, editedContent, null);
    second.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    const third = await openRenderer(main, ledger, "w3");
    const successor = readSuccessor(third, draftId);
    const owner = "successor-owner";
    const releaseAck = await beginSuccessorUpsert(
      third,
      successor.draftId,
      owner,
      undefined,
    );
    const queue = queueWithPrompt(MESSAGE_CONTENT);
    const editId = submitTrackedQueueEdit(third, queue, "save");
    third.session
      .callbacks()
      .onQueueChanged({ ...base, kind: "queueChanged", queue });
    expect(ledger.view().deliveries).toEqual([]);
    first.session.callbacks().onMessageDeliveryChanged({
      ...base,
      kind: "messageDeliveryChanged",
      delivery: {
        messageId: firstId,
        revision: 1,
        state: {
          phase: "started",
          turnId: "turn",
          assistantMessageId: "assistant-message",
        },
        worktreeIntent: null,
      },
    });
    const acceptEdit = () =>
      third.session.callbacks().onActionAck({
        ...base,
        kind: "actionAck",
        clientActionId: editId,
        action: "queueEdit",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    if (fault === "unread send ledger") {
      await releaseAck();
      await main.flush();
      const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
        throw new Error("temporarily unreadable landing sends");
      });
      try {
        ledger.store.load();
        expect(ledger.store.retirementReady()).toBe(false);
        acceptEdit();
      } finally {
        read.mockRestore();
      }
      ledger.store.load();
      ledger.clock.advance(1_000);
    } else {
      await main.service.clear({ requestId: "clear-before-edit-ack" });
      acceptEdit();
      await releaseAck();
    }
    await main.flush();
    expect(ledger.store.retiredState(successor.draftId)).toBe("retired");
    expect(ledger.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
      {
        draftId: successor.draftId,
        deleteTarget: { ...target, hostId: owner },
      },
    ]);
  },
);

it("retires a queue edit proved by a windowed snapshot before its transcript tail arrives", async () => {
  const { main, ledger, sender, draftId, callbacks } =
    await startWindowedQueueEdit();
  callbacks.onWindowedSnapshot(
    windowedProofSnapshot({
      rowCount: 40,
      tailFromOrdinal: 40,
      tailMessages: [],
      queue: queueWithPrompt(editedContent),
    }),
  );
  expect(sender.session.handle.store.getState().transcriptWindow.rowCount).toBe(
    40,
  );
  expect(ledger.view().deliveries).toMatchObject([
    { draftId, deleteTarget: target },
  ]);

  callbacks.onWindowedSnapshot(
    windowedProofSnapshot({
      rowCount: 41,
      tailFromOrdinal: 40,
      queue: { status: "idle", items: [] },
      tailMessages: [unrelatedTailMessage],
    }),
  );
  expect(sender.session.handle.store.getState().transcriptWindow.rowCount).toBe(
    41,
  );
  await main.flush();
  const reopened = await openRenderer(main, ledger, "w2");
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it("keeps the queue edit pending when only a rejected windowed snapshot shows the edit", async () => {
  const { main, ledger, sender, draftId, actionId, callbacks } =
    await startWindowedQueueEdit();
  const original = windowedProofSnapshot({
    rowCount: 1,
    tailFromOrdinal: 0,
    tailMessages: [unrelatedTailMessage],
    queue: queueWithPrompt(MESSAGE_CONTENT),
  });
  callbacks.onWindowedSnapshot(original);
  expect(sender.session.handle.store.getState().transcriptWindow.epoch).toBe(1);
  expect(sender.port.readDesktopChatDraftTakes(target.accountId)).toMatchObject(
    [{ actionId, queueEdit: true, returned: false }],
  );
  callbacks.onWindowedSnapshot({
    ...original,
    snapshot: {
      ...original.snapshot,
      transcriptEpoch: 0,
      indexRevision: 1,
      queue: queueWithPrompt(editedContent),
    },
  });
  expect(sender.session.handle.store.getState().transcriptWindow.epoch).toBe(1);
  expect(sender.port.readDesktopChatDraftTakes(target.accountId)).toMatchObject(
    [{ actionId, queueEdit: true, returned: false }],
  );
  expect(ledger.view().deliveries).toEqual([]);
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  const reopened = await openRenderer(main, ledger, "w2");
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});
