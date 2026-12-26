import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  collectDraftMirrorDirtyWrites,
  resetDraftMirrorCoordinatorForTests,
  submitComposerDraft,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  composerDocument,
  interviewDocument,
  listDrafts,
  newChatDocument,
  OWNER_HOST_ID,
  seedComposerRow,
  siblingComposerEdit,
  stashEntryDocument,
  storedInterview,
  typed,
  savedDraftEntries,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { pendingIngestImageHashRoots } from "@/lib/composer/pending-ingest-image-roots";
import { pendingPhoneDraftWrite } from "@/lib/persist/phone-draft-commits";
import { appLogger } from "@/lib/logger";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  STORE_KEYS,
  persistKey,
  recordMapStorageKey,
} from "@/lib/persist/keys";
import {
  applyComposerHostDocument,
  composerDraftRememberSynced,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useInterviewDraftStore } from "@/stores/composer/interview-draft-store";

const landingGate = vi.hoisted(() => ({
  held: null as { readonly polled: PromiseWithResolvers<void> } | null,
}));

vi.mock("@/lib/composer/landing-image-gc", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/composer/landing-image-gc")>();
  return {
    ...original,
    landingDraftsReady: () => {
      if (landingGate.held === null) return original.landingDraftsReady();
      landingGate.held.polled.resolve();
      return false;
    },
  };
});

const HOST_ID = OWNER_HOST_ID;
const OTHER_HOST_ID = "host-other";
const ADDRESS = { epicId: "epic-delete", chatId: "chat-delete" };
const KEY = chatDraftKey(ADDRESS);
const COMPOSER_KEY = recordMapStorageKey(
  persistKey(STORE_KEYS.composerDraftByTask),
  "user-1",
);

function writesTo(
  setItem: { readonly mock: { readonly calls: ReadonlyArray<unknown[]> } },
  key: string,
): number {
  return setItem.mock.calls.filter(
    (call) =>
      typeof call[0] === "string" &&
      call[0].startsWith(key + ":records:") &&
      !call[0].startsWith(recordMapStorageKey(key, '["pending",')),
  ).length;
}

interface HostLog {
  lists: number;
  deletes: number;
  readonly resumed: PromiseWithResolvers<string>;
  readonly upserts: DraftWrite[];
  /** When set, `drafts.delete` parks until it resolves. */
  deleteGate: Promise<void> | null;
  readonly deleteRequested: PromiseWithResolvers<void>;
  /** The revision the host last gave each id; an upsert is answered one above. */
  readonly revisions: Map<string, number>;
  /** What the host lists: its rows and its tombstones. */
  rows: DraftDocument[];
  tombstones: Array<{ readonly draftId: string; readonly revision: number }>;
  /** When set, `drafts.readBlob` parks until `release`, then finds nothing. */
  blob: ParkedBlobReads | null;
}

interface ParkedBlobReads {
  readonly requested: Promise<void>;
  readonly release: () => void;
  readonly read: () => Promise<{ ok: false; reason: "missing" }>;
}

/** The reads a test parked and has not released: `afterEach` frees them. */
const parkedReads: Array<() => void> = [];

function parkBlobReads(): ParkedBlobReads {
  const gate = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  parkedReads.push(gate.resolve);
  return {
    requested: requested.promise,
    release: gate.resolve,
    read: () => {
      requested.resolve();
      return gate.promise.then(() => ({
        ok: false as const,
        reason: "missing" as const,
      }));
    },
  };
}

function hostLog(): HostLog {
  return {
    lists: 0,
    deletes: 0,
    resumed: Promise.withResolvers<string>(),
    upserts: [],
    revisions: new Map(),
    deleteGate: null,
    deleteRequested: Promise.withResolvers<void>(),
    rows: [],
    tombstones: [],
    blob: null,
  };
}

/** A host that lists what `log` holds, echoes upserts, and deletes. */
function mountHost(log: HostLog, hostId: string) {
  const subscribed = Promise.withResolvers<void>();
  const stream = drivenDraftStreamClient(() => {
    subscribed.resolve();
  });
  const session = acquireDraftMirrorSession({
    hostId,
    client: withDraftTestRequestMethods({
      request: (method: string, params: unknown) => {
        if (method === "drafts.list") {
          log.lists++;
          return Promise.resolve({
            drafts: log.rows,
            tombstones: log.tombstones,
            snapshotSeq: 0,
            scopeId: null,
          });
        }
        if (method === "drafts.readBlob" && log.blob !== null) {
          return log.blob.read();
        }
        if (method === "drafts.upsert") {
          const write = (params as { draft: DraftWrite }).draft;
          log.upserts.push(write);
          if (
            log.upserts.length > 1 &&
            log.upserts[0].draftId === write.draftId
          )
            log.resumed.resolve(write.draftId);
          const revision = (log.revisions.get(write.draftId) ?? 0) + 1;
          log.revisions.set(write.draftId, revision);
          const document: DraftDocument = {
            ...write,
            ownerHostId: hostId,
            origin: "own",
            adoption: { state: "adopted", hostId },
            publication: {
              status: "unpublished",
              lastPublishedAt: null,
              publishedRevision: null,
              halted: null,
            },
            revision,
          };
          return Promise.resolve({ draft: document });
        }
        if (method === "drafts.delete") {
          log.deletes++;
          if (
            log.upserts[0]?.draftId === (params as { draftId: string }).draftId
          )
            log.resumed.resolve(log.upserts[0].draftId);
          if (log.deleteGate !== null) {
            log.deleteRequested.resolve();
            return log.deleteGate.then(() => ({ deleted: true }));
          }
          return Promise.resolve({ deleted: true });
        }
        return Promise.reject(new Error(`unexpected ${String(method)}`));
      },
    }) as never,
    streamClient: stream.client,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  return { session, stream, subscribed: subscribed.promise };
}

function readRow() {
  return useComposerDraftStore.getState().drafts[KEY];
}

/** A composer row typed here, bound to the host and acknowledged by it. */
async function syncedRow(log: HostLog) {
  bindComposerDraftHost(ADDRESS, HOST_ID);
  useComposerDraftStore.getState().setSnapshot(ADDRESS, typed("hello"), null);
  const draftId = readRow()?.draftId;
  if (draftId === null || draftId === undefined)
    throw new Error("the composer minted no draft id");
  const { session, stream, subscribed } = mountHost(log, HOST_ID);
  await subscribed;
  await session.flush([draftId]);
  expect(log.upserts.map((write) => write.draftId)).toEqual([draftId]);
  return { session, stream, draftId };
}

beforeEach(installDraftStorageLock);

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  for (const release of parkedReads.splice(0)) release();
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
});

describe("a host delete landing on a synced composer row", () => {
  it("is not applied again when the same host's stream reopens and lists the same tombstone", async () => {
    const log = hostLog();
    const { session, stream, draftId } = await syncedRow(log);
    // The first open is the one the first listing answered.
    stream.open();
    log.tombstones = [{ draftId, revision: 5 }];

    stream.open();
    await session.refresh();
    const cleared = readRow();
    expect(cleared?.draftId).toBeNull();
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    stream.open();
    await session.refresh();

    expect(writesTo(setItem, COMPOSER_KEY)).toBe(0);
    expect(readRow()).toBe(cleared);
  });

  it("mints a new draft id for the next edit, and the upsert carries it", async () => {
    const log = hostLog();
    const { session, draftId } = await syncedRow(log);
    await listDrafts([], [draftId]);
    const upsertsBefore = log.upserts.length;

    useComposerDraftStore.getState().setSnapshot(ADDRESS, typed("again"), null);
    const nextId = readRow()?.draftId;
    if (nextId === null || nextId === undefined)
      throw new Error("the next edit minted no draft id");
    await session.flush([nextId]);

    expect(nextId).not.toBe(draftId);
    expect(
      log.upserts.slice(upsertsBefore).map((write) => write.draftId),
    ).toEqual([nextId]);
  });

  it("never collects the deleted id for upload after a caret move in the cleared composer", async () => {
    const log = hostLog();
    const { draftId } = await syncedRow(log);
    await listDrafts([], [draftId]);

    // The composer's tab is on the host the row is bound to, as when it is open.
    useComposerDraftStore
      .getState()
      .setSelection(ADDRESS, { from: 3, to: 3 }, HOST_ID);

    expect(
      collectDraftMirrorDirtyWrites(HOST_ID).map(
        (entry) => entry.write.draftId,
      ),
    ).not.toContain(draftId);
  });

  it("is never collected for upload after the cleared row is saved and loaded again", async () => {
    const log = hostLog();
    const { draftId } = await syncedRow(log);
    // A second chat with an unsent edit: what the collector returns after the
    // load is that row alone.
    const other = { epicId: "epic-delete", chatId: "chat-other" };
    bindComposerDraftHost(other, HOST_ID);
    useComposerDraftStore.getState().setSnapshot(other, typed("unsent"), null);
    const otherId =
      useComposerDraftStore.getState().drafts[chatDraftKey(other)]?.draftId;
    await listDrafts([], [draftId]);
    const saved = savedDraftEntries(COMPOSER_KEY);
    expect(saved.size).toBeGreaterThan(0);
    useComposerDraftStore.setState({ drafts: {} });
    for (const [key, value] of saved) window.localStorage.setItem(key, value);

    await useComposerDraftStore.persist.rehydrate();

    expect(readRow()?.draftId).toBeNull();
    expect(
      collectDraftMirrorDirtyWrites(HOST_ID).map(
        (entry) => entry.write.draftId,
      ),
    ).toEqual([otherId]);
  });

  it.each(["delete", "upsert"])(
    "withholds a composer %s while its storage grant is refused",
    async (operation) => {
      const log = hostLog();
      const { session, draftId } = await syncedRow(log);
      const locks = installFakeWebLocks();
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      const release = locks.refuseRequests();
      try {
        if (operation === "delete") {
          await submitComposerDraft(ADDRESS);
          expect(log.deletes).toBe(0);
          const pendingReceipt =
            useComposerDraftStore.getState().pendingSubmittedDraftDeletes[
              draftId
            ];
          expect(typeof pendingReceipt?.receiptId).toBe("string");
          expect(pendingReceipt?.receiptId?.length).toBeGreaterThan(0);
          expect(pendingReceipt).toEqual({
            hostId: HOST_ID,
            retract: false,
            receiptId: pendingReceipt?.receiptId,
          });
        } else {
          useComposerDraftStore
            .getState()
            .setSnapshot(ADDRESS, typed("unsaved edit"), null);
          await session.flush([draftId]);
          expect(log.upserts).toHaveLength(1);
          expect(readRow()?.content).toEqual(typed("unsaved edit"));
        }
        const leave = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(leave);
        expect(leave.defaultPrevented).toBe(true);
        release();
        const action = report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        )?.[1]?.action;
        if (
          typeof action !== "object" ||
          action === null ||
          !("onClick" in action) ||
          typeof action.onClick !== "function"
        )
          throw new Error("Missing save Retry");
        Reflect.apply(action.onClick, action, [
          new MouseEvent("click", { cancelable: true }),
        ]);
        expect(await log.resumed.promise).toEqual(draftId);
        expect(log.deletes).toBe(operation === "delete" ? 1 : 0);
        expect(log.upserts).toHaveLength(operation === "upsert" ? 2 : 1);
      } finally {
        release();
        locks.restore();
      }
    },
  );
  it("leaves a submit in flight as it was: a tombstone landing during its delete RPC clears nothing", async () => {
    const log = hostLog();
    const { stream, draftId } = await syncedRow(log);
    const release = Promise.withResolvers<void>();
    log.deleteGate = release.promise;

    const submitting = submitComposerDraft(ADDRESS);
    await log.deleteRequested.promise;
    const row = readRow();
    expect(row?.draftId).not.toBe(draftId);
    stream.emitFrame({
      kind: "delete",
      hasBinaryPayload: false,
      storeSeq: 9,
      draftId,
      revision: 5,
    });
    release.resolve();
    await submitting;

    expect(
      useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId],
    ).toBeUndefined();
    expect(readRow()).toBe(row);
  });
});

describe("a listing of several live composer rows", () => {
  const COUNT = 5;
  const rowIds = Array.from({ length: COUNT }, (_, n) => `live-${String(n)}`);
  const address = (n: number) => ({
    epicId: "epic-live",
    chatId: `chat-live-${String(n)}`,
  });
  const documents = () =>
    rowIds.map((id, n) => composerDocument(id, 2, address(n)));
  const seed = () => {
    rowIds.forEach((id, n) => {
      seedComposerRow(address(n), id, 1);
    });
    // The acknowledgement is what clears this pointer, so it tells the two
    // writes of a listing apart.
    useComposerDraftStore.setState((state) => ({
      drafts: Object.fromEntries(
        Object.entries(state.drafts).map(([key, row], n) => [
          key,
          row === undefined
            ? row
            : { ...row, supersedes: `prior-${String(n)}` },
        ]),
      ),
    }));
  };

  it("saves the record that applying the rows one at a time saves", async () => {
    seed();
    const seeded = useComposerDraftStore.getState().drafts;

    await listDrafts(documents(), []);
    const batched = savedDraftEntries(COMPOSER_KEY);

    useComposerDraftStore.setState({ drafts: seeded });
    for (const document of documents()) {
      applyComposerHostDocument(document);
      composerDraftRememberSynced(
        document.draftId,
        document.revision,
        Number.POSITIVE_INFINITY,
        { ownerHostId: document.ownerHostId },
      );
    }

    expect(batched.size).toBeGreaterThan(0);
    expect(savedDraftEntries(COMPOSER_KEY)).toEqual(batched);
  });

  it("shows a reader every row installed, then every row acknowledged", async () => {
    seed();
    const observed: Array<
      ReadonlyArray<{ readonly content: unknown; readonly supersedes: unknown }>
    > = [];
    const unsubscribe = useComposerDraftStore.subscribe((state) => {
      observed.push(
        rowIds.map((_, n) => ({
          content: state.drafts[chatDraftKey(address(n))]?.content,
          supersedes: state.drafts[chatDraftKey(address(n))]?.supersedes,
        })),
      );
    });

    await listDrafts(documents(), []);
    unsubscribe();

    expect(observed).toEqual([
      rowIds.map((_, n) => ({
        content: typed("listed"),
        supersedes: `prior-${String(n)}`,
      })),
      rowIds.map(() => ({ content: typed("listed"), supersedes: null })),
    ]);
  });
});

describe("listed and streamed documents against a host delete", () => {
  const IMAGE_HASH = "ab".repeat(32);
  const address = (n: number) => ({
    epicId: "epic-order",
    chatId: `chat-order-${String(n)}`,
  });
  const withImage = (document: DraftDocument): DraftDocument =>
    document.kind === "chat-composer" || document.kind === "new-chat"
      ? {
          ...document,
          portable: { ...document.portable, blobHashes: [IMAGE_HASH] },
        }
      : document;
  const upsertFrame = (document: DraftDocument, revision: number) => ({
    kind: "upsert",
    hasBinaryPayload: false,
    storeSeq: revision + 10,
    draftId: document.draftId,
    revision,
    draft: document,
  });
  const deleteFrame = (draftId: string, revision: number) => ({
    kind: "delete",
    hasBinaryPayload: false,
    storeSeq: revision + 10,
    draftId,
    revision,
  });
  const rowAt = (n: number) =>
    useComposerDraftStore.getState().drafts[chatDraftKey(address(n))];
  const markUnsent = (n: number) => {
    const key = chatDraftKey(address(n));
    useComposerDraftStore.setState((state) => {
      const row = state.drafts[key];
      if (row === undefined) throw new Error("no row to dirty");
      return {
        drafts: { ...state.drafts, [key]: { ...row, generation: 2 } },
      };
    });
  };
  const ownRow = (key: string, hostId: string) => {
    useComposerDraftStore.setState((state) => {
      const row = state.drafts[key];
      if (row === undefined) throw new Error("no row to own");
      return {
        drafts: { ...state.drafts, [key]: { ...row, ownerHostId: hostId } },
      };
    });
  };
  const countWrites = (store: {
    readonly subscribe: (listener: () => void) => () => void;
  }) => {
    const counter = { writes: 0 };
    const unsubscribe = store.subscribe(() => {
      counter.writes += 1;
    });
    return { counter, unsubscribe };
  };
  const untilComposer = (reached: () => boolean) =>
    new Promise<void>((resolve) => {
      const stop = useComposerDraftStore.subscribe(() => {
        if (!reached()) return;
        stop();
        resolve();
      });
      if (reached()) {
        stop();
        resolve();
      }
    });
  const heldReadsReleased = () => {
    expect(pendingIngestImageHashRoots()).toEqual([]);
  };

  beforeEach(() => {
    installFreshIndexedDb();
  });

  afterEach(() => {
    landingGate.held = null;
    useInterviewDraftStore.setState({ draftsByAddress: {} });
  });

  it("loads a row saved cleared as clean: the host's content and id land on it and nothing is uploaded", async () => {
    seedComposerRow(address(0), "old-id", 1);
    await listDrafts([], ["old-id"]);
    expect(rowAt(0)?.draftId).toBeNull();
    const saved = savedDraftEntries(COMPOSER_KEY);
    expect(saved.size).toBeGreaterThan(0);
    useComposerDraftStore.setState({ drafts: {} });
    for (const [key, value] of saved) window.localStorage.setItem(key, value);
    await useComposerDraftStore.persist.rehydrate();

    bindComposerDraftHost(address(0), HOST_ID);
    const log = hostLog();
    log.rows = [composerDocument("fresh-id", 3, address(0))];
    const { session, subscribed } = mountHost(log, HOST_ID);
    await subscribed;
    await session.refresh();

    const row = rowAt(0);
    expect(row?.content).toEqual(typed("listed"));
    expect(row?.draftId).toBe("fresh-id");
    expect(row?.hostRevision).toBe(3);
    expect(row?.syncedGeneration).toBe(row?.generation);
    expect(collectDraftMirrorDirtyWrites(HOST_ID)).toEqual([]);
    expect(log.upserts).toEqual([]);
  });

  it("does not install a streamed document the host deleted while its images were read", async () => {
    seedComposerRow(address(0), "doc-a", 1);
    bindComposerDraftHost(address(0), HOST_ID);
    const log = hostLog();
    log.blob = parkBlobReads();
    const { session, stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;

    stream.emitFrame(
      upsertFrame(withImage(composerDocument("doc-a", 7, address(0))), 7),
    );
    await log.blob.requested;
    stream.emitFrame(deleteFrame("doc-a", 8));
    expect(rowAt(0)?.draftId).toBeNull();
    log.blob.release();
    await vi.waitFor(heldReadsReleased);

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(0)?.content).not.toEqual(typed("listed"));

    useComposerDraftStore
      .getState()
      .setSnapshot(address(0), typed("typed"), null);
    const nextId = rowAt(0)?.draftId;
    if (nextId === null || nextId === undefined)
      throw new Error("the edit minted no draft id");
    await session.flush([nextId]);

    expect(nextId).not.toBe("doc-a");
    expect(log.upserts.map((write) => write.draftId)).toEqual([nextId]);
  });

  it("does not install a listed document the host deleted while its images were read", async () => {
    seedComposerRow(address(0), "doc-b", 1);
    const log = hostLog();
    const { session, stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;
    // Settles the first listing, so the reopen below starts a listing of its own.
    await session.refresh();
    // The first open is the one the first listing answered.
    stream.open();
    log.rows = [withImage(composerDocument("doc-b", 2, address(0)))];
    log.blob = parkBlobReads();

    stream.open();
    await log.blob.requested;
    stream.emitFrame(deleteFrame("doc-b", 3));
    expect(rowAt(0)?.draftId).toBeNull();
    log.blob.release();
    // The apply releases its images once it has installed or given up.
    await vi.waitFor(heldReadsReleased);

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(0)?.content).not.toEqual(typed("listed"));
  });

  it("installs a document of a deleted id the host revived at a higher revision, and clears it again at the next delete", async () => {
    seedComposerRow(address(0), "revived", 1);
    const { stream, subscribed } = mountHost(hostLog(), HOST_ID);
    await subscribed;

    stream.emitFrame(deleteFrame("revived", 5));
    expect(rowAt(0)?.draftId).toBeNull();
    stream.emitFrame(
      upsertFrame(composerDocument("revived", 6, address(0)), 6),
    );
    await vi.waitFor(() => {
      expect(rowAt(0)?.draftId).toBe("revived");
    });
    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.hostRevision).toBe(6);

    stream.emitFrame(deleteFrame("revived", 7));
    expect(rowAt(0)?.draftId).toBeNull();
  });

  it("installs a listed row of a deleted id the host revived, when the same host's stream reopens", async () => {
    seedComposerRow(address(0), "revived", 1);
    const log = hostLog();
    log.tombstones = [{ draftId: "revived", revision: 5 }];
    const { session, stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;
    expect(rowAt(0)?.draftId).toBeNull();
    await session.refresh();
    // The first open is the one the first listing answered.
    stream.open();
    log.tombstones = [];
    log.rows = [composerDocument("revived", 6, address(0))];

    stream.open();
    await session.refresh();

    expect(rowAt(0)?.draftId).toBe("revived");
    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.hostRevision).toBe(6);
  });

  it("uploads a second holder of a deleted id once and is acknowledged by the host's later revision", async () => {
    seedComposerRow(address(0), "shared", 1);
    seedComposerRow(address(1), "shared", 1);
    bindComposerDraftHost(address(0), HOST_ID);
    bindComposerDraftHost(address(1), HOST_ID);
    const log = hostLog();
    const { session, stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;
    log.revisions.set("shared", 5);
    stream.emitFrame(deleteFrame("shared", 5));
    expect(rowAt(0)?.draftId).toBeNull();

    useComposerDraftStore
      .getState()
      .setSnapshot(address(1), typed("typed"), null);
    await session.flush(["shared"]);

    expect(log.upserts.map((write) => write.draftId)).toEqual(["shared"]);
    expect(rowAt(1)?.generation).toBe(rowAt(1)?.syncedGeneration);
    expect(rowAt(1)?.hostRevision).toBe(6);
  });

  it("uploads a second holder owned by another host once: a delete on one host's line leaves the other's alone", async () => {
    seedComposerRow(address(0), "shared", 1);
    ownRow(seedComposerRow(address(1), "shared", 1), OTHER_HOST_ID);
    bindComposerDraftHost(address(0), HOST_ID);
    bindComposerDraftHost(address(1), OTHER_HOST_ID);
    const log = hostLog();
    const otherLog = hostLog();
    const first = mountHost(log, HOST_ID);
    const other = mountHost(otherLog, OTHER_HOST_ID);
    await first.subscribed;
    await other.subscribed;

    first.stream.emitFrame(deleteFrame("shared", 5));
    expect(rowAt(0)?.draftId).toBeNull();
    useComposerDraftStore
      .getState()
      .setSnapshot(address(1), typed("typed"), null);
    await other.session.flush(["shared"]);

    expect(otherLog.upserts.map((write) => write.draftId)).toEqual(["shared"]);
    expect(rowAt(1)?.generation).toBe(rowAt(1)?.syncedGeneration);
    expect(rowAt(1)?.hostRevision).toBe(1);
  });

  it("keeps a revived document out when a later delete arrives during its image read and no row holds the id yet", async () => {
    seedComposerRow(address(0), "revived", 1);
    const log = hostLog();
    log.blob = parkBlobReads();
    const { stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;

    stream.emitFrame(deleteFrame("revived", 5));
    expect(rowAt(0)?.draftId).toBeNull();
    stream.emitFrame(
      upsertFrame(withImage(composerDocument("revived", 6, address(0))), 6),
    );
    await log.blob.requested;
    stream.emitFrame(deleteFrame("revived", 7));
    log.blob.release();
    await vi.waitFor(heldReadsReleased);

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(0)?.content).not.toEqual(typed("listed"));
  });

  it("writes each changed composer row once for chat-composer rows alternating with interview rows, and lands every row", async () => {
    const composerRows = [0, 1, 2, 3];
    for (const n of composerRows)
      seedComposerRow(address(n), `mixed-${String(n)}`, 1);
    const composer = (n: number) =>
      composerDocument(`mixed-${String(n)}`, 2, address(n));
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await listDrafts(
      [
        composer(0),
        interviewDocument("mixed-iv-0", 3, address(4), "block-1"),
        composer(1),
        composer(2),
        interviewDocument("mixed-iv-1", 3, address(5), "block-1"),
        composer(3),
      ],
      [],
    );

    expect(writesTo(setItem, COMPOSER_KEY)).toBe(composerRows.length);
    for (const n of composerRows) {
      expect(rowAt(n)?.content).toEqual(typed("listed"));
      expect(rowAt(n)?.hostRevision).toBe(2);
    }
    for (const [n, draftId] of [
      [4, "mixed-iv-0"],
      [5, "mixed-iv-1"],
    ] as const) {
      const stored =
        useInterviewDraftStore.getState().draftsByAddress[
          chatDraftKey(address(n))
        ]?.["block-1"];
      expect(stored?.draftId).toBe(draftId);
      expect(stored?.hostRevision).toBe(3);
    }
  });

  it("has installed a chat-composer row before a new-chat row's image read while its read is held", async () => {
    const log = hostLog();
    log.blob = parkBlobReads();
    log.rows = [
      composerDocument("plain-row", 2, address(0)),
      withImage(newChatDocument("new-chat-image", 2, "epic-new-chat-order")),
    ];
    mountHost(log, HOST_ID);
    await log.blob.requested;

    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.draftId).toBe("plain-row");
  });

  it("has installed a chat-composer row before a stash row's conversion while the landing store is not ready", async () => {
    const polled = Promise.withResolvers<void>();
    landingGate.held = { polled };
    const log = hostLog();
    log.rows = [
      composerDocument("plain-row", 2, address(0)),
      stashEntryDocument("stash-row"),
    ];
    mountHost(log, HOST_ID);
    await polled.promise;

    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.draftId).toBe("plain-row");
  });

  it("has installed a chat-composer row before the listing retries a later row's submitted delete while that delete is held", async () => {
    const log = hostLog();
    const { session, draftId } = await syncedRow(log);
    const release = Promise.withResolvers<void>();
    parkedReads.push(release.resolve);
    log.deleteGate = release.promise;
    const submitting = submitComposerDraft(ADDRESS);
    await log.deleteRequested.promise;
    log.rows = [
      composerDocument("plain-row", 2, address(0)),
      composerDocument(draftId, 9, ADDRESS),
    ];

    const installed = untilComposer(() => rowAt(0)?.draftId === "plain-row");
    const refreshing = session.refresh();
    await installed;

    expect(rowAt(0)?.content).toEqual(typed("listed"));

    release.resolve();
    await submitting;
    await refreshing;
  });

  it("has installed the rows before an image row while its read is held, and keeps them when the session closes in it", async () => {
    const log = hostLog();
    log.blob = parkBlobReads();
    log.rows = [
      composerDocument("plain-row", 2, address(0)),
      withImage(composerDocument("image-row", 2, address(1))),
    ];
    const { session } = mountHost(log, HOST_ID);
    await log.blob.requested;

    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(1)).toBeUndefined();

    session.close();
    log.blob.release();
    await vi.waitFor(heldReadsReleased);

    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.draftId).toBe("plain-row");
    expect(rowAt(1)).toBeUndefined();
  });

  it("acknowledges a listed document on the row it installed into, not on a later holder of its id", async () => {
    seedComposerRow(address(0), "shared", 1);
    seedComposerRow(address(1), "shared", 1);
    const later = rowAt(1);
    const log = hostLog();
    log.rows = [
      composerDocument("shared", 2, address(0)),
      { ...composerDocument("renamed", 3, address(0)), supersedes: "shared" },
    ];
    const { subscribed } = mountHost(log, HOST_ID);
    await subscribed;

    expect(rowAt(0)?.draftId).toBe("renamed");
    expect(rowAt(1)).toBe(later);
  });

  it("acknowledges a listed document on the row it was installed into when an earlier row holds the same id", async () => {
    seedComposerRow(address(0), "shared", 1);
    const key = seedComposerRow(address(1), "shared", 1);
    useComposerDraftStore.setState((state) => {
      const row = state.drafts[key];
      if (row === undefined) throw new Error("no row to point");
      return {
        drafts: { ...state.drafts, [key]: { ...row, supersedes: "prior" } },
      };
    });
    const earlier = rowAt(0);
    const log = hostLog();
    log.rows = [composerDocument("shared", 2, address(1))];
    const { subscribed } = mountHost(log, HOST_ID);
    await subscribed;

    expect(rowAt(1)?.content).toEqual(typed("listed"));
    expect(rowAt(1)?.hostRevision).toBe(2);
    expect(rowAt(1)?.supersedes).toBeNull();
    expect(rowAt(0)).toBe(earlier);
  });

  it("leaves the unsent edits of the row a listed document went into unsent when an earlier row holding the same id is clean", async () => {
    seedComposerRow(address(0), "shared", 1);
    seedComposerRow(address(1), "shared", 1);
    markUnsent(1);
    bindComposerDraftHost(address(1), OWNER_HOST_ID);
    const unsent = rowAt(1);

    await listDrafts([composerDocument("shared", 2, address(1))], []);

    const row = rowAt(1);
    expect(row?.content).toEqual(unsent?.content);
    expect(row?.generation).toBeGreaterThan(row?.syncedGeneration ?? 0);
    expect(
      collectDraftMirrorDirtyWrites(OWNER_HOST_ID).map(
        (entry) => entry.write.draftId,
      ),
    ).toEqual(["shared"]);
  });

  it("keeps a document older than one host's delete out when another host's later delete clears a row of the same id during its image read", async () => {
    seedComposerRow(address(0), "shared", 1);
    ownRow(seedComposerRow(address(1), "shared", 1), OTHER_HOST_ID);
    const log = hostLog();
    log.blob = parkBlobReads();
    const otherLog = hostLog();
    const first = mountHost(log, HOST_ID);
    const other = mountHost(otherLog, OTHER_HOST_ID);
    await first.subscribed;
    await other.subscribed;

    first.stream.emitFrame(
      upsertFrame(withImage(composerDocument("shared", 4, address(0))), 4),
    );
    await log.blob.requested;
    first.stream.emitFrame(deleteFrame("shared", 5));
    expect(rowAt(0)?.draftId).toBeNull();
    other.stream.emitFrame(deleteFrame("shared", 7));
    expect(rowAt(1)?.draftId).toBeNull();
    log.blob.release();
    await vi.waitFor(heldReadsReleased);

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(0)?.content).not.toEqual(typed("listed"));
  });

  function seedAwaitingAck(id: string) {
    const key = seedComposerRow(address(0), id, 1);
    const row = rowAt(0);
    if (!row) throw new Error("Missing composer row");
    useComposerDraftStore.setState((state) => ({
      drafts: { ...state.drafts, [key]: { ...row, supersedes: "prior" } },
    }));
  }

  it("acknowledges the rows that landed before a later install failed, then fails the listing", async () => {
    seedAwaitingAck("landed");
    const log = hostLog();
    const blob = parkBlobReads();
    blob.release();
    log.blob = blob;
    log.rows = [
      composerDocument("landed", 2, address(0)),
      withImage(newChatDocument("new-chat-a", 2, "epic-new-chat-a")),
      composerDocument("failed", 2, address(1)),
      withImage(newChatDocument("new-chat-b", 2, "epic-new-chat-b")),
      composerDocument("unreached", 2, address(2)),
    ];
    const rowKey = (n: number) =>
      phoneDraftRowKey(
        persistKey(STORE_KEYS.composerDraftByTask),
        "user-1",
        "drafts",
        stampDraftKey("user-1", chatDraftKey(address(n))),
      );
    const failedKey = rowKey(1);
    let refused = false;
    const save = localStorage.setItem.bind(localStorage);
    const saveSession = sessionStorage.setItem.bind(sessionStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(
      function (this: Storage, key, value) {
        // Refuse this install once. Later cleanup can drain the journal.
        if (this === sessionStorage) return saveSession(key, value);
        if (!refused && key === failedKey) {
          refused = true;
          throw new Error("composer store unwritable");
        }
        save(key, value);
      },
    );
    const listingFailed = Promise.withResolvers<void>();
    vi.spyOn(appLogger, "warn").mockImplementation((message) => {
      if (message.startsWith("[draft-mirror] drafts.list failed"))
        listingFailed.resolve();
    });
    mountHost(log, HOST_ID);
    await listingFailed.promise;

    expect(refused).toBe(true);
    expect(localStorage.getItem(rowKey(0))).toContain("listed");
    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.supersedes).toBeNull();
    expect(rowAt(2)).toBeUndefined();
  });

  it.each([
    { operation: "upsert", edited: true },
    { operation: "tombstone", edited: true },
    { operation: "tombstone", edited: false },
  ])(
    "checks a host $operation at grant time (sibling edited: $edited)",
    async ({ operation, edited }) => {
      seedAwaitingAck("same-id");
      const { rowKey, bytes } = siblingComposerEdit(address(0), "same-id");
      const log = hostLog();
      if (operation === "upsert")
        log.rows = [composerDocument("same-id", 2, address(0))];
      else log.tombstones = [{ draftId: "same-id", revision: 3 }];
      const locks = installFakeWebLocks();
      const release = locks.holdGrants();
      try {
        const { subscribed } = mountHost(log, HOST_ID);
        await untilComposer(() =>
          operation === "upsert"
            ? rowAt(0)?.hostRevision === 2
            : rowAt(0)?.draftId === null,
        );
        const saving = pendingPhoneDraftWrite("same-id");
        if (edited) localStorage.setItem(rowKey, bytes);
        release();
        expect(await saving).toBe(true);
        await subscribed;

        if (edited) {
          expect(localStorage.getItem(rowKey)).toBe(bytes);
          expect(rowAt(0)).toMatchObject({
            draftId: "same-id",
            content: typed("sibling edit"),
            hostRevision: 1,
            supersedes: "prior",
          });
        } else expect(rowAt(0)?.draftId).toBeNull();

        await useComposerDraftStore.persist.rehydrate();
        if (edited) expect(rowAt(0)?.content).toEqual(typed("sibling edit"));
        else expect(rowAt(0)?.draftId).toBeNull();
      } finally {
        release();
        locks.restore();
      }
    },
  );

  it("discards a listing interrupted by the same user's Clear and subscribes after a fresh list", async () => {
    const { phoneDraftLifetimeKey } =
      await import("@/lib/persist/phone-draft-journal");
    const log = hostLog();
    log.rows = [withImage(composerDocument("same-id", 2, address(0)))];
    const blob = parkBlobReads();
    log.blob = blob;
    const { subscribed } = mountHost(log, HOST_ID);
    await blob.requested;
    localStorage.clear();
    localStorage.setItem(phoneDraftLifetimeKey, "cleared-during-listing");
    log.rows = [];
    blob.release();
    await subscribed;
    expect(log.lists).toBe(2);
    expect(rowAt(0)).toBeUndefined();
    expect(savedDraftEntries(COMPOSER_KEY).size).toBe(0);
  });

  it("empties a row for its owner's delete at a lower revision than another host's earlier delete of the id", async () => {
    seedComposerRow(address(0), "moved", 1);
    const first = mountHost(hostLog(), HOST_ID);
    const other = mountHost(hostLog(), OTHER_HOST_ID);
    await first.subscribed;
    await other.subscribed;

    first.stream.emitFrame(deleteFrame("moved", 10));
    const taken = untilComposer(() => rowAt(0)?.ownerHostId === OTHER_HOST_ID);
    other.stream.emitFrame(
      upsertFrame(
        {
          ...composerDocument("moved", 2, address(0)),
          ownerHostId: OTHER_HOST_ID,
        },
        2,
      ),
    );
    await taken;
    other.stream.emitFrame(deleteFrame("moved", 3));

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(0)?.content).not.toEqual(typed("listed"));
  });

  it("keeps an owner's line where it was when another host's later delete of the id clears no row", async () => {
    seedComposerRow(address(0), "moved", 1);
    const first = mountHost(hostLog(), HOST_ID);
    const other = mountHost(hostLog(), OTHER_HOST_ID);
    await first.subscribed;
    await other.subscribed;

    first.stream.emitFrame(deleteFrame("moved", 10));
    expect(rowAt(0)?.draftId).toBeNull();
    other.stream.emitFrame(deleteFrame("moved", 50));
    const revived = untilComposer(() => rowAt(0)?.draftId === "moved");
    first.stream.emitFrame(
      upsertFrame(composerDocument("moved", 12, address(0)), 12),
    );
    await revived;

    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.hostRevision).toBe(12);
  });

  it("empties a row for the owner's delete at a lower revision than the revision of another host's delete that cleared the owner's row", async () => {
    const otherLog = hostLog();
    otherLog.rows = [
      {
        ...composerDocument("cross-delivered", 2, address(0)),
        ownerHostId: OTHER_HOST_ID,
      },
    ];
    const other = mountHost(otherLog, OTHER_HOST_ID);
    await other.subscribed;
    expect(rowAt(0)?.ownerHostId).toBe(OTHER_HOST_ID);
    const firstLog = hostLog();
    firstLog.tombstones = [{ draftId: "cross-delivered", revision: 10 }];
    const first = mountHost(firstLog, HOST_ID);
    await first.subscribed;
    expect(rowAt(0)?.draftId).toBeNull();

    const revived = untilComposer(
      () => rowAt(0)?.ownerHostId === HOST_ID && rowAt(0)?.hostRevision === 12,
    );
    first.stream.emitFrame(
      upsertFrame(composerDocument("cross-delivered", 12, address(0)), 12),
    );
    await revived;
    expect(rowAt(0)?.content).toEqual(typed("listed"));
    other.stream.emitFrame(deleteFrame("cross-delivered", 3));

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(0)?.content).not.toEqual(typed("listed"));
  });

  it("installs a document of the owner at a lower revision than another host's delete that cleared the owner's row", async () => {
    const key = seedComposerRow(address(0), "cleared-by-other", 1);
    ownRow(key, OTHER_HOST_ID);
    const first = mountHost(hostLog(), HOST_ID);
    const other = mountHost(hostLog(), OTHER_HOST_ID);
    await first.subscribed;
    await other.subscribed;

    first.stream.emitFrame(deleteFrame("cleared-by-other", 10));
    expect(rowAt(0)?.draftId).toBeNull();
    const landed = untilComposer(
      () => rowAt(0)?.draftId === "cleared-by-other",
    );
    other.stream.emitFrame(
      upsertFrame(
        {
          ...composerDocument("cleared-by-other", 3, address(0)),
          ownerHostId: OTHER_HOST_ID,
        },
        3,
      ),
    );
    await landed;

    expect(rowAt(0)?.content).toEqual(typed("listed"));
    expect(rowAt(0)?.hostRevision).toBe(3);
  });

  it("uploads a holder owned by another host once and acknowledges it with that host's revision after a delete of the id from a host that cleared the first holder", async () => {
    ownRow(seedComposerRow(address(0), "shared", 1), OTHER_HOST_ID);
    ownRow(seedComposerRow(address(1), "shared", 1), OTHER_HOST_ID);
    bindComposerDraftHost(address(0), OTHER_HOST_ID);
    bindComposerDraftHost(address(1), OTHER_HOST_ID);
    const otherLog = hostLog();
    const first = mountHost(hostLog(), HOST_ID);
    const other = mountHost(otherLog, OTHER_HOST_ID);
    await first.subscribed;
    await other.subscribed;

    first.stream.emitFrame(deleteFrame("shared", 10));
    expect(rowAt(0)?.draftId).toBeNull();
    useComposerDraftStore
      .getState()
      .setSnapshot(address(1), typed("typed"), null);
    await other.session.flush(["shared"]);

    expect(otherLog.upserts.map((write) => write.draftId)).toEqual(["shared"]);
    expect(rowAt(1)?.generation).toBe(rowAt(1)?.syncedGeneration);
    expect(rowAt(1)?.hostRevision).toBe(1);
  });

  it("keeps a revival out that was reading its images when the same host's delete of the id clears no row, after another host's delete cleared the row", async () => {
    seedComposerRow(address(0), "contested", 1);
    const log = hostLog();
    log.blob = parkBlobReads();
    const first = mountHost(log, HOST_ID);
    const other = mountHost(hostLog(), OTHER_HOST_ID);
    await first.subscribed;
    await other.subscribed;

    other.stream.emitFrame(deleteFrame("contested", 5));
    expect(rowAt(0)?.draftId).toBeNull();
    first.stream.emitFrame(
      upsertFrame(withImage(composerDocument("contested", 6, address(0))), 6),
    );
    await log.blob.requested;
    first.stream.emitFrame(deleteFrame("contested", 7));
    log.blob.release();
    await vi.waitFor(heldReadsReleased);

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(0)?.content).not.toEqual(typed("listed"));
  });

  it("leaves another holder of the id as seeded when a listing's refused older document would acknowledge it by id", async () => {
    seedComposerRow(address(0), "shared", 1);
    const key = seedComposerRow(address(1), "shared", 1);
    useComposerDraftStore.setState((state) => {
      const row = state.drafts[key];
      if (row === undefined) throw new Error("no row to point");
      return {
        drafts: { ...state.drafts, [key]: { ...row, supersedes: "prior" } },
      };
    });
    const log = hostLog();
    const { session, stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;
    await session.refresh();
    stream.emitFrame(deleteFrame("shared", 5));
    expect(rowAt(0)?.draftId).toBeNull();
    const other = rowAt(1);
    // The first open is the one the first listing answered.
    stream.open();
    log.rows = [composerDocument("shared", 4, address(0))];

    stream.open();
    await session.refresh();

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(1)).toBe(other);
    expect(rowAt(1)?.hostRevision).toBe(1);
    expect(rowAt(1)?.supersedes).toBe("prior");
  });

  it("applies a listed tombstone of a shared id once: a re-list leaves the other holder as it was", async () => {
    seedComposerRow(address(0), "shared", 1);
    seedComposerRow(address(1), "shared", 1);
    const log = hostLog();
    log.tombstones = [{ draftId: "shared", revision: 4 }];
    const { session, stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;
    expect(rowAt(0)?.draftId).toBeNull();
    const other = rowAt(1);
    expect(other?.draftId).toBe("shared");
    expect(other?.content).toEqual(typed("seed"));
    const { counter, unsubscribe } = countWrites(useComposerDraftStore);

    stream.open();
    stream.open();
    await session.refresh();
    unsubscribe();

    expect(counter.writes).toBe(0);
    expect(rowAt(1)).toBe(other);
  });

  it("keeps a dirty holder of a shared id dirty when a streamed delete clears the first", async () => {
    seedComposerRow(address(0), "shared", 1);
    seedComposerRow(address(1), "shared", 1);
    markUnsent(1);
    const log = hostLog();
    const { stream, subscribed } = mountHost(log, HOST_ID);
    await subscribed;

    stream.emitFrame(deleteFrame("shared", 5));

    expect(rowAt(0)?.draftId).toBeNull();
    expect(rowAt(1)?.draftId).toBe("shared");
    expect(rowAt(1)?.generation).toBeGreaterThan(
      rowAt(1)?.syncedGeneration ?? 0,
    );
  });

  it("removes a listed-tombstoned interview draft with one write to the interview store", async () => {
    const key = chatDraftKey(address(0));
    useInterviewDraftStore.setState({
      draftsByAddress: { [key]: { "block-1": storedInterview("iv-gone", 1) } },
    });
    const { counter, unsubscribe } = countWrites(useInterviewDraftStore);

    await listDrafts([], ["iv-gone"]);
    unsubscribe();

    expect(
      useInterviewDraftStore.getState().draftsByAddress[key]?.["block-1"],
    ).toBeUndefined();
    expect(counter.writes).toBe(1);
  });
});
