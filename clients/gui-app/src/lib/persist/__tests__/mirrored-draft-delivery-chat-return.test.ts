import {
  harness,
  alignRendererLaunchTime,
  openRenderer,
  openRendererBeforeSnapshot,
  start,
  cleanup,
  editedContent,
  installFifoTakeLocks,
  mirroredDraft,
  seedMirroredModalDraft,
  openRecoveryDrafts,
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
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  FaultyLandingSendsFs,
  LandingSendsTestMain,
} from "./landing-sends-test-main";
import {
  ManualSendsClock,
  UndeliveredSendsTestMain,
} from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  dispatchCaptured,
  identity,
  mountEchoHost,
  parkComposerProjection,
  savedComposerState,
  target,
} from "./mirrored-draft-delivery-test-support";
import { scopedComposerDraftKey } from "@traycer-clients/shared/chat-draft-address";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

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
    expect(
      JSON.parse(
        await readFile(join(restarted.directory, "landing-sends.json"), "utf8"),
      ),
    ).toMatchObject({ body: { chatSends: [] } });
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

it("returns a refused sandbox fallback to its chat composer and owes the original modal row's delete", async () => {
  const { main, ledger, renderer } = await start();
  const { draftId, messageId, clientActionId } = await dispatchSandboxFallback(
    main,
    renderer,
  );
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId,
    reason: "try again",
    code: "SEND_REFUSED",
    backgroundStopTaskIds: [],
    token: null,
  });
  await main.flush();
  ledger.clock.advance(1_000);
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(ledger.view().deliveries).toMatchObject([
    { draftId, deleteTarget: target },
  ]);
  expect(
    await readFile(join(main.directory, "landing-sends.json"), "utf8"),
  ).not.toContain(messageId);
});

it.each(["closed", "open"] as const)(
  "returns a sandbox opening whose task composer is %s",
  async (composer) => {
    const { main, ledger } = await start();
    const sendsFs = new FaultyLandingSendsFs();
    const sends = await UndeliveredSendsTestMain.attach({
      service: main.service,
      folder: main.directory,
      clock: ledger.clock,
      fs: sendsFs,
    });
    try {
      const renderer = await openRendererBeforeSnapshot(
        main,
        ledger,
        "sandbox-opening",
        sends,
      );
      const draft = await seedMirroredModalDraft(renderer, "sandbox-modal");
      await main.flush();
      const capture: CanvasAnnotationRecord = {
        kind: "browser-annotation",
        annotationId: "desktop-capture",
        source: {
          kind: "canvas",
          artifactId: "artifact",
          artifactTitle: "Board",
          boardPath: "board.html",
          canvasPage: null,
        },
        capturedAt: 1,
        comment: "Check this element",
        counts: { elements: 0, regions: 1, strokes: 0 },
        elements: [],
        imageHash: null,
        imageFileName: null,
        droppedElementCount: 0,
      };
      const sandboxSendId = crypto.randomUUID();
      const draftDeliveries = [{ ...draft, sandboxSendId }];
      expect(
        renderer.port.reserveDesktopSandboxDraft(
          sandboxSendId,
          address.epicId,
          target.accountId,
          draftDeliveries,
        ),
      ).toBe(true);
      const { persistKey, STORE_KEYS } = await import("@/lib/persist");
      const { recordMapStorageKey } = await import("@/lib/persist/keys");
      const mailboxKey = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        sandboxSendId,
      );
      const { usePendingSandboxSendStore } =
        await import("@/stores/sandboxes/pending-sandbox-send-store");
      usePendingSandboxSendStore.getState().add(
        pendingSend({
          id: sandboxSendId,
          userId: target.accountId,
          epicId: address.epicId,
          request: {
            kind: "chat",
            parentId: null,
            placement: null,
            ...(composer === "open" ? { browserAnnotations: [capture] } : {}),
          },
          draftDeliveries,
        }),
      );
      await main.flush();
      expect(JSON.parse(sends.read(mailboxKey) ?? "null")).toMatchObject({
        id: sandboxSendId,
        content: MESSAGE_CONTENT,
      });

      const { window } = await openRecoveryDrafts(ledger, "sandbox-opening");
      renderer.port.installDesktopLandingSends(window.landingSends);
      const {
        returnPendingSandboxSend,
        pendingSandboxRecoveryDraftId,
        resumePendingSandboxMessageReturn,
      } = await import("@/lib/sandboxes/pending-sandbox-send");
      const { holdPendingSandboxSendOwnership } =
        await import("@/lib/sandboxes/pending-sandbox-send-ownership");
      cleanup.push(installFifoTakeLocks().restore);
      const owner = holdPendingSandboxSendOwnership(sandboxSendId);
      cleanup.push(owner.release);
      expect(await owner.ready).toBe(true);
      const modal = await import("@/stores/epics/new-conversation-modal-store");
      if (composer === "open") {
        renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
        sendsFs.failNext = "write";
        expect(returnPendingSandboxSend(sandboxSendId)).toEqual({
          kind: "none",
        });
        expect(sendsFs.failNext).toBeNull();
        expect(sends.read(mailboxKey)).not.toContain("returnRequested");
        expect(modal.readNewConversationAnnotations(address.epicId)).toEqual(
          [],
        );
        expect(ledger.view().deliveries).toEqual([]);

        const saving = Promise.withResolvers<void>();
        const awaitDurable = main.service.awaitDurable.bind(main.service);
        vi.spyOn(main.service, "awaitDurable").mockImplementation((request) => {
          saving.resolve();
          return awaitDurable(request);
        });
        expect(returnPendingSandboxSend(sandboxSendId)).toMatchObject({
          kind: "task",
          epicId: address.epicId,
        });
        const returned = resumePendingSandboxMessageReturn(sandboxSendId);
        await saving.promise;
        expect(sends.read(mailboxKey)).not.toBe("null");
        await main.flush();
        expect(await returned).toMatchObject({
          kind: "task",
          epicId: address.epicId,
        });
        await openRenderer(main, ledger, "sandbox-return-reader");
        const reloadedModal =
          await import("@/stores/epics/new-conversation-modal-store");
        expect(
          reloadedModal.readNewConversationAnnotations(address.epicId),
        ).toEqual([capture]);
        return;
      }
      const recoveryId = pendingSandboxRecoveryDraftId(sandboxSendId);
      expect(returnPendingSandboxSend(sandboxSendId)).toEqual({
        kind: "landing-draft",
        draftId: recoveryId,
      });
      await vi.waitFor(async () => {
        await ledger.disk.flush();
        await main.flush();
        expect(window.firstSnapshot().landingDrafts).toMatchObject([
          { id: recoveryId, closed: true, content: MESSAGE_CONTENT },
        ]);
        expect(ledger.view().deliveries).toMatchObject([
          { draftId: draft.draftId, deleteTarget: target },
        ]);
        expect(sends.read(mailboxKey)).toBe("null");
        expect(
          modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
            address.epicId
          ]?.content,
        ).toBeUndefined();
      });
    } finally {
      await sends.close();
    }
  },
);

it("keeps a bound sandbox take and mailbox until the composer batch is durable", async () => {
  const { main, ledger } = await start();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock: ledger.clock,
    fs: new FaultyLandingSendsFs(),
  });
  const renderer = await openRendererBeforeSnapshot(
    main,
    ledger,
    "sandbox",
    sends,
  );
  renderer.chat.emitLegacySnapshot(renderer.session.callbacks(), identity, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
  const { draftId, sandboxSendId } = await dispatchSandboxFallback(
    main,
    renderer,
  );
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  const { persistKey, STORE_KEYS } = await import("@/lib/persist");
  const { recordMapStorageKey } = await import("@/lib/persist/keys");
  const mailboxKey = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    sandboxSendId,
  );
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: sandboxSendId,
      userId: target.accountId,
      epicId: address.epicId,
      request: { kind: "message", chatId: address.chatId },
    }),
  );
  await main.flush();

  expect(sends.read(mailboxKey)).not.toBeNull();
  const reachedSave = vi.spyOn(main.service, "awaitDurable");
  const { returnPendingSandboxMessage } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (
        _name: string,
        _options: LockOptions,
        run: () => Promise<void>,
      ) => run(),
    },
  });
  const returning = returnPendingSandboxMessage(sandboxSendId, false, true);
  try {
    await vi.waitFor(() => expect(reachedSave).toHaveBeenCalled(), {
      timeout: 1_000,
    });
    expect(ledger.view().deliveries).toEqual([]);
    expect(
      await readFile(join(main.directory, "landing-sends.json"), "utf8"),
    ).toContain(sandboxSendId);
    expect(
      await readFile(join(main.directory, "undelivered-sends.json"), "utf8"),
    ).toContain(sandboxSendId);

    await main.flush();
    expect(await returning).toMatchObject({
      kind: "chat",
      chatId: address.chatId,
    });
    expect(ledger.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    expect(usePendingSandboxSendStore.getState().sends).not.toHaveProperty(
      sandboxSendId,
    );
    const replacement = renderer.composer.readComposerDraftSnapshot(address);
    expect(replacement.content).toEqual(MESSAGE_CONTENT);
    const reread = await openRenderer(main, ledger, "sandbox-return-reader");
    expect(reread.composer.readComposerDraftSnapshot(address)).toMatchObject({
      content: MESSAGE_CONTENT,
      draftId: replacement.draftId,
    });
  } finally {
    await main.flush();
    await returning;
    await sends.close();
    if (originalLocks === undefined) Reflect.deleteProperty(navigator, "locks");
    else Object.defineProperty(navigator, "locks", originalLocks);
  }
});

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
      const write = vi.spyOn(ledger.fs, "writeFile").mockImplementation(() => {
        throw new Error("temporary Send ledger write fault");
      });
      try {
        refuse();
        await occupySlot();
        expect(port.readDesktopChatDraftTakes(target.accountId)).toMatchObject([
          { actionId: clientActionId, returned: false },
        ]);
      } finally {
        write.mockRestore();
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
    await vi.waitFor(async () => {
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
    });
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

const accountB = "account-b";
const composerSlot = (accountId: string, chat: typeof address) => ({
  kind: "chat-composer" as const,
  key: scopedComposerDraftKey(accountId, chatDraftKey(chat)),
});

/** This window's sign-in, as a switch of accounts in one window does it. */
async function signInAs(accountId: string): Promise<void> {
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: accountId, username: accountId },
    profile: {
      userId: accountId,
      userName: accountId,
      email: `${accountId}@example.test`,
    },
  });
}

it("hands a refused chat draft back to the account that sent it while another account holds a draft at the same chat address", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  await main.flush();
  const original = renderer.composer.readComposerDraftSnapshot(address);
  dispatchCaptured(renderer);
  const frame = renderer.session.sent.find((action) => action.kind === "send");
  if (frame === undefined) throw new Error("expected the original Send");
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();

  await signInAs(accountB);
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  await main.flush();
  const second = renderer.composer.readComposerDraftSnapshot(address);

  renderer.session.callbacks().onActionAck({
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

  // The other account's draft is untouched, in the window and in main's record.
  expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: editedContent,
    draftId: second.draftId,
  });
  const saved = await savedComposerState(main);
  const rowOf = (accountId: string) => {
    const raw = saved.drafts[composerSlot(accountId, address).key];
    return raw === undefined
      ? null
      : (JSON.parse(raw) as { draftId: string; content: unknown });
  };
  expect(rowOf(accountB)).toMatchObject({
    draftId: second.draftId,
    content: editedContent,
  });
  // The sender's draft goes to the sender's slot, as a fresh row.
  expect(rowOf(target.accountId)).toMatchObject({ content: MESSAGE_CONTENT });
  expect(rowOf(target.accountId)?.draftId).not.toBe(original.draftId);
  expect(rowOf(target.accountId)?.draftId).not.toBe(second.draftId);

  await signInAs(target.accountId);
  expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: MESSAGE_CONTENT,
  });
});

it("resolves a chat address's draft slot only to the account that owns the row, and still to an unowned legacy row", async () => {
  const unowned = { epicId: address.epicId, chatId: "unowned-chat" };
  window.localStorage.clear();
  window.localStorage.setItem(
    "traycer-gui-app:composer-drafts-by-task",
    JSON.stringify({
      state: {
        drafts: {
          [chatDraftKey(address)]: {
            content: MESSAGE_CONTENT,
            selection: null,
            draftId: "draft-owned-by-a",
            accountId: target.accountId,
          },
          [chatDraftKey(unowned)]: {
            content: editedContent,
            selection: null,
            draftId: "draft-unowned",
          },
        },
      },
      version: 1,
    }),
  );
  const main = await DesktopStateTestMain.create();
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = ledger;
  await openRenderer(main, ledger, "w1");

  const slotId = (accountId: string, chat: typeof address) =>
    main.service.currentDraftSlotId(composerSlot(accountId, chat));
  expect(slotId(target.accountId, address)).toBe("draft-owned-by-a");
  expect(slotId(accountB, address)).toBeNull();
  expect(slotId(target.accountId, unowned)).toBe("draft-unowned");
  expect(slotId(accountB, unowned)).toBe("draft-unowned");
});

it("releases a host-deleted draft's slot for its own account only, at an address two accounts share", async () => {
  const { main, renderer } = await start();
  renderer.mirror.bindComposerDraftHost(address, target.hostId);
  const host = mountEchoHost(renderer, target.hostId);
  await host.subscribed;
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const deleted = renderer.composer.readComposerDraftSnapshot(address).draftId;
  if (deleted === null) throw new Error("typing minted no draft id");
  await host.session.flush([deleted]);
  await main.flush();

  await signInAs(accountB);
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const kept = renderer.composer.readComposerDraftSnapshot(address).draftId;
  if (kept === null) throw new Error("typing minted no draft id");

  // A session closes with its account: A's next one is where the delete arrives.
  await signInAs(target.accountId);
  expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: MESSAGE_CONTENT,
    draftId: deleted,
  });
  const reopenedHost = mountEchoHost(renderer, target.hostId);
  await reopenedHost.subscribed;
  await reopenedHost.session.flush([deleted]);
  reopenedHost.emitDelete(deleted, 5);
  expect(
    renderer.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  await main.flush();

  expect(main.service.currentDraftSlotId(composerSlot(accountB, address))).toBe(
    kept,
  );
  const scopedA = composerSlot(target.accountId, address).key;
  expect(
    (await savedComposerState(main)).draftSlotsByAddress[scopedA],
  ).toMatchObject({
    draftId: deleted,
    released: true,
  });

  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const replacement = renderer.composer.readComposerDraftSnapshot(address);
  expect(replacement.draftId).toBeTruthy();
  expect(replacement.draftId).not.toBe(deleted);
  expect(
    main.service.currentDraftSlotId(composerSlot(target.accountId, address)),
  ).toBe(replacement.draftId);
  await signInAs(accountB);
  expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: editedContent,
    draftId: kept,
  });
});
