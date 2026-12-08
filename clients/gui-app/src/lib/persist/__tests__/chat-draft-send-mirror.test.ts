import { expect, it, vi } from "vitest";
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
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  target,
} from "./mirrored-draft-delivery-test-support";

import {
  annotationRecord,
  confirmTaskMessage,
} from "./chat-draft-send-recovery.fixture";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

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
    const sibling = await openRenderer(main, ledger, "w2");
    await sibling.mirror.applyIncomingDraftDocument({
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
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "old host echo" }],
            },
          ],
        },
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    });
    expect([...parked]).toEqual(["w1", "w2"]);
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
    content: MESSAGE_CONTENT,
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
      content: later,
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
      content: MESSAGE_CONTENT,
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

  const heldProjections: Array<() => void> = [];
  let holdProjections = false;
  const openWindow = main.openWindow.bind(main);
  vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
    const bridge = openWindow(windowId);
    if (windowId !== "w1") return bridge;
    const receive = bridge.receive.bind(bridge);
    bridge.receive = (change) => {
      if (
        holdProjections &&
        change.kind === "record" &&
        change.id.key === "traycer-gui-app:composer-drafts-by-task"
      ) {
        heldProjections.push(() => receive(change));
        return;
      }
      receive(change);
    };
    return bridge;
  });

  const sender = await openRenderer(main, ledger, "w1");
  const store = sender.composer.useComposerDraftStore.getState();
  store.replaceDraft(address, MESSAGE_CONTENT, null);
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const firstMessageId = dispatchCaptured(sender);
  sender.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(sender, firstMessageId);
  await main.flush();

  const firstKeystroke = {
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text: "h" }],
      },
    ],
  };
  const secondKeystroke = {
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text: "hi" }],
      },
    ],
  };

  // Hold Turn A and Turn B projections so Turn A can rehydrate ahead of Turn B.
  holdProjections = true;
  store.setSelection(address, { from: 1, to: 1 }, target.hostId);
  const localDraftId =
    sender.composer.readComposerDraftSnapshot(address).draftId;
  if (localDraftId === null) throw new Error("expected a local draft id");
  store.setSnapshot(address, firstKeystroke, { from: 2, to: 2 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const turnACount = heldProjections.length;
  expect(turnACount).toBeGreaterThan(0);

  store.setSnapshot(address, secondKeystroke, { from: 3, to: 3 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(heldProjections.length).toBeGreaterThan(turnACount);

  // Deliver only Turn A (remapped to F1 with own edit sequence 1) before submit.
  for (const deliver of heldProjections.splice(0, turnACount)) deliver();
  const projected = sender.composer.readComposerDraftSnapshot(address);
  expect(projected.draftId).not.toBeNull();
  expect(projected.draftId).not.toBe(localDraftId);

  const secondMessageId = dispatchCaptured(sender);
  sender.composer.detachComposerDraftAfterDispatch(address);
  holdProjections = false;
  for (const deliver of heldProjections.splice(0)) deliver();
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

  const heldProjections: Array<() => void> = [];
  let holdProjections = false;
  const openWindow = main.openWindow.bind(main);
  vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
    const bridge = openWindow(windowId);
    if (windowId !== "w1") return bridge;
    const receive = bridge.receive.bind(bridge);
    bridge.receive = (change) => {
      if (
        holdProjections &&
        change.kind === "record" &&
        change.id.key === "traycer-gui-app:composer-drafts-by-task"
      ) {
        heldProjections.push(() => receive(change));
        return;
      }
      receive(change);
    };
    return bridge;
  });

  const sender = await openRenderer(main, ledger, "w1");
  const store = sender.composer.useComposerDraftStore.getState();
  const doc = (text: string) => ({
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text }],
      },
    ],
  });

  holdProjections = true;
  store.setSnapshot(address, doc("a"), { from: 2, to: 2 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const firstProjectionCount = heldProjections.length;
  expect(firstProjectionCount).toBeGreaterThan(0);

  store.setSnapshot(address, doc("ab"), { from: 3, to: 3 });
  sender.composer.recordComposerAuthoredEdit(address);
  store.setSnapshot(address, doc("abc"), { from: 4, to: 4 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  // Deliver only edit 1 so the store regresses behind latest.baseEditId (edit 2).
  for (const deliver of heldProjections.splice(0, firstProjectionCount))
    deliver();

  const messageId = dispatchCaptured(sender);
  sender.composer.detachComposerDraftAfterDispatch(address);
  holdProjections = false;
  for (const deliver of heldProjections.splice(0)) deliver();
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

  const heldProjections: Array<() => void> = [];
  let holdProjections = false;
  const openWindow = main.openWindow.bind(main);
  vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
    const bridge = openWindow(windowId);
    if (windowId !== "w1") return bridge;
    const receive = bridge.receive.bind(bridge);
    bridge.receive = (change) => {
      if (
        holdProjections &&
        change.kind === "record" &&
        change.id.key === "traycer-gui-app:composer-drafts-by-task"
      ) {
        heldProjections.push(() => receive(change));
        return;
      }
      receive(change);
    };
    return bridge;
  });

  const sender = await openRenderer(main, ledger, "w1");
  const store = sender.composer.useComposerDraftStore.getState();
  const doc = (text: string) => ({
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text }],
      },
    ],
  });

  holdProjections = true;
  store.setSnapshot(address, doc("a"), { from: 2, to: 2 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const firstProjectionCount = heldProjections.length;
  expect(firstProjectionCount).toBeGreaterThan(0);

  store.setSnapshot(address, doc("ab"), { from: 3, to: 3 });
  sender.composer.recordComposerAuthoredEdit(address);
  store.setSnapshot(address, doc("abc"), { from: 4, to: 4 });
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  // Deliver only edit 1 so the store rolls back to "a" while main holds "abc".
  for (const deliver of heldProjections.splice(0, firstProjectionCount))
    deliver();

  const messageId = dispatchCaptured(sender);
  const frame = sender.session.sent.find((action) => action.kind === "send");
  if (frame === undefined || frame.messageId !== messageId)
    throw new Error("expected send frame");
  sender.composer.detachComposerDraftAfterDispatch(address);
  holdProjections = false;
  for (const deliver of heldProjections.splice(0)) deliver();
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
    doc("abc"),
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
