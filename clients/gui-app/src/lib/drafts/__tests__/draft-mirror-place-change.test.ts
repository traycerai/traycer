/**
 * A computer's drafts move when its owner changes: a team's are kept, and
 * numbered, in the person's cloud, a person's on the computer itself.
 *
 * Real: the coordinator, the sessions and the draft stores. Faked: the pool's
 * three draft methods and the computer's.
 */
import { landingAuthoredDigest } from "../landing-authored-digest";
import { CLOUD_DRAFT_STORE_ID } from "../draft-numbering";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { parseLandingDraft } from "../../../../../desktop/src/ipc-contracts/window-state-parsers";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import type { Editor } from "@tiptap/core";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import { reconcile } from "@/lib/composer/landing-image-gc";
import {
  getImageBytes,
  releaseSession,
  startImageWrite,
} from "@/lib/composer/landing-image-store";
import { pendingIngestImageHashRoots } from "@/lib/composer/pending-ingest-image-roots";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { setWebApp } from "@/lib/mobile-app";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import {
  acquireDraftMirrorSession,
  LANDING_APPLY_WINDOW_MS,
  type AcquireDraftMirrorArgs,
  bindLandingAdoptionHost,
  deleteDeliveredLandingDraft,
  subscribeDraftMirrorSessions,
  bindComposerDraftHost,
  draftMirrorSessionCountForTests,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  unbindComposerDraftHost,
  unbindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  captureSupersededLandingSave,
  captureLandingSave,
  forgetLandingSave,
  landingSaveDigest,
} from "@/lib/drafts/landing-save-evidence";
import type { CheckedDraftCommand } from "@/lib/drafts/checked-draft-delete";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import * as draftBlobTransport from "@/lib/drafts/draft-blob-transport";
import { captureSentLanding } from "@/lib/persist/confirmed-landing-source";
import {
  landingDraftIsRetired,
  pendingLandingDraftDeleteHostId,
  sentLandingVersion,
  retirePhoneLandingSend,
  resetLandingDraftRetirementsForTests,
} from "@/lib/drafts/landing-draft-retirement";
import {
  draftKindRigs,
  RIG_ADDRESS,
  RIG_BLOCK_ID,
  type DraftKindRig,
} from "@/lib/drafts/__tests__/draft-kind-rigs";
import {
  forgetDraftComputers,
  registerDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import {
  cloudDocumentFor,
  draftRpcError,
  FakeDraftCloud,
} from "@/lib/drafts/__tests__/fake-draft-cloud";
import {
  landingDocument,
  negotiateDraftDeleteVersions,
  replicaDocument,
  SUPPORTED_DELETE_VERSIONS,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  discardInterviewDraft,
  rehydrateInterviewDraftsFromStorage,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  adoptLandingDraft,
  keepUnsentLandingContent,
  applyLandingHostDocument,
  landingDraftOpenHere,
  applyLandingDraftDesktopProjection,
  projectLandingDraftForDesktop,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { ComposerDraftEditorHarness } from "@/components/chat/composer/__tests__/composer-draft-test-support";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));

const COMPUTER = "host-changing-owner";
const RIGS = draftKindRigs(COMPUTER);
const [LANDING, COMPOSER, QUESTION, NEW_CHAT] = RIGS;

function isDraftWriteParam(
  params: unknown,
): params is { readonly draft: DraftWrite } {
  return isRecord(params) && "draft" in params && isRecord(params.draft);
}

function isCheckedDeleteParam(params: unknown): params is CheckedDraftCommand {
  return (
    isRecord(params) &&
    typeof params.storeId === "string" &&
    typeof params.hostId === "string" &&
    typeof params.draftId === "string" &&
    typeof params.expectedRevision === "number" &&
    typeof params.operationId === "string"
  );
}

function isDraftIdParam(
  params: unknown,
): params is { readonly draftId: string } {
  return isRecord(params) && typeof params.draftId === "string";
}

/** A person's computer, which keeps and numbers its drafts itself. */
class FakeComputer {
  storeId: string | undefined = "246add78-431b-4fe5-83f6-8d93a7f34f46";
  readonly tombstones = new Map<string, number>();
  readonly upsertRequests: object[] = [];
  readonly saveOptions: unknown[] = [];
  rows: DraftDocument[] = [];
  listAnswersAfter: Promise<void> = Promise.resolve();
  onList: (() => void) | null = null;
  readonly upserts: DraftWrite[] = [];
  readonly upsertAttempts: DraftWrite[] = [];
  readonly deletes: string[] = [];
  readonly checkedOptions: unknown[] = [];
  loseCheckedReply = false;
  unavailable = false;
  retracts = 0;
  readonly checkedDeletes: CheckedDraftCommand[] = [];
  refusesUpserts = false;
  loseNextUpsertReply = false;
  beforeSave: (() => void) | null = null;
  /** What an upsert waits for before it is answered. */
  answersAfter: Promise<void> = Promise.resolve();
  private save(params: unknown, options: unknown) {
    if (!isDraftWriteParam(params))
      return Promise.reject(new Error("invalid upsert params"));
    this.beforeSave?.();
    this.upsertAttempts.push(params.draft);
    this.upsertRequests.push(params);
    this.saveOptions.push(options);
    if ("expectedRevision" in params && "storeId" in params) {
      if (params.storeId !== this.storeId)
        return Promise.resolve({ outcome: "unavailable" });
      const { draftId } = params.draft;
      const revision = this.tombstones.get(draftId);
      const stored = this.rows.find((row) => row.draftId === draftId);
      if (revision || (!stored && params.expectedRevision !== 0))
        return Promise.resolve({
          outcome: "deleted",
          tombstone: revision ? { draftId, revision } : null,
        });
      if (stored && stored.revision !== params.expectedRevision)
        return this.answersAfter.then(() => ({
          outcome: "conflict",
          draft: stored,
        }));
    }
    if (this.refusesUpserts) return Promise.reject(new Error("offline"));
    this.upserts.push(params.draft);
    const draft = cloudDocumentFor(
      COMPUTER,
      params.draft,
      params.draft.revision + 1,
    );
    this.rows = [
      ...this.rows.filter((row) => row.draftId !== draft.draftId),
      draft,
    ];
    if (this.loseNextUpsertReply) {
      this.loseNextUpsertReply = false;
      return Promise.reject(new Error("lost upsert reply"));
    }
    return this.answersAfter.then(() => ({ draft }));
  }
  private removeChecked(params: unknown, options: unknown) {
    if (!isCheckedDeleteParam(params))
      return Promise.reject(new Error("invalid deleteChecked params"));
    this.checkedDeletes.push(params);
    this.checkedOptions.push(options);
    if (this.unavailable)
      return Promise.resolve({
        operationId: params.operationId,
        status: "unavailable",
      });
    const existing = this.rows.find((row) => row.draftId === params.draftId);
    const status =
      existing?.kind === "interview" ||
      (existing?.kind === "landing" &&
        existing.revision !== params.expectedRevision)
        ? "conflict"
        : "deleted";
    if (status === "deleted") {
      this.rows = this.rows.filter((row) => row.draftId !== params.draftId);
    }
    if (this.loseCheckedReply) throw new Error("lost checked reply");
    return Promise.resolve({ operationId: params.operationId, status });
  }
  readonly client = withDraftTestRequestMethods({
    getRequestContextUserId: () => "user-1",
    getActiveHostId: () => COMPUTER,
    request: (method: string, params: unknown, options: unknown) => {
      if (method === "drafts.list") {
        this.onList?.();
        return this.listAnswersAfter.then(() => ({
          drafts: this.rows,
          tombstones: Array.from(this.tombstones, ([draftId, revision]) => ({
            draftId,
            revision,
          })),
          snapshotSeq: 0,
          scopeId: null,
          storeId: this.storeId,
        }));
      }
      if (method === "drafts.upsert") {
        return this.save(params, options);
      }
      if (method === "drafts.deleteChecked")
        return this.removeChecked(params, options);
      if (method === "drafts.retract") this.retracts++;
      if (method === "drafts.delete") {
        if (isDraftIdParam(params)) {
          this.deletes.push(params.draftId);
          this.rows = this.rows.filter((row) => row.draftId !== params.draftId);
        }
        return Promise.resolve({ deleted: true });
      }
      return Promise.resolve({ deleted: true });
    },
  });
}

let cloud: FakeDraftCloud;
let computer: FakeComputer;

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

const immediateWrites = { debounceMs: 0, maxWaitMs: 0 };

/** The computer is the person's own, and its session has listed it. */
async function openOnComputer() {
  return (await openOnStreamingComputer(immediateWrites)).session;
}

/** {@link openOnComputer}, with the stream in the test's hands. */
async function openOnStreamingComputer(
  timing: AcquireDraftMirrorArgs["timing"],
) {
  registerPersonalDraftComputers("user-1", [COMPUTER]);
  // The stream opens once the listing is applied.
  const subscribed = Promise.withResolvers<void>();
  const stream = drivenDraftStreamClient(subscribed.resolve);
  const session = acquireDraftMirrorSession({
    hostId: COMPUTER,
    client: computer.client as never,
    streamClient: stream.client,
    timing,
  });
  // Advance the listing turn, then wait on the stream itself.
  await vi.advanceTimersByTimeAsync(LANDING_APPLY_WINDOW_MS * 2);
  await subscribed.promise;
  await settle();
  return { session, emitFrame: stream.emitFrame };
}

/** The computer is a team's, and its session has listed the cloud. */
async function openInCloud() {
  registerDraftComputers(
    new Map([[COMPUTER, { kind: "team", id: "team-1", name: "Team" }]]),
  );
  const session = acquireDraftMirrorSession({
    hostId: COMPUTER,
    client: cloud.client,
    streamClient: null,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  // A Start page row is installed on a later turn of the clock.
  const listed = session.refresh();
  await vi.advanceTimersByTimeAsync(LANDING_APPLY_WINDOW_MS * 2);
  await listed;
  return session;
}

function editedAt(
  document: DraftDocument,
  lastTouchedAt: number,
): DraftDocument {
  return { ...document, lastTouchedAt };
}

/** A Start page draft as either place lists it. */
function startDraft(
  draftId: string,
  revision: number,
  text: string,
  lastTouchedAt: number,
): DraftDocument {
  return editedAt(
    {
      ...landingDocument(draftId, revision, text),
      ownerHostId: COMPUTER,
      adoption: { state: "adopted", hostId: COMPUTER },
    },
    lastTouchedAt,
  );
}

function row(draftId: string) {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

function textOf(draftId: string): string {
  const content = row(draftId)?.content;
  return content === undefined ? "" : JSON.stringify(content);
}

beforeEach(installDraftStorageLock);
beforeEach(() => {
  installFreshIndexedDb();
  window.localStorage.clear();
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  cloud = new FakeDraftCloud("user-1");
  computer = new FakeComputer();
  binding.current = { hostClient: cloud.hostClient };
});

afterEach(() => {
  cleanup();
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.getState().resetForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetDraftBlobTransportForTests();
  resetNegotiatedManifests();
  forgetDraftComputers();
  useAuthStore.getState().setSignedOut();
  binding.current = null;
  vi.useRealTimers();
});

function typeAtEnd(editor: Editor, text: string): void {
  act(() => {
    editor.view.dispatch(
      editor.state.tr.insertText(text, editor.state.doc.content.size - 1),
    );
  });
}

async function mountComposer(): Promise<Editor> {
  const ready = Promise.withResolvers<void>();
  render(
    createElement(ComposerDraftEditorHarness, {
      chatId: RIG_ADDRESS.chatId,
      epicId: RIG_ADDRESS.epicId,
      hostId: COMPUTER,
      editorRef: { current: null },
      selectionRef: { current: null },
      isActive: false,
      onReady: ready.resolve,
    }),
  );
  await ready.promise;
  return editorOf(screen.getByRole("textbox", { name: "test" }));
}

function negotiateComputerDraftMethods(upsertMinor: number): void {
  recordNegotiatedHostManifest(COMPUTER, {
    "drafts.list": { major: 2, minor: 2 },
    "drafts.upsert": { major: 2, minor: upsertMinor },
    "drafts.deleteChecked": { major: 1, minor: 0 },
  });
}

describe("two devices editing one Start draft", () => {
  const id = "shared-start";
  function negotiate(minor: number) {
    recordNegotiatedHostManifest(COMPUTER, {
      "drafts.list": { major: 2, minor: 2 },
      "drafts.upsert": { major: 2, minor: 1 },
      "drafts.deleteChecked": { major: 1, minor },
    });
  }

  const routes = ["rc1", "checked", "cloud"].flatMap((route) =>
    [false, true].map((restart) => ({ route, restart })),
  );

  function startMirror(route: string) {
    negotiate(route === "rc1" ? 0 : 1);
    bindLandingAdoptionHost(COMPUTER);
    const put = (draft: DraftDocument) => {
      if (route === "cloud") cloud.put(draft);
      else computer.rows = [draft];
    };
    const initial = startDraft(id, 1, "before", 10);
    if (initial.kind !== "landing") throw new Error("expected a Start draft");
    put(initial);
    const open = () => (route === "cloud" ? openInCloud() : openOnComputer());
    const reopen = async () => {
      releaseDraftMirrorSession(COMPUTER);
      forgetLandingSave(id, COMPUTER);
      await useLandingDraftStore.persist.rehydrate();
      expect(row(id)?.mirrorBase?.revision).toBe(1);
      return open();
    };
    const remote = () =>
      route === "cloud"
        ? cloud.document(id)
        : computer.rows.find((d) => d.draftId === id);
    const closePeer = () =>
      put({
        ...initial,
        revision: 2,
        lastTouchedAt: 20,
        portable: { ...initial.portable, closed: true },
      });
    return { open, reopen, remote, closePeer, put };
  }

  it("does not hold the reconnect sweep behind a busy landing editor", async () => {
    negotiate(1);
    bindLandingAdoptionHost(COMPUTER);
    const second = "second-start";
    const other = startDraft(second, 1, "second", 10);
    computer.rows = [startDraft(id, 1, "first", 20), other];
    const { session } = await openOnStreamingComputer({
      debounceMs: 5000,
      maxWaitMs: 10000,
    });
    const state = useLandingDraftStore.getState;
    state().openDraft(id);
    state().setDraftContent(id, typed("first edit"), null);
    state().setDraftContent(second, typed("second edit"), null);
    const runtime = draftRuntimeRegistry.attach(id);
    if (!runtime) throw new Error("missing draft runtime");
    const release = runtime.beginWork();
    computer.rows = [startDraft(id, 2, "peer", 30), other];
    const done = vi.fn();
    const sweep = session.refresh().then(done);
    try {
      // Neither debounce has fired. Only the listing can send B.
      await vi.advanceTimersByTimeAsync(100);
      expect(computer.upserts).toMatchObject([
        { draftId: second, portable: { content: typed("second edit") } },
      ]);
      expect(done).toHaveBeenCalledOnce();
      expect(textOf(id)).toContain("first edit");
      state().setDraftContent(id, typed("finished edit"), null);
      // A second sweep joins the same pending decision.
      const again = session.refresh().then(done);
      await vi.advanceTimersByTimeAsync(100);
      expect(done).toHaveBeenCalledTimes(2);
      await again;
    } finally {
      release();
    }
    await sweep;
    await vi.advanceTimersByTimeAsync(60000);
    expect(textOf(id)).toContain("peer");
    expect(computer.upserts).toMatchObject([
      { draftId: second },
      { portable: { content: typed("finished edit") } },
    ]);
    expect(computer.upserts[1]?.draftId).not.toBe(id);
  });

  it.each(["other", "distinct"])(
    "checks the installed words after learning the store before retrying over %s",
    async (words) => {
      const host = startMirror("checked");
      const store = computer.storeId;
      computer.storeId = undefined;
      host.put(startDraft(id, 1, "base", 10));
      const session = await host.open();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      const list = async () => {
        const listed = session.refresh();
        await vi.advanceTimersByTimeAsync(100);
        await listed;
      };
      host.put(startDraft(id, 2, "other", 20));
      await list();
      expect(row(id)).toMatchObject({
        hostRevision: 2,
        content: typed("other"),
      });
      computer.storeId = store;
      await list();
      state().closeDraft(id);
      state().openDraft(id);
      await list();
      expect(row(id)).toMatchObject({
        hostRevision: 3,
        content: typed("other"),
      });
      expect(computer.upserts).toMatchObject([
        { draftId: id, revision: 2, portable: { content: typed("other") } },
      ]);
      const peer = startDraft(id, 4, words, 40);
      if (peer.kind !== "landing") throw new Error("expected Start draft");
      expect(row(id)?.mirrorBase?.digest === landingAuthoredDigest(peer)).toBe(
        words === "other",
      );
      host.put(peer);
      state().setDraftContent(id, typed("base"), null);
      await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      if (words === "other") {
        expect(computer.rows).toMatchObject([
          { draftId: id, revision: 5, portable: { content: typed("base") } },
        ]);
        expect(computer.upsertAttempts.map((w) => w.revision)).toEqual([
          2, 3, 4,
        ]);
      } else {
        expect(host.remote()).toEqual(peer);
        expect(computer.rows.find((d) => d.draftId !== id)).toMatchObject({
          portable: { content: typed("base") },
        });
      }
    },
  );

  it("preserves retyped words beside an unconfirmed clear followed by a peer close", async () => {
    const host = startMirror("checked");
    const session = await host.open();
    const state = useLandingDraftStore.getState;
    state().openDraft(id);
    const empty = { type: "doc", content: [{ type: "paragraph" }] };
    state().setDraftContent(id, empty, null);
    host.closePeer();
    await session.flush([id]);
    computer.loseNextUpsertReply = true;
    await session.flush([id]);
    const cleared = host.remote();
    if (cleared?.kind !== "landing")
      throw new Error("expected a cleared draft");
    expect(cleared).toMatchObject({
      revision: 3,
      portable: { content: empty },
    });
    expect(row(id)?.mirrorOutstanding?.revision).toBe(3);
    state().setDraftContent(id, typed("before"), null);
    const closed = {
      ...cleared,
      revision: 4,
      portable: { ...cleared.portable, closed: true },
    };
    host.put(closed);
    state().closeDraft(id);
    state().openDraft(id);
    await session.flush([id]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.remote()).toEqual(closed);
    expect(computer.rows).toHaveLength(2);
    const copy = computer.rows.find((d) => d.draftId !== id);
    expect(copy).toMatchObject({
      revision: 1,
      portable: { closed: false, content: typed("before") },
    });
    expect(state().activeDraftId).toBe(copy?.draftId);
  });

  it.each(routes)(
    "retries a missed edit on the peer's closed revision on $route (restart=$restart)",
    async ({ route, restart }) => {
      const host = startMirror(route);
      let session = await host.open();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      state().setDraftContent(id, typed("local"), null);
      state().closeDraft(id);
      computer.refusesUpserts = true;
      cloud.handlers.save = () => {
        throw new Error("offline");
      };
      await session.flush([id]);
      expect(host.remote()?.revision).toBe(1);
      expect(row(id)?.mirrorOutstanding?.revision).toBe(2);
      computer.refusesUpserts = false;
      cloud.handlers.save = cloud.serve.save;
      host.closePeer();
      if (restart) session = await host.reopen();
      else await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      expectCheckedRetry(route);
      expect(state().drafts).toMatchObject([
        { id, closed: true, content: typed("local"), hostRevision: 3 },
      ]);
      expect(host.remote()).toMatchObject({
        revision: 3,
        portable: { closed: true, content: typed("local") },
      });
    },
  );

  function expectCheckedRetry(route: string) {
    if (route === "cloud") {
      expect(
        cloud.saves.map(({ draft }) => [draft.draftId, draft.revision]),
      ).toEqual([
        [id, 1],
        [id, 2],
      ]);
    } else {
      expect(computer.rows).toHaveLength(1);
      expect(computer.upsertRequests).toMatchObject(
        [1, 2].map((expectedRevision) => ({
          storeId: computer.storeId,
          expectedRevision,
          draft: { draftId: id },
        })),
      );
    }
  }

  it.each(routes)(
    "keeps one draft when the peer close reaches $route before the local edit (restart=$restart)",
    async ({ route, restart }) => {
      const host = startMirror(route);
      let session = await host.open();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      state().setDraftContent(id, typed("edited here"), null);
      expect(row(id)?.hostRevision).toBe(1);
      host.closePeer();
      if (restart) session = await host.reopen();
      await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state().drafts).toMatchObject([
        { id, closed: false, content: typed("edited here"), hostRevision: 3 },
      ]);
      expect(landingDraftOpenHere(state().drafts[0])).toBe(true);
      expect(host.remote()).toMatchObject({
        draftId: id,
        revision: 3,
        portable: { content: typed("edited here"), closed: false },
      });
      expectCheckedRetry(route);
    },
  );

  it.each(routes)(
    "keeps the closing device closed when the edit lands on $route (restart=$restart)",
    async ({ route, restart }) => {
      const host = startMirror(route);
      let session = await host.open();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      state().closeDraft(id);
      await session.flush([id]);
      await settle();
      expect(host.remote()).toMatchObject({
        revision: 2,
        portable: { closed: true },
      });
      if (restart) {
        releaseDraftMirrorSession(COMPUTER);
        forgetLandingSave(id, COMPUTER);
        await useLandingDraftStore.persist.rehydrate();
        session = await host.open();
      }
      host.put(startDraft(id, 3, "edited here", 30));
      const pending = session.refresh();
      await vi.advanceTimersByTimeAsync(100);
      await pending;
      expect(state().drafts).toMatchObject([
        { id, content: typed("edited here"), hostRevision: 3 },
      ]);
      expect(landingDraftOpenHere(state().drafts[0])).toBe(false);
    },
  );

  it.each(routes)(
    "keeps the image being uploaded during a peer close on $route (restart=$restart)",
    async ({ route, restart }) => {
      const host = startMirror(route);
      const session = await host.open();
      const hash = "a".repeat(64);
      const body = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "photo",
                  hash,
                  fileName: "photo.png",
                  mimeType: "image/png",
                  size: 123,
                },
              },
            ],
          },
        ],
      };
      const upload = Promise.withResolvers<void>();
      const sending = vi
        .spyOn(draftBlobTransport, "putDraftBlobsForWrite")
        .mockImplementation(async () => {
          await upload.promise;
          return [hash];
        });
      try {
        const state = useLandingDraftStore.getState;
        state().openDraft(id);
        state().setDraftContent(id, body, null);
        const writing = restart ? host.reopen() : session.flush([id]);
        await vi.waitFor(() => expect(sending).toHaveBeenCalled(), {
          interval: 5,
        });
        host.closePeer();
        upload.resolve();
        await writing;
        await vi.advanceTimersByTimeAsync(1000);
        expect(host.remote()).toMatchObject({
          revision: 3,
          portable: { content: body, blobHashes: [hash] },
        });
        expect(state().drafts).toMatchObject([
          { id, content: body, closed: false },
        ]);
        expectCheckedRetry(route);
      } finally {
        upload.resolve();
        sending.mockRestore();
      }
    },
  );

  it.each(
    ["rc1", "checked", "cloud"].flatMap((route) =>
      ["between attempts", "before flush", "starting closed"].map((order) => ({
        route,
        order,
      })),
    ),
  )(
    "saves once per refused revision after peer tab changes on $route ($order)",
    async ({ route, order }) => {
      const host = startMirror(route);
      const closed = order === "starting closed";
      const version = (revision: number, isClosed: boolean) => {
        const draft = startDraft(id, revision, "before", 10 * revision);
        if (draft.kind !== "landing") throw new Error("expected a Start draft");
        draft.portable.closed = isClosed;
        return draft;
      };
      host.put(version(1, closed));
      const session = await host.open();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      state().setDraftContent(id, typed("Q"), null);
      host.put(version(2, !closed));
      const last = version(3, closed);
      const during = order === "between attempts";
      if (!during) host.put(last);
      else {
        computer.beforeSave = () => {
          if (computer.upsertRequests.length === 1) host.put(last);
        };
        cloud.handlers.save = (request) => {
          if (cloud.saves.length === 2) host.put(last);
          return cloud.serve.save(request);
        };
      }
      await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(host.remote()).toMatchObject({
        draftId: id,
        revision: 4,
        portable: { content: typed("Q"), closed: false },
      });
      expect(state().drafts).toMatchObject([
        { id, hostRevision: 4, closed: false, content: typed("Q") },
      ]);
      const revisions = during ? [1, 2, 3] : [1, 3];
      if (route === "cloud")
        expect(cloud.saves.map((r) => r.draft.revision)).toEqual(revisions);
      else
        expect(computer.upsertRequests).toMatchObject(
          revisions.map((expectedRevision) => ({
            expectedRevision,
            storeId: computer.storeId,
            draft: { draftId: id },
          })),
        );
    },
  );

  it.each(routes)(
    "preserves both edits when the retry races a new edit on $route (restart=$restart)",
    async ({ route, restart }) => {
      const host = startMirror(route);
      const session = await host.open();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      state().setDraftContent(id, typed("edited here"), null);
      host.closePeer();
      const peer = startDraft(id, 3, "newer words", 30);
      computer.beforeSave = () => {
        if (computer.upsertRequests.length === 1) host.put(peer);
      };
      cloud.handlers.save = (request) => {
        if (cloud.saves.length === 2) host.put(peer);
        return cloud.serve.save(request);
      };
      if (restart) await host.reopen();
      else await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(host.remote()).toEqual(peer);
      expect(state().drafts).toHaveLength(2);
      const copy = state().drafts.find((draft) => draft.id !== id);
      expect(copy).toMatchObject({
        content: typed("edited here"),
        closed: false,
        hostRevision: 1,
      });
      const attempts =
        route === "cloud"
          ? cloud.saves.map((r) => r.draft)
          : computer.upsertAttempts;
      expect(attempts.map((w) => [w.draftId, w.revision])).toEqual([
        [id, 1],
        [id, 2],
        [copy?.id, 0],
      ]);
    },
  );

  it.each(
    ["checked", "rc1", "cloud"].flatMap((route) =>
      ["installed", "newer", "same words"].map((change) => ({ route, change })),
    ),
  )(
    "discards only the installed $route version on empty close ($change)",
    async ({ route, change }) => {
      negotiate(route === "rc1" ? 0 : 1);
      const initial = startDraft(id, 4, "before", 1);
      const put = (document: DraftDocument) => {
        if (route === "cloud") cloud.put(document);
        else computer.rows = [document];
      };
      put(initial);
      const session =
        route === "cloud" ? await openInCloud() : await openOnComputer();
      expect(row(id)?.hostRevision).toBe(4);
      const newer = startDraft(
        id,
        5,
        change === "newer" ? "other" : "before",
        2,
      );
      if (change !== "installed") put(newer);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, EMPTY_LANDING_DRAFT_CONTENT, null);
      useLandingDraftStore.getState().closeDraft(id);
      await settle();
      await session.refresh();
      await settle();
      expect(row(id)).toBeUndefined();
      expect(computer.deletes).toEqual(
        route === "rc1" && change === "installed" ? [id] : [],
      );
      expect(computer.checkedDeletes).toMatchObject(
        route === "checked"
          ? [{ draftId: id, expectedRevision: 4, storeId: computer.storeId }]
          : [],
      );
      expect(cloud.deletes).toEqual(
        route === "cloud" ? [{ draftId: id, expectedRevision: 4 }] : [],
      );
      const remote = route === "cloud" ? cloud.document(id) : computer.rows[0];
      if (change === "installed") expect(remote ?? null).toBeNull();
      else {
        expect(remote).toMatchObject({ revision: 5 });
        expect(useLandingDraftStore.getState().drafts).toMatchObject([
          {
            closedOnThisDevice: true,
            content: typed(change === "newer" ? "other" : "before"),
          },
        ]);
      }
    },
  );

  async function closeOfflineAndRestart() {
    negotiate(0);
    const base = startDraft(id, 1, "base", 1);
    computer.rows = [base];
    await openOnComputer();
    releaseDraftMirrorSession(COMPUTER);
    resetNegotiatedManifests();
    forgetLandingSave(id, COMPUTER);
    await useLandingDraftStore.persist.rehydrate();
    expect(row(id)?.mirrorBase?.revision).toBe(1);
    useLandingDraftStore
      .getState()
      .setDraftContent(id, EMPTY_LANDING_DRAFT_CONTENT, null);
    useLandingDraftStore.getState().closeDraft(id);
    await settle();
    expect(pendingLandingDraftDeleteHostId(id)).toBe(COMPUTER);
    const receipt = sentLandingVersion(id)?.landing;
    expect(receipt).toMatchObject({
      expectedRevision: 1,
      storeId: computer.storeId,
    });
    expect(computer.deletes).toEqual([]);
    expect(computer.checkedDeletes).toEqual([]);

    resetDraftMirrorCoordinatorForTests();
    await useLandingDraftStore.persist.rehydrate();
    return receipt;
  }

  it.each([
    { minor: 0, newer: false },
    { minor: 0, newer: true },
    { minor: 1, newer: false },
    { minor: 1, newer: true },
  ])(
    "settles an offline empty close after restart on 1.$minor (newer=$newer)",
    async ({ minor, newer }) => {
      const receipt = await closeOfflineAndRestart();
      const other = startDraft(id, 2, "other", 2);
      if (newer) computer.rows = [other];
      negotiate(minor);
      await openOnComputer();
      expect(pendingLandingDraftDeleteHostId(id)).toBeNull();
      expect(computer.rows).toEqual(newer ? [other] : []);
      expect(computer.deletes).toEqual(minor === 0 && !newer ? [id] : []);
      expect(computer.checkedDeletes).toMatchObject(
        minor === 1
          ? [
              {
                operationId: receipt?.operationId,
                expectedRevision: 1,
                storeId: computer.storeId,
              },
            ]
          : [],
      );
      if (newer)
        expect(useLandingDraftStore.getState().drafts).toMatchObject([
          { closedOnThisDevice: true, content: typed("other") },
        ]);
    },
  );

  it("never downgrades an offline empty close after a checked dispatch", async () => {
    await closeOfflineAndRestart();
    negotiate(1);
    computer.unavailable = true;
    await openOnComputer();
    expect(computer.checkedDeletes).toHaveLength(1);
    expect(sentLandingVersion(id)?.landing.boundRevision).toBe(1);
    releaseDraftMirrorSession(COMPUTER);
    negotiate(0);
    await openOnComputer();
    expect(computer.deletes).toEqual([]);
    expect(pendingLandingDraftDeleteHostId(id)).toBe(COMPUTER);
    releaseDraftMirrorSession(COMPUTER);
    negotiate(1);
    computer.unavailable = false;
    await openOnComputer();
    expect(computer.checkedDeletes).toEqual([
      computer.checkedDeletes[0],
      computer.checkedDeletes[0],
    ]);
    expect(computer.rows).toEqual([]);
    expect(pendingLandingDraftDeleteHostId(id)).toBeNull();
  });

  it("replays the installed version on empty close after a disconnected session", async () => {
    negotiate(1);
    computer.rows = [startDraft(id, 4, "before", 1)];
    await openOnComputer();
    computer.unavailable = true;
    useLandingDraftStore
      .getState()
      .setDraftContent(id, EMPTY_LANDING_DRAFT_CONTENT, null);
    useLandingDraftStore.getState().closeDraft(id);
    await settle();
    const [first] = computer.checkedDeletes;
    expect(first).toMatchObject({ draftId: id, expectedRevision: 4 });
    releaseDraftMirrorSession(COMPUTER);
    computer.unavailable = false;
    computer.rows = [startDraft(id, 5, "other", 2)];
    await openOnComputer();
    expect(computer.checkedDeletes).toEqual([first, first]);
    expect(computer.deletes).toEqual([]);
    expect(computer.rows[0]).toMatchObject({ revision: 5 });
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { closedOnThisDevice: true, content: typed("other") },
    ]);
  });

  it("still discards a folder-only draft when the legacy computer has the installed version", async () => {
    negotiate(0);
    const original = startDraft(id, 4, "before", 1);
    if (original.kind !== "landing") throw new Error("expected landing");
    computer.rows = [
      {
        ...original,
        workspace: { folders: ["/a"], primaryPath: "/a", folderInfoByPath: {} },
        portable: {
          ...original.portable,
          content: EMPTY_LANDING_DRAFT_CONTENT,
        },
      },
    ];
    await openOnComputer();
    expect(row(id)?.workspace.folders).toEqual(["/a"]);
    useLandingDraftStore.getState().closeDraft(id);
    await settle();
    expect(row(id)).toBeUndefined();
    expect(computer.deletes).toEqual([id]);
    expect(computer.rows).toEqual([]);
  });

  it.each(
    ["checked", "rc1", "cloud"].flatMap((route) =>
      ["late", "failed"].map((answer) => ({ route, answer })),
    ),
  )(
    "finishes an empty close without an installed revision on $route ($answer first save)",
    async ({ route, answer }) => {
      negotiate(route === "rc1" ? 0 : 1);
      const open = route === "cloud" ? openInCloud : openOnComputer;
      const session = await open();
      const reply = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        started.resolve();
        if (answer === "failed") throw new Error("unavailable");
        const stored = cloud.serve.save(request);
        await reply.promise;
        return stored;
      };
      computer.beforeSave = () => started.resolve();
      computer.answersAfter = reply.promise;
      computer.refusesUpserts = answer === "failed";
      bindLandingAdoptionHost(COMPUTER);
      const state = useLandingDraftStore.getState;
      state().createDraftWithId(id, null);
      state().setDraftContent(id, typed("clear this"), null);
      const writing = session.flush([id]);
      try {
        await started.promise;
        if (answer === "failed") await writing;
        expect(row(id)?.adoption.state).toBe("adopted");
        expect(row(id)?.mirrorBase).toBeUndefined();
        state().setDraftContent(id, EMPTY_LANDING_DRAFT_CONTENT, null);
        state().closeDraft(id);
      } finally {
        reply.resolve();
        await writing;
      }
      await session.drainWrites([id]);
      await settle();
      releaseDraftMirrorSession(COMPUTER);
      computer.refusesUpserts = false;
      const next = await open();
      await next.refresh();
      await settle();
      await next.drainWrites([id]);
      expect(pendingLandingDraftDeleteHostId(id)).toBeNull();
      expect(landingDraftIsRetired(id)).toBe(true);
      expect(row(id)).toBeUndefined();
      expect([
        computer.deletes,
        computer.checkedDeletes,
        cloud.deletes,
      ]).toEqual([[], [], []]);
      const remote = route === "cloud" ? cloud.document(id) : computer.rows[0];
      expect(remote?.revision).toBe(answer === "late" ? 1 : undefined);
    },
  );

  function protectSubmission() {
    const runtime = draftRuntimeRegistry.getOrHydrate(id);
    const attempt = runtime?.startSubmission(
      {
        refKey: id,
        activeItemId: null,
        focusedRefKey: null,
        layoutRevision: "1",
      },
      null,
    );
    if (!attempt || !runtime?.markCreateStarted(attempt))
      throw new Error("expected a started create");
    keepUnsentLandingContent(attempt);
    draftRuntimeRegistry.complete(attempt);
    expect(row(id)?.keepSubmittedContent).toBe(true);
  }

  async function loseClose(route: string, edit: string) {
    negotiate(route === "rc1" ? 0 : 1);
    bindLandingAdoptionHost(COMPUTER);
    const initial = startDraft(id, 1, "before", 10);
    if (route === "cloud") cloud.put(initial);
    else computer.rows = [initial];
    const open = () => (route === "cloud" ? openInCloud() : openOnComputer());
    const session = await open();
    const state = useLandingDraftStore.getState;
    state().openDraft(id);
    if (edit === "refused Send") protectSubmission();
    if (edit === "author then undo") {
      state().setDraftContent(id, typed("changed"), null);
      state().setDraftContent(id, typed("before"), null);
    }
    if (edit === "missed first request" || edit === "missed close") {
      computer.refusesUpserts = true;
      cloud.handlers.save = () => {
        throw new Error("offline");
      };
      state().closeDraft(id);
      await session.flush([id]);
      expect(route === "cloud" ? cloud.document(id) : computer.rows[0]).toEqual(
        initial,
      );
      expect(row(id)?.mirrorOutstanding).toMatchObject({
        viewOnly: true,
        revision: 2,
      });
      computer.refusesUpserts = false;
      cloud.handlers.save = cloud.serve.save;
      if (edit === "missed close") return { session, open };
    }
    computer.loseNextUpsertReply = true;
    cloud.handlers.save = (request) => {
      cloud.handlers.save = cloud.serve.save;
      cloud.serve.save(request);
      throw new Error("lost reply");
    };
    if (edit !== "missed first request") state().closeDraft(id);
    await session.flush([id]);
    expect(
      route === "cloud" ? cloud.document(id) : computer.rows[0],
    ).toMatchObject({
      draftId: id,
      revision: 2,
      portable: { closed: true, content: typed("before") },
    });
    expect(row(id)?.mirrorOutstanding?.revision).toBe(2);
    return { session, open };
  }

  it.each(routes)(
    "takes newer peer text after a lost close reply on $route (restart=$restart)",
    async ({ route, restart }) => {
      const { session, open } = await loseClose(route, "close only");
      const peer = startDraft(id, 3, "offline edit", 30);
      if (route === "cloud") cloud.put(peer);
      else computer.rows = [peer];
      if (restart) {
        releaseDraftMirrorSession(COMPUTER);
        forgetLandingSave(id, COMPUTER);
        await useLandingDraftStore.persist.rehydrate();
        await open();
      } else await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        { id, closed: true, content: typed("offline edit"), hostRevision: 3 },
      ]);
      expect(computer.upsertAttempts.length + cloud.saves.length).toBe(1);
      expect(route === "cloud" ? cloud.document(id) : computer.rows[0]).toEqual(
        peer,
      );
    },
  );

  function deletePeer(route: string, revision: number) {
    if (route === "cloud") cloud.remove(id);
    else {
      computer.rows = [];
      computer.tombstones.set(id, revision);
    }
  }

  it.each(routes)(
    "respects a peer deletion when the close never reached the store on $route (restart=$restart)",
    async ({ route, restart }) => {
      const { open } = await loseClose(route, "missed close");
      deletePeer(route, 2);
      if (restart) {
        releaseDraftMirrorSession(COMPUTER);
        forgetLandingSave(id, COMPUTER);
        await useLandingDraftStore.persist.rehydrate();
        await open();
      }
      await vi.advanceTimersByTimeAsync(60_000);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(computer.upsertAttempts.length + cloud.saves.length).toBe(1);
    },
  );

  const lostCloseOrders = ["rc1", "checked", "cloud"].flatMap((route) =>
    ["retry", "listing", "restart"].flatMap((order) =>
      (order === "listing"
        ? ["close only"]
        : [
            "close only",
            "reopened",
            "missed first request",
            "typed later",
            "retyped later",
            "author then undo",
            "refused Send",
            "legacy",
          ]
      ).map((edit) => ({ route, order, edit })),
    ),
  );
  it.each(lostCloseOrders)(
    "handles a peer deletion after a lost close reply on $route ($order, $edit)",
    async ({ route, order, edit }) => {
      const { session, open } = await loseClose(route, edit);
      deletePeer(route, 3);
      if (edit === "reopened") useLandingDraftStore.getState().openDraft(id);
      const state = useLandingDraftStore.getState;
      if (edit === "typed later" || edit === "retyped later")
        state().setDraftContent(id, typed("later"), null);
      if (edit === "retyped later")
        state().setDraftContent(id, typed("before"), null);
      if (edit === "legacy") {
        forgetLandingSave(id, COMPUTER);
        const proof = row(id)?.mirrorOutstanding;
        if (!proof) throw new Error("missing attempt");
        const legacy = { ...proof };
        Reflect.deleteProperty(legacy, "viewOnly");
        useLandingDraftStore.setState({
          drafts: state().drafts.map((d) => ({
            ...d,
            mirrorOutstanding: legacy,
          })),
        });
      }
      if (order === "listing") {
        const listed = session.refresh();
        await vi.advanceTimersByTimeAsync(100);
        await listed;
      }
      if (order === "restart") {
        releaseDraftMirrorSession(COMPUTER);
        forgetLandingSave(id, COMPUTER);
        await useLandingDraftStore.persist.rehydrate();
        expect(row(id)?.mirrorOutstanding?.revision).toBe(2);
        await open();
      }
      await vi.advanceTimersByTimeAsync(60_000);
      const attempts =
        route === "cloud"
          ? cloud.saves.map((r) => r.draft)
          : computer.upsertAttempts;
      const count = edit === "missed first request" ? 2 : 1;
      expect(attempts.filter((w) => w.draftId === id)).toHaveLength(count);
      if (["close only", "reopened", "missed first request"].includes(edit)) {
        expect(state().drafts).toEqual([]);
        expect(attempts).toHaveLength(count);
        return;
      }
      const words = typed(edit === "typed later" ? "later" : "before");
      expect(state().drafts).toMatchObject([{ content: words, closed: true }]);
      expect(state().drafts[0].id).not.toBe(id);
    },
  );

  function captured() {
    const tab = row(id);
    if (!tab) throw new Error("missing Start draft");
    const target = captureSentLanding(tab, "user-1");
    if (!target) throw new Error("missing cleanup");
    return target;
  }
  it.each(
    ["rc1", "foreign"].flatMap((route) =>
      (route === "foreign"
        ? ["workspace", "text", "equal", "unseen"]
        : ["workspace", "text", "equal"]
      ).map((change) => ({
        route,
        change,
      })),
    ),
  )(
    "checks every authored field before deleting a $route row ($change)",
    async ({ route, change }) => {
      negotiate(0);
      const original = startDraft(id, 4, "same", 1);
      if (original.kind !== "landing") throw new Error("expected landing");
      const workspace = {
        folders: ["/a"],
        primaryPath: "/a",
        folderInfoByPath: {},
      };
      const initial = { ...original, workspace };
      if (route === "rc1") {
        computer.rows = [initial];
        await openOnComputer();
      } else {
        applyLandingHostDocument(
          {
            ...initial,
            revision: 0,
            origin: "replica",
            workspace: change === "unseen" ? null : workspace,
            publication: {
              ...original.publication,
              publishedRevision: change === "text" ? 4 : null,
            },
          },
          initial.portable.content,
        );
      }
      const target = captured();
      if (route === "foreign" && change === "text")
        expect(target.landing.expectedRevision).toBe(4);
      const newer = {
        ...initial,
        revision: 6,
        lastTouchedAt: 50,
        workspace:
          change === "workspace"
            ? { ...workspace, folders: ["/b"], primaryPath: "/b" }
            : workspace,
        portable:
          change === "text"
            ? { ...initial.portable, content: typed("from B") }
            : initial.portable,
      };
      if (route === "rc1") computer.rows = [newer];
      else cloud.put(newer);
      retirePhoneLandingSend(id, target);
      const removed = change === "equal";
      expect(await deleteDeliveredLandingDraft(target, id, null)).toBe(
        removed ? "deleted" : "conflict",
      );
      expect(
        route === "rc1" ? (computer.rows[0] ?? null) : cloud.document(id),
      ).toEqual(removed ? null : newer);
      if (route === "foreign" && change === "text") {
        expect(cloud.listings).toHaveLength(0);
        expect(cloud.deletes).toEqual([{ draftId: id, expectedRevision: 4 }]);
      }
    },
  );
  it.each(["checked", "rc1", "cloud"])(
    "does not start a %s save after capture while the create is in flight",
    async (route) => {
      negotiate(route === "rc1" ? 0 : 1);
      const initial = startDraft(id, 4, "before", 1);
      if (route === "cloud") cloud.put(initial);
      else computer.rows = [initial];
      const session =
        route === "cloud" ? await openInCloud() : await openOnComputer();
      const runtime = draftRuntimeRegistry.attach(id);
      if (!runtime) throw new Error("missing draft runtime");
      runtime.setSnapshot(typed("send right now"), null);
      const attempt = runtime.startSubmission(
        {
          refKey: id,
          activeItemId: null,
          focusedRefKey: null,
          layoutRevision: "1",
        },
        null,
      );
      if (!attempt) throw new Error("no Send");
      try {
        const target = captured();
        expect(runtime.markCreateStarted(attempt)).toBe(true);
        await session.flush([id]);
        expect(computer.upsertAttempts.length + cloud.saves.length).toBe(0);
        retirePhoneLandingSend(id, target);
        useLandingDraftStore.getState().deleteDraft(id);
      } finally {
        runtime.finishSubmission(attempt);
        draftRuntimeRegistry.detachRuntime(runtime);
      }
      await vi.advanceTimersByTimeAsync(60000);
      await settle();
      expect([computer.rows, cloud.document(id)]).toEqual([[], null]);
      expect(computer.upsertAttempts.length + cloud.saves.length).toBe(0);
    },
  );
  it.each(["rc1", "checked", "cloud", "foreign"])(
    "retires a single-device %s Send without leaving a second draft",
    async (route) => {
      negotiate(route === "rc1" ? 0 : 1);
      const initial = startDraft(id, 4, "first", 1);
      if (route === "foreign" || route === "cloud") {
        cloud.put(initial);
        if (route === "foreign") {
          const replica = {
            ...initial,
            publication: { ...initial.publication, publishedRevision: 4 },
            origin: "replica" as const,
            revision: 0,
          };
          if (replica.kind !== "landing")
            throw new Error("expected Start draft");
          applyLandingHostDocument(replica, replica.portable.content);
        } else await openInCloud();
      } else {
        computer.rows = [initial];
        await openOnComputer();
      }
      const target = captured();
      retirePhoneLandingSend(id, target);
      useLandingDraftStore.getState().deleteDraft(id);
      await settle();
      await vi.waitFor(() =>
        expect([computer.rows, cloud.document(id)]).toEqual([[], null]),
      );
      expect(row(id)).toBeUndefined();
      expect(computer.checkedDeletes).toHaveLength(route === "checked" ? 1 : 0);
      expect(computer.deletes).toEqual(route === "rc1" ? [id] : []);
      expect(computer.retracts).toBe(0);
      expect(cloud.deletes).toEqual(
        route === "foreign" || route === "cloud"
          ? [{ draftId: id, expectedRevision: 4 }]
          : [],
      );
    },
  );
  it("never takes a cloud revision learned only by merging placement into a dirty upgrade", async () => {
    const previous = startDraft(id, 4, "first", 1);
    const newer = startDraft(id, 6, "elsewhere", 3);
    if (previous.kind !== "landing" || newer.kind !== "landing")
      throw new Error("expected landing");
    const base = { ...previous, numberedBy: "cloud" as const };
    const remote = { ...newer, numberedBy: "cloud" as const };
    applyLandingHostDocument(base, previous.portable.content);
    useLandingDraftStore
      .getState()
      .setDraftContent(id, typed("sent here"), null);
    applyLandingHostDocument(remote, newer.portable.content);
    expect(textOf(id)).toContain("sent here");
    expect(row(id)?.hostRevision).toBe(4);
    cloud.put(newer);
    const target = captured();
    retirePhoneLandingSend(id, target);
    await deleteDeliveredLandingDraft(target, id, null);
    expect(cloud.document(id)).toEqual(newer);
    expect(cloud.deletes).toEqual([]);
  });
  it.each(["rc1", "cloud", "foreign"])(
    "preserves the newer %s row",
    async (route) => {
      negotiate(0);
      const initial = startDraft(id, 4, "first", 1);
      if (route === "rc1") {
        computer.rows = [initial];
        await openOnComputer();
      } else if (route === "cloud") {
        cloud.put(initial);
        await openInCloud();
      } else {
        if (initial.kind !== "landing") throw new Error("expected Start draft");
        applyLandingHostDocument(
          { ...initial, origin: "replica", revision: 0 },
          initial.portable.content,
        );
      }
      const target = captured();
      const newer = startDraft(id, 5, "second", 2);
      if (route === "rc1") computer.rows = [newer];
      else cloud.put(newer);
      retirePhoneLandingSend(id, target);
      expect(await deleteDeliveredLandingDraft(target, id, null)).toBe(
        "conflict",
      );
      expect(route === "rc1" ? computer.rows[0] : cloud.document(id)).toEqual(
        newer,
      );
      expect(computer.deletes).toEqual([]);
      expect(cloud.deletes).toEqual(
        route === "rc1" ? [] : [{ draftId: id, expectedRevision: 4 }],
      );
    },
  );
  it.each(["checked", "rc1", "cloud"])(
    "cleans up the %s base on immediate Send before the debounce",
    async (route) => {
      negotiate(route === "rc1" ? 0 : 1);
      const initial = startDraft(id, 4, "before", 1);
      if (route === "cloud") cloud.put(initial);
      else computer.rows = [initial];
      const session =
        route === "cloud" ? await openInCloud() : await openOnComputer();
      useLandingDraftStore
        .getState()
        .setDraftContent(id, typed("sent instead"), null);
      const target = captured();
      retirePhoneLandingSend(id, target);
      useLandingDraftStore.getState().deleteDraft(id);
      await vi.advanceTimersByTimeAsync(60000);
      await settle();
      expect([computer.rows, cloud.document(id)]).toEqual([[], null]);
      await session.refresh();
      expect(row(id)).toBeUndefined();
      expect(computer.upsertAttempts.length + cloud.saves.length).toBe(0);
    },
  );
  it.each(
    ["checked", "rc1", "cloud"].flatMap((route) =>
      ["lost", "late", "later typing", "competing"].map((answer) => ({
        route,
        answer,
      })),
    ),
  )(
    "keeps only the $route Send while the final save reply is still in flight ($answer)",
    async ({ route, answer }) => {
      negotiate(route === "rc1" ? 0 : 1);
      const initial = startDraft(id, 4, "first", 1);
      const reply = Promise.withResolvers<void>();
      if (route === "cloud") {
        cloud.put(initial);
        cloud.handlers.save = async (request) => {
          const stored = cloud.serve.save(request);
          await reply.promise;
          if (answer === "lost") throw new Error("lost save reply");
          return stored;
        };
      } else {
        computer.rows = [initial];
        computer.answersAfter = reply.promise;
        computer.loseNextUpsertReply = answer === "lost";
      }
      const session =
        route === "cloud" ? await openInCloud() : await openOnComputer();
      useLandingDraftStore
        .getState()
        .setDraftContent(id, typed("last edit"), null);
      const writing = session.flush([id]);
      try {
        await vi.waitFor(() =>
          expect(computer.upserts.length + cloud.saves.length).toBe(1),
        );
        if (answer === "later typing")
          useLandingDraftStore
            .getState()
            .setDraftContent(id, typed("even later"), null);
        const target = captured();
        if (answer === "competing") {
          const competing = startDraft(
            id,
            6,
            "saved elsewhere",
            Date.now() + 1,
          );
          if (route === "cloud") cloud.put(competing);
          else computer.rows = [competing];
        }
        retirePhoneLandingSend(id, target);
        useLandingDraftStore.getState().deleteDraft(id);
        expect(row(id)).toBeUndefined();
        expect(target.landing.expectedRevision).toBe(5);
        expect(target.landing.outstandingDigest).toBeDefined();
      } finally {
        reply.resolve();
        await writing;
      }
      if (answer === "competing") {
        await settle();
        await session.refresh();
        const survivor =
          route === "cloud" ? cloud.document(id) : computer.rows[0];
        expect(survivor).toMatchObject({
          revision: 6,
          portable: { content: typed("saved elsewhere") },
        });
        expect(
          computer.deletes.length +
            computer.checkedDeletes.length +
            cloud.deletes.length,
        ).toBe(0);
        expect(computer.upsertAttempts.length + cloud.saves.length).toBe(1);
        const copies = () =>
          useLandingDraftStore
            .getState()
            .drafts.filter((item) =>
              JSON.stringify(item.content).includes("saved elsewhere"),
            );
        await vi.waitFor(() => expect(copies()).toHaveLength(1));
        const copyId = copies()[0].id;
        expect(copyId).not.toBe(id);
        await session.refresh();
        expect(copies().map((copy) => copy.id)).toEqual([copyId]);
        return;
      }
      await vi.waitFor(() =>
        expect([computer.rows, cloud.document(id)]).toEqual([[], null]),
      );
      await session.refresh();
      expect(row(id)).toBeUndefined();
      expect(computer.upserts.length + cloud.saves.length).toBe(1);
      expect(
        computer.deletes.length +
          computer.checkedDeletes.length +
          cloud.deletes.length,
      ).toBe(1);
    },
  );
  it("keeps a failed rc.1 read pending and never downgrades after using 1.1", async () => {
    negotiate(0);
    const original = startDraft(id, 1, "first", 1);
    computer.rows = [original];
    await openOnComputer();
    const target = captured();
    retirePhoneLandingSend(id, target);
    computer.onList = () => {
      throw new Error("lost list");
    };
    expect(await deleteDeliveredLandingDraft(target, id, null)).toBe("failed");
    expect(computer.deletes).toEqual([]);
    computer.onList = null;
    negotiate(1);
    computer.unavailable = true;
    expect(await deleteDeliveredLandingDraft(target, id, null)).toBe("failed");
    expect(computer.checkedDeletes).toHaveLength(1);
    expect(sentLandingVersion(id)?.landing.boundRevision).toBe(1);
    negotiate(0);
    expect(await deleteDeliveredLandingDraft(target, id, null)).toBe("failed");
    expect(computer.deletes).toEqual([]);
    expect(computer.rows).toEqual([original]);
    negotiate(1);
    computer.unavailable = false;
    const next = sentLandingVersion(id);
    if (!next) throw new Error("missing frozen command");
    expect(await deleteDeliveredLandingDraft(next, id, null)).toBe("deleted");
    expect(computer.checkedDeletes[1]).toEqual(computer.checkedDeletes[0]);
  });

  it.each(["host", "cloud"])(
    "retires the first %s save even if Send precedes its answer",
    async (route) => {
      negotiate(1);
      const reply = Promise.withResolvers<void>();
      const session =
        route === "cloud" ? await openInCloud() : await openOnComputer();
      cloud.handlers.save = async (request) => {
        const stored = cloud.serve.save(request);
        await reply.promise;
        return stored;
      };
      computer.answersAfter = reply.promise;
      bindLandingAdoptionHost(COMPUTER);
      useLandingDraftStore.getState().createDraftWithId(id, null);
      adoptLandingDraft(id, COMPUTER);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, typed("new draft"), null);
      const writing = session.flush([id]);
      try {
        await vi.waitFor(() =>
          expect(computer.upserts.length + cloud.saves.length).toBe(1),
        );
        const target = captured();
        retirePhoneLandingSend(id, target);
        useLandingDraftStore.getState().deleteDraft(id);
        expect(target.landing.expectedRevision).toBe(1);
        expect(target.landing.outstandingDigest).toBeDefined();
      } finally {
        reply.resolve();
        await writing;
      }
      await vi.waitFor(() =>
        expect([computer.rows, cloud.document(id)]).toEqual([[], null]),
      );
      await session.refresh();
      expect(row(id)).toBeUndefined();
      expect(computer.upserts.length + cloud.saves.length).toBe(1);
    },
  );
  function frozen() {
    return {
      hostId: COMPUTER,
      accountId: "user-1",
      landing: {
        storeId: computer.storeId ?? null,
        expectedRevision: 1,
        operationId: crypto.randomUUID(),
        contentFingerprint: "first",
      },
    };
  }
  it("keeps a single phone retirement through a lost answer and a new session", async () => {
    negotiate(1);
    computer.rows = [startDraft(id, 1, "first", 1)];
    await openOnComputer();
    const target = frozen();
    computer.loseCheckedReply = true;
    retirePhoneLandingSend(id, target);
    useLandingDraftStore.getState().deleteDraft(id);
    await settle();
    expect(computer.checkedDeletes).toHaveLength(1);
    expect(computer.rows).toEqual([]);
    expect(row(id)).toBeUndefined();
    releaseDraftMirrorSession(COMPUTER);
    computer.loseCheckedReply = false;
    await openOnComputer();
    expect(computer.checkedDeletes).toEqual([
      computer.checkedDeletes[0],
      computer.checkedDeletes[0],
    ]);
    expect(sentLandingVersion(id)).toEqual(target);
    expect(computer.deletes).toEqual([]);
    expect(computer.retracts).toBe(0);
    expect(computer.checkedOptions[0]).toMatchObject({
      callerVersion: { major: 1, minor: 1 },
      fallbackWireVersions: [],
      requiredHostMethodVersion: {
        method: "drafts.deleteChecked",
        version: { major: 1, minor: 1 },
      },
    });
  });
  it.each([false, true])(
    "verifies a late save without writing again, differing payload %s",
    async (different) => {
      negotiate(1);
      const submitted = startDraft(id, 1, "first", 1);
      if (submitted.kind !== "landing") throw new Error("expected Start draft");
      computer.rows = [submitted];
      await openOnComputer();
      const target = frozen();
      const pending = {
        ...target,
        landing: {
          ...target.landing,
          outstandingDigest: landingSaveDigest(submitted),
        },
      };
      if (different) computer.rows = [{ ...submitted, lastTouchedAt: 2 }];
      retirePhoneLandingSend(id, pending);
      const result = await deleteDeliveredLandingDraft(pending, id, null);
      expect(result).toBe(different ? "conflict" : "deleted");
      expect(computer.checkedDeletes).toHaveLength(different ? 0 : 1);
      expect(computer.rows).toHaveLength(different ? 1 : 0);
      expect(computer.upsertRequests).toEqual([]);
    },
  );
  it.each([0, 1])(
    "keeps the other device's edit under its own ID when a sibling replaces its base on 1.%i",
    async (minor) => {
      negotiate(minor);
      bindLandingAdoptionHost(COMPUTER);
      computer.rows = [startDraft(id, 2, "saved in second window", 2)];
      const session = await openOnComputer();
      useLandingDraftStore
        .getState()
        .setDraftContent(id, typed("still typing on phone"), null);
      const sibling = startDraft("kept", 1, "saved in second window", 3);
      computer.rows = [sibling];
      computer.tombstones.set(id, 3);
      await session.flush([id]);
      await vi.advanceTimersByTimeAsync(2000);
      await session.flush(null);
      expect(computer.rows).toContainEqual(sibling);
      const edited = computer.rows.find((item) => item.draftId !== "kept");
      expect(edited).toMatchObject({
        kind: "landing",
        supersedes: null,
        portable: { content: typed("still typing on phone") },
      });
      expect(edited?.draftId).not.toBe(id);
      expect(computer.rows).toHaveLength(2);
    },
  );
  it("does not downgrade an unavailable answer", async () => {
    negotiate(1);
    computer.rows = [startDraft(id, 1, "first", 1)];
    await openOnComputer();
    computer.unavailable = true;
    await deleteDeliveredLandingDraft(frozen(), id, null);
    expect(computer.checkedDeletes).toHaveLength(1);
    expect(computer.deletes).toEqual([]);
    expect(computer.retracts).toBe(0);
    expect(computer.rows).toHaveLength(1);
  });
  it("does not save over an unseen edit or rebase the next save on it", async () => {
    negotiate(1);
    computer.rows = [startDraft(id, 1, "first", 1)];
    const session = await openOnComputer();
    const newer = startDraft(id, 2, "from phone", 2);
    computer.rows = [newer];
    useLandingDraftStore
      .getState()
      .setDraftContent(id, typed("from laptop"), null);
    await session.flush([id]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(computer.rows.find((row) => row.draftId === id)).toEqual(newer);
    expect(computer.upsertRequests[0]).toMatchObject({
      storeId: computer.storeId,
      expectedRevision: 1,
    });
  });

  it.each([0, 1])(
    "preserves the unseen edit on a delivery with active delete minor %i",
    async (minor) => {
      negotiate(1);
      computer.rows = [startDraft(id, 1, "first", 1)];
      await openOnComputer();
      const target = frozen();
      const newer = startDraft(id, 2, "from phone", 2);
      computer.rows = [newer];
      negotiate(minor);
      await deleteDeliveredLandingDraft(target, id, null);
      expect(computer.rows).toEqual([newer]);
      expect(computer.deletes).toEqual([]);
      expect(computer.checkedDeletes).toEqual(
        minor === 1
          ? [
              {
                expectedRevision: 1,
                storeId: computer.storeId,
                operationId: target.landing.operationId,
                kind: "landing",
                hostId: COMPUTER,
                draftId: id,
              },
            ]
          : [],
      );
    },
  );
});

describe.each(["cloud", "computer"])(
  "a delayed %s landing listing",
  (place) => {
    const id = "queued-start";
    const scopeId = "scp_testdraftsscopeid000001";
    let stream: FakeStreamClient;
    function changed(seq: number) {
      stream.sessions
        .at(-1)
        ?.emit(
          { kind: "changed", hasBinaryPayload: false, scopeId, seq },
          null,
        );
      expect(cloudDraftChanges.hasSignal()).toBe(true);
    }
    afterEach(() => cloudDraftChanges.setStreamClient(null, null));
    const put = (doc: DraftDocument) => {
      if (place === "cloud") cloud.put(doc);
      else computer.rows = [doc];
    };
    const read = (key: string) =>
      place === "cloud"
        ? cloud.document(key)
        : computer.rows.find((d) => d.draftId === key);
    const edit = (text: string) =>
      useLandingDraftStore.getState().setDraftContent(id, typed(text), null);
    async function open() {
      negotiateComputerDraftMethods(1);
      bindLandingAdoptionHost(COMPUTER);
      put(startDraft(id, 4, "original", 1));
      if (place === "computer")
        return (await openOnStreamingComputer(undefined)).session;
      stream = new FakeStreamClient(true);
      cloudDraftChanges.setStreamClient(stream, "user-1");
      registerDraftComputers(
        new Map([[COMPUTER, { kind: "team", id: "team-1", name: "Team" }]]),
      );
      const session = acquireDraftMirrorSession({
        hostId: COMPUTER,
        client: cloud.client,
        streamClient: null,
        timing: undefined,
      });
      const ready = session.refresh();
      await vi.advanceTimersByTimeAsync(100);
      await ready;
      changed(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(row(id)?.hostRevision).toBe(4);
      return session;
    }

    it.each([
      { buffered: false, upgrade: false },
      { buffered: true, upgrade: false },
      { buffered: false, upgrade: true },
      { buffered: true, upgrade: true },
    ])(
      "keeps the edit base through install (buffered=$buffered, upgrade=$upgrade)",
      async ({ buffered, upgrade }) => {
        const session = await open();
        if (upgrade) {
          forgetLandingSave(id, COMPUTER);
          useLandingDraftStore.setState((s) => ({
            drafts: s.drafts.map(({ mirrorBase: _old, ...draft }) => draft),
          }));
        }
        const remote = startDraft(id, 6, "phone", 6);
        put(remote);
        const runtime = buffered ? draftRuntimeRegistry.attach(id) : null;
        if (buffered && !runtime) throw new Error("missing editor");
        const revisions = new Set<number>();
        const proofs = new Set<number | undefined>();
        const stop = useLandingDraftStore.subscribe((state) => {
          const live = state.drafts.find((d) => d.id === id);
          if (live && live.generation > live.syncedGeneration) {
            revisions.add(live.hostRevision);
            proofs.add(captureSupersededLandingSave(live)?.expectedRevision);
          }
        });
        try {
          runtime?.setSnapshot(typed("laptop"), null);
          if (place === "cloud") {
            cloud.handlers.save = (request) => {
              const answer = cloud.serve.save(request);
              return answer.outcome === "saved"
                ? { ...answer, change: { scopeId, seq: 2 } }
                : answer;
            };
            changed(1);
          }
          const listing = place === "cloud" ? null : session.refresh();
          // The list has returned, but the 16 ms landing batch hasn't installed.
          await vi.advanceTimersByTimeAsync(1);
          const beforeFork = cloud.listings.length;
          if (!buffered) edit("laptop");
          await vi.advanceTimersByTimeAsync(100);
          await listing;
          await session.flush(null);
          await vi.advanceTimersByTimeAsync(1000);
          expect([...revisions]).toEqual([4]);
          expect(proofs.has(6)).toBe(false);
          expect(read(id)).toEqual(remote);
          const copy = useLandingDraftStore
            .getState()
            .drafts.find((d) => d.id !== id);
          if (!copy) throw new Error("missing independent edit");
          expect(read(copy.id)).toMatchObject({
            supersedes: null,
            portable: { content: typed("laptop") },
          });
          if (place === "cloud") {
            // The stream reports our own save, which does not cause a refresh.
            changed(2);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(cloud.listings).toHaveLength(beforeFork + 1);
          }
          expect(row(id)?.content).toEqual(typed("phone"));
          expect(row(copy.id)?.content).toEqual(typed("laptop"));
          expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
        } finally {
          stop();
          if (runtime) draftRuntimeRegistry.detachRuntime(runtime);
        }
      },
    );

    it("recognizes its own unacknowledged save while the editor types on", async () => {
      const session = await open();
      if (place === "cloud")
        cloud.handlers.save = (request) => {
          cloud.handlers.save = cloud.serve.save;
          cloud.serve.save(request);
          throw new Error("lost");
        };
      else computer.loseNextUpsertReply = true;
      edit("saved");
      await session.flush([id]);
      expect(read(id)?.revision).toBe(5);
      edit("typing on");
      const listing = session.refresh();
      await vi.advanceTimersByTimeAsync(1000);
      await listing;
      await session.flush(null);
      expect(read(id)).toMatchObject({
        revision: 6,
        portable: { content: typed("typing on") },
      });
      expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual([
        id,
      ]);
    });
  },
);

describe("a change of the place a computer's drafts are kept", () => {
  it.each(RIGS)(
    "takes the cloud's revision 1 over the computer's 40: $name",
    async (rig) => {
      computer.rows = [
        editedAt(rig.document("draft-moved", 40, "from the computer"), 5),
      ];
      await openOnComputer();
      expect(rig.held()).toMatchObject({ hostRevision: 40 });

      cloud.put(editedAt(rig.document("draft-moved", 1, "from the cloud"), 10));
      await openInCloud();

      expect(rig.held()).toMatchObject({
        text: "from the cloud",
        hostRevision: 1,
        numberedBy: "cloud",
      });
    },
  );

  it.each(RIGS)(
    "takes the computer's revision 1 over the cloud's 40: $name",
    async (rig) => {
      cloud.put(editedAt(rig.document("draft-moved", 40, "from the cloud"), 5));
      await openInCloud();
      expect(rig.held()).toMatchObject({
        hostRevision: 40,
        numberedBy: "cloud",
      });

      computer.rows = [
        editedAt(rig.document("draft-moved", 1, "from the computer"), 10),
      ];
      await openOnComputer();

      expect(rig.held()).toMatchObject({
        text: "from the computer",
        hostRevision: 1,
        numberedBy: undefined,
      });
    },
  );

  it("keeps the later edit, saves what the new place lacks and drops what it calls deleted", async () => {
    negotiateComputerDraftMethods(1);
    const ids = ["later-here", "tied", "unsaved", "absent", "deleted"];
    computer.rows = ids.map((id) => startDraft(id, 40, `${id} computer`, 5));
    computer.refusesUpserts = true;
    await openOnComputer();
    useLandingDraftStore
      .getState()
      .setDraftContent("unsaved", typed("typed and unsaved"), null);
    await settle();

    cloud.put(startDraft("later-here", 1, "older in the cloud", 3));
    cloud.put(startDraft("tied", 1, "tied in the cloud", 5));
    cloud.put(startDraft("unsaved", 1, "newer in the cloud", 1e15));
    cloud.remove("deleted");
    bindLandingAdoptionHost(COMPUTER);
    await openInCloud();
    // The unsaved edit has no base in the new store. Keep both texts.
    await vi.advanceTimersByTimeAsync(1_000);

    expect(textOf("later-here")).toContain("later-here computer");
    expect(textOf("tied")).toContain("tied in the cloud");
    expect(cloud.document("unsaved")).toMatchObject({
      revision: 1,
      portable: { content: typed("newer in the cloud") },
    });
    const copy = cloud.saves.find(({ draft }) => !ids.includes(draft.draftId));
    if (!copy) throw new Error("missing independent draft");
    expect(cloud.document(copy.draft.draftId)).toMatchObject({
      supersedes: null,
      portable: { content: typed("typed and unsaved") },
    });
    expect(row("deleted")).toBeUndefined();
    const sent = (draftId: string) =>
      cloud.saves
        .filter((save) => save.draft.draftId === draftId)
        .map((save) => save.draft.revision);
    expect(sent("later-here")).toEqual([1]);
    expect(sent("tied")).toEqual([]);
    expect(sent("unsaved")).toEqual([0]);
    expect(sent("absent")).toEqual([0]);
    expect(sent("deleted")).toEqual([]);
  });

  it("keeps an edited Start page draft's numbering over the directory's copy", async () => {
    cloud.put(startDraft("d", 5, "in the cloud", 5));
    await openInCloud();
    useLandingDraftStore
      .getState()
      .setDraftContent("d", typed("typed and unsaved"), null);

    applyLandingHostDocument(
      startDraft("d", 0, "directory copy", 5),
      typed("directory copy"),
    );

    expect(row("d")).toMatchObject({ hostRevision: 5, numberedBy: "cloud" });
    expect(textOf("d")).toContain("typed and unsaved");
  });

  it("asks the cloud about a draft the computer lacks and removes only a deleted one", async () => {
    negotiateComputerDraftMethods(1);
    cloud.put(startDraft("deleted", 1, "deleted", 5));
    cloud.put(startDraft("still-live", 1, "still live", 5));
    await openInCloud();
    cloud.remove("deleted");

    const asked = cloud.listings.length;
    await openOnComputer();

    expect(cloud.listings.slice(asked).map((listing) => listing.held)).toEqual([
      [
        { draftId: "deleted", revision: 1 },
        { draftId: "still-live", revision: 1 },
      ],
    ]);
    expect(row("deleted")).toBeUndefined();
    expect(row("still-live")).toBeDefined();
    expect(computer.upserts.map((draft) => draft.draftId)).toEqual([
      "still-live",
    ]);
  });

  it("removes nothing while the cloud cannot be asked, and asks again", async () => {
    cloud.put(startDraft("deleted", 1, "deleted", 5));
    await openInCloud();
    cloud.remove("deleted");
    cloud.handlers.list = () => {
      throw draftRpcError("RPC_ERROR", "drafts.listForHost");
    };

    await openOnComputer();
    expect(row("deleted")).toBeDefined();
    expect(computer.upserts).toEqual([]);

    cloud.handlers.list = cloud.serve.list;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(row("deleted")).toBeUndefined();
    expect(computer.upserts).toEqual([]);
  });

  it("neither saves nor renumbers a read-only copy", async () => {
    computer.rows = [
      replicaDocument("replica-draft", 40, RIG_ADDRESS, COMPUTER),
    ];
    await openOnComputer();
    expect(useComposerDraftStore.getState().drafts).not.toEqual({});

    await openInCloud();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.saves).toEqual([]);
    expect(Object.values(useComposerDraftStore.getState().drafts)).toEqual([
      expect.objectContaining({
        draftId: "replica-draft",
        hostRevision: 40,
        generation: 0,
      }),
    ]);
  });

  it.each([COMPOSER, NEW_CHAT])(
    "saves a draft that is not open here, and takes what other devices do to it: $name",
    async (rig) => {
      computer.rows = [editedAt(rig.document("draft-moved", 3, "typed"), 5)];
      await openOnComputer();
      const session = await openInCloud();

      expect(cloud.document("draft-moved")).toMatchObject({ revision: 1 });
      expect(rig.held()).toMatchObject({
        text: "typed",
        hostRevision: 1,
        unsaved: false,
      });

      cloud.put(editedAt(rig.document("draft-moved", 5, "newer"), 10));
      await session.refresh();
      expect(rig.held()).toMatchObject({ text: "newer", hostRevision: 5 });

      cloud.remove("draft-moved");
      await session.refresh();
      expect(rig.held()).toBeNull();
      expect(cloud.saves).toHaveLength(1);
    },
  );

  it("swaps the session in place and keeps every lease on it", async () => {
    const first = await openOnComputer();
    const second = await openInCloud();
    expect(second).not.toBe(first);
    const third = await openOnComputer();
    expect(third).not.toBe(second);
    expect(draftMirrorSessionCountForTests()).toBe(1);

    releaseDraftMirrorSession(COMPUTER);
    releaseDraftMirrorSession(COMPUTER);
    expect(draftMirrorSessionCountForTests()).toBe(1);
    releaseDraftMirrorSession(COMPUTER);
    expect(draftMirrorSessionCountForTests()).toBe(0);
  });
});

describe("an open composer while its draft is being listed", () => {
  it.each(["legacy", "checked", "cloud"])(
    "reads the matching row again after refusing a different chat in a %s save",
    async (place) => {
      const id = "draft-edit-race";
      const base = COMPOSER.document(id, 1, "one two three");
      const correct = COMPOSER.document(id, 2, "one new two three");
      if (correct.kind !== "chat-composer")
        throw new Error("expected composer");
      const wrong = {
        ...correct,
        target: { ...correct.target, chatId: "different-chat" },
      };
      if (place === "checked") negotiateComputerDraftMethods(1);
      if (place === "cloud") cloud.put(base);
      else computer.rows = [base];
      const session =
        place === "cloud" ? await openInCloud() : await openOnComputer();
      const editor = await mountComposer();
      if (place === "cloud") cloud.put(wrong);
      else computer.rows = [wrong];
      typeAtEnd(editor, "!");
      await act(async () => {
        await session.flush([id]);
      });
      expect(editor.state.doc.textContent).toBe("one two three!");
      expect(COMPOSER.held()).toMatchObject({ hostRevision: 1, unsaved: true });
      // A second read of that same bad row must never turn it into a write.
      await act(async () => {
        await session.flush([id]);
      });
      expect(computer.upserts).toEqual([]);
      expect(computer.upsertAttempts).toHaveLength(place === "checked" ? 1 : 0);
      expect(cloud.saves).toHaveLength(place === "cloud" ? 1 : 0);
      if (place === "cloud") cloud.put(correct);
      else computer.rows = [correct];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(editor.state.doc.textContent).toBe("one new two three!");
      expect(COMPOSER.held()).toMatchObject({
        hostRevision: 3,
        unsaved: false,
      });
    },
  );

  it("reconsiders a pending row when the chat rebinds during a read", async () => {
    const id = "draft-edit-race";
    computer.rows = [COMPOSER.document(id, 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    computer.rows = [COMPOSER.document(id, 2, "one new two three")];
    computer.onList = () => unbindComposerDraftHost(RIG_ADDRESS, COMPUTER);
    typeAtEnd(editor, "!");
    await act(async () => {
      await session.flush([id]);
    });
    expect(computer.upsertAttempts).toEqual([]);
    expect(COMPOSER.held()).toMatchObject({ hostRevision: 1, unsaved: true });
    computer.onList = null;
    await act(async () => {
      bindComposerDraftHost(RIG_ADDRESS, COMPUTER);
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("one new two three!");
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "one new two three!",
    ]);
  });

  it("reconciles a live personal-host conflict and conditionally saves both edits", async () => {
    negotiateComputerDraftMethods(1);
    const draftId = "draft-edit-race";
    computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
    await openOnComputer();
    const editor = await mountComposer();
    const storeId = computer.storeId;

    computer.rows = [COMPOSER.document(draftId, 2, "one new two three")];
    typeAtEnd(editor, "!");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(editor.state.doc.textContent).toBe("one new two three!");
    expect(computer.saveOptions[0]).toMatchObject({
      callerVersion: { major: 2, minor: 1 },
      fallbackWireVersions: [],
      requiredHostMethodVersion: {
        method: "drafts.upsert",
        version: { major: 2, minor: 1 },
      },
    });
    expect(computer.upsertRequests[0]).toMatchObject({
      storeId,
      expectedRevision: 1,
      draft: {
        draftId,
        portable: { content: typed("one two three!") },
      },
    });
    expect(computer.upsertRequests.at(-1)).toMatchObject({
      storeId,
      expectedRevision: 2,
      draft: {
        draftId,
        portable: { content: typed("one new two three!") },
      },
    });
    expect(computer.rows.map(COMPOSER.textOf)).toEqual(["one new two three!"]);
  });

  function currentRow(id: string) {
    const draft = row(id);
    if (!draft) throw new Error("missing landing draft");
    return draft;
  }

  it("captures the first cloud save even before the cloud has assigned a revision", async () => {
    bindLandingAdoptionHost(COMPUTER);
    const session = await openInCloud();
    const pending = Promise.withResolvers<void>();
    const issued = Promise.withResolvers<void>();
    cloud.handlers.save = async (request) => {
      issued.resolve();
      await pending.promise;
      return cloud.serve.save(request);
    };
    const id = LANDING.type(COMPUTER, "first");
    const flush = session.flush([id]);
    await issued.promise;
    const first = currentRow(id);
    const write = cloud.saves[0].draft;
    if (write.kind !== "landing") throw new Error("expected a landing save");
    expect(first.numberedBy).toBeUndefined();
    expect(captureLandingSave(first)).toBeNull();
    expect(captureSupersededLandingSave(first)).toEqual({
      storeId: CLOUD_DRAFT_STORE_ID,
      expectedRevision: 1,
      outstandingDigest: landingSaveDigest(write),
    });
    pending.resolve();
    await flush;
    expect(captureSupersededLandingSave(currentRow(id))).toEqual({
      storeId: CLOUD_DRAFT_STORE_ID,
      expectedRevision: 1,
      baseRevision: 1,
      baseDigest: landingAuthoredDigest(write),
    });
  });

  it.each(["direct", "refresh", "lost"])(
    "protects both landing edits in the cloud (%s)",
    async (scenario) => {
      const id = "cloud-contested";
      cloud.put(startDraft(id, 4, "original", 1));
      bindLandingAdoptionHost(COMPUTER);
      const session = await openInCloud();
      expect(captureSupersededLandingSave(currentRow(id))).toMatchObject({
        expectedRevision: 4,
        baseRevision: 4,
      });
      const edit = (text: string) =>
        useLandingDraftStore.getState().setDraftContent(id, typed(text), null);
      if (scenario === "lost") {
        cloud.handlers.save = (request) => {
          cloud.handlers.save = cloud.serve.save;
          cloud.serve.save(request);
          throw new Error("lost");
        };
        edit("prior");
        await session.flush([id]);
      } else cloud.put(startDraft(id, 5, "phone", 2));
      edit("laptop");
      if (scenario === "refresh") {
        const refresh = session.refresh();
        await vi.advanceTimersByTimeAsync(100);
        await refresh;
      }
      await session.flush(null);
      await vi.advanceTimersByTimeAsync(1000);
      if (scenario === "lost") {
        expect(cloud.document(id)).toMatchObject({
          revision: 6,
          portable: { content: typed("laptop") },
        });
        expect(cloud.saves.map((r) => r.draft.draftId)).toEqual([id, id]);
      } else {
        expect(cloud.document(id)).toMatchObject({
          revision: 5,
          portable: { content: typed("phone") },
        });
        const copy = cloud.saves.at(-1)?.draft;
        if (!copy) throw new Error("missing independent save");
        expect(copy.draftId).not.toBe(id);
        expect(cloud.document(copy.draftId)).toMatchObject({
          revision: 1,
          supersedes: null,
          portable: { content: typed("laptop") },
        });
      }
    },
  );

  function expectRestartDrafts(id: string, scenario: string) {
    const offline = ["offline", "lost"].includes(scenario);
    const unchanged = ["upgrade", "equal"].includes(scenario);
    const competing = ["competing", "lost-competing"].includes(scenario);
    if (offline || unchanged) {
      expect(computer.rows).toMatchObject([
        {
          draftId: id,
          revision: offline ? 3 : 2,
          portable: {
            content: typed(offline ? "typed offline" : "saved"),
          },
        },
      ]);
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.id),
      ).toEqual([id]);
      if (offline)
        expect(computer.upsertRequests.at(-1)).toMatchObject({
          expectedRevision: 2,
          storeId: computer.storeId,
        });
    } else {
      expect(computer.rows).toMatchObject([
        {
          draftId: id,
          portable: {
            content: typed(competing ? "theirs" : "saved"),
          },
        },
        { supersedes: null, portable: { content: typed("typed offline") } },
      ]);
      if (competing) {
        // No manual refresh. Both versions must be visible under their
        // own stable IDs, including after a lost reply and restart.
        expect(row(id)?.content).toEqual(typed("theirs"));
        expect(row(computer.rows[1].draftId)?.content).toEqual(
          typed("typed offline"),
        );
        expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
      }
    }
  }

  const landingDraftRestartScenarios = [
    "lost",
    "offline",
    "upgrade",
    "competing",
    "lost-competing",
    "unproven",
    "equal",
  ];
  it.each(landingDraftRestartScenarios)(
    "restores a landing draft on restart (%s)",
    async (scenario) => {
      negotiateComputerDraftMethods(1);
      const competing = ["competing", "lost-competing"].includes(scenario);
      const unchanged = ["upgrade", "equal"].includes(scenario);
      const id = "restart";
      const base = startDraft(id, 1, "initial", 1);
      computer.rows = [base];
      const session = await openOnComputer();
      const edit = (text: string) =>
        useLandingDraftStore.getState().setDraftContent(id, typed(text), null);
      computer.loseNextUpsertReply =
        scenario === "lost" || scenario === "lost-competing";
      edit("saved");
      await session.flush([id]);
      releaseDraftMirrorSession(COMPUTER);
      if (!unchanged) edit("typed offline");
      const projected = projectLandingDraftForDesktop(currentRow(id));
      const { mirrorBase: _base, ...legacy } = projected;
      const snapshot = ["upgrade", "unproven"].includes(scenario)
        ? legacy
        : projected;
      const saved = parseLandingDraft(
        scenario === "equal" ? { ...legacy, localContentEdit: true } : snapshot,
      );
      if (!saved) throw new Error("desktop dropped a saved draft");
      forgetLandingSave(id, COMPUTER);
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      if (competing) computer.rows = [startDraft(id, 3, "theirs", 3)];
      setLandingDraftDesktopProjectionBridge({
        update: () => Promise.resolve(),
        flush: () => Promise.resolve(),
        dispose: () => undefined,
      });
      try {
        applyLandingDraftDesktopProjection({
          epicTabs: [],
          activeTabId: null,
          canvasByTabId: {},
          landingDrafts: [saved],
          activeLandingDraftId: id,
        });
        bindLandingAdoptionHost(COMPUTER);
        if (scenario === "lost") {
          const outstanding = computer.rows[0];
          if (base.kind !== "landing" || outstanding.kind !== "landing")
            throw new Error("expected Start drafts");
          expect(captureSupersededLandingSave(currentRow(id))).toMatchObject({
            storeId: computer.storeId,
            expectedRevision: 2,
            baseRevision: 1,
            baseDigest: landingAuthoredDigest(base),
            outstandingDigest: landingSaveDigest(outstanding),
          });
        }
        const reopened = await openOnComputer();
        await reopened.flush([id]);
        await vi.advanceTimersByTimeAsync(1000);
        expectRestartDrafts(id, scenario);
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
      }
    },
  );

  it.each(["folder", "setting"])(
    "preserves a reverted %s when the earlier save is refused",
    async (field) => {
      negotiateComputerDraftMethods(1);
      bindLandingAdoptionHost(COMPUTER);
      const id = "revert-while-saving";
      const settings = {
        harnessId: "claude",
        model: "claude-opus-4-7",
        permissionMode: "supervised",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
        ultracode: false,
      } as const;
      const initial = startDraft(id, 1, "same words", 10);
      const peer = startDraft(id, 2, "same words", 20);
      if (initial.kind !== "landing" || peer.kind !== "landing")
        throw new Error("expected landing drafts");
      initial.portable.runSettings = settings;
      peer.portable.runSettings = { ...settings, reasoningEffort: "low" };
      computer.rows = [initial];
      const { session } = await openOnStreamingComputer({
        debounceMs: 100,
        maxWaitMs: 500,
      });
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      if (field === "folder")
        state().addDraftResolvedFolders(id, [
          {
            path: "/local",
            name: "local",
            repoIdentifier: { owner: "traycerai", repo: "local" },
            hostId: null,
          },
        ]);
      else
        state().setDraftSettings(id, {
          ...settings,
          reasoningEffort: "medium",
        });
      const gate = Promise.withResolvers<void>();
      computer.answersAfter = gate.promise;
      computer.rows = [peer];
      const first = session.flush([id]);
      await settle();
      expect(computer.upsertRequests).toHaveLength(1);
      if (field === "folder") state().removeDraftFolder(id, "/local");
      else state().setDraftSettings(id, settings);
      gate.resolve();
      await first;
      await vi.advanceTimersByTimeAsync(1000);
      expect(computer.rows.find((doc) => doc.draftId === id)).toEqual(peer);
      expect(computer.rows.find((doc) => doc.draftId !== id)).toMatchObject({
        revision: 1,
        portable: {
          content: typed("same words"),
          runSettings: { reasoningEffort: "high" },
        },
      });
      const copy = state().drafts.find((d) => d.id !== id);
      expect(copy).toMatchObject({ closed: false, workspace: { folders: [] } });
      expect(copy?.syncedGeneration).toBe(copy?.generation);
    },
  );

  it.each(["spent", "missing"])(
    "settles a view-only %s refusal without a stream frame or a retry loop",
    async (answer) => {
      negotiateComputerDraftMethods(1);
      bindLandingAdoptionHost(COMPUTER);
      const id = "deleted-off-stream";
      computer.rows = [startDraft(id, 1, "base", 10)];
      const session = await openOnComputer();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      computer.rows = [];
      if (answer === "spent") computer.tombstones.set(id, 2);
      const listed = vi.fn();
      computer.onList = listed;
      state().closeDraft(id);
      await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(computer.upsertRequests).toHaveLength(1);
      expect(computer.upsertRequests[0]).toMatchObject({
        expectedRevision: 1,
        storeId: computer.storeId,
        draft: { draftId: id, portable: { closed: true } },
      });
      expect(state().drafts).toEqual([]);
      expect(computer.rows).toEqual([]);
      expect(listed).toHaveBeenCalledOnce();
      if (answer === "missing") {
        // Without a tombstone the ID is still eligible to be listed.
        computer.rows = [startDraft(id, 2, "returned", 20)];
        const relisted = session.refresh();
        await vi.advanceTimersByTimeAsync(1000);
        await relisted;
        expect(row(id)?.content).toEqual(typed("returned"));
      }
    },
  );

  it.each(["spent", "missing"])(
    "keeps typing that overtakes a %s refusal of a close",
    async (answer) => {
      negotiateComputerDraftMethods(1);
      bindLandingAdoptionHost(COMPUTER);
      const id = "typed-during-close";
      computer.rows = [startDraft(id, 1, "base", 10)];
      const session = await openOnComputer();
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      computer.rows = [];
      if (answer === "spent") computer.tombstones.set(id, 2);
      state().closeDraft(id);
      computer.beforeSave = () => {
        computer.beforeSave = null;
        state().openDraft(id);
        state().setDraftContent(id, typed("more typing"), null);
      };
      await session.flush([id]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(row(id)).toBeUndefined();
      expect(state().drafts).toMatchObject([
        { closed: false, content: typed("more typing") },
      ]);
      expect(computer.rows).toMatchObject([
        {
          draftId: state().drafts[0].id,
          revision: 1,
          portable: { content: typed("more typing") },
        },
      ]);
    },
  );

  it.each(["close", "text edit"])(
    "honors a deletion during a conflict image read after a %s",
    async (action) => {
      negotiateComputerDraftMethods(1);
      bindLandingAdoptionHost(COMPUTER);
      const id = "deleted-during-image-read";
      computer.rows = [startDraft(id, 1, "base", 10)];
      const { session, emitFrame } = await openOnStreamingComputer({
        debounceMs: 100,
        maxWaitMs: 500,
      });
      const state = useLandingDraftStore.getState;
      state().openDraft(id);
      state().closeDraft(id);
      const incoming = startDraft(id, 2, "peer", 20);
      if (incoming.kind !== "landing") throw new Error("fixture kind");
      computer.rows = [
        {
          ...incoming,
          portable: { ...incoming.portable, blobHashes: ["a".repeat(64)] },
        },
      ];
      const images = Promise.withResolvers<void>();
      const prefetch = vi
        .spyOn(draftBlobTransport, "readDraftBlobsIntoLocalStore")
        .mockImplementationOnce(async () => {
          await images.promise;
          return new Map();
        });
      try {
        const writing = session.flush([id]);
        await settle();
        expect(prefetch).toHaveBeenCalledOnce();
        if (action === "text edit") {
          state().openDraft(id);
          state().setDraftContent(id, typed("new typing"), null);
        }
        computer.rows = [];
        computer.tombstones.set(id, 3);
        emitFrame({
          kind: "delete",
          draftId: id,
          revision: 3,
          storeSeq: 3,
          hasBinaryPayload: false,
        });
        await settle();
        images.resolve();
        await writing;
        await vi.advanceTimersByTimeAsync(1000);
        expect(row(id)).toBeUndefined();
        if (action === "close") {
          expect(state().drafts).toEqual([]);
          expect(computer.rows).toEqual([]);
        } else {
          expect(state().drafts).toMatchObject([
            { content: typed("new typing"), closed: false },
          ]);
          expect(computer.rows).toMatchObject([
            { revision: 1, portable: { content: typed("new typing") } },
          ]);
          expect(computer.rows[0].draftId).not.toBe(id);
        }
      } finally {
        images.resolve();
        prefetch.mockRestore();
      }
    },
  );

  it.each(["listed deletion", "queued close", "deleted close"])(
    "settles a conflict overtaken by a %s without another gesture",
    async (order) => {
      negotiateComputerDraftMethods(1);
      bindLandingAdoptionHost(COMPUTER);
      const id = "overtaken";
      computer.rows = [startDraft(id, 1, "base", 10)];
      const { session } = await openOnStreamingComputer({
        debounceMs: 100,
        maxWaitMs: 500,
      });
      const state = () => useLandingDraftStore.getState();
      state().openDraft(id);
      const deletion = order !== "queued close";
      if (order === "listed deletion")
        state().setDraftContent(id, typed("before delete"), null);
      else state().closeDraft(id);
      const conflict = Promise.withResolvers<void>();
      computer.answersAfter = conflict.promise;
      computer.rows = [startDraft(id, 2, "peer", 20)];
      const first = session.flush([id]);
      await settle();
      expect(computer.upsertRequests).toHaveLength(1);
      if (deletion) {
        computer.rows = [];
        computer.tombstones.set(id, 3);
      } else {
        state().openDraft(id);
        state().closeDraft(id);
      }
      const pending = deletion ? session.refresh() : session.flush([id]);
      await settle();
      conflict.resolve();
      await Promise.all([first, pending]);
      await vi.advanceTimersByTimeAsync(1000);
      if (order === "deleted close") {
        expect(computer.rows).toEqual([]);
        expect(state().drafts).toEqual([]);
        return;
      }
      if (deletion) {
        expect(computer.rows).toMatchObject([
          { revision: 1, portable: { content: typed("before delete") } },
        ]);
        expect(computer.rows[0].draftId).not.toBe(id);
      } else {
        expect(computer.rows).toMatchObject([
          {
            draftId: id,
            revision: 3,
            portable: { content: typed("peer"), closed: true },
          },
        ]);
      }
      expect(state().drafts).toHaveLength(1);
      const remaining = state().drafts[0];
      expect(remaining.syncedGeneration).toBe(remaining.generation);
    },
  );

  it.each(["folder", "settings", "target", "mode"])(
    "does not treat a draft with a %s as an empty upgrade seed",
    async (field) => {
      negotiateComputerDraftMethods(1);
      const id = "not-a-seed";
      const blank = startDraft(id, 4, "", 10);
      if (blank.kind !== "landing") throw new Error("expected landing");
      if (field === "folder")
        blank.workspace = {
          folders: ["/peer"],
          primaryPath: "/peer",
          folderInfoByPath: {},
        };
      if (field === "settings")
        blank.portable.runSettings = {
          harnessId: "claude",
          model: "sonnet-5.5",
          permissionMode: "supervised",
          reasoningEffort: "low",
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        };
      if (field === "target") blank.target.epicId = "peer";
      if (field === "mode") blank.portable.composerMode = "terminal";
      computer.rows = [blank];
      applyLandingDraftDesktopProjection({
        epicTabs: [],
        activeTabId: null,
        canvasByTabId: {},
        landingDrafts: [
          {
            id,
            content: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "laptop" }],
                },
              ],
            },
            selection: null,
            settings: null,
            workspace: null,
            closed: false,
            lastTouchedAt: 20,
            localContentEdit: true,
            mirrorHostId: COMPUTER,
          },
        ],
        activeLandingDraftId: id,
      });
      bindLandingAdoptionHost(COMPUTER);
      const session = await openOnComputer();
      await session.flush(null);
      await vi.advanceTimersByTimeAsync(1000);
      expect(computer.upsertRequests[0]).toMatchObject({ expectedRevision: 0 });
      expect(computer.rows).toMatchObject([
        blank,
        { portable: { content: typed("laptop") } },
      ]);
    },
  );

  it("keeps both texts if a listed blank is filled before the old draft saves", async () => {
    negotiateComputerDraftMethods(1);
    const id = "blank-on-upgrade";
    const blank = startDraft(id, 4, "", 10);
    const remote = startDraft(id, 5, "tablet", 30);
    computer.rows = [blank];
    computer.beforeSave = () => {
      computer.beforeSave = null;
      computer.rows = [remote];
    };
    applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [
        {
          id,
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "laptop" }],
              },
            ],
          },
          selection: null,
          settings: null,
          workspace: null,
          closed: false,
          lastTouchedAt: 20,
          localContentEdit: true,
          mirrorHostId: COMPUTER,
        },
      ],
      activeLandingDraftId: id,
    });
    bindLandingAdoptionHost(COMPUTER);
    const session = await openOnComputer();
    await session.flush(null);
    expect(computer.upsertRequests[0]).toMatchObject({
      expectedRevision: 4,
      storeId: computer.storeId,
    });
    expect(computer.rows).toMatchObject([
      remote,
      { supersedes: null, portable: { content: typed("laptop") } },
    ]);
  });

  it("captures exactly the submitted landing save, before and after its acknowledgement", async () => {
    negotiateComputerDraftMethods(1);
    const id = "capture";
    computer.rows = [startDraft(id, 1, "installed", 1)];
    const session = await openOnComputer();
    const installed = currentRow(id);
    const storeId = computer.storeId;
    expect(captureLandingSave(installed)).toEqual({
      storeId,
      expectedRevision: 1,
    });
    const reply = Promise.withResolvers<void>();
    computer.answersAfter = reply.promise;
    useLandingDraftStore.getState().setDraftContent(id, typed("next"), null);
    expect(captureLandingSave(currentRow(id))).toBeNull();
    const flush = session.flush([id]);
    await vi.waitFor(() => expect(computer.upserts).toHaveLength(1));
    const saved = computer.rows[0];
    if (saved.kind !== "landing") throw new Error("expected landing row");
    const outstanding = captureLandingSave(currentRow(id));
    expect(outstanding).toEqual({
      storeId,
      expectedRevision: 2,
      outstandingDigest: landingSaveDigest(saved),
    });
    expect(captureLandingSave(installed)).toBeNull();
    reply.resolve();
    await flush;
    const latest = currentRow(id);
    expect(captureLandingSave(latest)).toEqual({
      storeId,
      expectedRevision: 2,
    });
    expect(
      captureLandingSave({ ...latest, content: installed.content }),
    ).toBeNull();
    useAuthStore.getState().setSignedOut();
    expect(captureLandingSave(latest)).toBeNull();
  });

  it.each(["legacy", "newer", "lost", "replaced"])(
    "preserves both landing edits independently on a %s computer",
    async (scenario) => {
      negotiateComputerDraftMethods(scenario === "legacy" ? 0 : 1);
      const id = "contested";
      computer.rows = [startDraft(id, 1, "start", 1)];
      bindLandingAdoptionHost(COMPUTER);
      const session = await openOnComputer();
      const edit = (text: string) => {
        useLandingDraftStore.getState().setDraftContent(id, typed(text), null);
        return session.flush([id]);
      };
      if (scenario === "lost") {
        computer.loseNextUpsertReply = true;
        await edit("prior");
      }
      const remote = startDraft(
        id,
        scenario === "replaced" ? 1 : 2,
        "remote",
        2,
      );
      computer.rows = [remote];
      if (scenario === "replaced") computer.storeId = crypto.randomUUID();
      await edit("local");
      await vi.advanceTimersByTimeAsync(2000);
      const local = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id !== id);
      if (!local) throw new Error("missing local copy");
      expect(local).toMatchObject({
        content: typed("local"),
        supersedes: null,
      });
      useLandingDraftStore
        .getState()
        .setDraftContent(local.id, typed("local again"), null);
      await session.flush([local.id]);
      const listed = session.refresh();
      await vi.advanceTimersByTimeAsync(2000);
      await listed;
      expect(textOf(local.id)).toContain("local again");
      expect(textOf(id)).toContain("remote");
      expect(computer.rows.find((draft) => draft.draftId === id)).toEqual(
        remote,
      );
      expect(computer.deletes).toEqual([]);
      if (scenario === "legacy") expect(computer.upsertAttempts).toEqual([]);
      else
        expect(
          computer.rows.find((draft) => draft.draftId === local.id),
        ).toMatchObject({
          supersedes: null,
          portable: { content: typed("local again") },
        });
    },
  );

  it("keeps quick typing on one landing row across late and lost acknowledgements", async () => {
    negotiateComputerDraftMethods(1);
    const id = "draft-quick";
    computer.rows = [startDraft(id, 1, "initial", 1)];
    const session = await openOnComputer();
    const reply = Promise.withResolvers<void>();
    computer.answersAfter = reply.promise;
    const edit = (text: string) => {
      useLandingDraftStore.getState().setDraftContent(id, typed(text), null);
      return session.flush([id]);
    };
    const first = edit("one");
    await vi.waitFor(() => expect(computer.upserts).toHaveLength(1));
    const next = edit("one two");
    await settle();
    computer.loseNextUpsertReply = true;
    reply.resolve();
    await Promise.all([first, next]);
    await edit("three");
    await vi.advanceTimersByTimeAsync(60000);
    expect(computer.upsertRequests).toMatchObject([
      { expectedRevision: 1, storeId: computer.storeId },
      { expectedRevision: 2, storeId: computer.storeId },
      { expectedRevision: 3, storeId: computer.storeId },
    ]);
    expect(computer.rows).toMatchObject([
      { draftId: id, revision: 4, portable: { content: typed("three") } },
    ]);
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { id, hostRevision: 4 },
    ]);
  });

  it("queues the second personal checked save at the first reply's revision", async () => {
    negotiateComputerDraftMethods(1);
    const draftId = "draft-edit-race";
    computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    const firstReply = Promise.withResolvers<void>();
    computer.answersAfter = firstReply.promise;

    typeAtEnd(editor, "!");
    const firstFlush = session.flush([draftId]);
    await vi.waitFor(() => expect(computer.upserts).toHaveLength(1));
    expect(computer.upsertRequests).toHaveLength(1);

    typeAtEnd(editor, "?");
    const secondFlush = session.flush([draftId]);
    await settle();
    expect(computer.upsertRequests).toHaveLength(1);

    firstReply.resolve();
    await act(async () => {
      await Promise.all([firstFlush, secondFlush]);
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(computer.upsertRequests).toMatchObject([
      {
        expectedRevision: 1,
        draft: { portable: { content: typed("one two three!") } },
      },
      {
        expectedRevision: 2,
        draft: { portable: { content: typed("one two three!?") } },
      },
    ]);
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "one two three!",
      "one two three!?",
    ]);
    expect(computer.rows.map(COMPOSER.textOf)).toEqual(["one two three!?"]);
    expect(COMPOSER.held()).toMatchObject({
      text: "one two three!?",
      hostRevision: 3,
      unsaved: false,
    });
  });

  it("keeps every word when a new session cannot tell which store issued the missing revision", async () => {
    negotiateComputerDraftMethods(1);
    const draftId = "draft-edit-race";
    computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
    await openOnComputer();
    const editor = await mountComposer();
    releaseDraftMirrorSession(COMPUTER);
    typeAtEnd(editor, "!");
    computer.storeId = "d67085dc-ba13-4c87-889b-391e70ef1523";
    computer.rows = [];

    await act(async () => {
      await openOnComputer();
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(computer.rows.map(COMPOSER.textOf)).toEqual(["one two three!"]);
    expect(editor.state.doc.textContent).toBe("one two three!");
    expect(computer.upsertRequests).toMatchObject([
      { storeId: computer.storeId, expectedRevision: 1, draft: { draftId } },
      { storeId: computer.storeId, expectedRevision: 0, draft: { draftId } },
    ]);
  });

  it.each(["tombstone", "missing row"])(
    "keeps only local additions after a personal-host %s",
    async (deleted) => {
      negotiateComputerDraftMethods(1);
      const draftId = "draft-edit-race";
      computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
      await openOnComputer();
      const editor = await mountComposer();
      const storeId = computer.storeId;

      computer.rows = [];
      if (deleted === "tombstone") computer.tombstones.set(draftId, 2);
      typeAtEnd(editor, "!");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(editor.state.doc.textContent).toBe("!");
      const saved = COMPOSER.held();
      if (saved === null) throw new Error("the local addition was lost");
      expect(saved.draftId).not.toBe(draftId);
      expect(saved.text).toBe("!");
      expect(computer.upsertRequests[0]).toMatchObject({
        storeId,
        expectedRevision: 1,
        draft: { draftId },
      });
      expect(computer.upsertRequests.at(-1)).toMatchObject({
        storeId,
        draft: { draftId: saved.draftId, portable: { content: typed("!") } },
      });
      expect(computer.upsertRequests.at(-1)).toHaveProperty(
        "expectedRevision",
        0,
      );
    },
  );

  it.each([
    { version: 0, reason: "drafts.upsert@2.0" },
    { version: 1, reason: "no listed store ID" },
  ])(
    "sends no conditional fields to a personal host with $reason",
    async ({ version }) => {
      negotiateComputerDraftMethods(version);
      if (version === 1) computer.storeId = undefined;
      const draftId = "draft-edit-race";
      computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
      await openOnComputer();
      const editor = await mountComposer();

      typeAtEnd(editor, "!");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(editor.state.doc.textContent).toBe("one two three!");
      expect(computer.upsertRequests).toHaveLength(1);
      expect(computer.saveOptions[0]).toMatchObject({
        callerVersion: { major: 2, minor: 0 },
        fallbackWireVersions: [{ major: 1, minor: 0 }],
      });
      expect(Object.keys(computer.upsertRequests[0]).sort()).toEqual(["draft"]);
      expect(computer.upsertRequests[0]).toMatchObject({
        draft: {
          draftId,
          portable: { content: typed("one two three!") },
        },
      });
    },
  );

  it("checks the new store before reusing a personal-host revision", async () => {
    negotiateComputerDraftMethods(1);
    const draftId = "draft-edit-race";
    computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
    await openOnComputer();
    const editor = await mountComposer();
    const previous = computer.storeId;
    computer.storeId = "d67085dc-ba13-4c87-889b-391e70ef1523";
    computer.rows = [COMPOSER.document(draftId, 1, "one new two three")];

    typeAtEnd(editor, "!");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(computer.upsertRequests[0]).toMatchObject({
      storeId: previous,
      expectedRevision: 1,
    });
    expect(computer.upsertRequests.at(-1)).toMatchObject({
      storeId: computer.storeId,
      expectedRevision: 1,
    });
    expect(computer.upserts).toMatchObject([
      { portable: { content: typed("one new two three!") } },
    ]);
    expect(editor.state.doc.textContent).toBe("one new two three!");
  });

  it("marks a committed personal save clean when its lost reply is found at the listed revision", async () => {
    negotiateComputerDraftMethods(1);
    const draftId = "draft-edit-race";
    computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    computer.loseNextUpsertReply = true;

    typeAtEnd(editor, "!");
    await act(async () => {
      await session.flush([draftId]);
    });
    expect(computer.rows).toMatchObject([
      { draftId, revision: 2, portable: { content: typed("one two three!") } },
    ]);
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual(["one two three!"]);

    await act(async () => {
      await session.refresh();
    });

    expect(editor.state.doc.textContent).toBe("one two three!");
    expect(COMPOSER.held()).toMatchObject({
      text: "one two three!",
      hostRevision: 2,
      unsaved: false,
    });
    expect(session.listedDeleteWitness(draftId, 2)).not.toBeNull();
    expect(computer.upsertRequests).toHaveLength(1);
    expect(computer.upserts).toHaveLength(1);
  });

  it.each([5, 2])(
    "reconciles a dirty composer when a replacement store reuses revision %i",
    async (revision) => {
      negotiateComputerDraftMethods(1);
      const draftId = "draft-edit-race";
      computer.rows = [COMPOSER.document(draftId, revision, "one two three")];
      const session = await openOnComputer();
      const editor = await mountComposer();
      typeAtEnd(editor, "!");

      computer.storeId = "d67085dc-ba13-4c87-889b-391e70ef1523";
      computer.rows = [
        COMPOSER.document(draftId, revision, "one new two three"),
      ];
      await session.refresh();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(computer.upsertRequests[0]).toMatchObject({
        storeId: computer.storeId,
        expectedRevision: revision,
      });
      expect(computer.upserts.at(-1)).toMatchObject({
        portable: { content: typed("one new two three!") },
      });
      expect(editor.state.doc.textContent).toBe("one new two three!");
    },
  );

  it("retries a checked conflict after image prefetch throws without an unhandled rejection", async () => {
    negotiateComputerDraftMethods(1);
    const draftId = "draft-edit-race";
    computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
    await openOnComputer();
    const editor = await mountComposer();
    const incoming = COMPOSER.document(draftId, 2, "one new two three");
    if (incoming.kind !== "chat-composer") throw new Error("fixture kind");
    computer.rows = [
      {
        ...incoming,
        portable: { ...incoming.portable, blobHashes: ["a".repeat(64)] },
      },
    ];
    const prefetch = vi
      .spyOn(draftBlobTransport, "readDraftBlobsIntoLocalStore")
      .mockRejectedValueOnce(new Error("temporary image prefetch failure"))
      .mockResolvedValue(new Map());

    typeAtEnd(editor, "!");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(prefetch).toHaveBeenCalled();
    expect(computer.upsertAttempts).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(computer.upsertAttempts.length).toBeGreaterThan(1);
    expect(editor.state.doc.textContent).toBe("one new two three!");
    prefetch.mockRestore();
  });

  it.each([
    {
      label: "create hello then replace it with goodbye",
      initial: "hello",
      replacement: "goodbye",
      existing: false,
    },
    {
      label: "update one two three! then replace it with one two four",
      initial: "one two three!",
      replacement: "one two four",
      existing: true,
    },
  ])(
    "does not restore text from a lost save reply when the user replaces it: $label",
    async ({ initial, replacement, existing }) => {
      negotiateComputerDraftMethods(1);
      const draftId = "draft-edit-race";
      if (existing)
        computer.rows = [COMPOSER.document(draftId, 1, "one two three")];
      await openOnComputer();
      const editor = await mountComposer();
      computer.loseNextUpsertReply = true;
      if (existing) typeAtEnd(editor, "!");
      else
        act(() => {
          editor.commands.setContent(initial);
        });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(computer.rows.map(COMPOSER.textOf)).toEqual([initial]);

      act(() => {
        editor.commands.setContent(replacement);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });

      expect(editor.state.doc.textContent).toBe(replacement);
      expect(computer.rows.map(COMPOSER.textOf)).toEqual([replacement]);
    },
  );

  async function openEditor() {
    cloud.put(COMPOSER.document("draft-edit-race", 1, "one two three"));
    const session = await openInCloud();
    const editor = await mountComposer();
    expect(editor.state.doc.textContent).toBe("one two three");
    return { editor, session };
  }

  it.each([
    { label: "the list is already in flight", typeBeforeList: false },
    { label: "before the list is requested", typeBeforeList: true },
  ])(
    "merges a keystroke with B's draft when $label",
    async ({ typeBeforeList }) => {
      const { editor, session } = await openEditor();
      const listed = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      cloud.handlers.list = async (request) => {
        listed.resolve();
        await answer.promise;
        return cloud.serve.list(request);
      };

      if (typeBeforeList) {
        cloud.put(COMPOSER.document("draft-edit-race", 2, "one new two three"));
        typeAtEnd(editor, "!");
      }
      const refresh = session.refresh();
      await listed.promise;
      if (!typeBeforeList) {
        cloud.put(COMPOSER.document("draft-edit-race", 2, "one new two three"));
        typeAtEnd(editor, "!");
      }
      answer.resolve();
      await act(async () => {
        await refresh;
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(editor.state.doc.textContent).toBe("one new two three!");
      const stored = cloud.document("draft-edit-race");
      if (stored === null) throw new Error("the cloud lost the composer draft");
      expect(COMPOSER.textOf(stored)).toBe("one new two three!");
      expect(cloud.saves.map((save) => COMPOSER.textOf(save.draft))).toEqual([
        "one new two three!",
      ]);

      const savedCount = cloud.saves.length;
      await act(async () => {
        await session.refresh();
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(editor.state.doc.textContent).toBe("one new two three!");
      expect(cloud.saves).toHaveLength(savedCount);
    },
  );

  it("merges B's text returned by a cloud save conflict with the editor's keystroke", async () => {
    const { editor } = await openEditor();
    const answer = Promise.withResolvers<void>();
    cloud.handlers.save = async (request) => {
      await answer.promise;
      return cloud.serve.save(request);
    };

    typeAtEnd(editor, "!");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(cloud.saves.map((save) => COMPOSER.textOf(save.draft))).toEqual([
      "one two three!",
    ]);
    cloud.put(COMPOSER.document("draft-edit-race", 2, "one new two three"));
    answer.resolve();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(editor.state.doc.textContent).toBe("one new two three!");
    const stored = cloud.document("draft-edit-race");
    if (stored === null) throw new Error("the cloud lost the composer draft");
    expect(COMPOSER.textOf(stored)).toBe("one new two three!");
  });

  it("keeps a shared word replacement once beside the local extra word", async () => {
    const draftId = "draft-edit-race";
    cloud.put(COMPOSER.document(draftId, 1, "start fox end"));
    const session = await openInCloud();
    const editor = await mountComposer();
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText("wolf new", 7, 10));
    });

    cloud.put(COMPOSER.document(draftId, 2, "start wolf end"));
    await act(async () => {
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(editor.state.doc.textContent).toBe("start wolf new end");
    const stored = cloud.document(draftId);
    if (stored === null) throw new Error("the cloud lost the composer draft");
    expect(COMPOSER.textOf(stored)).toBe("start wolf new end");
  });
  it("finishes the open word before installing the new draft and keeps its image rooted", async () => {
    const { editor, session } = await openEditor();
    const imageWrite = startImageWrite();
    const imageBytes = new Uint8Array([19, 23, 29, 31]);
    const hash = await imageWrite
      .put(imageBytes)
      .finally(() => imageWrite.end());
    const listed = COMPOSER.document("draft-edit-race", 2, "one new two three");
    if (listed.kind !== "chat-composer") {
      throw new Error("expected the listed draft to be a chat composer");
    }
    cloud.put({
      ...listed,
      portable: {
        ...listed.portable,
        blobHashes: [hash],
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "one new two three" },
                {
                  type: "imageAttachment",
                  attrs: {
                    id: "image-b",
                    hash,
                    fileName: "local.png",
                    mimeType: "image/png",
                    size: imageBytes.byteLength,
                  },
                },
              ],
            },
          ],
        },
      },
    });

    editor.view.dom.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    expect(editor.view.composing).toBe(true);
    typeAtEnd(editor, "好");
    await act(async () => {
      await session.refresh();
    });
    expect(editor.state.doc.textContent).toBe("one two three好");
    expect(cloud.saves).toEqual([]);
    releaseSession(hash);
    await reconcile();
    expect(Array.from((await getImageBytes(hash)) ?? [])).toEqual(
      Array.from(imageBytes),
    );
    expect(pendingIngestImageHashRoots()).toContain(hash);

    typeAtEnd(editor, "吗");
    await act(async () => {
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(editor.state.doc.textContent).toBe("one new two three好吗");
    expect(JSON.stringify(editor.getJSON())).toContain(hash);
    expect(pendingIngestImageHashRoots()).not.toContain(hash);
    expect(cloud.saves).toMatchObject([
      {
        draft: {
          portable: {
            blobHashes: [hash],
            content: {
              content: [
                {
                  content: [
                    { text: "one new two three" },
                    { type: "imageAttachment", attrs: { hash } },
                    { text: "好吗" },
                  ],
                },
              ],
            },
          },
        },
      },
    ]);
  });

  it("converges the same personal-host correction without saving, then keeps B's addition beside A's keystroke", async () => {
    const draftId = "draft-edit-race";
    negotiateDraftDeleteVersions(COMPUTER, SUPPORTED_DELETE_VERSIONS);
    computer.rows = [COMPOSER.document(draftId, 1, "fix teh bug")];
    const session = await openOnComputer();
    const editor = await mountComposer();

    act(() => {
      editor.view.dispatch(editor.state.tr.insertText("the", 5, 8));
    });
    computer.rows = [COMPOSER.document(draftId, 2, "fix the bug")];
    await act(async () => {
      await session.refresh();
    });
    expect(editor.state.doc.textContent).toBe("fix the bug");
    expect(computer.upserts).toEqual([]);
    expect(COMPOSER.held()).toMatchObject({
      text: "fix the bug",
      unsaved: false,
    });

    expect(session.listedDeleteWitness(draftId, 2)).not.toBeNull();
    computer.rows = [COMPOSER.document(draftId, 3, "fix the bug tomorrow")];
    typeAtEnd(editor, "!");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("fix the bug tomorrow!");
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "fix the bug tomorrow!",
    ]);
  });

  it("does not resurrect a cancelled composition when the cloud removed its row", async () => {
    const { editor, session } = await openEditor();
    editor.view.dom.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    cloud.remove("draft-edit-race");
    await act(async () => {
      await session.refresh();
    });
    expect(cloud.saves).toEqual([]);

    await act(async () => {
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("");
    expect(cloud.saves).toEqual([]);
  });

  it("installs revision 3 after a cancelled composition instead of resaving revision 2", async () => {
    const { editor, session } = await openEditor();
    typeAtEnd(editor, "!");
    editor.view.dom.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    cloud.put(COMPOSER.document("draft-edit-race", 2, "one new two three"));
    await act(async () => {
      await session.refresh();
    });
    cloud.put(COMPOSER.document("draft-edit-race", 3, "one newer two three"));
    await act(async () => {
      await session.refresh();
    });
    expect(editor.state.doc.textContent).toBe("one two three!");
    expect(cloud.saves).toHaveLength(0);
    await act(async () => {
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("one newer two three!");
    expect(cloud.saves.map(({ draft }) => COMPOSER.textOf(draft))).toEqual([
      "one newer two three!",
    ]);
  });

  it.each([
    {
      base: "fix teh bug",
      local: "fix the bug",
      saved: "fix the bug",
      visible: "fix the bug",
      block: null,
    },
    {
      base: "see you Monday",
      local: "see you Tuesday",
      saved: null,
      visible: "Tuesday",
      block: null,
    },
    {
      base: "fix server",
      local: "fix worker",
      saved: null,
      visible: "worker",
      block: null,
    },
    {
      base: "cat middle end",
      local: "cat middle ending",
      saved: "dog middle end",
      visible: "dog middle ending",
      block: null,
    },
    {
      base: "sent code",
      local: "unsent paragraph",
      saved: null,
      visible: "unsent paragraph",
      block: "codeBlock",
    },
    {
      base: "sent list",
      local: "also tests",
      saved: null,
      visible: "also tests",
      block: "bulletList",
    },
  ])(
    "shows $visible when $base became $local here and $saved elsewhere",
    async ({ base, local, saved, visible, block }) => {
      const id = "draft-edit-race";
      const document = COMPOSER.document(id, 1, base);
      if (document.kind !== "chat-composer")
        throw new Error("expected a chat draft");
      const rich =
        block === "codeBlock"
          ? {
              type: "codeBlock",
              attrs: { language: null },
              content: [{ type: "text", text: base }],
            }
          : {
              type: "bulletList",
              content: [{ type: "listItem", content: typed(base).content }],
            };
      const content = block
        ? { type: "doc", content: [rich, { type: "paragraph" }] }
        : typed(base);
      cloud.put({ ...document, portable: { ...document.portable, content } });
      const session = await openInCloud();
      const editor = await mountComposer();
      expect(editor.state.doc.textContent).toBe(base);
      act(() => {
        if (block)
          editor.commands.insertContentAt(
            editor.state.doc.content.size - 1,
            local,
          );
        else
          editor.view.dispatch(
            editor.state.tr.insertText(
              local,
              1,
              editor.state.doc.content.size - 1,
            ),
          );
        editor.commands.setTextSelection(1);
      });
      if (saved === null) cloud.remove(id);
      else cloud.put(COMPOSER.document(id, 2, saved));
      await act(async () => {
        await session.refresh();
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(editor.state.doc.textContent).toBe(visible);
      if (saved !== null) expect(editor.state.selection.from).toBe(1);
      expect(cloud.saves.map(({ draft }) => COMPOSER.textOf(draft))).toEqual(
        saved === visible ? [] : [visible],
      );
    },
  );

  it("checks again when typing resumes without reopening the chat", async () => {
    computer.rows = [COMPOSER.document("draft-edit-race", 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    typeAtEnd(editor, "!");
    await act(async () => {
      await session.flush(["draft-edit-race"]);
    });
    expect(COMPOSER.held()).toMatchObject({ hostRevision: 2, unsaved: false });
    computer.rows = [
      COMPOSER.document("draft-edit-race", 3, "one new two three!"),
    ];
    typeAtEnd(editor, "?");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(editor.state.doc.textContent).toBe("one new two three!?");
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "one two three!",
      "one new two three!?",
    ]);
  });

  it("uses the acknowledged edit as the base when the next listing arrived first", async () => {
    const id = "draft-edit-race";
    computer.rows = [COMPOSER.document(id, 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    const reply = Promise.withResolvers<void>();
    computer.answersAfter = reply.promise;
    typeAtEnd(editor, "!");
    const saving = session.flush([id]);
    await vi.waitFor(() => expect(computer.upserts).toHaveLength(1));
    typeAtEnd(editor, "?");
    computer.rows = [COMPOSER.document(id, 3, "one two three.")];
    await act(async () => {
      const listed = Promise.withResolvers<void>();
      const stop = subscribeDraftMirrorSessions(listed.resolve);
      const refresh = session.refresh();
      await listed.promise;
      stop();
      reply.resolve();
      await Promise.all([saving, refresh]);
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(editor.state.doc.textContent).toBe("one two three.?");
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "one two three!",
      "one two three.?",
    ]);
  });
  it("removes the acknowledged text but keeps typing done during the save", async () => {
    const { editor, session } = await openEditor();
    const sent = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    cloud.handlers.save = async (request) => {
      const reply = cloud.serve.save(request);
      sent.resolve();
      await answer.promise;
      return reply;
    };
    typeAtEnd(editor, "!");
    const saving = session.flush(["draft-edit-race"]);
    await sent.promise;
    typeAtEnd(editor, "?");
    cloud.remove("draft-edit-race");
    answer.resolve();
    await act(async () => {
      await saving;
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(editor.state.doc.textContent).toBe("?");
    expect(cloud.saves.map(({ draft }) => COMPOSER.textOf(draft))).toEqual([
      "one two three!",
      "?",
    ]);
  });

  it("keeps just what was typed after another device sent the draft", async () => {
    const { editor, session } = await openEditor();
    cloud.remove("draft-edit-race");
    typeAtEnd(editor, "!");
    await act(async () => {
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("!");
    expect(cloud.document("draft-edit-race")).toBeNull();
    expect(cloud.saves.map(({ draft }) => COMPOSER.textOf(draft))).toEqual([
      "!",
    ]);
  });

  it("waits for a personal-computer list before its first save", async () => {
    computer.rows = [COMPOSER.document("draft-edit-race", 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    const listed = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    computer.onList = listed.resolve;
    computer.listAnswersAfter = answer.promise;

    const refresh = session.refresh();
    await listed.promise;
    computer.rows = [
      COMPOSER.document("draft-edit-race", 2, "one new two three"),
    ];
    typeAtEnd(editor, "!");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(computer.upserts).toEqual([]);

    answer.resolve();
    await act(async () => {
      await refresh;
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("one new two three!");
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "one new two three!",
    ]);
  });

  it("keeps typing local until a failed personal list succeeds", async () => {
    computer.rows = [COMPOSER.document("draft-edit-race", 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    computer.rows = [
      COMPOSER.document("draft-edit-race", 2, "one new two three"),
    ];
    computer.onList = () => {
      throw new Error("offline");
    };
    typeAtEnd(editor, "!");
    await act(async () => {
      await session.flush(["draft-edit-race"]);
    });
    expect(computer.upsertAttempts).toEqual([]);
    expect(COMPOSER.held()).toMatchObject({
      text: "one two three!",
      unsaved: true,
    });
    computer.onList = null;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("one new two three!");
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "one new two three!",
    ]);
  });

  it("reads B before a first personal-computer save, keeps the edit on failure, then saves it later", async () => {
    computer.rows = [COMPOSER.document("draft-edit-race", 1, "one two three")];
    const session = await openOnComputer();
    const editor = await mountComposer();
    computer.refusesUpserts = true;
    computer.rows = [
      COMPOSER.document("draft-edit-race", 2, "one new two three"),
    ];
    const listed = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    computer.onList = listed.resolve;
    computer.listAnswersAfter = answer.promise;

    typeAtEnd(editor, "!");
    await act(async () => {
      await settle();
    });
    await listed.promise;
    expect(computer.upserts).toEqual([]);
    answer.resolve();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(editor.state.doc.textContent).toBe("one new two three!");
    expect(COMPOSER.held()).toMatchObject({
      text: "one new two three!",
      unsaved: true,
    });
    expect(computer.upsertAttempts.map(COMPOSER.textOf)).toContain(
      "one new two three!",
    );

    computer.refusesUpserts = false;
    await act(async () => {
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(editor.state.doc.textContent).toBe("one new two three!");
    expect(computer.upserts.map(COMPOSER.textOf)).toEqual([
      "one new two three!",
    ]);
    expect(COMPOSER.held()).toMatchObject({
      text: "one new two three!",
      unsaved: false,
    });
  });
});

describe("an unsaved edit of a draft that is not open here", () => {
  function close(): void {
    unbindComposerDraftHost(RIG_ADDRESS, COMPUTER);
    unbindNewChatDraftHost(RIG_ADDRESS.epicId, COMPUTER);
  }

  /** Types into the draft and closes its chat or dialog before it is saved. */
  function typeAndClose(rig: DraftKindRig): void {
    rig.type(COMPUTER, "older, typed here");
    close();
  }

  /** Types more while the first save is unanswered, then closes. */
  async function typeOnAndClose(
    rig: DraftKindRig,
    answer: () => void,
  ): Promise<void> {
    rig.type(COMPUTER, "part one");
    await settle();
    rig.type(COMPUTER, "part one and two");
    close();
    close();
    answer();
    await vi.advanceTimersByTimeAsync(60_000);
  }

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text the cloud lists, until it is open: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      const session = await openInCloud();
      typeAndClose(rig);
      cloud.put(rig.document("draft-old", 4, "newer"));
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(cloud.saves).toEqual([]);
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });

      rig.type(COMPUTER, "typed once open");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(rig.held()).toMatchObject({
        text: rig === COMPOSER ? "newer typed once open" : "typed once open",
        hostRevision: 5,
        unsaved: false,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text a refused save finds in the cloud: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      typeAndClose(rig);
      cloud.put(rig.document("draft-old", 4, "newer"));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(cloud.saves.map((save) => save.draft.revision)).toEqual([1]);
      expect(cloud.document("draft-old")).toMatchObject({ revision: 4 });
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text when it closes while the refused save is in flight: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      const answered = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        await answered.promise;
        return cloud.serve.save(request);
      };
      rig.type(COMPUTER, "older, typed here");
      await settle();
      expect(cloud.saves).toHaveLength(1);
      close();
      cloud.put(rig.document("draft-old", 4, "newer"));
      answered.resolve();
      await vi.advanceTimersByTimeAsync(60_000);

      const stored = cloud.document("draft-old");
      if (stored === null) throw new Error("the cloud lost the draft");
      expect(stored.revision).toBe(4);
      expect(rig.textOf(stored)).toBe("newer");
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text on a person's own computer: $name",
    async (rig) => {
      computer.rows = [rig.document("draft-old", 1, "first")];
      const session = await openOnComputer();
      typeAndClose(rig);
      computer.rows = [rig.document("draft-old", 4, "newer")];
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(computer.upserts).toEqual([]);
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });
    },
  );

  it("waits to copy a dirty spent new-chat draft until its dialog opens", async () => {
    const draftId = "draft-old";
    cloud.put(NEW_CHAT.document(draftId, 1, "first"));
    const session = await openInCloud();
    NEW_CHAT.type(COMPUTER, "typed while open");
    close();
    cloud.remove(draftId);
    await session.refresh();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.saves).toEqual([]);
    expect(NEW_CHAT.held()).toMatchObject({
      draftId,
      text: "typed while open",
      unsaved: true,
    });

    NEW_CHAT.type(COMPUTER, "typed while open");
    await vi.advanceTimersByTimeAsync(60_000);

    const copied = NEW_CHAT.held();
    if (copied === null) throw new Error("the dialog draft was lost");
    expect(copied.draftId).not.toBe(draftId);
    expect(copied).toMatchObject({ text: "typed while open", unsaved: false });
    expect(cloud.saves.map(({ draft }) => draft.draftId)).toEqual([
      draftId,
      copied.draftId,
    ]);
    const stored = cloud.document(copied.draftId);
    if (stored === null) throw new Error("the copied draft was not saved");
    expect(stored.revision).toBe(1);
    expect(NEW_CHAT.textOf(stored)).toBe("typed while open");
  });

  /** Another device's save reaches the computer, and its stream says so. */
  function saveElsewhere(
    rig: DraftKindRig,
    emitFrame: (frame: StreamFrameEnvelope) => void,
  ): void {
    const draft = rig.document("draft-old", 4, "newer");
    computer.rows = [draft];
    emitFrame({
      kind: "upsert",
      draftId: draft.draftId,
      revision: draft.revision,
      storeSeq: 1,
      draft,
      hasBinaryPayload: false,
    });
  }

  it.each([COMPOSER, NEW_CHAT])(
    "leaves newer text the computer streams before the first save: $name",
    async (rig) => {
      computer.rows = [rig.document("draft-old", 1, "first")];
      const { emitFrame } = await openOnStreamingComputer(immediateWrites);
      typeAndClose(rig);
      saveElsewhere(rig, emitFrame);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(computer.upserts).toEqual([]);
      expect(computer.rows.map(rig.textOf)).toEqual(["newer"]);
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "leaves newer text the computer streams while a second save waits: $name",
    async (rig) => {
      computer.rows = [rig.document("draft-old", 1, "first")];
      const { emitFrame } = await openOnStreamingComputer(immediateWrites);
      const answered = Promise.withResolvers<void>();
      computer.answersAfter = answered.promise;
      rig.type(COMPUTER, "part one");
      await settle();
      rig.type(COMPUTER, "part one and two");
      close();
      close();
      await settle();
      saveElsewhere(rig, emitFrame);
      answered.resolve();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(computer.upserts.map(rig.textOf)).toEqual(["part one"]);
      expect(computer.rows.map(rig.textOf)).toEqual(["newer"]);
      expect(rig.held()).toMatchObject({
        text: "part one and two",
        unsaved: true,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "is saved after this device's own save in the cloud: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      const answered = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        const answer = cloud.serve.save(request);
        await answered.promise;
        return answer;
      };
      await typeOnAndClose(rig, answered.resolve);

      const saved = cloud.document("draft-old");
      if (saved === null) throw new Error("the cloud lost the draft");
      expect(rig.textOf(saved)).toBe("part one and two");
      expect(rig.held()).toMatchObject({ unsaved: false });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "is saved after this device's own save on a person's computer: $name",
    async (rig) => {
      computer.rows = [rig.document("draft-old", 1, "first")];
      await openOnComputer();
      const answered = Promise.withResolvers<void>();
      computer.answersAfter = answered.promise;
      await typeOnAndClose(rig, answered.resolve);

      expect(computer.upserts.map(rig.textOf)).toEqual([
        "part one",
        "part one and two",
      ]);
      expect(rig.held()).toMatchObject({ unsaved: false });
    },
  );
});

describe("a save the cloud answers after its session was closed", () => {
  it.each([COMPOSER, NEW_CHAT])(
    "makes no copy of a draft whose id is spent: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      const answered = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        await answered.promise;
        return cloud.serve.save(request);
      };
      rig.type(COMPUTER, "typed here");
      await settle();
      expect(cloud.saves).toHaveLength(1);
      cloud.remove("draft-old");
      releaseDraftMirrorSession(COMPUTER);
      answered.resolve();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(rig.held()).toMatchObject({
        draftId: "draft-old",
        text: "typed here",
      });
    },
  );
});

describe("a question's cleared answers in the cloud", () => {
  /** Answers the question, and the cloud stores it as revision 1. */
  async function answerAndSave() {
    const session = await openInCloud();
    const draftId = QUESTION.type(COMPUTER, "answered here");
    await settle();
    expect(cloud.document(draftId)).toMatchObject({ revision: 1 });
    return { session, draftId };
  }

  it("keeps the answers another device saved since", async () => {
    const { session, draftId } = await answerAndSave();
    cloud.put(QUESTION.document(draftId, 2, "answered elsewhere"));

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    await session.refresh();

    const stored = cloud.document(draftId);
    if (stored === null) throw new Error("the newer answers were removed");
    expect(stored.revision).toBe(2);
    expect(QUESTION.textOf(stored)).toBe("answered elsewhere");
    // Kept there, so it comes back here.
    expect(QUESTION.held()).toMatchObject({
      text: "answered elsewhere",
      hostRevision: 2,
    });
  });

  it("deletes them at the revision it last held when nothing is newer", async () => {
    const { draftId } = await answerAndSave();

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    expect(cloud.document(draftId)).toBeNull();
  });

  it("sends a failed delete again at the revision it last held", async () => {
    const { draftId } = await answerAndSave();
    cloud.handlers.delete = () => {
      cloud.handlers.delete = cloud.serve.delete;
      throw draftRpcError("RPC_ERROR", "drafts.deleteForHost");
    };

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await settle();
    expect(cloud.document(draftId)).toMatchObject({ revision: 1 });
    // The next listing still shows the draft, so the delete is sent again.
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([
      { draftId, expectedRevision: 1 },
      { draftId, expectedRevision: 1 },
    ]);
    expect(cloud.document(draftId)).toBeNull();
  });

  it("deletes at its installed revision, not an uninstalled listing revision, when dirty", async () => {
    const { session, draftId } = await answerAndSave();
    cloud.handlers.save = () => {
      throw draftRpcError("RPC_ERROR", "drafts.saveForHost");
    };
    QUESTION.type(COMPUTER, "unsaved local edit");
    await settle();

    cloud.put(QUESTION.document(draftId, 2, "answered elsewhere"));
    await session.refresh();

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    await session.refresh();

    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    const stored = cloud.document(draftId);
    if (stored === null) throw new Error("the newer answers were removed");
    expect(stored.revision).toBe(2);
    expect(QUESTION.textOf(stored)).toBe("answered elsewhere");
    expect(QUESTION.held()).toMatchObject({
      text: "answered elsewhere",
      hostRevision: 2,
    });
  });

  it("keeps another device's newer answers after a save conflict and listing before clearing", async () => {
    const { session, draftId } = await answerAndSave();
    cloud.put(QUESTION.document(draftId, 2, "answered elsewhere"));
    let saves = 0;
    cloud.handlers.save = (request) => {
      saves += 1;
      if (saves === 1) return cloud.serve.save(request);
      throw draftRpcError("RPC_ERROR", "drafts.saveForHost");
    };
    QUESTION.type(COMPUTER, "unsaved local edit");
    await settle();
    expect(QUESTION.held()).toMatchObject({ hostRevision: 2 });

    const listedHeld: Array<readonly { draftId: string; revision: number }[]> =
      [];
    cloud.handlers.list = (request) => {
      listedHeld.push(request.held);
      return cloud.serve.list(request);
    };
    await session.refresh();
    cloud.handlers.list = cloud.serve.list;

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    await session.refresh();

    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    const stored = cloud.document(draftId);
    if (stored === null) throw new Error("the newer answers were removed");
    expect(stored.revision).toBe(2);
    expect(QUESTION.textOf(stored)).toBe("answered elsewhere");
    expect(QUESTION.held()).toMatchObject({
      text: "answered elsewhere",
      hostRevision: 2,
    });
    expect(listedHeld).toEqual([[{ draftId, revision: 1 }]]);
  });

  /** Answers, saves rev 1, puts rev 2 elsewhere, then hits a save conflict. */
  async function answerAndConflict(): Promise<string> {
    const { draftId } = await answerAndSave();
    cloud.put(QUESTION.document(draftId, 2, "answered elsewhere"));
    let saves = 0;
    cloud.handlers.save = (request) => {
      saves += 1;
      if (saves === 1) return cloud.serve.save(request);
      throw draftRpcError("RPC_ERROR", "drafts.saveForHost");
    };
    QUESTION.type(COMPUTER, "unsaved local edit");
    await settle();
    return draftId;
  }

  function expectKeptCloudAnswers(draftId: string): void {
    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    const stored = cloud.document(draftId);
    if (stored === null) throw new Error("the newer answers were removed");
    expect(stored.revision).toBe(2);
    expect(QUESTION.textOf(stored)).toBe("answered elsewhere");
    expect(QUESTION.held()).toMatchObject({
      text: "answered elsewhere",
      hostRevision: 2,
    });
  }

  it("deletes at the stored revision when cleared before the first cloud listing finishes", async () => {
    const { draftId } = await answerAndSave();
    releaseDraftMirrorSession(COMPUTER);

    const firstList = Promise.withResolvers<void>();
    cloud.handlers.list = async (request) => {
      await firstList.promise;
      return cloud.serve.list(request);
    };
    acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: cloud.client,
      streamClient: null,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await settle();
    firstList.resolve();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    expect(cloud.document(draftId)).toBeNull();
  });

  it("keeps another device's newer answers when cleared before listing after a session restart following a save conflict", async () => {
    const draftId = await answerAndConflict();
    QUESTION.type(COMPUTER, "second unsaved local edit");
    await settle();
    expect(QUESTION.held()).toMatchObject({ hostRevision: 2 });

    releaseDraftMirrorSession(COMPUTER);
    rehydrateInterviewDraftsFromStorage();

    const firstList = Promise.withResolvers<void>();
    cloud.handlers.list = async (request) => {
      await firstList.promise;
      return cloud.serve.list(request);
    };
    acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: cloud.client,
      streamClient: null,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await settle();
    firstList.resolve();
    await vi.advanceTimersByTimeAsync(60_000);

    expectKeptCloudAnswers(draftId);
  });

  it("keeps another device's newer answers when cleared after listing on a restarted session following a save conflict", async () => {
    const draftId = await answerAndConflict();

    releaseDraftMirrorSession(COMPUTER);
    rehydrateInterviewDraftsFromStorage();

    const firstListed = Promise.withResolvers<void>();
    const listedHeld: Array<readonly { draftId: string; revision: number }[]> =
      [];
    cloud.handlers.list = (request) => {
      listedHeld.push(request.held);
      try {
        return cloud.serve.list(request);
      } finally {
        firstListed.resolve();
      }
    };
    const reopened = acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: cloud.client,
      streamClient: null,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await firstListed.promise;
    await settle();
    cloud.handlers.list = cloud.serve.list;

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    await reopened.refresh();

    expectKeptCloudAnswers(draftId);
    expect(listedHeld).toEqual([[{ draftId, revision: 1 }]]);
  });

  it("does not delete revision 1 saved elsewhere after a failed first save, and installs it on the next listing", async () => {
    const session = await openInCloud();
    cloud.handlers.save = () => {
      throw draftRpcError("RPC_ERROR", "drafts.saveForHost");
    };

    const draftId = QUESTION.type(COMPUTER, "local first answer");
    await settle();
    cloud.put(QUESTION.document(draftId, 1, "answered elsewhere"));

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([]);
    const stored = cloud.document(draftId);
    if (stored === null)
      throw new Error("the other device's answers were removed");
    expect(stored.revision).toBe(1);
    expect(QUESTION.textOf(stored)).toBe("answered elsewhere");

    await session.refresh();
    expect(QUESTION.held()).toMatchObject({
      text: "answered elsewhere",
      hostRevision: 1,
    });

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    expect(cloud.document(draftId)).toBeNull();
  });

  it("restores a lost-answer first save on the next listing in the same session so a second clear deletes it", async () => {
    const session = await openInCloud();
    cloud.handlers.save = (request) => {
      cloud.serve.save(request);
      throw draftRpcError("RPC_ERROR", "drafts.saveForHost");
    };

    const draftId = QUESTION.type(COMPUTER, "first answer");
    await settle();

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([]);
    expect(cloud.document(draftId)).toMatchObject({ revision: 1 });

    await session.refresh();
    expect(QUESTION.held()).toMatchObject({
      text: "first answer",
      hostRevision: 1,
    });

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    expect(cloud.document(draftId)).toBeNull();
  });
});

describe("a question's cleared answers on a personal computer", () => {
  it("uses drafts.delete rather than drafts.deleteChecked even with storeId and deleteChecked negotiated", async () => {
    negotiateDraftDeleteVersions(COMPUTER, SUPPORTED_DELETE_VERSIONS);
    const session = await openOnComputer();
    const draftId = QUESTION.type(COMPUTER, "answered on computer");
    await settle();

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await settle();
    await session.refresh();

    expect(computer.checkedDeletes).toEqual([]);
    expect(computer.deletes).toContain(draftId);
    expect(QUESTION.held()).toBeNull();
  });
});

describe("a cloud save conflict on a text whose page is gone", () => {
  let locks: FakeWebLocks;

  beforeEach(() => {
    locks = installFakeWebLocks();
  });

  afterEach(() => {
    setWebApp(false);
    locks.releaseAll();
    locks.restore();
  });

  it("keeps another device's text that arrives between the question and the save", async () => {
    cloud.put(COMPOSER.document("draft-old", 1, "first"));
    await openInCloud();
    // Saved by a page that names no author.
    COMPOSER.type(COMPUTER, "typed here");
    setWebApp(true);
    cloud.handlers.save = (request) => {
      cloud.handlers.save = (again) => cloud.serve.save(again);
      cloud.put(COMPOSER.document("draft-old", 2, "from the phone"));
      return cloud.serve.save(request);
    };
    await vi.advanceTimersByTimeAsync(60_000);

    const text = JSON.stringify(cloud.document("draft-old")?.portable);
    expect(text).toContain("from the phone");
    expect(text).toContain("typed here");
    expect(COMPOSER.held()).toMatchObject({ unsaved: false });
  });
});

describe("a cloud save conflict after the draft left this host", () => {
  it("does not renumber the draft when it is no longer collected for this host", async () => {
    cloud.put(COMPOSER.document("draft-moved-away", 1, "cloud"));
    await openInCloud();

    const answered = Promise.withResolvers<void>();
    cloud.handlers.save = async (request) => {
      await answered.promise;
      return cloud.serve.save(request);
    };
    COMPOSER.type(COMPUTER, "local edit");
    await settle();

    unbindComposerDraftHost(RIG_ADDRESS, COMPUTER);
    bindComposerDraftHost(RIG_ADDRESS, "host-other");
    cloud.put(COMPOSER.document("draft-moved-away", 2, "newer"));
    answered.resolve();
    await settle();

    expect(COMPOSER.held()).toMatchObject({ hostRevision: 1 });
  });
});
