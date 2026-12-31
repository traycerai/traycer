import "fake-indexeddb/auto";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import type {
  DraftsUpsertResponse,
  DraftWrite,
} from "@traycer/protocol/host/drafts/schemas";
import { expect, it, vi } from "vitest";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { DRAFT_LIST_OPTIONS } from "@/lib/drafts/draft-capability";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  harness,
  openRenderer,
  start,
} from "@/lib/persist/__tests__/mirrored-draft-delivery.fixture";
import {
  composerDoc,
  target,
  type Renderer,
} from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const HOST_ID = target.hostId;
const WINDOW_ID = "start-page";

// Main's modules import it; no binary is needed to run them.
vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

/** A desktop window that can consume a landing row, as a Start Send does. */
async function openStartPage(): Promise<Renderer> {
  const { main, ledger } = await start();
  const spy = vi.spyOn(ledger, "openWindow");
  const renderer = await openRenderer(main, ledger, WINDOW_ID);
  const opened = spy.mock.results.at(0);
  if (opened?.type !== "return") throw new Error("no window");
  const window = opened.value;
  spy.mockRestore();
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  harness.cleanup.push(() => projection.dispose());
  const { landingDrafts } = renderer;
  landingDrafts.setLandingDraftDesktopProjectionBridge(projection);
  landingDrafts.applyLandingDraftDesktopProjection(window.firstSnapshot());
  window.onSnapshot(landingDrafts.applyLandingDraftDesktopProjection);
  return renderer;
}

/** The document a host stores for a first save. */
function stored(write: DraftWrite): DraftDocument {
  return {
    ...write,
    revision: 1,
    ownerHostId: HOST_ID,
    origin: "own",
    adoption: { state: "adopted", hostId: HOST_ID },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
  };
}

/** A computer that holds its answer to the first save until `answer`. */
function connect(renderer: Renderer) {
  const storeId = renderer.checkedLandingHost(HOST_ID);
  const sent = Promise.withResolvers<DraftDocument>();
  const answered = Promise.withResolvers<DraftsUpsertResponse>();
  const subscribed = Promise.withResolvers<void>();
  const stream = drivenDraftStreamClient(() => subscribed.resolve());
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  messenger.setHandlerAtVersion(
    "drafts.list",
    DRAFT_LIST_OPTIONS.callerVersion,
    () => ({ storeId, drafts: [], tombstones: [], snapshotSeq: 1 }),
  );
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    { major: 2, minor: 1 },
    ({ draft }) => {
      sent.resolve(stored(draft));
      return answered.promise;
    },
  );
  const entry = { ...mockLocalHostEntry, hostId: HOST_ID };
  const host = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (id) => (id === HOST_ID ? entry : null),
    messenger,
  });
  host.setRequestContext(
    createRequestContextFixture({
      identity: {
        userId: target.accountId,
        username: target.accountId,
        providerHandle: null,
      },
      origin: "renderer",
    }),
  );
  harness.cleanup.push(() => host.dispose());
  const session = renderer.mirror.acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: host.createRequester(entry),
    streamClient: stream.client,
    timing: undefined,
  });
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(HOST_ID),
  );
  let storeSeq = 1;
  return {
    session,
    subscribed: subscribed.promise,
    sent: sent.promise,
    answer: (draft: DraftDocument) => answered.resolve({ draft }),
    emitUpsert: (draft: DraftDocument) => {
      storeSeq += 1;
      stream.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        storeSeq,
        draftId: draft.draftId,
        revision: draft.revision,
        draft,
      });
    },
  };
}

/**
 * Landing frames install in arrival order, so once a later frame's row is in
 * the store, every earlier frame has installed or been refused.
 */
function deliver(
  renderer: Renderer,
  host: { readonly emitUpsert: (draft: DraftDocument) => void },
  frame: DraftDocument,
): Promise<void> {
  const store = renderer.landingDrafts.useLandingDraftStore;
  const laterId = `after-${frame.draftId}-${String(frame.revision)}`;
  const installed = Promise.withResolvers<void>();
  const unsubscribe = store.subscribe(({ drafts }) => {
    if (!drafts.some((draft) => draft.id === laterId)) return;
    unsubscribe();
    installed.resolve();
  });
  host.emitUpsert(frame);
  host.emitUpsert({ ...frame, draftId: laterId });
  return installed.promise;
}

/**
 * A row consumed while its first save is out, then that save's echo and its
 * answer. `heldBySend` records the send that took the row, as a handoff does.
 */
async function consumeWhileSaving(heldBySend: boolean) {
  const renderer = await openStartPage();
  const host = connect(renderer);
  await host.subscribed;
  const store = renderer.landingDrafts.useLandingDraftStore;
  renderer.mirror.bindLandingAdoptionHost(HOST_ID);
  const draftId = store.getState().createDraft(null);
  store
    .getState()
    .setDraftContent(draftId, composerDoc("build the thing"), null);
  const upload = host.session.flush([draftId]);
  const echo = await host.sent;

  const { draftRuntimeRegistry } =
    await import("@/stores/home/draft-runtime-registry");
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
  if (runtime === null) throw new Error("no runtime");
  const snapshot = runtime.store.getState();
  const claim = draftRuntimeRegistry.captureIdleConsume(
    runtime,
    snapshot.contentRevision,
    snapshot.selection,
  );
  const row = store.getState().drafts.find((draft) => draft.id === draftId);
  if (claim === null || row === undefined) throw new Error("not consumable");
  const send = pendingSend({
    userId: target.accountId,
    landingSource: {
      draftId,
      windowId: WINDOW_ID,
      ownershipEpoch: row.ownershipEpoch ?? null,
      clearRevision: 0,
    },
  });
  if (heldBySend) usePendingSandboxSendStore.getState().add(send);
  expect(
    store.getState().consumeDraftForHandoff(row, () => claim.current(), claim, {
      consumed: false,
    }),
  ).toBe("consumed");
  runtime.notifyInvalidatedSource();
  const rowPresent = (): boolean =>
    store.getState().drafts.some((draft) => draft.id === draftId);
  expect(rowPresent()).toBe(false);
  expect(renderer.port.desktopLandingDraftAdmission(draftId)).toBe("allowed");

  await deliver(renderer, host, echo);
  host.answer(echo);
  await upload;

  return {
    rowPresent,
    // `remove` keeps a send that has a landing source: main ends that record.
    endSend: () => usePendingSandboxSendStore.setState({ sends: {} }),
    deliverNewer: () => deliver(renderer, host, { ...echo, revision: 2 }),
  };
}

it("keeps a draft a Send holds gone when its first save echoes, until the Send ends", async () => {
  const consumed = await consumeWhileSaving(true);
  expect(consumed.rowPresent()).toBe(false);

  consumed.endSend();
  await consumed.deliverNewer();

  expect(consumed.rowPresent()).toBe(true);
});

it("takes the computer's copy of a consumed draft that no send names", async () => {
  const consumed = await consumeWhileSaving(false);

  expect(consumed.rowPresent()).toBe(true);
});
