import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  harness,
  mirroredDraft,
  start,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  dispatchCaptured,
  identity,
  publishDraftProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * What the handoff driver does with main's structured hand-back of a refused
 * send, as a real Main answers it: `slot` (the prompt is back at a slot, said
 * to be restored only where the composer shows that slot), `cleared` (settled
 * quietly) and `held` (left pending). A write main refuses leaves the prompt
 * and the opening's unsent follow-ups where they were.
 */
// The handoff sends as the account whose request context the window dials with.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    hostClient: { getRequestContextUserId: () => "account-a" },
  }),
}));

const FOLLOW_UP_TEXT = "and then the second thing";

interface Wire {
  /** Rewrites a request on its way in, until cleared. */
  request: ((request: LandingSendsRequest) => LandingSendsRequest) | null;
}

function wire(renderer: Renderer): Wire {
  const seam: Wire = { request: null };
  renderer.port.installDesktopLandingSends({
    ...renderer.landingSends,
    call: (request) => {
      const sent = seam.request === null ? request : seam.request(request);
      return renderer.landingSends.call(sent);
    },
  });
  return seam;
}

async function sendWithTake(renderer: Renderer) {
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId: "draft-to-send",
      kind: "chat-composer",
      chatId: address.chatId,
      content: MESSAGE_CONTENT,
    }),
  );
  const messageId = dispatchCaptured(renderer);
  const frame = renderer.session.sent.find(({ kind }) => kind === "send");
  if (frame?.kind !== "send") throw new Error("expected a send frame");
  return { messageId, clientActionId: frame.clientActionId };
}

function reject(renderer: Renderer, clientActionId: string): void {
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId,
    reason: "Worktree creation failed",
    code: "WORKTREE_CREATE_FAILED",
    backgroundStopTaskIds: [],
    token: null,
  });
}

async function mountHandoffDriver(
  renderer: Renderer,
  draftTarget: ChatRestoreDraftTarget,
) {
  const { renderHook } = await import("@testing-library/react");
  const { useInitialChatHandoffDriver } =
    await import("@/hooks/chats/use-initial-chat-handoff-driver");
  const getDraftBlobBridgeSupported = (): boolean => false;
  const isQueueEditOpen = (): boolean => false;
  return renderHook(
    (props: { readonly target: ChatRestoreDraftTarget }) =>
      useInitialChatHandoffDriver({
        handle: renderer.session.handle,
        nodeId: address.chatId,
        draftTarget: props.target,
        scope: {
          hostId: identity.hostId,
          userId: target.accountId,
          epicId: address.epicId,
        },
        profileUserId: target.accountId,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen,
      }),
    { initialProps: { target: draftTarget } },
  );
}

const showing = (at: ChatDraftAddress): ChatRestoreDraftTarget => ({
  resolve: () => at,
});

it("slot, shown by the composer: restored and acknowledged, the prompt once on the slot main put it back at", async () => {
  const { main, renderer } = await start();
  const { clientActionId } = await sendWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");
  await mountHandoffDriver(renderer, showing(address));

  act(() => reject(renderer, clientActionId));
  await main.flush();

  const state = renderer.session.handle.store.getState();
  expect(state.failedSendRestoration).toBeNull();
  expect(state.lastCopyPrompts).toEqual({});
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
});

it("slot, not shown by the composer: the prompt is stated for copying, never called restored", async () => {
  const { main, renderer } = await start();
  const { clientActionId } = await sendWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");
  const elsewhere: ChatDraftAddress = {
    ...address,
    chatId: "another-chat",
  };
  await mountHandoffDriver(renderer, showing(elsewhere));

  act(() => reject(renderer, clientActionId));
  await main.flush();

  const state = renderer.session.handle.store.getState();
  expect(state.failedSendRestoration).toBeNull();
  expect(state.lastCopyPrompts[clientActionId]?.content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(
    renderer.composer.readComposerDraftSnapshot(elsewhere).content,
  ).not.toEqual(MESSAGE_CONTENT);
});

it("cleared by Main's clear fence: settled quietly, with no restoration notice and no copy prompt", async () => {
  const { main, renderer } = await start();
  const { clientActionId } = await sendWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");
  await mountHandoffDriver(renderer, showing(address));
  // The person clears their data after the send took the draft.
  await main.service.clear({ requestId: "clear-after-take" });
  await main.flush();

  act(() => reject(renderer, clientActionId));
  await main.flush();

  const state = renderer.session.handle.store.getState();
  expect(state.failedSendRestoration).toBeNull();
  expect(state.errorNotices.map(({ code }) => code)).not.toContain(
    "SEND_RESTORED",
  );
  expect(state.lastCopyPrompts).toEqual({});
});

it("held while the send ledger is unreadable: stays pending and unstated, then restores with the same driver mounted once Main reads it again", async () => {
  const { main, ledger, renderer } = await start();
  const { clientActionId } = await sendWithTake(renderer);
  await main.flush();
  const { act } = await import("@testing-library/react");
  await mountHandoffDriver(renderer, showing(address));
  const ledgerFile = join(main.directory, "landing-sends.json");
  const read = ledger.fs.readFile.bind(ledger.fs);
  const unreadable = vi
    .spyOn(ledger.fs, "readFile")
    .mockImplementation((path) => {
      if (path === ledgerFile)
        throw Object.assign(new Error("send ledger is unreadable"), {
          code: "EACCES",
        });
      return read(path);
    });
  ledger.store.load();
  expect(ledger.store.retirementReady()).toBe(false);

  act(() => reject(renderer, clientActionId));
  await main.flush();

  const held = renderer.session.handle.store.getState();
  expect(held.failedSendRestoration).toMatchObject({ clientActionId });
  // Only the rejection itself is reported: nothing says it was restored.
  expect(held.errorNotices.map(({ code }) => code)).toEqual([
    "WORKTREE_CREATE_FAILED",
  ]);
  expect(held.lastCopyPrompts).toEqual({});

  unreadable.mockRestore();
  ledger.store.load();
  ledger.clock.advance(60_000);
  await main.flush();

  const settled = renderer.session.handle.store.getState();
  expect(settled.failedSendRestoration).toBeNull();
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
});

it("a restore main refuses leaves the refused prompt pending and unacknowledged, then lands it once", async () => {
  const { main, ledger, renderer } = await start();
  const seam = wire(renderer);
  // A send that took nothing: the prompt is the renderer's to write back.
  const sent = renderer.session.handle.store.getState().sendMessage({
    content: sendable(MESSAGE_CONTENT),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: MESSAGE_CONTENT, browserAnnotations: [] },
  });
  if (sent === null) throw new Error("expected a send");
  const { act } = await import("@testing-library/react");
  seam.request = (request) =>
    request.kind === "restore-draft"
      ? {
          ...request,
          edit: {
            ...request.edit,
            clearRevision: request.edit.clearRevision + 1,
          },
        }
      : request;
  await mountHandoffDriver(renderer, showing(address));

  act(() => reject(renderer, sent.clientActionId));
  await main.flush();

  expect(
    renderer.session.handle.store.getState().failedSendRestoration,
  ).toMatchObject({ clientActionId: sent.clientActionId });
  expect(
    renderer.composer.readComposerDraftSnapshot(address).content,
  ).not.toEqual(MESSAGE_CONTENT);

  // Main publishes a projection: the driver, still mounted, asks again.
  seam.request = null;
  await publishDraftProjection(harness, main, ledger, "w-projection");

  expect(
    renderer.session.handle.store.getState().failedSendRestoration,
  ).toBeNull();
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
});

it("a refused restore keeps the opening's unsent follow-ups on the handoff, and a later pass returns them behind the prompt", async () => {
  const { main, ledger, renderer } = await start();
  const seam = wire(renderer);
  const { useInitialChatHandoffStore } =
    await import("@/stores/epics/initial-chat-handoff-store");
  const scope = {
    hostId: identity.hostId,
    userId: target.accountId,
    epicId: address.epicId,
  };
  const handoffs = useInitialChatHandoffStore.getState();
  handoffs.register({
    ...scope,
    chatId: address.chatId,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: "opening-message",
    clientActionId: "opening-action",
    createdAt: 1,
  });
  handoffs.markChatCreated(scope, address.chatId);
  handoffs.markWaitingChat(scope);
  const followUps = [
    {
      text: FOLLOW_UP_TEXT,
      messageId: "follow-up-message",
      clientActionId: "follow-up-action",
    },
  ];
  expect(
    handoffs.attachFollowUps(
      scope,
      address.chatId,
      "opening-message",
      followUps,
    ),
  ).toBe(true);
  const { act } = await import("@testing-library/react");
  await mountHandoffDriver(renderer, showing(address));
  await main.flush();
  seam.request = (request) =>
    request.kind === "restore-draft"
      ? {
          ...request,
          edit: {
            ...request.edit,
            clearRevision: request.edit.clearRevision + 1,
          },
        }
      : request;

  act(() => reject(renderer, "opening-action"));
  await main.flush();

  const held = useInitialChatHandoffStore.getState();
  const row = Object.values(held.handoffs)[0];
  expect(row.followUps).toEqual(followUps);
  expect(
    renderer.session.handle.store.getState().failedSendRestoration,
  ).toMatchObject({ clientActionId: "opening-action" });

  // Main publishes a projection: the driver, still mounted, asks again.
  seam.request = null;
  await publishDraftProjection(harness, main, ledger, "w-projection");

  const content: JsonContent =
    renderer.composer.readComposerDraftSnapshot(address).content;
  const text = JSON.stringify(content);
  expect(text.indexOf("fix the login bug")).toBeGreaterThanOrEqual(0);
  expect(text.indexOf(FOLLOW_UP_TEXT)).toBeGreaterThan(
    text.indexOf("fix the login bug"),
  );
  expect(
    renderer.session.handle.store.getState().failedSendRestoration,
  ).toBeNull();
});

it("a refused send claims its composer write once and acknowledges the claim only after the handoff releases the follow-ups", async () => {
  const { main, ledger, renderer } = await start();
  const seam = wire(renderer);
  const seen: LandingSendsRequest[] = [];
  seam.request = (request) => {
    seen.push(request);
    return request;
  };
  const { useInitialChatHandoffStore } =
    await import("@/stores/epics/initial-chat-handoff-store");
  const scope = {
    hostId: identity.hostId,
    userId: target.accountId,
    epicId: address.epicId,
  };
  const handoffs = useInitialChatHandoffStore.getState();
  handoffs.register({
    ...scope,
    chatId: address.chatId,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: "opening-message",
    clientActionId: "opening-action",
    createdAt: 1,
  });
  handoffs.markChatCreated(scope, address.chatId);
  handoffs.markWaitingChat(scope);
  expect(
    handoffs.attachFollowUps(scope, address.chatId, "opening-message", [
      {
        text: FOLLOW_UP_TEXT,
        messageId: "follow-up-message",
        clientActionId: "follow-up-action",
      },
    ]),
  ).toBe(true);
  const { act } = await import("@testing-library/react");
  await mountHandoffDriver(renderer, showing(address));
  await main.flush();
  // The handoff cannot release the follow-ups until the fault is lifted.
  const attach = useInitialChatHandoffStore.getState().attachFollowUps;
  let releaseFails = true;
  useInitialChatHandoffStore.setState({
    attachFollowUps: (...args) =>
      releaseFails && args[3].length === 0 ? false : attach(...args),
  });
  const claim = { kind: "refused-send", id: "opening-action" };

  act(() => reject(renderer, "opening-action"));
  await main.flush();

  expect(
    seen.flatMap((request) =>
      request.kind === "restore-draft" ? [request.claim] : [],
    ),
  ).toMatchObject([claim]);
  expect(
    seen.filter((request) => request.kind === "acknowledge-draft-restore"),
  ).toEqual([]);

  releaseFails = false;
  await publishDraftProjection(harness, main, ledger, "w-projection");

  expect(
    seen.flatMap((request) =>
      request.kind === "acknowledge-draft-restore" ? [request.claim] : [],
    ),
  ).toMatchObject([claim]);
  const text = JSON.stringify(
    renderer.composer.readComposerDraftSnapshot(address).content,
  );
  expect(text.split("fix the login bug")).toHaveLength(2);
  expect(text.split(FOLLOW_UP_TEXT)).toHaveLength(2);
});
