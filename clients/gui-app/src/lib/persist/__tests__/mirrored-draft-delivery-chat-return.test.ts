import {
  harness,
  alignRendererLaunchTime,
  openRenderer,
  openRendererBeforeSnapshot,
  start,
  cleanup,
  editedContent,
  mirroredDraft,
  dispatchSandboxFallback,
  dispatchTaskChatForReturn,
  windowedProofSnapshot,
  unrelatedTailMessage,
  queueWithPrompt,
} from "./mirrored-draft-delivery.fixture";
import {
  chatRecoveryDraftId,
  HELD_LANDING_SEND_DEADLINE_MS,
} from "@traycer-clients/shared/landing-send-operations";
import { expect, it, vi } from "vitest";
import { SEND_NOT_RECORDED_NOTICE_CODE } from "@/stores/chats/chat-queue-reconciler";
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
  parkComposerProjection,
  target,
} from "./mirrored-draft-delivery-test-support";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";

// The first window transforms the entire chat session. Let Vitest do
// that once at collection. Each launch still resets and imports its own stores.
await import("@/stores/chats/__tests__/chat-session-test-support");

it.each([
  ["present", "bound"],
  ["absent", "bound"],
  ["absent", "unbound"],
] as const)(
  "settles a resumed task-chat send after the launch deadline with its message %s from the complete index and a %s composer target",
  async (evidence, composer) => {
    const { main, ledger, renderer } = await start();
    const draftId = "mirrored-interrupted-send";
    await renderer.mirror.applyIncomingDraftDocument(
      mirroredDraft({
        draftId,
        kind: "chat-composer",
        chatId: address.chatId,
        content: MESSAGE_CONTENT,
      }),
    );
    await main.flush();
    const messageId = dispatchCaptured(renderer);
    await main.flush();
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
    const reader = await openRendererBeforeSnapshot(
      restarted,
      reopened,
      "resumed-send",
      null,
    );
    const deadline = reopened.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    cleanup.push(() => vi.useRealTimers());
    vi.setSystemTime(deadline - 1);
    const callbacks = reader.session.callbacks();
    const { store } = reader.session.handle;
    // A composer that shows the take's slot, or none at all (hidden).
    if (composer === "bound")
      store.getState().bindComposerRestoreTarget(() => address);
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      windowedProofSnapshot({
        rowCount: 2,
        tailFromOrdinal: 1,
        tailMessages: [unrelatedTailMessage],
        queue: { status: "idle", items: [] },
      }),
    );

    expect(store.getState().pendingUserMessages).toMatchObject([
      { messageId, content: MESSAGE_CONTENT },
    ]);
    expect(
      reader.port.readDesktopChatDraftTakes(target.accountId),
    ).toMatchObject([{ messageId, resumed: true, returned: false }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reopened.view().deliveries).toEqual([]);
    expect(store.getState().pendingUserMessages).toHaveLength(1);

    callbacks.onSkeletonChunk({
      ...base,
      kind: "skeletonChunk",
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        isFinal: true,
        entries: [
          {
            rowId:
              evidence === "present" ? messageId : "unrelated-earlier-message",
            createdAt: 1,
            role: "user",
            byteLength: 64,
            bodyDigest: "1",
          },
          {
            rowId: unrelatedTailMessage.messageId,
            createdAt: unrelatedTailMessage.timestamp,
            role: "user",
            byteLength: 64,
            bodyDigest: "1",
          },
        ],
      },
    });
    await restarted.flush();
    reopened.clock.advance(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().pendingUserMessages).toEqual([]);
    expect(reader.session.sent).toEqual([]);
    expect(reopened.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    expect(JSON.parse(savedLandingSends(restarted.directory))).toMatchObject({
      body: { chatSends: [] },
    });
    const replacement = reader.composer.readComposerDraftSnapshot(address);
    if (evidence === "present") {
      expect(replacement.draftId).toBeNull();
      expect(store.getState().errorNotices).toEqual([]);
    } else if (composer === "bound") {
      expect(replacement.content).toEqual(MESSAGE_CONTENT);
      expect(replacement.draftId).not.toBe(draftId);
      expect(store.getState().errorNotices).toMatchObject([
        { code: "SEND_RESTORED" },
      ]);
    } else {
      // Main put the draft back, but no composer shows its slot: the person
      // is given the prompt to copy, not told it was restored.
      expect(store.getState().errorNotices).toMatchObject([
        { code: SEND_NOT_RECORDED_NOTICE_CODE },
      ]);
      expect(
        Object.values(store.getState().lastCopyPrompts).map(
          (prompt) => prompt.content,
        ),
      ).toEqual([MESSAGE_CONTENT]);
    }
  },
);

it("shows a pending task-chat take once after restart and durably hands it back on refusal", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  await main.flush();
  const original = renderer.composer.readComposerDraftSnapshot(address);
  const messageId = dispatchCaptured(renderer);
  const frame = renderer.session.sent.find((action) => action.kind === "send");
  if (frame === undefined) throw new Error("expected the original Send");
  await main.flush();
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
  alignRendererLaunchTime(reopened.clock);
  const reader = await openRenderer(restarted, reopened, "after-restart");
  const { store } = reader.session.handle;
  expect(
    store
      .getState()
      .pendingUserMessages.map((row) => [row.messageId, row.content]),
  ).toEqual([[messageId, MESSAGE_CONTENT]]);
  expect(reader.session.sent).toEqual([]);
  reader.session.callbacks().onActionAck({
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
  await restarted.flush();
  reopened.clock.advance(1_000);
  expect(store.getState().pendingUserMessages).toEqual([]);
  expect(reader.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: MESSAGE_CONTENT,
  });
  expect(reader.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    original.draftId,
  );
  expect(reopened.view().deliveries).toMatchObject([
    { draftId: original.draftId, deleteTarget: target },
  ]);
  expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
});

it.each([
  ["task chat", "before refusal", null],
  ["annotated task chat", "before refusal", "browser annotation"],
  ["task chat with a refused image import", "before refusal", "image"],
  ["task chat", "while the return write is held", null],
  ["sandbox fallback", "while the return write is held", null],
] as const)(
  "saves a displaced %s return across restart when the slot is occupied %s",
  async (source, order, attachment) => {
    const { main, ledger, renderer } = await start();
    const { session, composer, port } = renderer;
    const { draftId, messageId, clientActionId } =
      source === "sandbox fallback"
        ? await dispatchSandboxFallback(main, renderer)
        : await dispatchTaskChatForReturn(main, renderer, attachment);
    const refuse = (): void => {
      port.returnDesktopDraftTake({ ...target, ...address }, messageId, {
        clientActionId,
        fromChat: true,
      });
    };
    const occupySlot = async (): Promise<void> => {
      composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, editedContent, null);
      composer.recordComposerAuthoredEdit(address);
      await main.flush();
    };
    if (order === "before refusal") await occupySlot();

    const window = ledger.openWindow("recovery");
    port.installDesktopLandingSends(window.landingSends);
    const landing = await import("@/stores/home/landing-draft-store");
    const { createDesktopPerWindowProjectionBridge } =
      await import("@/lib/windows/per-window-projection-debounce");
    const projection = createDesktopPerWindowProjectionBridge({
      update: window.updateWindowState,
    });
    landing.setLandingDraftDesktopProjectionBridge(projection);
    landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
    window.onSnapshot(landing.applyLandingDraftDesktopProjection);
    cleanup.push(() => projection.dispose());

    if (attachment === "image") {
      const imageImport = await import("@/lib/composer/landing-image-import");
      const refusedImport = vi
        .spyOn(imageImport, "importImagesIntoLanding")
        .mockResolvedValue(null);
      cleanup.push(() => {
        refusedImport.mockRestore();
      });
    }
    const { startHeldChatDraftTakes } =
      await import("@/lib/epics/held-chat-draft-takes");
    const stop = startHeldChatDraftTakes({ clientFor: () => null });
    cleanup.push(stop);
    if (order === "while the return write is held") {
      ledger.fs.refusesSave = () => true;
      try {
        refuse();
        await occupySlot();
        expect(port.readDesktopChatDraftTakes(target.accountId)).toMatchObject([
          { actionId: clientActionId, returned: false },
        ]);
      } finally {
        ledger.fs.refusesSave = () => false;
      }
      ledger.clock.advance(1_000);
    } else {
      refuse();
    }

    const recoveryId = chatRecoveryDraftId(clientActionId);
    const expectRecoveryNotice = (drafts: unknown): void => {
      const serialized = JSON.stringify(drafts);
      expect(serialized).toContain("fix the login bug");
      if (attachment === "browser annotation")
        expect(serialized).toContain(
          "A browser annotation was not saved with it.",
        );
      if (attachment === "image") {
        expect(serialized).not.toContain("imageAttachment");
        expect(serialized).toContain("An image was not saved with it");
      }
    };
    await vi.waitFor(
      async () => {
        await ledger.disk.flush();
        await main.flush();
        expect(window.firstSnapshot().landingDrafts).toMatchObject([
          { id: recoveryId, closed: true },
        ]);
        expectRecoveryNotice(window.firstSnapshot().landingDrafts);
        expect(port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
        expect(ledger.view().deliveries).toMatchObject([
          { draftId, deleteTarget: target },
        ]);
      },
      { interval: 5 },
    );
    expect(composer.readComposerDraftSnapshot(address).content).toEqual(
      editedContent,
    );
    stop();
    session.handle.dispose();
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
    const saved = reopened.openWindow("recovery").firstSnapshot().landingDrafts;
    expect(saved).toMatchObject([{ id: recoveryId, closed: true }]);
    expectRecoveryNotice(saved);
  },
);

it("keeps a message held back for its computer's new owner in its chat, not in Drafts, when a newer draft has its box and no pane shows it", async () => {
  const { main, ledger, renderer } = await start();
  const { composer, port, session } = renderer;
  const [directory, transport, unsent, landing, takes] = await Promise.all([
    import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture"),
    import("@traycer/protocol/host-transport/dispatch-lifetime"),
    import("@/stores/chats/unsent-message-store"),
    import("@/stores/home/landing-draft-store"),
    import("@/lib/epics/held-chat-draft-takes"),
  ]);
  const ownedBy = (team: { id: string; name: string } | null): void =>
    directory.installHostDirectoryRows([
      directory.sandboxHostEntry(target.hostId, team),
    ]);
  ownedBy(null);
  cleanup.push(directory.resetHostDirectoryRows);
  const drafts = composer.useComposerDraftStore.getState();
  drafts.replaceDraft(address, MESSAGE_CONTENT, null);
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  const frame = session.sent.find((action) => action.kind === "send");
  const withdrawal =
    frame === undefined ? undefined : transport.hostWithdrawal(frame);
  if (frame === undefined || withdrawal === undefined)
    throw new Error("expected a Send the writer can withdraw");
  transport.awaitHostHandoff(withdrawal);
  drafts.replaceDraft(address, editedContent, null);
  composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const stop = takes.startHeldChatDraftTakes({ clientFor: () => null });
  cleanup.push(stop);

  ownedBy({ id: "team-1", name: "Team" });
  expect(transport.hostDispatchIsCurrent(frame)).toBe(false);
  await vi.waitFor(
    async () => {
      await main.flush();
      expect(port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
    },
    { interval: 5 },
  );
  ledger.clock.advance(1_000);
  await main.flush();

  expect(
    Object.values(unsent.useUnsentMessageStore.getState().messages),
  ).toMatchObject([
    {
      messageId,
      content: MESSAGE_CONTENT,
      reason: "This computer has a new owner, so your message wasn't sent.",
    },
  ]);
  expect(landing.useLandingDraftStore.getState().drafts).toEqual([]);
  expect(session.handle.store.getState().failedSendRestoration).toBeNull();
  expect(composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
});

it("restores a refused chat draft while the already loaded ledger is unreadable", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  await main.flush();
  const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
    throw new Error("temporarily unreadable landing sends");
  });
  try {
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(false);
    renderer.port.settleDesktopChatDraftSend(
      { ...target, ...address },
      messageId,
      false,
    );
  } finally {
    read.mockRestore();
  }
  ledger.store.load();
  await main.flush();
  const reopened = await openRenderer(main, ledger, "w2");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
});

it("confirms a resumed task-chat take still queued after restart instead of restoring it at the deadline", async () => {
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
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = ledger;
  const releaseSender = parkComposerProjection(main, "w1");
  cleanup.push(releaseSender);
  const renderer = await openRenderer(main, ledger, "w1");
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const original = renderer.composer.readComposerDraftSnapshot(address);
  if (original.draftId === null) throw new Error("expected original draft");

  // Sibling edits the slot while composer disk writes fail so the take keeps
  // `editedContent` without persisting `freshId` yet.
  const sibling = await openRenderer(main, ledger, "w2");
  composerWritesRefused = true;
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  await ledger.close();
  await main.quit();

  let restartedWritesRefused = true;
  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    {
      ...nodeDesktopStateFs,
      writeFile: (path, data) =>
        restartedWritesRefused && path.includes("/composer-drafts-by-task.")
          ? Promise.reject(
              Object.assign(new Error("composer file write refused"), {
                code: "EACCES",
              }),
            )
          : nodeDesktopStateFs.writeFile(path, data),
    },
  );
  harness.preferences = restarted;
  const reopened = await LandingSendsTestMain.attach(
    restarted.service,
    restarted.directory,
    new ManualSendsClock(),
  );
  harness.retirements = reopened;
  const reader = await openRendererBeforeSnapshot(
    restarted,
    reopened,
    "resumed-queued",
    null,
  );
  const deadline = reopened.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  cleanup.push(() => vi.useRealTimers());
  vi.setSystemTime(deadline - 1);

  const queued = queueWithPrompt(MESSAGE_CONTENT);
  const promptItem = queued.items[0];
  if (promptItem.kind !== "prompt") throw new Error("expected a queued prompt");
  const callbacks = reader.session.callbacks();
  const { store } = reader.session.handle;
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onWindowedSnapshot(
    windowedProofSnapshot({
      rowCount: 1,
      tailFromOrdinal: 0,
      tailMessages: [unrelatedTailMessage],
      queue: { ...queued, items: [{ ...promptItem, messageId }] },
    }),
  );
  callbacks.onSkeletonChunk({
    ...base,
    kind: "skeletonChunk",
    chunk: {
      epoch: 1,
      fromOrdinal: 0,
      isFinal: true,
      entries: [
        {
          rowId: unrelatedTailMessage.messageId,
          createdAt: unrelatedTailMessage.timestamp,
          role: "user",
          byteLength: 64,
          bodyDigest: "1",
        },
      ],
    },
  });

  // Confirmation stays deferred while keptChatDraftIsSafe is false, so the
  // resumed take is still active when the recovery deadline fires.
  expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toMatchObject(
    [{ messageId, resumed: true, returned: false }],
  );
  await vi.advanceTimersByTimeAsync(1);
  expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toMatchObject(
    [{ messageId, resumed: true, returned: false }],
  );
  expect(store.getState().errorNotices).toEqual([]);

  restartedWritesRefused = false;
  await restarted.flush();
  reopened.clock.advance(1_000);
  await vi.advanceTimersByTimeAsync(0);

  expect(reopened.store.retiredState(original.draftId)).toBe("retired");
  expect(reopened.view().deliveries).toContainEqual(
    expect.objectContaining({
      draftId: original.draftId,
      deleteTarget: target,
    }),
  );
  expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
});
