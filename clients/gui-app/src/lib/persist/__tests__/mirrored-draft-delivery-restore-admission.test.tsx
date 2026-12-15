import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type {
  ChatDraftTakeReceipt,
  LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  harness,
  mirroredDraft,
  openRenderer,
} from "./mirrored-draft-delivery.fixture";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  composerDoc,
  dispatchCaptured,
  holdComposerProjections,
  publishDraftProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

/**
 * A withdrawn opening comes back through Main's conditional `restore-draft`
 * admission, as a real Main answers it: onto the lease a send's take left at
 * the slot, claimed once across windows, refused when the slot's clear
 * revision or destination moved, and merged over a sibling's typing that
 * reached Main between the restore's read of the slot and its admission.
 */
const RESTORED: JsonContent = composerDoc("restored opening");
const SIBLING: JsonContent = composerDoc("sibling typing");

interface Window {
  readonly renderer: Renderer;
  readonly mountDelivery: (
    draftTarget: ChatRestoreDraftTarget,
  ) => Promise<{ readonly rerender: (next: ChatRestoreDraftTarget) => void }>;
  /** Main's request, rewritten on its way in, until cleared. */
  tamper: ((request: LandingSendsRequest) => LandingSendsRequest) | null;
  readonly receipts: ChatDraftTakeReceipt[];
  readonly restoreRequests: LandingSendsRequest[];
}

const plainTarget: ChatRestoreDraftTarget = { resolve: () => address };

async function openWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
): Promise<Window> {
  const renderer = await openRenderer(main, ledger, windowId);
  // Loaded now, while this window's module graph is the live one.
  const { renderHook } = await import("@testing-library/react");
  const { useChatMessageDeliveryRestoreDriver } =
    await import("@/hooks/chats/use-chat-message-delivery-restore-driver");
  const window: Window = {
    renderer,
    tamper: null,
    receipts: [],
    restoreRequests: [],
    mountDelivery: (initial) => {
      const view = renderHook(
        (props: { readonly target: ChatRestoreDraftTarget }) =>
          useChatMessageDeliveryRestoreDriver({
            waitingForFollowUps: false,
            handle: renderer.session.handle,
            draftTarget: props.target,
            profileUserId: target.accountId,
          }),
        { initialProps: { target: initial } },
      );
      return Promise.resolve({
        rerender: (next) => view.rerender({ target: next }),
      });
    },
  };
  renderer.port.installDesktopLandingSends({
    ...renderer.landingSends,
    call: (request) => {
      if (request.kind === "restore-draft") {
        window.restoreRequests.push(request);
      }
      const sent = window.tamper === null ? request : window.tamper(request);
      const answer = renderer.landingSends.call(sent);
      if (answer.kind === "chat-draft-send-tracked")
        window.receipts.push(...(answer.receipts ?? []));
      return answer;
    },
  });
  return window;
}

async function newMain() {
  window.localStorage.clear();
  const main = await DesktopStateTestMain.create();
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = ledger;
  return { main, ledger };
}

function withdrawnDelivery(messageId: string): ChatMessageDeliveryV142 {
  return {
    messageId,
    revision: 1,
    state: {
      phase: "withdrawn",
      code: "MESSAGE_START_INTERRUPTED",
      reason: "The opening message was not sent. Retry when ready.",
      missingHashes: [],
      restore: { content: RESTORED },
      restoreClaimed: false,
    },
    worktreeIntent: null,
  };
}

function withdraw(renderer: Renderer, messageId: string): void {
  renderer.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: withdrawnDelivery(messageId),
  });
}

/** The draft taken by a send of this window, with the take left leased. */
async function sendAndLeaveLeased(
  main: DesktopStateTestMain,
  window: Window,
): Promise<{ readonly messageId: string; readonly freshId: string }> {
  const { renderer } = window;
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId: "draft-to-send",
      kind: "chat-composer",
      chatId: address.chatId,
      content: MESSAGE_CONTENT,
    }),
  );
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  const receipt = window.receipts.at(-1);
  if (receipt === undefined) throw new Error("main issued no receipt");
  return { messageId, freshId: receipt.freshId };
}

function acks(renderer: Renderer): number {
  return renderer.session.sent.filter(
    (frame) => frame.kind === "messageDeliveryRestored",
  ).length;
}

/** The slot as a second window sees main's durable row. */
async function durableRow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
  at: ChatDraftAddress,
) {
  const reader = await openRenderer(main, ledger, windowId);
  return reader.composer.readComposerDraftSnapshot(at);
}

it("restores a withdrawn opening onto the exact lease the send left, merges over a later draft, and acknowledges once", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { messageId, freshId } = await sendAndLeaveLeased(main, w1);
  withdraw(w1.renderer, messageId);

  await w1.mountDelivery(plainTarget);
  await main.flush();

  // The lease the send left is what the restore read, so main admits it first try.
  expect(w1.restoreRequests).toHaveLength(1);
  expect(w1.renderer.composer.readComposerDraftSnapshot(address)).toMatchObject(
    { content: RESTORED, draftId: freshId },
  );
  expect(acks(w1.renderer)).toBe(1);
  expect(
    w1.renderer.session.handle.store.getState().errorNotices,
  ).toMatchObject([{ code: "SEND_RESTORED" }]);
  const durable = await durableRow(main, ledger, "reader", address);
  expect(durable).toMatchObject({ content: RESTORED, draftId: freshId });
});

it("refuses when Main's clear revision moved: no acknowledgement, the prompt stays claimable, and a later pass restores it", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { messageId } = await sendAndLeaveLeased(main, w1);
  withdraw(w1.renderer, messageId);
  w1.tamper = (request) =>
    request.kind === "restore-draft"
      ? {
          ...request,
          edit: {
            ...request.edit,
            clearRevision: request.edit.clearRevision + 1,
          },
        }
      : request;

  await w1.mountDelivery(plainTarget);
  await main.flush();

  expect(acks(w1.renderer)).toBe(0);
  expect(
    w1.renderer.composer.readComposerDraftSnapshot(address).content,
  ).not.toEqual(RESTORED);
  const state = w1.renderer.session.handle.store.getState();
  expect(state.errorNotices).toEqual([]);
  expect(state.peekMessageDeliveryRestoration()).toMatchObject({ messageId });

  // Main publishes a projection: the driver, still mounted, asks again.
  w1.tamper = null;
  await publishDraftProjection(harness, main, ledger, "w-projection");

  expect(
    w1.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(RESTORED);
  expect(acks(w1.renderer)).toBe(1);
});

it("refuses a restore into a slot whose row is stamped for another destination", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { messageId } = await sendAndLeaveLeased(main, w1);
  withdraw(w1.renderer, messageId);
  const stamped: ChatDraftAddress = {
    ...address,
    destination: { id: "destination-sent-from", isolated: false },
  };
  // Another destination's row now holds the slot in main.
  w1.renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(stamped, SIBLING, null);
  w1.renderer.composer.recordComposerAuthoredEdit(stamped);
  await main.flush();
  const asking: ChatDraftAddress = {
    ...address,
    destination: { id: "destination-asking", isolated: false },
  };

  await w1.mountDelivery({ resolve: () => asking });
  await main.flush();

  expect(acks(w1.renderer)).toBe(0);
  expect(
    w1.renderer.session.handle.store
      .getState()
      .peekMessageDeliveryRestoration(),
  ).toMatchObject({ messageId });
  expect(
    w1.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(SIBLING);
});

it("merges over a sibling's typing that reached Main after the restore read the slot, without overwriting it", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { messageId, freshId } = await sendAndLeaveLeased(main, w1);
  const w2 = await openWindow(main, ledger, "w2");
  // w1 does not hear of the sibling's typing until after its restore.
  const held = holdComposerProjections(main, "w1");
  held.hold();
  withdraw(w1.renderer, messageId);
  w2.renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, SIBLING, null);
  w2.renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  await w1.mountDelivery(plainTarget);
  held.release();
  await main.flush();

  const row = w1.renderer.composer.readComposerDraftSnapshot(address);
  expect(row.content).toEqual({
    type: "doc",
    content: [...(RESTORED.content ?? []), ...(SIBLING.content ?? [])],
  });
  expect(row.draftId).toBe(freshId);
  expect(acks(w1.renderer)).toBe(1);
  const durable = await durableRow(main, ledger, "reader", address);
  expect(durable.content).toEqual(row.content);
});

/** The host answers a window's `messageDeliveryRestored`, as it does once it has recorded it. */
function hostAnswersRestored(renderer: Renderer): void {
  const frame = renderer.session.sent.find(
    (sent) => sent.kind === "messageDeliveryRestored",
  );
  if (frame?.kind !== "messageDeliveryRestored")
    throw new Error("expected the acknowledgement frame");
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    clientActionId: frame.clientActionId,
    action: "messageDeliveryRestored",
    status: "accepted",
    reason: null,
    code: null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

async function restoredInFirstWindow() {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { messageId } = await sendAndLeaveLeased(main, w1);
  withdraw(w1.renderer, messageId);
  await w1.mountDelivery(plainTarget);
  await main.flush();
  expect(acks(w1.renderer)).toBe(1);
  return { main, ledger, w1, messageId };
}

it("a second window's restore of a withdrawal the host already recorded is claimed: nothing is restored twice and it acknowledges nothing", async () => {
  const { main, ledger, w1, messageId } = await restoredInFirstWindow();
  hostAnswersRestored(w1.renderer);
  await main.flush();
  const restoredRow = w1.renderer.composer.readComposerDraftSnapshot(address);

  // The device-local acknowledgement marker is the other guard; clear it
  // before the second window's store reads it, so Main's claim is what stops
  // this window.
  window.localStorage.clear();
  const w2 = await openWindow(main, ledger, "w2");
  withdraw(w2.renderer, messageId);
  await w2.mountDelivery(plainTarget);
  await main.flush();

  expect(w2.restoreRequests).toHaveLength(1);
  expect(acks(w2.renderer)).toBe(0);
  expect(
    w2.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(restoredRow.content);
  expect(w2.renderer.session.handle.store.getState().errorNotices).toEqual([]);
});

it("a second window finding the restore saved but never acknowledged re-sends the owed acknowledgement without writing again", async () => {
  const { main, ledger, w1, messageId } = await restoredInFirstWindow();
  const restoredRow = w1.renderer.composer.readComposerDraftSnapshot(address);

  window.localStorage.clear();
  const w2 = await openWindow(main, ledger, "w2");
  withdraw(w2.renderer, messageId);
  await w2.mountDelivery(plainTarget);
  await main.flush();

  expect(w2.restoreRequests).toHaveLength(1);
  expect(acks(w2.renderer)).toBe(1);
  expect(
    w2.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(restoredRow.content);
});

const CANVAS_CAPTURE: CanvasAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "canvas-capture",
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
const OWED_DELIVERY = {
  draftId: "owed-draft",
  target,
  sourceChatId: "other-chat",
};

async function windowWithMetadata(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
) {
  const opened = await openWindow(main, ledger, windowId);
  const { composer } = opened.renderer;
  composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, composerDoc("typed"), null);
  composer.recordComposerAuthoredEdit(address);
  await main.flush();
  composer.useComposerDraftStore
    .getState()
    .restoreBrowserAnnotations(address, [CANVAS_CAPTURE]);
  composer.restoreComposerDraftIdentity(
    address,
    { draftDeliveries: [OWED_DELIVERY] },
    target.accountId,
  );
  await main.flush();
  return opened;
}

function metadataOf(renderer: Renderer) {
  const row = renderer.composer.readComposerDraftSnapshot(address);
  return {
    owed: row.returnedDraftDeliveries,
    canvas: row.browserAnnotations.map((record) => record.annotationId),
  };
}

const METADATA = { owed: [OWED_DELIVERY], canvas: ["canvas-capture"] };

it("keeps the draft deliveries a row still owes and this window's canvas annotations through a restore and a reload", async () => {
  const { main, ledger } = await newMain();
  const w1 = await windowWithMetadata(main, ledger, "w1");
  expect(metadataOf(w1.renderer)).toEqual(METADATA);
  const { composer } = w1.renderer;

  expect(
    composer.restoreComposerDraft(
      address,
      () =>
        composer.useComposerDraftStore
          .getState()
          .replaceDraft(address, RESTORED, null),
      null,
    ),
  ).toBe("restored");
  await main.flush();

  expect(composer.readComposerDraftSnapshot(address).content).toEqual(RESTORED);
  expect(metadataOf(w1.renderer)).toEqual(METADATA);
  const reloaded = await openRenderer(main, ledger, "w1");
  expect(reloaded.composer.readComposerDraftSnapshot(address).content).toEqual(
    RESTORED,
  );
  expect(metadataOf(reloaded)).toEqual(METADATA);
});

it("keeps this window's canvas annotations when the restore lands over a sibling's later edit of the same row", async () => {
  const { main, ledger } = await newMain();
  const w1 = await windowWithMetadata(main, ledger, "w1");
  const w2 = await openWindow(main, ledger, "w2");
  const held = holdComposerProjections(main, "w1");
  held.hold();
  w2.renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, SIBLING, null);
  w2.renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const { composer } = w1.renderer;

  const result = composer.restoreComposerDraft(
    address,
    () => {
      const current = composer.readComposerDraftSnapshot(address).content;
      composer.useComposerDraftStore.getState().replaceDraft(
        address,
        {
          type: "doc",
          content: [...(current.content ?? []), ...(RESTORED.content ?? [])],
        },
        null,
      );
    },
    null,
  );
  held.release();
  await main.flush();

  expect(result).toBe("restored");
  expect(composer.readComposerDraftSnapshot(address).content).toEqual({
    type: "doc",
    content: [...(SIBLING.content ?? []), ...(RESTORED.content ?? [])],
  });
  expect(metadataOf(w1.renderer).canvas).toEqual(METADATA.canvas);
});

it("tells Main the host recorded a restore once the host's acknowledgement arrives", async () => {
  const { main, w1 } = await restoredInFirstWindow();
  const seen: LandingSendsRequest[] = [];
  w1.tamper = (request) => {
    seen.push(request);
    return request;
  };
  expect(seen).toEqual([]);

  hostAnswersRestored(w1.renderer);
  await main.flush();

  expect(
    seen.filter((request) => request.kind === "acknowledge-draft-restore"),
  ).toHaveLength(1);
});

it("after Main restarts, a window opened on the saved restore that the host never acknowledged re-sends the acknowledgement and writes nothing again", async () => {
  const { main, ledger, w1, messageId } = await restoredInFirstWindow();
  const restoredRow = w1.renderer.composer.readComposerDraftSnapshot(address);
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

  window.localStorage.clear();
  const w2 = await openWindow(restarted, reopened, "w2");
  withdraw(w2.renderer, messageId);
  await w2.mountDelivery(plainTarget);
  await restarted.flush();

  expect(acks(w2.renderer)).toBe(1);
  expect(
    w2.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(restoredRow.content);
  hostAnswersRestored(w2.renderer);
  await restarted.flush();
  window.localStorage.clear();
  const w3 = await openWindow(restarted, reopened, "w3");
  withdraw(w3.renderer, messageId);
  await w3.mountDelivery(plainTarget);
  await restarted.flush();
  expect(acks(w3.renderer)).toBe(0);
});
