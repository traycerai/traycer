import { expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  scopedComposerDraftKey,
} from "@traycer-clients/shared/chat-draft-address";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  harness,
  mirroredDraft,
  openRenderer,
  openRendererForAccount,
} from "./mirrored-draft-delivery.fixture";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  composerDoc,
  dispatchCaptured,
  holdComposerProjections,
  publishDraftProjection,
  savedLease,
  savedComposerState,
  target,
  type Renderer,
  withdrawOpening,
} from "./mirrored-draft-delivery-test-support";

/**
 * A withdrawn opening comes back through Main's conditional `restore-draft`
 * admission, as a real Main answers it: onto the lease a send's take left at
 * the slot, claimed once across windows, refused when the slot's clear
 * revision moved, and merged over a sibling's typing that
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
  readonly restoreRequests: LandingSendsRequest[];
}

const plainTarget: ChatRestoreDraftTarget = { resolve: () => address };
const UNTOUCHED = { epicId: address.epicId, chatId: "legacy-untouched" };

async function openWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
): Promise<Window> {
  return openWindowForAccount(main, ledger, windowId, target.accountId);
}

async function openWindowForAccount(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
  accountId: string,
): Promise<Window> {
  const renderer = await openRendererForAccount(
    main,
    ledger,
    windowId,
    accountId,
  );
  // Loaded now, while this window's module graph is the live one.
  const { renderHook } = await import("@testing-library/react");
  const { useChatMessageDeliveryRestoreDriver } =
    await import("@/hooks/chats/use-chat-message-delivery-restore-driver");
  const window: Window = {
    renderer,
    tamper: null,
    restoreRequests: [],
    mountDelivery: (initial) => {
      const view = renderHook(
        (props: { readonly target: ChatRestoreDraftTarget }) =>
          useChatMessageDeliveryRestoreDriver({
            waitingForFollowUps: false,
            handle: renderer.session.handle,
            draftTarget: props.target,
            profileUserId: accountId,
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
      return renderer.landingSends.call(sent);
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
  const lease = await savedLease(main);
  if (lease === undefined) throw new Error("main left no lease");
  return { messageId, freshId: lease.draftId };
}

async function seedUnownedComposerRows(main: DesktopStateTestMain) {
  const canonical = chatDraftKey(address);
  const untouched = chatDraftKey(UNTOUCHED);
  const legacyComposerRow = JSON.stringify({
    draftId: "legacy-typed-draft",
    content: MESSAGE_CONTENT,
    selection: null,
  });
  await main.service.setItem({
    requestId: "seed-unowned-composer-rows",
    id: { key: "traycer-gui-app:composer-drafts-by-task", accountId: null },
    value: {
      version: 1,
      state: {
        drafts: {
          [canonical]: legacyComposerRow,
          [untouched]: JSON.stringify({
            draftId: "legacy-untouched-draft",
            content: composerDoc("legacy untouched"),
            selection: null,
          }),
        },
        pendingSubmittedDraftDeletes: {},
        draftSlotsByAddress: {
          [canonical]: { draftId: "legacy-typed-draft", used: true },
        },
        canvasByWindow: {
          w1: { [canonical]: JSON.stringify([CANVAS_CAPTURE]) },
        },
      },
    },
  });
  await main.flush();
  return {
    canonical,
    untouched,
    scoped: scopedComposerDraftKey(target.accountId, canonical),
    legacyComposerRow,
  };
}

async function restoreLegacyRowAtCanonicalKey(input: {
  readonly main: DesktopStateTestMain;
  readonly canonical: string;
  readonly scoped: string;
  readonly legacyComposerRow: string;
  readonly windowId: string;
}): Promise<void> {
  const { main, canonical, scoped, legacyComposerRow, windowId } = input;
  const parsedRecord: unknown = JSON.parse(
    await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    ),
  );
  const record = parsedRecord;
  if (
    !isFieldRecord(record) ||
    !isFieldRecord(record.body) ||
    !isFieldRecord(record.body.state)
  )
    throw new Error("main has no composer record state");
  const state = record.body.state;
  const drafts = state.drafts;
  if (!isFieldRecord(drafts)) throw new Error("main has no composer draft map");
  const canvasByWindow = state.canvasByWindow;
  if (!isFieldRecord(canvasByWindow))
    throw new Error("main has no canvas sidecar map");
  const sourceCanvas = canvasByWindow.w1;
  if (!isFieldRecord(sourceCanvas))
    throw new Error("main has no source window canvas map");
  const nextDrafts = { ...drafts };
  delete nextDrafts[scoped];
  nextDrafts[canonical] = legacyComposerRow;
  const nextCanvas = { ...sourceCanvas };
  delete nextCanvas[scoped];
  nextCanvas[canonical] = JSON.stringify([CANVAS_CAPTURE]);
  await main.service.setItem({
    requestId: "restore-canonical-legacy-row",
    id: { key: "traycer-gui-app:composer-drafts-by-task", accountId: null },
    value: {
      version: 1,
      state: {
        ...state,
        drafts: nextDrafts,
        canvasByWindow: {
          ...canvasByWindow,
          [windowId]: nextCanvas,
        },
      },
    },
  });
  await main.flush();
}

function composerFileWithCanonicalRow(
  bytes: string,
  canonical: string,
  row: string,
): string {
  const parsed: unknown = JSON.parse(bytes);
  if (
    !isFieldRecord(parsed) ||
    !isFieldRecord(parsed.body) ||
    !isFieldRecord(parsed.body.state) ||
    !isFieldRecord(parsed.body.state.drafts)
  )
    throw new Error("composer file has no draft map");
  return JSON.stringify({
    ...parsed,
    body: {
      ...parsed.body,
      state: {
        ...parsed.body.state,
        drafts: { ...parsed.body.state.drafts, [canonical]: row },
      },
    },
  });
}

async function sendExistingDraftAndLeaveLeased(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<{ readonly messageId: string; readonly freshId: string }> {
  const before = renderer.composer.readComposerDraftSnapshot(address);
  if (before.draftId === null) throw new Error("legacy draft was not loaded");
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  const lease = await savedLease(main);
  if (lease === undefined) throw new Error("main left no lease");
  return { messageId, freshId: lease.draftId };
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
  withdrawOpening(w1.renderer, messageId, RESTORED);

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
  withdrawOpening(w1.renderer, messageId, RESTORED);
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

it("merges over a sibling's typing that reached Main after the restore read the slot, without overwriting it", async () => {
  const { main, ledger } = await newMain();
  // w1 does not hear of the sibling's typing until after its restore.
  const held = holdComposerProjections(main, "w1");
  const w1 = await openWindow(main, ledger, "w1");
  const { messageId, freshId } = await sendAndLeaveLeased(main, w1);
  const w2 = await openWindow(main, ledger, "w2");
  held.hold();
  withdrawOpening(w1.renderer, messageId, RESTORED);
  w2.renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, SIBLING, null);
  w2.renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(held.count()).toBeGreaterThan(0);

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
  withdrawOpening(w1.renderer, messageId, RESTORED);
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
  withdrawOpening(w2.renderer, messageId, RESTORED);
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
  withdrawOpening(w2.renderer, messageId, RESTORED);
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

it("withdrawal restores an unowned typed row onto its scoped lease, moves canvas state, and leaves only untouched rows readable by released builds", async () => {
  const { main, ledger } = await newMain();
  const { canonical, untouched, scoped, legacyComposerRow } =
    await seedUnownedComposerRows(main);
  const w1 = await openWindow(main, ledger, "w1");
  expect(
    w1.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(MESSAGE_CONTENT);

  const { messageId, freshId } = await sendExistingDraftAndLeaveLeased(
    main,
    w1.renderer,
  );
  const parsedLegacyRow: unknown = JSON.parse(legacyComposerRow);
  if (!isFieldRecord(parsedLegacyRow))
    throw new Error("legacy composer row is not an object");
  const legacyRestoreRow = JSON.stringify({
    ...parsedLegacyRow,
    draftId: freshId,
  });
  await restoreLegacyRowAtCanonicalKey({
    main,
    canonical,
    scoped,
    legacyComposerRow: legacyRestoreRow,
    windowId: "w1-restore",
  });
  const beforeRestore = await savedComposerState(main);
  expect(beforeRestore.drafts[canonical]).toBe(legacyRestoreRow);
  expect(beforeRestore.drafts[scoped]).toBeUndefined();
  const restoreWindow = await openWindow(main, ledger, "w1-restore");
  expect(
    restoreWindow.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(MESSAGE_CONTENT);
  withdrawOpening(restoreWindow.renderer, messageId, RESTORED);
  await restoreWindow.mountDelivery(plainTarget);
  await main.flush();
  expect(restoreWindow.restoreRequests).toMatchObject([
    {
      kind: "restore-draft",
      expected: { kind: "row" },
      edit: { legacyComposerRow: legacyRestoreRow },
    },
  ]);

  const row =
    restoreWindow.renderer.composer.readComposerDraftSnapshot(address);
  const restoredWithLegacy = {
    type: "doc",
    content: [...(RESTORED.content ?? []), ...(MESSAGE_CONTENT.content ?? [])],
  };
  expect(row).toMatchObject({ content: restoredWithLegacy, draftId: freshId });
  expect(row.browserAnnotations).toMatchObject([
    { annotationId: "canvas-capture" },
  ]);
  expect(await savedLease(main)).toMatchObject({
    draftId: freshId,
    used: true,
  });
  const state = await savedComposerState(main);
  const persisted = JSON.parse(
    await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    ),
  ) as {
    body: {
      state: {
        canvasByWindow?: Record<string, Record<string, string>>;
      };
    };
  };
  expect(state.drafts[canonical]).toBeUndefined();
  expect(state.drafts[scoped]).toContain("restored opening");
  expect(state.drafts[scoped]).toContain("fix the login bug");
  expect(
    Object.keys(persisted.body.state.canvasByWindow?.["w1-restore"] ?? {}),
  ).toEqual([scoped]);

  const releasedKeys = Object.keys(state.drafts).filter((key) =>
    chatDraftAddressFromKey(key),
  );
  expect(releasedKeys).toEqual([untouched]);

  const w2 = await openWindowForAccount(main, ledger, "w2", "account-b");
  expect(
    w2.renderer.composer.useComposerDraftStore.getState().drafts[
      chatDraftKey(address)
    ],
  ).toBeUndefined();
  expect(
    w2.renderer.composer.readComposerDraftSnapshot(UNTOUCHED).content,
  ).toEqual(composerDoc("legacy untouched"));
  const reloadedA = await openWindow(main, ledger, "w1-reloaded");
  expect(
    reloadedA.renderer.composer.readComposerDraftSnapshot(address),
  ).toMatchObject({ content: restoredWithLegacy, draftId: freshId });

  expect(reloadedA.renderer.composer.applyComposerHostDelete(freshId)).toBe(
    true,
  );
  await main.flush();
  const deleted = await savedComposerState(main);
  expect(deleted.drafts[scoped]).not.toContain("restored opening");
  expect(
    Object.keys(deleted.drafts)
      .filter((key) => chatDraftAddressFromKey(key))
      .sort(),
  ).toEqual([untouched]);
  const afterDelete = await openWindowForAccount(
    main,
    ledger,
    "w2-reloaded",
    "account-b",
  );
  expect(
    afterDelete.renderer.composer.readComposerDraftSnapshot(UNTOUCHED).content,
  ).toEqual(composerDoc("legacy untouched"));
  expect(
    afterDelete.renderer.composer.useComposerDraftStore.getState().drafts[
      chatDraftKey(address)
    ],
  ).toBeUndefined();
});

it.each(["exact predecessor", "changed predecessor"] as const)(
  "replays a withdrawn restore after restart only while its canonical source remains the %s",
  async (predecessor) => {
    const { main, ledger } = await newMain();
    const { canonical, scoped, legacyComposerRow } =
      await seedUnownedComposerRows(main);
    const sender = await openWindow(main, ledger, "w1");
    const { messageId, freshId } = await sendExistingDraftAndLeaveLeased(
      main,
      sender.renderer,
    );
    const parsedLegacyRow: unknown = JSON.parse(legacyComposerRow);
    if (!isFieldRecord(parsedLegacyRow))
      throw new Error("legacy composer row is not an object");
    const expectedPredecessor = JSON.stringify({
      ...parsedLegacyRow,
      draftId: freshId,
    });
    await restoreLegacyRowAtCanonicalKey({
      main,
      canonical,
      scoped,
      legacyComposerRow: expectedPredecessor,
      windowId: "w1-replay",
    });
    const composerPath = join(main.directory, "composer-drafts-by-task.json");
    const preRestoreBytes = await readFile(composerPath, "utf8");
    const restoreWindow = await openWindow(main, ledger, "w1-replay");
    withdrawOpening(restoreWindow.renderer, messageId, RESTORED);
    await restoreWindow.mountDelivery(plainTarget);
    await main.flush();
    expect(restoreWindow.restoreRequests).toMatchObject([
      { edit: { legacyComposerRow: expectedPredecessor } },
    ]);
    expect(
      restoreWindow.renderer.composer.readComposerDraftSnapshot(address)
        .draftId,
    ).toBe(freshId);

    await ledger.close();
    await main.quit();
    const replayBytes =
      predecessor === "exact predecessor"
        ? preRestoreBytes
        : composerFileWithCanonicalRow(
            preRestoreBytes,
            canonical,
            JSON.stringify({
              ...parsedLegacyRow,
              draftId: freshId,
              content: composerDoc("different raw canonical row"),
            }),
          );
    await writeFile(composerPath, replayBytes);
    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const replayLedger = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = replayLedger;
    window.localStorage.clear();
    const reader = await openWindow(restarted, replayLedger, "replay-reader");
    await restarted.flush();

    if (predecessor === "exact predecessor") {
      expect(
        reader.renderer.composer.readComposerDraftSnapshot(address),
      ).toMatchObject({
        content: {
          type: "doc",
          content: [
            ...(RESTORED.content ?? []),
            ...(MESSAGE_CONTENT.content ?? []),
          ],
        },
        draftId: freshId,
      });
      const state = await savedComposerState(restarted);
      expect(state.drafts[canonical]).toBeUndefined();
      expect(state.drafts[scoped]).toContain("restored opening");
    } else {
      expect(
        reader.renderer.composer.readComposerDraftSnapshot(address),
      ).toMatchObject({
        content: composerDoc("different raw canonical row"),
        draftId: freshId,
      });
      expect(
        reader.renderer.composer.readComposerDraftSnapshot(address).content,
      ).not.toEqual({
        type: "doc",
        content: [
          ...(RESTORED.content ?? []),
          ...(MESSAGE_CONTENT.content ?? []),
        ],
      });
    }
  },
);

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
  const held = holdComposerProjections(main, "w1");
  const w1 = await windowWithMetadata(main, ledger, "w1");
  const w2 = await openWindow(main, ledger, "w2");
  held.hold();
  w2.renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, SIBLING, null);
  w2.renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(held.count()).toBeGreaterThan(0);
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
  withdrawOpening(w2.renderer, messageId, RESTORED);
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
  withdrawOpening(w3.renderer, messageId, RESTORED);
  await w3.mountDelivery(plainTarget);
  await restarted.flush();
  expect(acks(w3.renderer)).toBe(0);
});
