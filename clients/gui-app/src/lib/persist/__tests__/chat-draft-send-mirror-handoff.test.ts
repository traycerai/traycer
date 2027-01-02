import { expect, it, onTestFinished } from "vitest";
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
  composerDoc,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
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
  const { main, ledger, renderer } = await harness.start();
  const opening =
    await import("@/components/epic-canvas/renderers/chat-tile-opening");
  const handoffStore =
    await import("@/stores/epics/initial-chat-handoff-store");
  const { installHostDirectoryRows, resetHostDirectoryRows, sandboxHostEntry } =
    await import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture");
  onTestFinished(resetHostDirectoryRows);
  installHostDirectoryRows([sandboxHostEntry(target.hostId, null)]);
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

  // A fresh start reads back who owned the computer at Send.
  await openRenderer(main, ledger, "w2");
  const reopened = await import("@/stores/epics/initial-chat-handoff-store");
  expect(reopened.useInitialChatHandoffStore).not.toBe(
    handoffStore.useInitialChatHandoffStore,
  );
  const restored = reopened.selectInitialChatHandoff(
    reopened.useInitialChatHandoffStore.getState(),
    scope,
  )?.followUps?.[0];
  expect(restored?.messageId).toBe(focusedFollowUp.messageId);
  const { hostOwnerChanged } = await import("@/lib/host/host-owner");
  const directory =
    await import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture");
  onTestFinished(directory.resetHostDirectoryRows);
  const changedFor = (team: { id: string; name: string } | null) => {
    directory.installHostDirectoryRows([
      directory.sandboxHostEntry(target.hostId, team),
    ]);
    return hostOwnerChanged(restored?.hostOwner, target.hostId);
  };
  expect(changedFor(null)).toBe(false);
  expect(changedFor({ id: "team-1", name: "Team" })).toBe(true);
});
