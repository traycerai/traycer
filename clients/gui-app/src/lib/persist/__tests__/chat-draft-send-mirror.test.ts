import type { DraftDocument } from "@traycer/protocol/host";
import { expect, it, vi } from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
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
  annotationRecord,
  confirmTaskMessage,
} from "./chat-draft-send-recovery.fixture";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { NO_FILES } from "@/lib/composer/message-files";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

function staleEcho(draftId: string): DraftDocument {
  return {
    draftId,
    kind: "chat-composer",
    target: { ...address, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: "host-a",
    origin: "own",
    adoption: { state: "adopted", hostId: "host-a" },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: composerDoc("old host echo"),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

it("does not credit a stale host revision to an unsaved edit inherited from another window", async () => {
  const { main, ledger, renderer } = await harness.start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the authored draft");
  const sibling = await openRenderer(main, ledger, "w2");
  const before = sibling.composer.readComposerDraftSnapshot(address);
  expect(before.generation).toBeGreaterThan(before.syncedGeneration);
  expect(before).toMatchObject({
    draftId,
    content: MESSAGE_CONTENT,
    hostRevision: 0,
  });

  await sibling.mirror.applyIncomingDraftDocument(staleEcho(draftId));
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId,
    content: MESSAGE_CONTENT,
    hostRevision: 0,
    generation: before.generation,
    syncedGeneration: before.syncedGeneration,
  });
});

it.each([
  ["retire", "save", "mirror"],
  ["retire", "mirror", "save"],
  ["save", "retire", "mirror"],
  ["save", "mirror", "retire"],
  ["mirror", "retire", "save"],
  ["mirror", "save", "retire"],
] as const)(
  "does not revive a task composer after %s, %s, %s",
  async (...order) => {
    const main = await DesktopStateTestMain.create();
    harness.preferences = main;
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    harness.retirements = ledger;
    const save = Promise.withResolvers<void>();
    const echo = Promise.withResolvers<void>();
    const gates = new Map([
      ["w1", save],
      ["w2", echo],
    ]);
    const parked = new Set<string>();
    const openWindow = main.openWindow.bind(main);
    vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
      const bridge = openWindow(windowId);
      const setItem = bridge.setItem.bind(bridge);
      bridge.setItem = (request) => {
        const gate = gates.get(windowId);
        if (
          gate === undefined ||
          request.id.key !== "traycer-gui-app:composer-drafts-by-task"
        ) {
          return setItem(request);
        }
        parked.add(windowId);
        return gate.promise.then(() => setItem(request));
      };
      return bridge;
    });

    // A window opened after typing inherits the dirty draft and rejects
    // the stale echo. Start with a clean mirror so both writes can race.
    const sibling = await openRenderer(main, ledger, "w2");
    const sender = await openRenderer(main, ledger, "w1");
    const composing = sender.composer.useComposerDraftStore.getState();
    composing.replaceDraft(
      address,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "earlier typing" }],
          },
        ],
      },
      null,
    );
    sender.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = sender.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected the submitted draft");
    sender.composer.recordComposerAuthoredEdit(address);
    await sibling.mirror.applyIncomingDraftDocument(staleEcho(draftId));
    expect([...parked]).toEqual(["w1", "w2"]);
    expect(sibling.composer.readComposerDraftSnapshot(address).content).toEqual(
      composerDoc("old host echo"),
    );
    const messageId = dispatchCaptured(sender);
    sender.composer.detachComposerDraftAfterDispatch(address);
    for (const step of order) {
      switch (step) {
        case "retire":
          confirmTaskMessage(sender, messageId);
          break;
        case "save":
          save.resolve();
          await save.promise;
          break;
        case "mirror":
          echo.resolve();
          await echo.promise;
          break;
      }
      await main.flush();
    }
    expect(ledger.store.retiredState(draftId)).toBe("retired");
    const reopened = await openRenderer(main, ledger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);

it("preserves the independently authored row when a refused take has separate saved hand-back", async () => {
  let composerWritesRefused = false;
  const main = await DesktopStateTestMain.createWithSessionAndFs(
    new DesktopStateTestAuthSession(),
    {
      ...nodeDesktopStateFs,
      writeFile: (path, data) =>
        composerWritesRefused && path.includes("/composer-drafts-by-task.")
          ? Promise.reject(
              Object.assign(new Error("composer file write refused"), {
                code: "EACCES",
              }),
            )
          : nodeDesktopStateFs.writeFile(path, data),
    },
  );
  harness.preferences = main;
  const sends = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = sends;
  const sender = await harness.openRenderer(main, sends, "w1");
  sender.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const { draftId } = sender.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected a sent draft");
  const submitted = sender.mirror.captureComposerDraftDeliveries(
    address,
    "host-a",
  ).draftDeliveries;
  expect(submitted?.[0]?.source).toBeDefined();
  const messageId = "sandbox-take-with-sibling-edit";
  const scope = {
    epicId: address.epicId,
    chatId: messageId,
    accountId: "account-a",
    hostId: "host-a",
  };
  const sibling = await harness.openRenderer(main, sends, "w2");
  composerWritesRefused = true;
  const later = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "unsent sibling typing" }],
      },
    ],
  };
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, later, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const bridge = sends.openWindow("w1").landingSends;
  expect(
    bridge.call({
      kind: "track-chat-draft-send",
      send: {
        ...scope,
        messageId,
        sandboxReservation: messageId,
        drafts: [...(submitted ?? [])],
      },
    }),
  ).toMatchObject({ kind: "chat-draft-send-tracked" });
  await main.flush();
  const before = await harness.openRenderer(main, sends, "w3");
  expect(before.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: later,
  });
  expect(before.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    draftId,
  );
  expect(
    bridge.call({
      kind: "finish-sandbox-draft-return",
      sandboxSendId: messageId,
      accountId: scope.accountId,
    }),
  ).toMatchObject({ kind: "chat-draft-send-settled", returned: "saved" });
  await sends.close();
  await main.quit();

  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const active = await LandingSendsTestMain.attach(
    restarted.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;
  const reopened = await harness.openRenderer(restarted, active, "w4");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    later,
  );
});

it("rejects a changed payload reused with the already taken action", async () => {
  const { main, renderer } = await harness.start();
  const ids = { messageId: "handoff-id", clientActionId: "handoff-action-id" };
  const args = {
    ...ids,
    sender: { type: "user" as const, userId: "account-a" },
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
  };
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const original = {
    ...args,
    content: sendable(MESSAGE_CONTENT),
    browserAnnotations: [annotationRecord("a".repeat(64))],
    ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
  };
  const session = renderer.session.handle.store.getState();
  expect(session.sendSeededUserMessage(original)).not.toBeNull();
  expect(session.sendSeededUserMessage(original)).not.toBeNull();
  expect(
    session.sendSeededUserMessage({
      ...original,
      browserAnnotations: [annotationRecord("b".repeat(64))],
    }),
  ).toBeNull();
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  const later = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "different second payload" }],
      },
    ],
  };
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, later, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const repeated = renderer.session.handle.store
    .getState()
    .sendSeededUserMessage({
      ...args,
      content: sendable(later),
      ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
    });
  const frames = renderer.session.sent.filter((frame) => frame.kind === "send");
  expect(frames).toMatchObject([
    { messageId: ids.messageId, content: MESSAGE_CONTENT },
    { messageId: ids.messageId, content: MESSAGE_CONTENT },
  ]);
  expect(repeated).toBeNull();
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    later,
  );
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(
    session.sendSeededUserMessage({
      ...original,
      messageId: "new-message",
      clientActionId: "new-action",
      content: sendable(MESSAGE_CONTENT),
      ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
    }),
  ).not.toBeNull();
});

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

  const messageId = dispatchCaptured(sender);
  sender.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(sender, messageId);
  await main.flush();

  const reopened = await openRenderer(main, ledger, "w2");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    composerDoc("ab"),
  );
});

it("keeps a non-authored draft editable and sendable on a previously sent chat after restart", async () => {
  const { main, ledger, renderer } = await harness.start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const firstMessageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(renderer, firstMessageId);
  await main.flush();

  await ledger.close();
  await main.quit();

  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const active = await LandingSendsTestMain.attach(
    restarted.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;

  const afterRestart = await openRenderer(restarted, active, "w2");
  afterRestart.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  await restarted.flush();

  const sibling = await openRenderer(restarted, active, "w3");
  expect(sibling.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );

  const secondMessageId = dispatchCaptured(afterRestart);
  expect(
    afterRestart.session.sent.filter(
      (frame) => frame.kind === "send" && frame.messageId === secondMessageId,
    ),
  ).toHaveLength(1);
});

it("keeps a Focused opening follow-up desktop draft sendable on after_safe_point or downgraded after_turn while rejecting unauthorized mutations", async () => {
  const { main, renderer } = await harness.start();
  const opening =
    await import("@/components/epic-canvas/renderers/chat-tile-opening");
  const handoffStore =
    await import("@/stores/epics/initial-chat-handoff-store");
  const scope = {
    hostId: target.hostId,
    userId: target.accountId,
    epicId: address.epicId,
  };
  const chat = { ...scope, chatId: address.chatId };
  handoffStore.registerInitialChatHandoff({
    ...scope,
    chatId: address.chatId,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "opening-msg-1",
    clientActionId: "opening-act-1",
    createdAt: 1,
  });

  const focusedContent = composerDoc("Steer or downgrade");
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, focusedContent, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const focusedDeliveries = renderer.mirror.captureComposerDraftDeliveries(
    address,
    target.hostId,
  );
  expect(
    opening.queueOpeningFollowUp(
      chat,
      {
        content: focusedContent,
        files: NO_FILES,
        contentText: "Steer or downgrade",
        attachments: [],
        settings: PICKED_SETTINGS,
        deliveryPolicy: "after_turn",
        restore: {
          content: focusedContent,
          browserAnnotations: [],
          ...focusedDeliveries,
        },
        restartConfirmed: false,
      },
      true,
    ),
  ).toBe(true);
  const focusedFollowUp = handoffStore.selectInitialChatHandoff(
    handoffStore.useInitialChatHandoffStore.getState(),
    scope,
  )?.followUps?.[0];
  if (focusedFollowUp === undefined) {
    throw new Error("expected focused follow-up");
  }
  expect(focusedFollowUp.deliveryPolicy).toBe("after_safe_point");
  expect(focusedFollowUp.desktopDraft).toBe(true);

  const session = renderer.session.handle.store.getState();
  const baseDispatch = {
    draftDeliveries: [],
    messageId: focusedFollowUp.messageId,
    clientActionId: focusedFollowUp.clientActionId,
    content: sendable(focusedContent),
    sender: { type: "user" as const, userId: target.accountId },
    settings: PICKED_SETTINGS,
    accountContext: focusedFollowUp.accountContext,
    worktreeIntent: null,
  };
  // Permitted capability-only downgrade from after_safe_point to after_turn
  // matches main's fallback fingerprint and dispatches on the wire.
  expect(
    session.sendSeededUserMessage({
      ...baseDispatch,
      deliveryPolicy: "after_turn",
    }),
  ).not.toBeNull();
  // Original after_safe_point still matches; unauthorized policy or altered
  // text is rejected by main.
  expect(
    session.sendSeededUserMessage({
      ...baseDispatch,
      deliveryPolicy: "after_safe_point",
    }),
  ).not.toBeNull();
  expect(
    session.sendSeededUserMessage({
      ...baseDispatch,
      deliveryPolicy: "auto",
    }),
  ).toBeNull();
  expect(
    session.sendSeededUserMessage({
      ...baseDispatch,
      content: sendable(composerDoc("Tampered text")),
      deliveryPolicy: "after_turn",
    }),
  ).toBeNull();

  // Detailed follow-up (after_turn) cannot be upgraded to after_safe_point.
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  const detailedContent = composerDoc("Detailed queue only");
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, detailedContent, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const detailedDeliveries = renderer.mirror.captureComposerDraftDeliveries(
    address,
    target.hostId,
  );
  expect(
    opening.queueOpeningFollowUp(
      chat,
      {
        content: detailedContent,
        files: NO_FILES,
        contentText: "Detailed queue only",
        attachments: [],
        settings: PICKED_SETTINGS,
        deliveryPolicy: "after_turn",
        restore: {
          content: detailedContent,
          browserAnnotations: [],
          ...detailedDeliveries,
        },
        restartConfirmed: false,
      },
      false,
    ),
  ).toBe(true);
  const detailedFollowUp = handoffStore.selectInitialChatHandoff(
    handoffStore.useInitialChatHandoffStore.getState(),
    scope,
  )?.followUps?.[1];
  if (detailedFollowUp === undefined) {
    throw new Error("expected detailed follow-up");
  }
  const detailedBase = {
    draftDeliveries: [],
    messageId: detailedFollowUp.messageId,
    clientActionId: detailedFollowUp.clientActionId,
    content: sendable(detailedContent),
    sender: { type: "user" as const, userId: target.accountId },
    settings: PICKED_SETTINGS,
    accountContext: detailedFollowUp.accountContext,
    worktreeIntent: null,
  };
  expect(
    session.sendSeededUserMessage({
      ...detailedBase,
      deliveryPolicy: "after_safe_point",
    }),
  ).toBeNull();
  expect(
    session.sendSeededUserMessage({
      ...detailedBase,
      deliveryPolicy: "after_turn",
    }),
  ).not.toBeNull();

  expect(
    renderer.session.sent
      .filter((frame) => frame.kind === "send")
      .map((frame) => [frame.messageId, frame.deliveryPolicy]),
  ).toEqual([
    [focusedFollowUp.messageId, "after_turn"],
    [focusedFollowUp.messageId, "after_safe_point"],
    [detailedFollowUp.messageId, "after_turn"],
  ]);
});
