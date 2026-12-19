import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import { expect, it } from "vitest";
import {
  harness,
  mirroredDraft,
  openRendererBeforeSnapshot,
  start,
} from "./mirrored-draft-delivery.fixture";
import { SEND_NOT_RECORDED_NOTICE_CODE } from "@/stores/chats/chat-queue-reconciler";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import type { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  composerDoc,
  dispatchCaptured,
  durableChatKey,
  identity,
  publishDraftProjection,
  savedComposerState,
  savedLease,
  setupFailedEvent,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

/**
 * The worktree-setup race, driven through a real main: the host answers a send
 * that took the composer's draft with BOTH a `setup.failed` event naming the
 * message and a rejected `actionAck`, in either order. Whatever the order, the
 * prompt is in the composer exactly once and main keeps no lease for it.
 */
const WORKTREE_CREATE_FAILED = "WORKTREE_CREATE_FAILED";

/** The draft id main's saved record leased for the chat the send took the draft from. */
async function leasedDraftId(main: DesktopStateTestMain): Promise<string> {
  const lease = await savedLease(main);
  if (lease === undefined) throw new Error("main left no lease");
  return lease.draftId;
}

async function sentWithTake(renderer: Renderer): Promise<{
  readonly messageId: string;
  readonly clientActionId: string;
}> {
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId: "draft-to-send",
      kind: "chat-composer",
      chatId: address.chatId,
      content: MESSAGE_CONTENT,
    }),
  );
  const messageId = dispatchCaptured(renderer);
  const frame = renderer.session.sent.find(
    (candidate) => candidate.kind === "send",
  );
  if (frame?.kind !== "send") {
    throw new Error("expected a send frame");
  }
  return { messageId, clientActionId: frame.clientActionId };
}

function rejectedAck(renderer: Renderer, clientActionId: string): void {
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId,
    reason: "Worktree creation failed",
    code: WORKTREE_CREATE_FAILED,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function acceptSend(renderer: Renderer, messageId: string): void {
  renderer.session.callbacks().onMessageAccepted({
    ...base,
    kind: "messageAccepted",
    message: {
      role: "user",
      messageId,
      sender: { type: "user", userId: target.accountId },
      message: {
        kind: "user",
        content: MESSAGE_CONTENT,
        browserAnnotations: [],
      },
      timestamp: 2,
      sessionAnchor: null,
    },
  });
}

function appendSetupFailed(renderer: Renderer, messageId: string): void {
  renderer.session.callbacks().onEventAppended({
    ...base,
    kind: "eventAppended",
    event: setupFailedEvent(messageId),
  });
}

/** The driver mounted against this window's module graph. */
async function mountSetupDriver(renderer: Renderer) {
  const { renderHook } = await import("@testing-library/react");
  const { useChatSetupFailureRestoreDriver } =
    await import("@/hooks/chats/use-chat-setup-failure-restore-driver");
  const draftTarget = plainRestoreTarget(address.epicId, address.chatId);
  return renderHook(() =>
    useChatSetupFailureRestoreDriver({
      handle: renderer.session.handle,
      draftTarget,
    }),
  );
}

it("setup.failed before the rejection: the send keeps its restore and action id, and the rejection hands the take back once onto its lease", async () => {
  const { main, renderer } = await start();
  const { messageId, clientActionId } = await sentWithTake(renderer);
  await main.flush();
  const leasedId = await leasedDraftId(main);
  const { act } = await import("@testing-library/react");
  const driver = await mountSetupDriver(renderer);

  act(() => appendSetupFailed(renderer, messageId));

  // Deferred: nothing was written from the renderer, and the send keeps the
  // copy and action id the rejection needs to settle the take.
  expect(
    renderer.composer.readComposerDraftSnapshot(address).content,
  ).not.toEqual(MESSAGE_CONTENT);
  const state = renderer.session.handle.store.getState();
  expect(state.pendingUserMessages).toMatchObject([
    { messageId, restore: { content: MESSAGE_CONTENT } },
  ]);
  expect(Object.keys(state.pendingActions)).toEqual([clientActionId]);
  expect(state.pendingActions[clientActionId]).toMatchObject({
    action: "send",
    messageId,
    restore: {
      content: MESSAGE_CONTENT,
      browserAnnotations: [],
      draftDeliveries: [expect.objectContaining({ draftId: "draft-to-send" })],
    },
  });

  act(() => rejectedAck(renderer, clientActionId));
  await main.flush();
  // A rerender gives the driver the chance to restore a second time.
  driver.rerender();
  await main.flush();

  const draft = renderer.composer.readComposerDraftSnapshot(address);
  expect(draft.content).toEqual(MESSAGE_CONTENT);
  expect(draft.draftId).toBe(leasedId);
  expect(renderer.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
});

it("the rejection before setup.failed: settles once and the late setup.failed writes nothing", async () => {
  const { main, renderer } = await start();
  const { messageId, clientActionId } = await sentWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");
  await mountSetupDriver(renderer);

  act(() => rejectedAck(renderer, clientActionId));
  await main.flush();
  const settled = renderer.composer.readComposerDraftSnapshot(address);
  expect(settled.content).toEqual(MESSAGE_CONTENT);

  act(() => appendSetupFailed(renderer, messageId));
  await main.flush();

  const after = renderer.composer.readComposerDraftSnapshot(address);
  expect(after.content).toEqual(MESSAGE_CONTENT);
  expect(after.draftId).toBe(settled.draftId);
  expect(after.revision).toBe(settled.revision);
});

it("a driver whose effect runs only after both the setup.failed and the rejection landed restores one copy", async () => {
  const { main, renderer } = await start();
  const { messageId, clientActionId } = await sentWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");

  act(() => appendSetupFailed(renderer, messageId));
  act(() => rejectedAck(renderer, clientActionId));
  await main.flush();
  await mountSetupDriver(renderer);
  await main.flush();

  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(renderer.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
});

it("messageAccepted before setup.failed: not deferred, restored by the driver and still there after main's next projection", async () => {
  const { main, renderer } = await start();
  const { messageId } = await sentWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");
  await mountSetupDriver(renderer);

  act(() => {
    renderer.session.callbacks().onMessageAccepted({
      ...base,
      kind: "messageAccepted",
      message: {
        role: "user",
        messageId,
        sender: { type: "user", userId: target.accountId },
        message: {
          kind: "user",
          content: MESSAGE_CONTENT,
          browserAnnotations: [],
        },
        timestamp: 2,
        sessionAnchor: null,
      },
    });
  });
  act(() => appendSetupFailed(renderer, messageId));
  await main.flush();

  const restored = renderer.composer.readComposerDraftSnapshot(address);
  expect(restored.content).toEqual(MESSAGE_CONTENT);
  expect(restored.draftId).not.toBeNull();
});

/**
 * The window reloaded, with a composer bound before the snapshot that
 * resolves to `resolve`'s answer; `unbind` is that composer going away.
 */
async function reloadWindowBound(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  resolve: (() => ChatDraftAddress | null) | null,
): Promise<{ readonly renderer: Renderer; readonly unbind: () => void }> {
  const reloaded = await openRendererBeforeSnapshot(main, ledger, "w1", null);
  const unbind =
    resolve === null
      ? () => undefined
      : reloaded.session.handle.store
          .getState()
          .bindComposerRestoreTarget(resolve);
  reloaded.chat.emitLegacySnapshot(reloaded.session.callbacks(), identity, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
  await main.flush();
  return { renderer: reloaded, unbind };
}

async function reloadWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  composer: "shown" | "hidden",
): Promise<Renderer> {
  const { renderer } = await reloadWindowBound(
    main,
    ledger,
    composer === "shown" ? () => address : null,
  );
  return renderer;
}

it("reload of the window while the setup failure is deferred: the take is recovered once onto its lease, and said to be restored only where a composer shows it", async () => {
  const { main, ledger, renderer } = await start();
  const { messageId } = await sentWithTake(renderer);
  await main.flush();
  const leasedId = await leasedDraftId(main);
  const { act } = await import("@testing-library/react");
  await mountSetupDriver(renderer);
  act(() => appendSetupFailed(renderer, messageId));
  expect(
    renderer.port.readDesktopChatDraftTakes(target.accountId),
  ).toMatchObject([{ messageId, resumed: false, returned: false }]);

  // A reload ends the old document: its store is gone with it.
  renderer.session.handle.dispose();
  const reloaded = await reloadWindow(main, ledger, "shown");

  const row = reloaded.composer.readComposerDraftSnapshot(address);
  expect(row).toMatchObject({
    content: MESSAGE_CONTENT,
    draftId: leasedId,
  });
  expect(reloaded.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
  expect(reloaded.session.handle.store.getState().errorNotices).toMatchObject([
    { code: "SEND_RESTORED" },
  ]);
});

it("reload with no composer showing the slot: the person is given the prompt to copy, not told it was restored", async () => {
  const { main, ledger, renderer } = await start();
  await sentWithTake(renderer);
  await main.flush();

  renderer.session.handle.dispose();
  const reloaded = await reloadWindow(main, ledger, "hidden");

  const state = reloaded.session.handle.store.getState();
  expect(state.errorNotices).toMatchObject([
    { code: SEND_NOT_RECORDED_NOTICE_CODE },
  ]);
  expect(
    Object.values(state.lastCopyPrompts).map((prompt) => prompt.content),
  ).toEqual([MESSAGE_CONTENT]);
  expect(reloaded.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
});

it("reconnect of the same store while the setup failure is deferred: the take settles once, the driver's later ask restores nothing more", async () => {
  const { main, renderer } = await start();
  const { messageId } = await sentWithTake(renderer);
  await main.flush();
  const leasedId = await leasedDraftId(main);
  const { act } = await import("@testing-library/react");
  const driver = await mountSetupDriver(renderer);
  act(() => appendSetupFailed(renderer, messageId));
  const callbacks = renderer.session.callbacks();
  const store = renderer.session.handle.store;
  renderer.session.handle.store
    .getState()
    .bindComposerRestoreTarget(() => address);

  act(() => callbacks.onConnectionStatus("closed", null, null, null));
  act(() =>
    renderer.chat.emitLegacySnapshot(callbacks, identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    }),
  );
  await main.flush();
  driver.rerender();
  await main.flush();

  expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: MESSAGE_CONTENT,
    draftId: leasedId,
  });
  expect(renderer.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
  const state = store.getState();
  expect(state.pendingUserMessages).toEqual([]);
  expect(state.pendingActions).toEqual({});
  expect(state.lastCopyPrompts).toEqual({});
});

it("a setup recovery main refuses leaves the failure unhandled and the send's restore intact, then restores once when main admits it", async () => {
  const { main, ledger, renderer } = await start();
  const { messageId, clientActionId } = await sentWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");
  // The host confirmed the message, so the recovery is the driver's to write.
  act(() => {
    acceptSend(renderer, messageId);
  });
  let staleClear = true;
  renderer.port.installDesktopLandingSends({
    ...renderer.landingSends,
    call: (request) =>
      renderer.landingSends.call(
        staleClear && request.kind === "restore-draft"
          ? {
              ...request,
              edit: {
                ...request.edit,
                clearRevision: request.edit.clearRevision + 1,
              },
            }
          : request,
      ),
  });
  await mountSetupDriver(renderer);

  act(() => appendSetupFailed(renderer, messageId));
  await main.flush();

  expect(
    renderer.composer.readComposerDraftSnapshot(address).content,
  ).not.toEqual(MESSAGE_CONTENT);
  expect(
    renderer.session.handle.store.getState().pendingActions[clientActionId],
  ).toMatchObject({ restore: { content: MESSAGE_CONTENT } });

  // Main publishes a projection: the driver, still mounted, asks again.
  staleClear = false;
  await publishDraftProjection(harness, main, ledger, "w-projection");

  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(
    renderer.session.handle.store.getState().pendingActions[clientActionId]
      ?.restore ?? null,
  ).toBeNull();
});

it("claims a legacy composer when its first write restores a setup failure", async () => {
  const { main, ledger, renderer } = await start();
  const { messageId } = await sentWithTake(renderer);
  const leasedId = await leasedDraftId(main);
  const { act } = await import("@testing-library/react");
  act(() => acceptSend(renderer, messageId));

  const canonical = chatDraftKey(address);
  const untouched = chatDraftKey({
    ...address,
    chatId: "untouched-setup-draft",
  });
  const legacyContent = composerDoc("legacy draft before setup failure");
  const legacyRow = JSON.stringify({
    draftId: leasedId,
    content: legacyContent,
    selection: null,
  });
  await main.service.setItem({
    requestId: "seed-setup-restore-legacy-row",
    id: { key: "traycer-gui-app:composer-drafts-by-task", accountId: null },
    value: {
      version: 1,
      state: {
        drafts: {
          [canonical]: legacyRow,
          [untouched]: JSON.stringify({
            draftId: "untouched-legacy-setup",
            content: legacyContent,
            selection: null,
          }),
        },
        draftSlotsByAddress: { [canonical]: { draftId: leasedId, used: true } },
      },
    },
  });
  await main.flush();
  await renderer.composer.useComposerDraftStore.persist.rehydrate();
  const before = await savedComposerState(main);
  expect(before.drafts[canonical]).toBe(legacyRow);
  expect(before.drafts[durableChatKey]).toBeUndefined();
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    legacyContent,
  );

  await mountSetupDriver(renderer);
  act(() => appendSetupFailed(renderer, messageId));
  const after = await savedComposerState(main);
  expect(
    Object.keys(after.drafts).filter((key) => chatDraftAddressFromKey(key)),
  ).toEqual([untouched]);
  expect(after.drafts[durableChatKey]).toContain(
    "legacy draft before setup failure",
  );
  expect(after.drafts[durableChatKey]).toContain("fix the login bug");
  expect(after.draftSlotsByAddress[durableChatKey]).toEqual({
    draftId: leasedId,
    used: true,
  });

  const reloaded = await harness.openRendererForAccount(
    main,
    ledger,
    "setup-reload-b",
    "account-b",
  );
  const drafts = reloaded.composer.useComposerDraftStore.getState().drafts;
  expect(drafts[canonical]).toBeUndefined();
  expect(drafts[untouched]?.content).toEqual(legacyContent);
});

it("reload whose only composer cannot yet resolve its slot: the take waits, then the composer going away gives the person the prompt to copy", async () => {
  const { main, ledger, renderer } = await start();
  await sentWithTake(renderer);
  await main.flush();

  renderer.session.handle.dispose();
  const { renderer: reloaded, unbind } = await reloadWindowBound(
    main,
    ledger,
    () => null,
  );

  const waiting = reloaded.session.handle.store.getState();
  expect(waiting.errorNotices).toEqual([]);
  expect(waiting.lastCopyPrompts).toEqual({});

  unbind();
  await main.flush();

  const state = reloaded.session.handle.store.getState();
  expect(state.errorNotices).toMatchObject([
    { code: SEND_NOT_RECORDED_NOTICE_CODE },
  ]);
  expect(
    Object.values(state.lastCopyPrompts).map((prompt) => prompt.content),
  ).toEqual([MESSAGE_CONTENT]);
});

it("reload whose composer cannot yet resolve its slot, then the person clears their data: the cleared take is settled quietly, with no copy and no notice", async () => {
  const { main, ledger, renderer } = await start();
  await sentWithTake(renderer);
  await main.flush();

  renderer.session.handle.dispose();
  const { renderer: reloaded } = await reloadWindowBound(
    main,
    ledger,
    () => null,
  );
  await main.service.clear({ requestId: "clear-while-waiting" });
  await main.flush();

  reloaded.session.handle.store
    .getState()
    .bindComposerRestoreTarget(() => address);
  await main.flush();

  const state = reloaded.session.handle.store.getState();
  expect(state.lastCopyPrompts).toEqual({});
  expect(state.errorNotices).toEqual([]);
});
