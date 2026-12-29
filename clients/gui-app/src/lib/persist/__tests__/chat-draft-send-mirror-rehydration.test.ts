import { expect, it } from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  holdComposerProjections,
  target,
} from "./mirrored-draft-delivery-test-support";

import {
  confirmTaskMessage,
  sendFromWindow,
} from "./chat-draft-send-recovery.fixture";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

it("does not revive a remapped draft when submitting after an earlier own projection lands", async () => {
  const main = await DesktopStateTestMain.create();
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = ledger;

  const projections = holdComposerProjections(main, "w1");
  const sender = await openRenderer(main, ledger, "w1");
  const store = sender.composer.useComposerDraftStore.getState();
  store.replaceDraft(address, MESSAGE_CONTENT, null);
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const firstMessageId = dispatchCaptured(sender);
  sender.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(sender, firstMessageId);
  await main.flush();

  // Hold Turn A and Turn B projections so Turn A can rehydrate ahead of Turn B.
  projections.hold();
  store.setSelection(address, { from: 1, to: 1 }, target.hostId);
  // A caret in a chat with no draft mints no id; the first typed text does.
  store.setSnapshot(address, composerDoc("h"), { from: 2, to: 2 });
  const localDraftId =
    sender.composer.readComposerDraftSnapshot(address).draftId;
  if (localDraftId === null) throw new Error("expected a local draft id");
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const turnACount = projections.count();
  expect(turnACount).toBeGreaterThan(0);

  store.setSnapshot(address, composerDoc("hi"), { from: 3, to: 3 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(projections.count()).toBeGreaterThan(turnACount);

  const resetEpochBeforeDelivery =
    sender.composer.readComposerDraftSnapshot(address).resetEpoch;
  // Deliver only Turn A (remapped to F1 with own edit sequence 1) before submit.
  projections.deliver(turnACount);
  const projected = sender.composer.readComposerDraftSnapshot(address);
  expect(projected.draftId).not.toBeNull();
  expect(projected.draftId).not.toBe(localDraftId);
  expect(projected.content).toEqual(composerDoc("hi"));
  expect(projected.resetEpoch).toBe(resetEpochBeforeDelivery);

  const secondMessageId = dispatchCaptured(sender);
  sender.composer.detachComposerDraftAfterDispatch(address);
  projections.release();
  confirmTaskMessage(sender, secondMessageId);
  await main.flush();

  expect(sender.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  const reopened = await openRenderer(main, ledger, "w2");
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it("does not revive a draft when submitting after an earlier own edit rehydrates over rapid edits", async () => {
  const main = await DesktopStateTestMain.create();
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = ledger;

  const projections = holdComposerProjections(main, "w1");
  const sender = await openRenderer(main, ledger, "w1");
  const store = sender.composer.useComposerDraftStore.getState();

  projections.hold();
  store.setSnapshot(address, composerDoc("a"), { from: 2, to: 2 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const firstProjectionCount = projections.count();
  expect(firstProjectionCount).toBeGreaterThan(0);

  store.setSnapshot(address, composerDoc("ab"), { from: 3, to: 3 });
  sender.composer.recordComposerAuthoredEdit(address);
  store.setSnapshot(address, composerDoc("abc"), { from: 4, to: 4 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  const resetEpochBeforeDelivery =
    sender.composer.readComposerDraftSnapshot(address).resetEpoch;
  // Deliver only edit 1; rehydration must keep "abc" without resetting the editor.
  projections.deliver(firstProjectionCount);
  expect(sender.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: composerDoc("abc"),
    resetEpoch: resetEpochBeforeDelivery,
  });

  const messageId = dispatchCaptured(sender);
  sender.composer.detachComposerDraftAfterDispatch(address);
  projections.release();
  confirmTaskMessage(sender, messageId);
  await main.flush();

  expect(sender.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  const reopened = await openRenderer(main, ledger, "w2");
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it("restores the latest authored edit instead of a rolled-back earlier projection when a send is refused", async () => {
  const main = await DesktopStateTestMain.create();
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = ledger;

  const projections = holdComposerProjections(main, "w1");
  const sender = await openRenderer(main, ledger, "w1");
  const store = sender.composer.useComposerDraftStore.getState();

  projections.hold();
  store.setSnapshot(address, composerDoc("a"), { from: 2, to: 2 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const firstProjectionCount = projections.count();
  expect(firstProjectionCount).toBeGreaterThan(0);

  store.setSnapshot(address, composerDoc("ab"), { from: 3, to: 3 });
  sender.composer.recordComposerAuthoredEdit(address);
  store.setSnapshot(address, composerDoc("abc"), { from: 4, to: 4 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  const resetEpochBeforeDelivery =
    sender.composer.readComposerDraftSnapshot(address).resetEpoch;
  // Deliver only edit 1 while main already holds "abc".
  projections.deliver(firstProjectionCount);
  expect(sender.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: composerDoc("abc"),
    resetEpoch: resetEpochBeforeDelivery,
  });

  const messageId = dispatchCaptured(sender);
  const frame = sender.session.sent.find((action) => action.kind === "send");
  if (frame === undefined || frame.messageId !== messageId)
    throw new Error("expected send frame");
  sender.composer.detachComposerDraftAfterDispatch(address);
  projections.release();
  await main.flush();

  sender.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    reason: "try again",
    code: "SEND_REFUSED",
    clientActionId: frame.clientActionId,
    token: null,
    backgroundStopTaskIds: [],
  });
  await main.flush();
  ledger.clock.advance(1_000);

  const restored = await openRenderer(main, ledger, "w2");
  expect(restored.composer.readComposerDraftSnapshot(address).content).toEqual(
    composerDoc("abc"),
  );
});

it("preserves a newer edit in main when submitting an older observed edit", async () => {
  const { main, ledger, renderer: sender } = await harness.start();
  const store = sender.composer.useComposerDraftStore.getState();

  store.setSnapshot(address, composerDoc("a"), { from: 2, to: 2 });
  sender.composer.recordComposerAuthoredEdit(address);
  const firstSnapshot = sender.composer.readComposerDraftSnapshot(address);
  expect(firstSnapshot.draftEditId).toBeDefined();

  store.setSnapshot(address, composerDoc("ab"), { from: 3, to: 3 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  // Simulate submitting the older snapshot ("a") while main already holds "ab".
  const key = chatDraftKey(address);
  sender.composer.useComposerDraftStore.setState((state) => ({
    drafts: { ...state.drafts, [key]: firstSnapshot },
  }));

  sendFromWindow(sender);
  expect(
    sender.session.sent
      .filter((frame) => frame.kind === "send")
      .map((frame) => frame.content),
  ).toEqual([composerDoc("a")]);
  await main.flush();

  const reopened = await openRenderer(main, ledger, "w2");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    composerDoc("b"),
  );
});
