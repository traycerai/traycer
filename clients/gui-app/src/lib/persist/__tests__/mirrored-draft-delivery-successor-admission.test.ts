import {
  openRenderer,
  start,
  editedContent,
} from "./mirrored-draft-delivery.fixture";
import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  dispatchCaptured,
  parkComposerProjection,
  target,
} from "./mirrored-draft-delivery-test-support";

it("keeps an authored sibling edit when two windows increment the same starting revision", async () => {
  const { main, ledger, renderer: sender } = await start();
  const baseContent = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "shared base" }] },
    ],
  };
  sender.composer.setAuthoredComposerSnapshot(
    address,
    target.hostId,
    baseContent,
    { from: 1, to: 1 },
  );
  const { draftId } = sender.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected shared draft");
  await main.flush();

  const release = parkComposerProjection(main, "w2");
  const sibling = await openRenderer(main, ledger, "w2");
  expect(sibling.composer.readComposerDraftSnapshot(address).content).toEqual(
    baseContent,
  );
  sender.composer.setAuthoredComposerSnapshot(
    address,
    target.hostId,
    MESSAGE_CONTENT,
    { from: 1, to: 1 },
  );
  await main.flush();
  const sentRevision =
    sender.composer.readComposerDraftSnapshot(address).revision;
  const messageId = dispatchCaptured(sender);
  sibling.composer.setAuthoredComposerSnapshot(
    address,
    target.hostId,
    editedContent,
    { from: 1, to: 1 },
  );
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: editedContent,
    revision: sentRevision,
  });
  const successor = sibling.composer.readComposerDraftSnapshot(address).draftId;
  expect(successor).toEqual(expect.any(String));
  expect(successor).not.toBe(draftId);
  await main.flush();
  const before = await openRenderer(main, ledger, "w3");
  expect(before.composer.readComposerDraftSnapshot(address).draftId).toBe(
    successor,
  );
  expect(before.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
  release();

  sender.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: {
      messageId,
      revision: 1,
      state: {
        phase: "started",
        turnId: "turn",
        assistantMessageId: "assistant-message",
      },
      worktreeIntent: null,
    },
  });
  await main.flush();
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  const after = await openRenderer(main, ledger, "w4");
  expect(after.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
  expect(after.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    draftId,
  );
});

it("keeps another admitted payload when a window sends the older version it still shows", async () => {
  const { main, ledger, renderer: first } = await start();
  first.composer.setAuthoredComposerSnapshot(
    address,
    target.hostId,
    MESSAGE_CONTENT,
    { from: 1, to: 1 },
  );
  await main.flush();

  const release = parkComposerProjection(main, "w2");
  const sending = await openRenderer(main, ledger, "w2");
  const { draftId } = sending.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the shared draft");
  first.composer.setAuthoredComposerSnapshot(
    address,
    target.hostId,
    editedContent,
    { from: 1, to: 1 },
  );
  await main.flush();
  expect(sending.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );

  const messageId = dispatchCaptured(sending);
  release();
  sending.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: {
      messageId,
      revision: 1,
      state: {
        phase: "started",
        turnId: "turn",
        assistantMessageId: "assistant-message",
      },
      worktreeIntent: null,
    },
  });
  await main.flush();
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  const reopened = await openRenderer(main, ledger, "w3");
  expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: editedContent,
  });
  expect(reopened.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    draftId,
  );
});

it("keeps a newer edit after Clear and refuses the previously taken host draft", async () => {
  const { main, ledger, renderer } = await start();
  // Start from a nonzero Clear generation so the proof must carry it.
  await main.service.clear({ requestId: "earlier-clear" });
  const drafts = renderer.composer.useComposerDraftStore.getState();
  drafts.replaceDraft(address, editedContent, null);
  drafts.replaceDraft(address, MESSAGE_CONTENT, null);
  drafts.replaceDraft(address, editedContent, null);
  drafts.replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected a draft");
  await main.flush();
  const submission = renderer.mirror.captureComposerDraftDeliveries(
    address,
    target.hostId,
  );
  expect(submission.draftDeliveries?.[0]?.source).toMatchObject({
    draftId,
    clearRevision: main.service.clearFence()?.revision,
  });
  const messageId = dispatchCaptured(renderer);

  await main.service.clear({ requestId: "sibling-clear" });
  const sibling = await openRenderer(main, ledger, "w2");
  expect(
    sibling.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  expect(
    sibling.composer.applyComposerHostDocument({
      draftId,
      kind: "chat-composer",
      target: { ...address, blockId: null },
      revision: 2,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: target.hostId,
      origin: "own",
      adoption: { state: "adopted", hostId: target.hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: MESSAGE_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    }),
  ).toBe(false);
  await main.flush();
  sibling.composer.setAuthoredComposerSnapshot(
    address,
    target.hostId,
    editedContent,
    { from: 1, to: 1 },
  );
  await main.flush();
  const before = await openRenderer(main, ledger, "w3");
  const edited = before.composer.readComposerDraftSnapshot(address);
  expect(edited.draftId).not.toBe(draftId);
  expect(edited.content).toEqual(editedContent);

  renderer.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: {
      messageId,
      revision: 1,
      state: {
        phase: "started",
        turnId: "turn",
        assistantMessageId: "assistant-message",
      },
      worktreeIntent: null,
    },
  });
  await main.flush();
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  const after = await openRenderer(main, ledger, "w4");
  expect(after.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
  expect(after.composer.readComposerDraftSnapshot(address).draftId).toBe(
    edited.draftId,
  );
});
