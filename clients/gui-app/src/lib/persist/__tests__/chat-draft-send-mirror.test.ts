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
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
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
