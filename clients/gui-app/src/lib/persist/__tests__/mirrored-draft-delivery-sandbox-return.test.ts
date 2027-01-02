import {
  harness,
  openRenderer,
  openRendererBeforeSnapshot,
  start,
  cleanup,
  editedContent,
  installFifoTakeLocks,
  seedMirroredModalDraft,
  openRecoveryDrafts,
  dispatchSandboxFallback,
} from "./mirrored-draft-delivery.fixture";
import { expect, it, vi } from "vitest";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { ReturnedPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DesktopStateTestAuthSession } from "./desktop-state-test-bridge";
import { FaultyLandingSendsFs } from "./landing-sends-test-main";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  identity,
  target,
} from "./mirrored-draft-delivery-test-support";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";

// The first window transforms the entire chat session. Let Vitest do
// that once at collection. Each launch still resets and imports its own stores.
await import("@/stores/chats/__tests__/chat-session-test-support");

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
  expect(savedLandingSends(main.directory)).not.toContain(messageId);
});

it.each(["closed", "open", "occupied", "redirected"] as const)(
  "returns a sandbox opening whose task composer is %s",
  async (composer) => {
    const { main, ledger } = await harness.startMain();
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
            ...(composer === "closed" ? {} : { browserAnnotations: [capture] }),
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
        afterSandboxReturn,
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
      // The stopped or rested receipt of an annotated send waits for its
      // capture save and is recorded once, after the send is gone.
      const receipts: Array<{
        readonly result: ReturnedPendingSandboxSend;
        readonly pending: unknown;
      }> = [];
      const record = (result: ReturnedPendingSandboxSend): void => {
        receipts.push({
          result,
          pending:
            usePendingSandboxSendStore.getState().sends[sandboxSendId] ?? null,
        });
      };
      if (composer === "occupied" || composer === "redirected") {
        renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
        const { useStoppedSandboxSendReceiptStore } =
          await import("@/stores/sandboxes/stopped-sandbox-send-receipt-store");
        const recoveryId = pendingSandboxRecoveryDraftId(sandboxSendId);
        const accountSession = new DesktopStateTestAuthSession();
        const occupy = (): void => {
          modal.useNewConversationModalStore
            .getState()
            .setContent(address.epicId, editedContent);
        };
        if (composer === "occupied") occupy();
        else ledger.store.bindDraftAccountSession(accountSession);
        // Occupied: a newer draft holds the task composer, so the capture is
        // put away. Redirected: the first return was for the task composer.
        const putAway = returnPendingSandboxSend(sandboxSendId);
        expect(putAway).toEqual({ kind: "none" });
        afterSandboxReturn(sandboxSendId, putAway, record);
        if (composer === "redirected") {
          expect(
            usePendingSandboxSendStore.getState().sends[sandboxSendId]
              ?.returnRequested?.saveInDrafts,
          ).toBe(false);
          occupy();
          accountSession.set({
            status: "signed-in",
            token: "test-token",
            profile: {
              userId: target.accountId,
              userName: "tester",
              email: "tester@example.test",
            },
            credentialVersion: 0,
          });
          // The task is occupied, but Drafts cannot yet admit its recovery.
          const retirement =
            await import("@/lib/drafts/landing-draft-retirement");
          const admission = vi
            .spyOn(retirement, "landingDraftAdmission")
            .mockReturnValueOnce("unavailable");
          try {
            expect(
              await resumePendingSandboxMessageReturn(sandboxSendId),
            ).toEqual({ kind: "none" });
            expect(admission).toHaveBeenCalledWith(recoveryId);
          } finally {
            admission.mockRestore();
          }
          expect(
            usePendingSandboxSendStore.getState().sends[sandboxSendId]
              ?.returnRequested?.saveInDrafts,
          ).toBe(true);
          expect(receipts).toEqual([]);
        }
        const resumed =
          composer === "redirected"
            ? resumePendingSandboxMessageReturn(sandboxSendId)
            : undefined;
        await vi.waitFor(
          async () => {
            await ledger.disk.flush();
            await main.flush();
            expect(sends.read(mailboxKey)).toBe("null");
          },
          { interval: 5 },
        );
        if (resumed)
          expect(await resumed).toEqual({
            kind: "landing-draft",
            draftId: recoveryId,
          });
        expect(window.firstSnapshot().landingDrafts).toMatchObject([
          { id: recoveryId, closed: true },
        ]);
        expect(receipts).toMatchObject([
          {
            result: { kind: "landing-draft", draftId: recoveryId },
            pending: null,
          },
        ]);
        // Only the original action records; no generic cancelled receipt.
        expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual(
          {},
        );
        return;
      }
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
        const queued = returnPendingSandboxSend(sandboxSendId);
        expect(queued).toMatchObject({ kind: "task", epicId: address.epicId });
        afterSandboxReturn(sandboxSendId, queued, record);
        const returned = resumePendingSandboxMessageReturn(sandboxSendId);
        await saving.promise;
        expect(sends.read(mailboxKey)).not.toBe("null");
        expect(receipts).toEqual([]);
        await main.flush();
        expect(await returned).toMatchObject({
          kind: "task",
          epicId: address.epicId,
        });
        expect(sends.read(mailboxKey)).toBe("null");
        expect(receipts).toMatchObject([
          { result: { kind: "task", epicId: address.epicId }, pending: null },
        ]);
        await openRenderer(main, ledger, "sandbox-return-reader");
        const reloadedModal =
          await import("@/stores/epics/new-conversation-modal-store");
        expect(
          reloadedModal.readNewConversationAnnotations(address.epicId),
        ).toEqual([capture]);
        return;
      }
      // A closed box has no computer bound to it. The message goes back in all
      // the same, with the computer that keeps it, so that Drafts can list it.
      expect(returnPendingSandboxSend(sandboxSendId)).toMatchObject({
        kind: "task",
        epicId: address.epicId,
      });
      await vi.waitFor(
        async () => {
          await ledger.disk.flush();
          await main.flush();
          expect(sends.read(mailboxKey)).toBe("null");
        },
        { interval: 5 },
      );
      expect(window.firstSnapshot().landingDrafts).toEqual([]);
      expect(ledger.view().deliveries).toEqual([]);
      expect(
        modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
          address.epicId
        ],
      ).toMatchObject({
        content: MESSAGE_CONTENT,
        ownerHostId: target.hostId,
      });
    } finally {
      await sends.close();
    }
  },
);

async function savedSandboxMessage() {
  const { main, ledger } = await harness.startMain();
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
  return { main, ledger, sends, renderer, draftId, sandboxSendId, mailboxKey };
}

it("keeps a bound sandbox take and mailbox until the composer batch is durable", async () => {
  const { main, ledger, sends, renderer, draftId, sandboxSendId } =
    await savedSandboxMessage();
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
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
      interval: 5,
    });
    expect(ledger.view().deliveries).toEqual([]);
    expect(savedLandingSends(main.directory)).toContain(sandboxSendId);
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

it("leaves a sandbox's message in its chat as not sent when the sandbox has a new owner", async () => {
  const saved = await savedSandboxMessage();
  const { main, ledger, sends, renderer, sandboxSendId } = saved;
  cleanup.push(installFifoTakeLocks().restore);
  const { pendingSendSurfaceKey } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  const { useStagedSandboxStore } =
    await import("@/stores/composer/staged-sandbox-store");
  const { HOST_OWNER_CHANGED_MESSAGE } = await import("@/lib/host/host-owner");
  const { useUnsentMessageStore } =
    await import("@/stores/chats/unsent-message-store");
  const { installHostDirectoryRows, sandboxHostEntry } =
    await import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture");
  const { returnPendingSandboxMessage } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const surface = pendingSendSurfaceKey(sandboxSendId);
  useStagedSandboxStore.getState().stage(surface, {
    kind: "existing",
    hostId: target.hostId,
    sandboxId: "sandbox-1",
    name: "build-box",
    configuration: { kind: "personal" },
    verb: "resume",
  });
  useStagedSandboxStore.getState().report(surface, {
    phase: "handoff",
    createdSandboxId: "sandbox-1",
    createdHostId: target.hostId,
  });
  installHostDirectoryRows([
    sandboxHostEntry(target.hostId, { id: "team-b", name: "Team B" }),
  ]);
  try {
    expect(
      await returnPendingSandboxMessage(sandboxSendId, false, true),
    ).toEqual({ kind: "none" });
    await main.flush();

    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([
      {
        ...address,
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        reason: HOST_OWNER_CHANGED_MESSAGE,
      },
    ]);
    expect(sends.read(saved.mailboxKey)).toBe("null");
    expect(savedLandingSends(main.directory)).not.toContain(sandboxSendId);
    expect(
      renderer.composer.readComposerDraftSnapshot(address).content,
    ).not.toEqual(MESSAGE_CONTENT);
    expect(ledger.view().deliveries).toMatchObject([
      { draftId: saved.draftId, deleteTarget: target },
    ]);
  } finally {
    await sends.close();
  }
});
