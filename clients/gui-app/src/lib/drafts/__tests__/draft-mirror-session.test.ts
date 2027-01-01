import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { setWebApp } from "@/lib/mobile-app";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  DRAFTS_LIST_NAMED_IDS_MAX,
  type DraftDocument,
  type DraftWrite,
  type DraftsListResponse,
  type DraftsSubscribeServerFrameV11,
} from "@traycer/protocol/host";
import {
  DraftMirrorSession,
  type DraftDeleteOutcome,
  type DraftDirtyWrite,
  type DraftListing,
  type DraftMirrorSink,
  type QueuedDraftUpsert,
  type DraftsHostRpc,
  type DraftsStreamSubscribe,
  type PendingHostDelete,
} from "@/lib/drafts/draft-mirror-session";
import {
  applyComposerHostDelete,
  applyComposerHostDocument,
  composerDraftIsDirty,
  dropComposerAbsentFromList,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  adoptUnadoptedLandingDraftsForHost,
  bindLandingAdoptionHost,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  composerDraftWrite,
  landingTarget,
} from "@/lib/drafts/draft-write-codec";
import {
  collectLandingDirtyWrites,
  landingDraftIsDirty,
  landingDraftRememberSynced,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { cloudDraftsDirectoryIsVisible } from "@/lib/drafts/cloud-drafts-visibility";
import {
  hostWithholdsDraftBlobs,
  isDraftBlobConfirmed,
  putDraftBlobs,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { appLogger } from "@/lib/logger";
import {
  captureUnhandledRejections,
  drainRejections,
} from "@/lib/drafts/__tests__/unhandled-rejections";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { endDraftMirrorWrites } from "@/lib/drafts/draft-mirror-write-lifetime";
import * as preferences from "@/lib/persist/preference-storage";

const HOST_ID = "host-1";
const SCOPE_ID = "scp_testdraftsscopeid000001";

const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

function landingDocument(input: {
  readonly draftId: string;
  readonly revision: number;
}): DraftDocument {
  return {
    draftId: input.draftId,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
    revision: input.revision,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: HOST_ID,
    origin: "own",
    adoption: { state: "adopted", hostId: HOST_ID },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: EMPTY_DOC,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

const EMPTY_LIST_TOMBSTONES: DraftsListResponse["tombstones"] = [];

function listResponse(
  drafts: readonly DraftDocument[],
  snapshotSeq: number,
  tombstones: DraftsListResponse["tombstones"],
): DraftsListResponse {
  return {
    drafts: [...drafts],
    tombstones: [...tombstones],
    snapshotSeq,
    scopeId: null,
  };
}

function landingWrite(
  draftId: string,
  revision: number,
): Extract<DraftWrite, { readonly kind: "landing" }> {
  return {
    draftId,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
    revision,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    portable: {
      content: EMPTY_DOC,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function unsupportedError(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "old host",
    requestId: "req-1",
    method,
    fatalDetails: null,
  });
}

function createStreamHarness(): {
  readonly client: DraftsStreamSubscribe;
  readonly session: IStreamSession;
  readonly emit: (frame: DraftsSubscribeServerFrameV11) => void;
  /** Drive the session's own status handler - how a reconnect is staged. */
  readonly emitStatus: (status: StreamConnectionStatus) => void;
  readonly sent: Array<{ readonly kind: string; readonly draftIds?: unknown }>;
  readonly subscribeCalls: { count: number };
  readonly subscribeVersions: Array<{
    readonly major: number;
    readonly minor: number;
  }>;
} {
  let onFrame: ServerFrameHandler | null = null;
  let onStatus: StatusChangeHandler | null = null;
  const subscribeCalls = { count: 0 };
  const subscribeVersions: Array<{
    readonly major: number;
    readonly minor: number;
  }> = [];
  const sent: Array<{ readonly kind: string; readonly draftIds?: unknown }> =
    [];
  const session: IStreamSession = {
    sendClientFrame: (envelope, _binary) => {
      sent.push({
        kind: typeof envelope.kind === "string" ? envelope.kind : "",
        draftIds: "draftIds" in envelope ? envelope.draftIds : undefined,
      });
      void _binary;
    },
    onServerFrame: (handler) => {
      onFrame = handler;
    },
    onStatusChange: (handler) => {
      onStatus = handler;
    },
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  return {
    session,
    emit: (frame) => {
      onFrame?.(frame, null);
    },
    emitStatus: (status) => {
      onStatus?.(status, null, null, null);
    },
    sent,
    subscribeCalls,
    subscribeVersions,
    client: {
      subscribeAtVersion: (_method, version, _params) => {
        subscribeCalls.count += 1;
        subscribeVersions.push(version);
        return session;
      },
    },
  };
}

function createRpc(handlers: {
  readonly list: (
    draftIds: ReadonlySet<string> | null,
  ) => Promise<DraftsListResponse>;
  readonly upsert: (
    write: DraftWrite,
  ) => Promise<{ readonly draft: DraftDocument }>;
  readonly delete: (draftId: string) => Promise<{ readonly deleted: boolean }>;
  readonly retract?: (
    draftId: string,
  ) => Promise<{ readonly retracted: boolean }>;
}): DraftsHostRpc {
  return {
    list: handlers.list,
    upsert: handlers.upsert,
    delete: handlers.delete,
    retract: handlers.retract ?? (() => Promise.resolve({ retracted: true })),
    listCloud: () => null,
  };
}

/**
 * A fake sink's queue for `openListing`. A fake apply has no install apart from itself,
 * so its queue waits for it and, like the coordinator's, never rejects but
 * hands back the outcome as `installed`.
 */
function queueThroughApply(
  applyUpsert: DraftMirrorSink["applyUpsert"],
): DraftListing["queueUpsert"] {
  return async (document, stillCurrent, sessionOwner) => {
    const installed = applyUpsert(document, stillCurrent, sessionOwner, null);
    await installed.then(undefined, () => undefined);
    return { installed };
  };
}

/**
 * A fake sink's `openListing`: rows queue through `queueUpsert`, a listing's
 * install has nothing to do for a fake apply, and the acknowledgements reach
 * the fake's own `rememberSynced` one by one.
 */
function openListingThrough(
  queueUpsert: DraftListing["queueUpsert"],
  rememberSynced: DraftMirrorSink["rememberSynced"],
): DraftMirrorSink["openListing"] {
  return () => ({
    queueUpsert,
    install: () => undefined,
    rememberSynced: (syncs) => {
      for (const sync of syncs) {
        rememberSynced(
          sync.draftId,
          sync.hostRevision,
          sync.collectedGeneration,
          sync.ownerHostId,
        );
      }
    },
  });
}

function createSink(options: {
  readonly dirty: Set<string>;
  readonly writes: DraftDirtyWrite[];
  readonly pendingDeletes?: Set<string>;
  readonly heldDraftIds?: () => ReadonlySet<string>;
  readonly prepareWrite?: DraftMirrorSink["prepareWrite"];
  readonly collectDirtyWrites?: DraftMirrorSink["collectDirtyWrites"];
  readonly rememberSynced?: DraftMirrorSink["rememberSynced"];
  readonly applyUpsert?: DraftMirrorSink["applyUpsert"];
  readonly dropAbsentFromList?: DraftMirrorSink["dropAbsentFromList"];
}): DraftMirrorSink & {
  readonly upserts: DraftDocument[];
  readonly deletes: string[];
  readonly scopes: string[];
  readonly synced: ReadonlyArray<{
    readonly draftId: string;
    readonly hostRevision: number;
  }>;
  readonly settles: ReadonlyArray<{
    readonly hostId: string;
    readonly draftId: string;
    readonly outcome: DraftDeleteOutcome;
  }>;
} {
  const upserts: DraftDocument[] = [];
  const deletes: string[] = [];
  const scopes: string[] = [];
  const synced: Array<{
    readonly draftId: string;
    readonly hostRevision: number;
  }> = [];
  const settles: Array<{
    readonly hostId: string;
    readonly draftId: string;
    readonly outcome: DraftDeleteOutcome;
  }> = [];
  const applyUpsert: DraftMirrorSink["applyUpsert"] =
    options.applyUpsert ??
    ((document) => {
      upserts.push(document);
      return Promise.resolve();
    });
  const rememberSynced: DraftMirrorSink["rememberSynced"] =
    options.rememberSynced ??
    ((draftId, hostRevision) => {
      synced.push({ draftId, hostRevision });
    });
  return {
    upserts,
    deletes,
    scopes,
    synced,
    settles,
    heldDraftIds:
      options.heldDraftIds ??
      (() =>
        new Set([
          ...options.dirty,
          ...options.writes.map((entry) => entry.write.draftId),
        ])),
    heldDraftsForHost: () => [],
    renumber: () => undefined,
    copySpentDraft: () => null,
    isDirty: (draftId) => options.dirty.has(draftId),
    isDeletePending: (draftId) => options.pendingDeletes?.has(draftId) ?? false,
    pendingDeletesForHost: () =>
      [...(options.pendingDeletes ?? [])].map((draftId) => ({
        draftId,
        retract: false,
      })),
    settleDelete: (hostId, draftId, outcome) => {
      settles.push({ hostId, draftId, outcome });
      options.pendingDeletes?.delete(draftId);
    },
    applyUpsert,
    openListing: openListingThrough(
      queueThroughApply(applyUpsert),
      rememberSynced,
    ),
    flushEdit: () => undefined,
    applyDelete: (draftId) => {
      deletes.push(draftId);
    },
    collectDirtyWrites:
      options.collectDirtyWrites ?? (() => Promise.resolve(options.writes)),
    rememberSynced,
    prepareWrite:
      options.prepareWrite ?? ((_hostId, write) => Promise.resolve(write)),
    dropAbsentFromList:
      options.dropAbsentFromList ??
      ((_hostId, _listedIds) => {
        void _hostId;
        void _listedIds;
      }),
    adoptUnadoptedLandingDrafts: (_hostId, _wanted) => {
      void _hostId;
      void _wanted;
      return Promise.resolve();
    },
    applyCloudScope: (_hostId, scopeId) => {
      scopes.push(scopeId);
    },
  };
}

beforeEach(() => {
  installFreshIndexedDb();
});

/**
 * A minimal sink for exercising `pendingDeletesForHost` / `settleDelete`
 * against a caller-owned, mutable list of pending retract/delete entries -
 * used by the `drafts.retract` bootstrap-retry tests, where the interesting
 * behavior is entirely in which entries settle and what the rpc records.
 */
function createRetractTrackingSink(
  pendingEntries: PendingHostDelete[],
): DraftMirrorSink & {
  readonly settles: ReadonlyArray<{
    readonly hostId: string;
    readonly draftId: string;
    readonly outcome: DraftDeleteOutcome;
  }>;
} {
  const settles: Array<{
    readonly hostId: string;
    readonly draftId: string;
    readonly outcome: DraftDeleteOutcome;
  }> = [];
  const applyUpsert: DraftMirrorSink["applyUpsert"] = (_document) => {
    void _document;
    return Promise.resolve();
  };
  return {
    settles,
    heldDraftIds: () => new Set(),
    heldDraftsForHost: () => [],
    renumber: () => undefined,
    copySpentDraft: () => null,
    isDirty: (_draftId) => {
      void _draftId;
      return false;
    },
    isDeletePending: (_draftId) => {
      void _draftId;
      return false;
    },
    pendingDeletesForHost: (_hostId) => {
      void _hostId;
      return [...pendingEntries];
    },
    settleDelete: (hostId, draftId, outcome) => {
      settles.push({ hostId, draftId, outcome });
      const index = pendingEntries.findIndex(
        (entry) => entry.draftId === draftId,
      );
      if (index !== -1) pendingEntries.splice(index, 1);
    },
    applyUpsert,
    openListing: openListingThrough(
      queueThroughApply(applyUpsert),
      () => undefined,
    ),
    flushEdit: () => undefined,
    applyDelete: (_draftId) => {
      void _draftId;
    },
    collectDirtyWrites: (_hostId) => {
      void _hostId;
      return Promise.resolve([]);
    },
    rememberSynced: (_draftId, _hostRevision, _collectedGeneration) => {
      void _draftId;
      void _hostRevision;
      void _collectedGeneration;
    },
    prepareWrite: (_hostId, write) => {
      void _hostId;
      return Promise.resolve(write);
    },
    dropAbsentFromList: (_hostId, _listedIds) => {
      void _hostId;
      void _listedIds;
    },
    adoptUnadoptedLandingDrafts: (_hostId, _wanted) => {
      void _hostId;
      void _wanted;
      return Promise.resolve();
    },
    applyCloudScope: (_hostId, _scopeId) => {
      void _hostId;
      void _scopeId;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  useComposerDraftStore.setState({ drafts: {} });
  resetDraftBlobTransportForTests();
});

describe("DraftMirrorSession", () => {
  it("drives the replacement receipt only after its predecessor drains", async () => {
    const started = Promise.withResolvers<void>();
    const hold = Promise.withResolvers<void>();
    const calls: string[] = [];
    let receipt = { hostId: HOST_ID, retract: false };
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 0, [])),
        upsert: () => Promise.reject(new Error("Unexpected save")),
        delete: async () => {
          calls.push("delete");
          started.resolve();
          await hold.promise;
          return { deleted: true };
        },
        retract: () => {
          calls.push("retract");
          return Promise.resolve({ retracted: true });
        },
      }),
      streamClient: createStreamHarness().client,
      sink: {
        ...createSink({ dirty: new Set(), writes: [] }),
        composerReceipt: () => receipt,
      },
      timing: undefined,
      now: undefined,
    });
    onTestFinished(() => session.close());
    const first = session.deleteOnHostOutcome("draft", null);
    await started.promise;
    receipt = { hostId: HOST_ID, retract: true };
    const next = session.retractOnHostOutcome("draft");
    const join = session.retractOnHostOutcome("draft");
    expect(calls).toEqual(["delete"]);
    hold.resolve();
    await first;
    expect(await Promise.all([next, join])).toEqual(["deleted", "deleted"]);
    expect(calls).toEqual(["delete", "retract"]);
  });

  it("opens subscribe when drafts.list returns with a null scopeId", async () => {
    const stream = createStreamHarness();
    const sink = createSink({ dirty: new Set(), writes: [] });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve({
            drafts: [],
            tombstones: EMPTY_LIST_TOMBSTONES,
            snapshotSeq: 1,
            scopeId: null,
          }),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(stream.subscribeCalls.count).toBe(1);
    });
    expect(stream.subscribeVersions).toEqual([{ major: 1, minor: 0 }]);
    expect(session.cloudScopeId()).toBeNull();
    expect(
      cloudDraftsDirectoryIsVisible({
        scopeId: session.cloudScopeId(),
        error: null,
        isPending: false,
        isSuccess: true,
      }),
    ).toBe(false);
    stream.emit({
      kind: "scope",
      hasBinaryPayload: false,
      scopeId: SCOPE_ID,
    });
    await vi.waitFor(() => {
      expect(sink.scopes).toEqual([SCOPE_ID]);
    });
    expect(session.cloudScopeId()).toBe(SCOPE_ID);
    expect(
      cloudDraftsDirectoryIsVisible({
        scopeId: session.cloudScopeId(),
        error: null,
        isPending: false,
        isSuccess: true,
      }),
    ).toBe(true);
    stream.emit({
      kind: "scope",
      hasBinaryPayload: false,
      scopeId: SCOPE_ID,
    });
    await Promise.resolve();
    expect(sink.scopes).toEqual([SCOPE_ID, SCOPE_ID]);
    session.close();
  });

  it("applies a late-joiner scope frame as the first subscribe message", async () => {
    const stream = createStreamHarness();
    const sink = createSink({ dirty: new Set(), writes: [] });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve({
            drafts: [],
            tombstones: EMPTY_LIST_TOMBSTONES,
            snapshotSeq: 1,
            scopeId: null,
          }),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(stream.subscribeCalls.count).toBe(1);
    });
    stream.emit({
      kind: "scope",
      hasBinaryPayload: false,
      scopeId: SCOPE_ID,
    });
    await vi.waitFor(() => {
      expect(session.cloudScopeId()).toBe(SCOPE_ID);
    });
    expect(sink.upserts).toEqual([]);
    expect(sink.deletes).toEqual([]);
    expect(
      cloudDraftsDirectoryIsVisible({
        scopeId: session.cloudScopeId(),
        error: null,
        isPending: true,
        isSuccess: false,
      }),
    ).toBe(true);
    session.close();
  });

  it("applies list rows that are not dirty and keeps dirty locals", async () => {
    const listed = landingDocument({ draftId: "d1", revision: 2 });
    const dirty = landingDocument({ draftId: "d2", revision: 1 });
    const sink = createSink({
      dirty: new Set(["d2"]),
      writes: [],
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(
            listResponse([listed, dirty], 9, EMPTY_LIST_TOMBSTONES),
          ),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(sink.upserts.map((row) => row.draftId)).toEqual(["d1"]);
    });
  });

  it("abandons the REST of a bootstrap when the session closes inside a row's apply (DRIVE RED)", async () => {
    // A close lands inside row 1's own blob read. Row 1 is correctly dropped by
    // the apply's own guard, but without a per-row guard the loop carried on
    // and row 2 was applied by a session that no longer owns the window - which
    // on a sign-out or account switch installs one account's private draft
    // under another. The apply cannot see that: by then it is a fresh call with
    // a fresh capture.
    const first = landingDocument({ draftId: "d1", revision: 2 });
    const second = landingDocument({ draftId: "d2", revision: 3 });
    const applied: string[] = [];
    const dropped: string[] = [];
    let closeSession: () => void = () => undefined;
    const sink = createSink({
      dirty: new Set(),
      writes: [],
      applyUpsert: (document) => {
        applied.push(document.draftId);
        if (document.draftId === "d1") closeSession();
        return Promise.resolve();
      },
      dropAbsentFromList: (_hostId, _listedIds) => {
        dropped.push(_hostId);
      },
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(
            listResponse([first, second], 9, [{ draftId: "t1", revision: 4 }]),
          ),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    closeSession = () => {
      session.close();
    };
    session.start();

    await vi.waitFor(() => {
      expect(applied).toEqual(["d1"]);
    });
    // Everything downstream of the loop is a mutation by a session that lost
    // the window, so none of it may run either.
    expect(sink.synced).toEqual([]);
    expect(sink.deletes).toEqual([]);
    expect(dropped).toEqual([]);
  });

  it("abandons a bootstrap when the ACCOUNT switches mid-listing, with no close at all (DRIVE RED)", async () => {
    // Closing is how a sign-out reaches this session, and it does - eventually.
    // The teardown is asynchronous, so between the switch and the close this
    // session is open, on its original generation, and still applying: row 1's
    // own apply correctly drops its bytes, and row 2 then installs account A's
    // text under account B with every guard answering "carry on".
    const first = landingDocument({ draftId: "d1", revision: 2 });
    const second = landingDocument({ draftId: "d2", revision: 3 });
    const applied: string[] = [];
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "a" },
    });
    const sink = createSink({
      dirty: new Set(),
      writes: [],
      applyUpsert: (document) => {
        applied.push(document.draftId);
        if (document.draftId === "d1") {
          useAuthStore.setState({
            status: "signed-in",
            contextMetadata: { userId: "user-b", username: "b" },
          });
        }
        return Promise.resolve();
      },
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(
            listResponse([first, second], 9, EMPTY_LIST_TOMBSTONES),
          ),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();

    await vi.waitFor(() => {
      expect(applied).toEqual(["d1"]);
    });
    await Promise.resolve();
    await Promise.resolve();
    // Row 2 is never applied, and nothing below the loop runs either.
    expect(applied).toEqual(["d1"]);
    expect(sink.synced).toEqual([]);
    session.close();
  });

  describe("a listed row that fails after the loop moved past it", () => {
    // Rows are installed and acknowledged together, after the loop has moved
    // on, so a row's failure arrives while a later row is being read or once
    // the last is queued. It must stop the listing there, as the row's own
    // apply did when each was awaited, and no rejection may go unhandled.
    const rows = ["d1", "d2", "d3"].map((draftId, index) =>
      landingDocument({ draftId, revision: index + 2 }),
    );

    function startListing(input: {
      readonly rows: ReadonlyArray<DraftDocument>;
      readonly queueUpsert: DraftListing["queueUpsert"];
      readonly rememberSynced: DraftMirrorSink["rememberSynced"];
    }): {
      readonly dropped: readonly string[];
      readonly failed: () => void;
    } {
      const dropped: string[] = [];
      const warn = vi.spyOn(appLogger, "warn");
      const rejections = captureUnhandledRejections();
      const session = new DraftMirrorSession({
        hostId: HOST_ID,
        rpc: createRpc({
          list: () =>
            Promise.resolve(listResponse(input.rows, 9, EMPTY_LIST_TOMBSTONES)),
          upsert: (write) =>
            Promise.resolve({
              draft: landingDocument({
                draftId: write.draftId,
                revision: write.revision + 1,
              }),
            }),
          delete: () => Promise.resolve({ deleted: true }),
        }),
        streamClient: createStreamHarness().client,
        sink: {
          ...createSink({
            dirty: new Set(),
            writes: [],
            rememberSynced: input.rememberSynced,
            dropAbsentFromList: (hostId, _listedIds) => {
              dropped.push(hostId);
            },
          }),
          openListing: openListingThrough(
            input.queueUpsert,
            input.rememberSynced,
          ),
        },
        timing: { debounceMs: 0, maxWaitMs: 0 },
        now: () => 0,
      });
      onTestFinished(() => {
        session.close();
        rejections.stop();
        warn.mockRestore();
      });
      session.start();
      return {
        dropped,
        failed: () => {
          expect(warn).toHaveBeenCalledWith(
            "[draft-mirror] drafts.list failed; staying local",
            expect.anything(),
          );
          expect(rejections.seen).toEqual([]);
        },
      };
    }

    /** A row whose read the test finishes, and whose install then lands. */
    function heldRead(): {
      readonly queue: Promise<QueuedDraftUpsert>;
      readonly finish: () => void;
    } {
      let finish: () => void = () => undefined;
      const queue = new Promise<QueuedDraftUpsert>((resolve) => {
        finish = () => {
          resolve({ installed: Promise.resolve() });
        };
      });
      return { queue, finish: () => finish() };
    }

    it("stops at the row after one whose install failed", async () => {
      const queued: string[] = [];
      let failFirst: (error: Error) => void = () => undefined;
      const second = heldRead();
      const listing = startListing({
        rows,
        rememberSynced: () => undefined,
        queueUpsert: (document) => {
          queued.push(document.draftId);
          if (document.draftId === "d1") {
            return Promise.resolve({
              installed: new Promise<void>((_resolve, reject) => {
                failFirst = reject;
              }),
            });
          }
          if (document.draftId === "d2") return second.queue;
          return Promise.resolve({ installed: Promise.resolve() });
        },
      });

      await vi.waitFor(() => {
        expect(queued).toEqual(["d1", "d2"]);
      });
      failFirst(new Error("install failed"));
      // The next row's read crosses a task, as a host read does.
      await new Promise((resolve) => setTimeout(resolve, 0));
      second.finish();
      await vi.waitFor(listing.failed);
      await drainRejections();
      listing.failed();
      expect(queued).toEqual(["d1", "d2"]);
      expect(listing.dropped).toEqual([]);
    });

    it("fails the listing when an acknowledgement fails, after every row was queued", async () => {
      const queued: string[] = [];
      const second = heldRead();
      const listing = startListing({
        rows,
        rememberSynced: (draftId) => {
          if (draftId === "d1") throw new Error("remember failed");
        },
        queueUpsert: (document) => {
          queued.push(document.draftId);
          if (document.draftId === "d2") return second.queue;
          return Promise.resolve({ installed: Promise.resolve() });
        },
      });

      await vi.waitFor(() => {
        expect(queued).toEqual(["d1", "d2"]);
      });
      second.finish();
      await vi.waitFor(listing.failed);
      await drainRejections();
      listing.failed();
      expect(queued).toEqual(["d1", "d2", "d3"]);
      expect(listing.dropped).toEqual([]);
    });

    it("fails the listing when its last row's install fails", async () => {
      let failOnly: (error: Error) => void = () => undefined;
      const queued: string[] = [];
      const listing = startListing({
        rows: rows.slice(0, 1),
        rememberSynced: () => undefined,
        queueUpsert: (document) => {
          queued.push(document.draftId);
          return Promise.resolve({
            installed: new Promise<void>((_resolve, reject) => {
              failOnly = reject;
            }),
          });
        },
      });

      await vi.waitFor(() => {
        expect(queued).toEqual(["d1"]);
      });
      failOnly(new Error("install failed"));
      await vi.waitFor(listing.failed);
      await drainRejections();
      listing.failed();
      expect(listing.dropped).toEqual([]);
    });
  });

  it("ignores a previous store's late write acknowledgement before ordering new stream rows", async () => {
    const stream = createStreamHarness();
    const list = vi
      .fn<DraftsHostRpc["list"]>()
      .mockResolvedValueOnce({
        ...listResponse([], 1, []),
        storeId: crypto.randomUUID(),
      })
      .mockResolvedValue({
        ...listResponse([], 0, []),
        storeId: crypto.randomUUID(),
      });
    const sent = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const dirty = new Set<string>();
    const writes: DraftDirtyWrite[] = [];
    const sink = createSink({ dirty, writes });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      streamClient: stream.client,
      sink,
      timing: undefined,
      now: undefined,
      rpc: createRpc({
        list,
        upsert: async () => {
          sent.resolve();
          await release.promise;
          return { draft: landingDocument({ draftId: "d", revision: 9 }) };
        },
        delete: () => Promise.reject(new Error("Unexpected delete")),
      }),
    });
    onTestFinished(() => session.close());
    await session.refresh();
    dirty.add("d");
    writes.push({ write: landingWrite("d", 0), generation: 1 });
    const flush = session.flush(["d"]);
    await sent.promise;
    dirty.clear();
    writes.length = 0;
    await session.refresh();
    release.resolve();
    await flush;
    expect(sink.synced).toEqual([]);
    stream.emit({
      kind: "delete",
      hasBinaryPayload: false,
      draftId: "d",
      revision: 1,
      storeSeq: 1,
    });
    expect(sink.deletes).toEqual(["d"]);
  });

  it("drops a delayed stream install and its acknowledgement when the host replaces its store", async () => {
    const stream = createStreamHarness();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const applied: string[] = [];
    const present: boolean[] = [];
    const replacement = {
      ...listResponse([], 0, []),
      storeId: crypto.randomUUID(),
    };
    const list = vi
      .fn<DraftsHostRpc["list"]>()
      .mockResolvedValueOnce({
        ...listResponse([], 1, []),
        storeId: crypto.randomUUID(),
      })
      .mockResolvedValue(replacement);
    const sink = createSink({
      dirty: new Set(),
      writes: [],
      applyUpsert: async (doc, current) => {
        entered.resolve();
        await release.promise;
        if (!current()) return false;
        applied.push(doc.draftId);
        return true;
      },
      dropAbsentFromList: (_host, ids) => {
        present.push(ids.has("d"));
      },
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      streamClient: stream.client,
      sink,
      rpc: createRpc({
        list,
        upsert: () => Promise.reject(new Error("Unexpected write")),
        delete: () => Promise.reject(new Error("Unexpected delete")),
      }),
      timing: undefined,
      now: undefined,
    });
    onTestFinished(() => session.close());
    await session.refresh();
    const frame = {
      kind: "upsert" as const,
      hasBinaryPayload: false as const,
      storeSeq: 10,
      draftId: "d",
      revision: 2,
      draft: landingDocument({ draftId: "d", revision: 2 }),
    };
    const install = vi.spyOn(sink, "applyUpsert");
    stream.emit(frame);
    await entered.promise;
    await session.refresh();
    release.resolve();
    const attempt = install.mock.results.at(0);
    if (attempt?.type !== "return") throw new Error("Missing stream install");
    expect(await attempt.value).toBe(false);
    expect(present.at(-1)).toBe(false);
    expect(applied).toEqual([]);
    expect(sink.synced).toEqual([]);
  });

  it("does not reinstall a row deleted on the replacement stream before its first list returns", async () => {
    const stream = createStreamHarness();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const storeId = crypto.randomUUID();
    const stale = landingDocument({ draftId: "d", revision: 1 });
    const list = vi
      .fn<DraftsHostRpc["list"]>()
      .mockResolvedValueOnce({
        ...listResponse([], 1, []),
        storeId: crypto.randomUUID(),
      })
      .mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return { ...listResponse([stale], 5, []), storeId };
      })
      .mockResolvedValueOnce({ ...listResponse([], 6, []), storeId });
    const sink = createSink({ dirty: new Set(), writes: [] });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      streamClient: stream.client,
      sink,
      timing: undefined,
      now: undefined,
      rpc: createRpc({
        list,
        upsert: () => Promise.reject(new Error("Unexpected write")),
        delete: () => Promise.reject(new Error("Unexpected delete")),
      }),
    });
    onTestFinished(() => session.close());
    await session.refresh();
    const reconnect = session.refresh();
    await entered.promise;
    stream.emit({
      kind: "delete",
      draftId: "d",
      revision: 2,
      storeSeq: 6,
      hasBinaryPayload: false,
    });
    release.resolve();
    await reconnect;
    expect(sink.deletes).toEqual(["d"]);
    expect(sink.upserts).toEqual([]);
    expect(sink.synced).toEqual([{ draftId: "d", hostRevision: 2 }]);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("recovers once when the store changes again while confirming a reconnect", async () => {
    const stream = createStreamHarness();
    const third = crypto.randomUUID();
    const confirming = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    const list = vi
      .fn<DraftsHostRpc["list"]>()
      .mockResolvedValueOnce({
        ...listResponse([], 1, []),
        storeId: crypto.randomUUID(),
      })
      .mockResolvedValueOnce({
        ...listResponse([], 5, []),
        storeId: crypto.randomUUID(),
      })
      .mockImplementationOnce(async () => {
        confirming.resolve();
        await reply.promise;
        return { ...listResponse([], 0, []), storeId: third };
      })
      .mockResolvedValue({ ...listResponse([], 0, []), storeId: third });
    const sink = createSink({ dirty: new Set(), writes: [] });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      streamClient: stream.client,
      sink,
      timing: undefined,
      now: undefined,
      rpc: createRpc({
        list,
        upsert: () => Promise.reject(new Error("Unexpected write")),
        delete: () => Promise.reject(new Error("Unexpected delete")),
      }),
    });
    onTestFinished(() => session.close());
    await session.refresh();
    stream.emitStatus("open");
    const reconnect = session.refresh();
    await confirming.promise;
    stream.emitStatus("open");
    reply.resolve();
    await reconnect;
    stream.emit({
      kind: "delete",
      draftId: "d",
      revision: 1,
      storeSeq: 1,
      hasBinaryPayload: false,
    });
    expect(sink.deletes).toEqual(["d"]);
    expect(list).toHaveBeenCalledTimes(4);
  });

  it("keeps a live frame newer than a late reconnect listing, and acknowledges it once its install lands", async () => {
    const stream = createStreamHarness();
    const stale = landingDocument({ draftId: "d", revision: 1 });
    const live = landingDocument({ draftId: "d", revision: 2 });
    const liveEntered = Promise.withResolvers<void>();
    const liveInstalled = Promise.withResolvers<void>();
    const reconnectListing = Promise.withResolvers<void>();
    const lateListing = Promise.withResolvers<DraftsListResponse>();
    const listedAgain = Promise.withResolvers<void>();
    const acknowledged = Promise.withResolvers<void>();
    const applied: number[] = [];
    const synced: Array<{ draftId: string; hostRevision: number }> = [];
    const list = vi
      .fn<DraftsHostRpc["list"]>()
      .mockResolvedValueOnce(listResponse([], 1, EMPTY_LIST_TOMBSTONES))
      .mockImplementationOnce(() => {
        reconnectListing.resolve();
        return lateListing.promise;
      });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list,
        upsert: () => Promise.reject(new Error("not used")),
        delete: () => Promise.reject(new Error("not used")),
      }),
      streamClient: stream.client,
      sink: createSink({
        dirty: new Set(),
        writes: [],
        applyUpsert: (document) => {
          applied.push(document.revision);
          if (document.revision !== live.revision) return Promise.resolve();
          liveEntered.resolve();
          return liveInstalled.promise;
        },
        rememberSynced: (draftId, hostRevision) => {
          synced.push({ draftId, hostRevision });
          acknowledged.resolve();
        },
        dropAbsentFromList: (_hostId, listedIds) => {
          if (listedIds.has("d")) listedAgain.resolve();
        },
      }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    onTestFinished(() => session.close());

    await session.refresh();
    stream.emitStatus("open");
    stream.emitStatus("open");
    await reconnectListing.promise;
    // The live stream delivers revision 2 after the listing's snapshot S = 5,
    // while the listing is still waiting, and its install is slow.
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 6,
      draftId: "d",
      revision: 2,
      draft: live,
    });
    await liveEntered.promise;
    lateListing.resolve(listResponse([stale], 5, EMPTY_LIST_TOMBSTONES));
    await listedAgain.promise;

    expect(applied).toEqual([2]);
    expect(synced).toEqual([]);
    liveInstalled.resolve();
    await acknowledged.promise;
    expect(applied).toEqual([2]);
    expect(synced).toEqual([{ draftId: "d", hostRevision: 2 }]);
  });

  it("acknowledges none of the listed rows while an install is pending, nor after the account moved before the last one landed", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "a" },
    });
    const installs = new Map<string, () => void>();
    const installed = new Map<string, Promise<void>>();
    const base = createSink({ dirty: new Set(), writes: [] });
    const sink: DraftMirrorSink = {
      ...base,
      openListing: openListingThrough(
        (document) => {
          const landing = new Promise<void>((resolve) => {
            installs.set(document.draftId, resolve);
          });
          installed.set(document.draftId, landing);
          return Promise.resolve({ installed: landing });
        },
        (...sync) => {
          base.rememberSynced(...sync);
        },
      ),
    };
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(
            listResponse(
              [
                landingDocument({ draftId: "d1", revision: 2 }),
                landingDocument({ draftId: "d2", revision: 3 }),
              ],
              9,
              EMPTY_LIST_TOMBSTONES,
            ),
          ),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect([...installs.keys()]).toEqual(["d1", "d2"]);
    });
    expect(base.synced).toEqual([]);

    installs.get("d1")?.();
    await installed.get("d1");
    expect(base.synced).toEqual([]);

    // The account moves between d2's queue and its install, with no close.
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-b", username: "b" },
    });
    installs.get("d2")?.();
    await installed.get("d2");
    // Joins the bootstrap in flight: it has decided on the batch when this
    // returns, and the account has moved.
    await session.refresh();
    expect(base.synced).toEqual([]);
    session.close();
  });

  it("abandons a bootstrap when the session closes in the hop OUT of the row loop (DRIVE RED)", async () => {
    // Every row is dirty, so the loop awaits nothing and its own post-apply
    // guard never runs. Awaiting the loop still yields, and a close landing in
    // that hop used to reach the tombstones and the absence sweep - which is
    // how a superseded bootstrap drops rows a newer one installed.
    const dirty = landingDocument({ draftId: "d1", revision: 2 });
    const dropped: string[] = [];
    let closeSession: () => void = () => undefined;
    const sink = createSink({
      dirty: new Set(["d1"]),
      writes: [],
      dropAbsentFromList: (hostId, _listedIds) => {
        dropped.push(hostId);
      },
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(
            listResponse([dirty], 9, [{ draftId: "t1", revision: 4 }]),
          ),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    // The close lands while the row loop is running - synchronously, from the
    // dirty check, so the only guard left between it and the sink mutations is
    // the one on the far side of the loop's own await.
    closeSession = () => {
      session.close();
    };
    let closed = false;
    const dirtyIds = new Set(["d1"]);
    Object.defineProperty(sink, "isDirty", {
      value: (draftId: string): boolean => {
        if (!closed) {
          closed = true;
          closeSession();
        }
        return dirtyIds.has(draftId);
      },
    });
    session.start();

    await vi.waitFor(() => {
      expect(closed).toBe(true);
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(sink.deletes).toEqual([]);
    expect(sink.synced).toEqual([]);
    expect(dropped).toEqual([]);
  });

  it("abandons a bootstrap when the session closes inside the LAST row's apply (DRIVE RED)", async () => {
    // The per-row guard above is at the TOP of the iteration, so it never runs
    // again after the final row: closing during the last apply still reached
    // `rememberIncomingSynced`, the tombstones and the absence sweep. An
    // absence sweep from a superseded bootstrap drops rows a NEWER bootstrap
    // already installed, which is the same cross-account failure one step
    // later.
    const only = landingDocument({ draftId: "d1", revision: 2 });
    const applied: string[] = [];
    const dropped: string[] = [];
    let closeSession: () => void = () => undefined;
    const sink = createSink({
      dirty: new Set(),
      writes: [],
      applyUpsert: (document) => {
        applied.push(document.draftId);
        closeSession();
        return Promise.resolve();
      },
      dropAbsentFromList: (hostId, _listedIds) => {
        dropped.push(hostId);
      },
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(
            listResponse([only], 9, [{ draftId: "t1", revision: 4 }]),
          ),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    closeSession = () => {
      session.close();
    };
    session.start();

    await vi.waitFor(() => {
      expect(applied).toEqual(["d1"]);
    });
    // Drain the microtask the apply's continuation is queued on, so a missing
    // post-await guard has actually run its mutations by the time we look.
    await Promise.resolve();
    await Promise.resolve();
    expect(sink.synced).toEqual([]);
    expect(sink.deletes).toEqual([]);
    expect(dropped).toEqual([]);
  });

  it("drops a subscribe upsert of an omitted list id whose storeSeq is not newer", async () => {
    const sink = createSink({ dirty: new Set(), writes: [] });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(listResponse([], 21, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: false }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(sink.upserts).toEqual([]);
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 21,
      draftId: "ghost",
      revision: 1,
      draft: landingDocument({ draftId: "ghost", revision: 1 }),
    });
    // Yield first: the frame handler is async, so asserting in the emitting
    // tick would pass even if the stale frame were accepted one await later.
    await Promise.resolve();
    expect(sink.upserts).toEqual([]);
  });

  describe("a subscribe upsert whose install did not land", () => {
    const upsertFrame = (
      revision: number,
      storeSeq: number,
    ): DraftsSubscribeServerFrameV11 => ({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq,
      draftId: "d1",
      revision,
      draft: landingDocument({ draftId: "d1", revision }),
    });
    const deleteFrame = (
      revision: number,
      storeSeq: number,
    ): DraftsSubscribeServerFrameV11 => ({
      kind: "delete",
      hasBinaryPayload: false,
      storeSeq,
      draftId: "d1",
      revision,
    });

    /**
     * A session listed at `snapshotSeq` 21 whose every install waits for the
     * test: `installs[n]` is the n-th `applyUpsert`, resolved with what it
     * landed. A frame's accept-or-drop is decided before its first await, so
     * `installs.length` is exact as soon as `emit` returns.
     */
    async function mount(dirty: Set<string>) {
      const installs: Array<PromiseWithResolvers<boolean>> = [];
      const sink = createSink({
        dirty,
        writes: [],
        applyUpsert: () => {
          const install = Promise.withResolvers<boolean>();
          installs.push(install);
          return install.promise;
        },
      });
      const stream = createStreamHarness();
      const session = new DraftMirrorSession({
        hostId: HOST_ID,
        rpc: createRpc({
          list: () =>
            Promise.resolve(listResponse([], 21, EMPTY_LIST_TOMBSTONES)),
          upsert: (write) =>
            Promise.resolve({
              draft: landingDocument({ draftId: write.draftId, revision: 1 }),
            }),
          delete: () => Promise.resolve({ deleted: false }),
        }),
        streamClient: stream.client,
        sink,
        timing: { debounceMs: 0, maxWaitMs: 0 },
        now: () => 0,
      });
      onTestFinished(() => session.close());
      await session.refresh();
      return { sink, stream, installs };
    }

    async function land(
      installs: ReadonlyArray<PromiseWithResolvers<boolean>>,
      index: number,
      landed: boolean,
    ): Promise<void> {
      const install = installs.at(index);
      if (!install) throw new Error("Expected a pending install");
      install.resolve(landed);
      await install.promise;
    }

    it("applies the same revision again after an install that did not land, and acknowledges only the one that landed", async () => {
      const dirty = new Set<string>();
      const { sink, stream, installs } = await mount(dirty);
      stream.emit(upsertFrame(4, 22));
      await land(installs, 0, false);
      expect(sink.synced).toEqual([]);
      stream.emit(upsertFrame(3, 23));
      expect(installs).toHaveLength(1);

      dirty.add("d1");
      stream.emit(upsertFrame(4, 24));
      expect(installs).toHaveLength(1);

      dirty.delete("d1");
      stream.emit(upsertFrame(4, 25));
      expect(installs).toHaveLength(2);
      await land(installs, 1, true);
      expect(sink.synced).toEqual([{ draftId: "d1", hostRevision: 4 }]);
    });

    it.each<{ label: string; order: readonly [number, number] }>([
      { label: "the stale leader first", order: [0, 1] },
      { label: "the newer revision first", order: [1, 0] },
    ])(
      "replays only the highest of two provisional revisions that both did not land, $label",
      async ({ order }) => {
        const { sink, stream, installs } = await mount(new Set());
        stream.emit(upsertFrame(4, 22));
        stream.emit(upsertFrame(5, 23));
        expect(installs).toHaveLength(2);
        await land(installs, order[0], false);
        await land(installs, order[1], false);
        expect(sink.synced).toEqual([]);

        // No lower revision is replayed; the current highest is.
        stream.emit(upsertFrame(4, 24));
        expect(installs).toHaveLength(2);
        stream.emit(upsertFrame(5, 25));
        expect(installs).toHaveLength(3);
        await land(installs, 2, true);
        expect(sink.synced).toEqual([{ draftId: "d1", hostRevision: 5 }]);
      },
    );

    it.each<{
      label: string;
      overtaker: DraftsSubscribeServerFrameV11;
      landsFirst: boolean;
    }>([
      {
        label: "an install that landed",
        overtaker: upsertFrame(5, 23),
        landsFirst: true,
      },
      {
        label: "a tombstone",
        overtaker: deleteFrame(5, 23),
        landsFirst: false,
      },
    ])(
      "never lowers what $label recorded when an overtaken install finally reports that it did not land",
      async ({ overtaker, landsFirst }) => {
        const { sink, stream, installs } = await mount(new Set());
        stream.emit(upsertFrame(4, 22));
        expect(installs).toHaveLength(1);
        stream.emit(overtaker);
        if (landsFirst) {
          expect(installs).toHaveLength(2);
          await land(installs, 1, true);
        } else {
          expect(sink.deletes).toEqual(["d1"]);
        }
        await land(installs, 0, false);
        const before = installs.length;

        // Neither the overtaken revision nor the revision that overtook it applies again.
        stream.emit(upsertFrame(4, 24));
        stream.emit(upsertFrame(5, 25));
        expect(installs).toHaveLength(before);
        // A genuinely newer revision still does.
        stream.emit(upsertFrame(6, 26));
        expect(installs).toHaveLength(before + 1);
        await land(installs, before, true);
      },
    );
  });

  it("stays local on E_HOST_UNSUPPORTED without applying or upserting", async () => {
    const sink = createSink({
      dirty: new Set(["d1"]),
      writes: [{ write: landingWrite("d1", 0), generation: 1 }],
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.reject(unsupportedError("drafts.list")),
        upsert: () => Promise.reject(unsupportedError("drafts.upsert")),
        delete: () => Promise.reject(unsupportedError("drafts.delete")),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    session.noteDirty("d1");
    await session.flush(["d1"]);
    expect(sink.upserts).toEqual([]);
  });

  it("does not send a flush frame with an empty draftIds list", async () => {
    const sink = createSink({ dirty: new Set(), writes: [] });
    const stream = createStreamHarness();
    let listed = false;
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => {
          listed = true;
          return Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES));
        },
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(listed).toBe(true);
    });
    await session.flush(null);
    expect(
      stream.sent.filter(
        (frame) =>
          frame.kind === "flush" &&
          Array.isArray(frame.draftIds) &&
          frame.draftIds.length === 0,
      ),
    ).toEqual([]);
  });

  it("does not publish a draft sent while its images upload", async () => {
    const pendingDeletes = new Set<string>();
    const uploading = Promise.withResolvers<void>();
    const uploaded = Promise.withResolvers<void>();
    const sink = createSink({
      dirty: new Set(["live", "sent"]),
      writes: [
        { write: landingWrite("live", 0), generation: 1 },
        { write: landingWrite("sent", 0), generation: 1 },
      ],
      pendingDeletes,
      prepareWrite: async (_hostId, write) => {
        if (write.draftId === "sent") {
          uploading.resolve();
          await uploaded.promise;
        }
        return write;
      },
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 60_000, maxWaitMs: 60_000 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(stream.subscribeCalls.count).toBe(1);
    });
    session.noteDirty("live");
    session.noteDirty("sent");

    const saved = session.flush(null);
    await uploading.promise;
    pendingDeletes.add("sent");
    uploaded.resolve();
    await saved;

    expect(stream.sent).toEqual([{ kind: "flush", draftIds: ["live"] }]);
    session.close();
  });

  it("does not write back a draft whose delete settles after an edit", async () => {
    vi.useFakeTimers();
    const pendingDeletes = new Set(["d1"]);
    const upserted: string[] = [];
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) => {
          upserted.push(write.draftId);
          return Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          });
        },
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink: {
        ...createSink({
          dirty: new Set(["d1", "d2"]),
          writes: [
            { write: landingWrite("d1", 0), generation: 1 },
            { write: landingWrite("d2", 0), generation: 1 },
          ],
          pendingDeletes,
        }),
        composerReceipt: (draftId) =>
          pendingDeletes.has(draftId)
            ? { hostId: HOST_ID, retract: false }
            : null,
      },
      timing: { debounceMs: 500, maxWaitMs: 2_000 },
      now: () => 0,
    });
    session.noteDirty("d1");
    session.noteDirty("d2");
    pendingDeletes.delete("d1");
    await vi.advanceTimersByTimeAsync(500);

    expect(upserted).toEqual(["d2"]);
    session.close();
  });

  it("saves with the next flush an edit main could not answer for", async () => {
    vi.useFakeTimers();
    const writes: DraftDirtyWrite[] = [];
    const upserted: string[] = [];
    const sink = createSink({ dirty: new Set(["d1"]), writes });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) => {
          upserted.push(write.draftId);
          return Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          });
        },
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 500, maxWaitMs: 2_000 },
      now: () => 0,
    });
    writes.push({ write: landingWrite("d1", 0), generation: 1 });
    const unanswered = vi.spyOn(sink, "isDeletePending").mockReturnValue(true);
    session.noteDirty("d1");
    await vi.advanceTimersByTimeAsync(500);
    expect(unanswered).toHaveBeenCalled();
    expect(upserted).toEqual([]);

    unanswered.mockRestore();
    await session.flush(null);

    expect(upserted).toEqual(["d1"]);
    session.close();
  });

  it("re-arms a bounded retry after a failed upsert", async () => {
    let attempts = 0;
    let listed = false;
    const dirty = new Set<string>();
    const writes: DraftDirtyWrite[] = [];
    const sink = createSink({ dirty, writes });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => {
          listed = true;
          return Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES));
        },
        upsert: (write) => {
          attempts += 1;
          if (attempts === 1) return Promise.reject(new Error("transient"));
          return Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: 1,
            }),
          });
        },
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: {
        debounceMs: 0,
        maxWaitMs: 0,
        retryBackoffMs: 1_000,
        maxRetryBackoffMs: 4_000,
      },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(listed).toBe(true);
    });
    vi.useFakeTimers();
    dirty.add("d1");
    writes.push({ write: landingWrite("d1", 0), generation: 1 });
    session.noteDirty("d1");
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toBe(2);
    session.close();
  });

  it("does not rememberSynced when drafts.delete reports deleted: false", async () => {
    const sink = createSink({ dirty: new Set(), writes: [] });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: false }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await expect(session.deleteOnHost("d1")).resolves.toBe(true);
    expect(sink.synced).toEqual([]);
    session.close();
    await expect(session.deleteOnHost("d1")).resolves.toBe(false);
  });

  it("treats a missing drafts.delete capability as a completed deletion", async () => {
    const pendingDeletes = new Set(["d1"]);
    const sink = createSink({ dirty: new Set(), writes: [], pendingDeletes });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, [])),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.reject(unsupportedError("drafts.delete")),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    await expect(session.deleteOnHost("d1")).resolves.toBe(true);
    expect(pendingDeletes).toEqual(new Set());
    expect(sink.settles).toEqual([
      { hostId: HOST_ID, draftId: "d1", outcome: "unsupported" },
    ]);
  });

  it("reports deleteOnHostOutcome as deleted when the host removed its row", async () => {
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink: createSink({ dirty: new Set(), writes: [] }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await expect(session.deleteOnHostOutcome("d1", null)).resolves.toBe(
      "deleted",
    );
    session.close();
  });

  it("reports deleteOnHostOutcome as absent when the host does not hold the row, while deleteOnHost still resolves true", async () => {
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: false }),
      }),
      streamClient: createStreamHarness().client,
      sink: createSink({ dirty: new Set(), writes: [] }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await expect(session.deleteOnHostOutcome("d1", null)).resolves.toBe(
      "absent",
    );
    await expect(session.deleteOnHost("d2")).resolves.toBe(true);
    session.close();
  });

  it("reports deleteOnHostOutcome as failed when the rpc rejects", async () => {
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.reject(new Error("transport error")),
      }),
      streamClient: createStreamHarness().client,
      sink: createSink({ dirty: new Set(), writes: [] }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await expect(session.deleteOnHostOutcome("d1", null)).resolves.toBe(
      "failed",
    );
    session.close();
  });

  it("reports deleteOnHostOutcome as unsupported when the drafts capability is missing", async () => {
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.reject(unsupportedError("drafts.delete")),
      }),
      streamClient: createStreamHarness().client,
      sink: createSink({ dirty: new Set(), writes: [] }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await expect(session.deleteOnHostOutcome("d1", null)).resolves.toBe(
      "unsupported",
    );
    session.close();
  });

  it("settles a bootstrap-retried pending delete as absent when the host does not hold the row", async () => {
    const pendingDeletes = new Set(["d1"]);
    const sink = createSink({ dirty: new Set(), writes: [], pendingDeletes });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: false }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(sink.settles).toEqual([
        { hostId: HOST_ID, draftId: "d1", outcome: "absent" },
      ]);
    });
    expect(pendingDeletes).toEqual(new Set());
    session.close();
  });

  it("settles a bootstrap-retried pending delete as deleted when the host removed its row", async () => {
    const pendingDeletes = new Set(["d1"]);
    const sink = createSink({ dirty: new Set(), writes: [], pendingDeletes });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(sink.settles).toEqual([
        { hostId: HOST_ID, draftId: "d1", outcome: "deleted" },
      ]);
    });
    expect(pendingDeletes).toEqual(new Set());
    session.close();
  });

  it("leaves a bootstrap-retried pending delete unsettled when the rpc rejects", async () => {
    const pendingDeletes = new Set(["d1"]);
    const sink = createSink({ dirty: new Set(), writes: [], pendingDeletes });
    let deleteAttempted = false;
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => {
          deleteAttempted = true;
          return Promise.reject(new Error("transport error"));
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(deleteAttempted).toBe(true);
    });
    expect(sink.settles).toEqual([]);
    expect(pendingDeletes).toEqual(new Set(["d1"]));
    session.close();
  });

  it("retries a pending retract with drafts.retract at bootstrap and settles deleted", async () => {
    const pendingEntries: PendingHostDelete[] = [
      { draftId: "r1", retract: true },
      { draftId: "d1", retract: false },
    ];
    const sink = createRetractTrackingSink(pendingEntries);
    const retractCalls: string[] = [];
    const deleteCalls: string[] = [];
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: (draftId) => {
          deleteCalls.push(draftId);
          return Promise.resolve({ deleted: true });
        },
        retract: (draftId) => {
          retractCalls.push(draftId);
          return Promise.resolve({ retracted: true });
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(sink.settles).toEqual([
        { hostId: HOST_ID, draftId: "r1", outcome: "deleted" },
        { hostId: HOST_ID, draftId: "d1", outcome: "deleted" },
      ]);
    });
    expect(retractCalls).toEqual(["r1"]);
    expect(deleteCalls).toEqual(["d1"]);
    session.close();
  });

  it("retries a pending retract with drafts.retract at bootstrap and settles absent", async () => {
    const pendingEntries: PendingHostDelete[] = [
      { draftId: "r1", retract: true },
      { draftId: "d1", retract: false },
    ];
    const sink = createRetractTrackingSink(pendingEntries);
    const retractCalls: string[] = [];
    const deleteCalls: string[] = [];
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: (draftId) => {
          deleteCalls.push(draftId);
          return Promise.resolve({ deleted: true });
        },
        retract: (draftId) => {
          retractCalls.push(draftId);
          return Promise.resolve({ retracted: false });
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(sink.settles).toEqual([
        { hostId: HOST_ID, draftId: "r1", outcome: "absent" },
        { hostId: HOST_ID, draftId: "d1", outcome: "deleted" },
      ]);
    });
    expect(retractCalls).toEqual(["r1"]);
    expect(deleteCalls).toEqual(["d1"]);
    session.close();
  });

  it("a host without drafts.retract settles the retract unsupported without tearing the session down", async () => {
    const pendingEntries: PendingHostDelete[] = [
      { draftId: "r1", retract: true },
    ];
    const sink = createRetractTrackingSink(pendingEntries);
    const retractCalls: string[] = [];
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
        retract: (draftId) => {
          retractCalls.push(draftId);
          if (draftId === "r1") {
            return Promise.reject(unsupportedError("drafts.retract"));
          }
          return Promise.resolve({ retracted: true });
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(sink.settles).toEqual([
        { hostId: HOST_ID, draftId: "r1", outcome: "unsupported" },
      ]);
    });
    // The retract capability being missing does not tear the whole drafts
    // session down: a fresh retract still reaches the rpc instead of being
    // short-circuited to "unsupported" by a wrongly-flipped capability flag.
    await expect(session.retractOnHostOutcome("r2")).resolves.toBe("deleted");
    expect(retractCalls).toEqual(["r1", "r2"]);
    session.close();
  });

  it("a transport failure leaves the retract pending", async () => {
    const pendingEntries: PendingHostDelete[] = [
      { draftId: "r1", retract: true },
    ];
    const sink = createRetractTrackingSink(pendingEntries);
    let retractCalls = 0;
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
        retract: () => {
          retractCalls += 1;
          return Promise.reject(new Error("transport error"));
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(retractCalls).toBeGreaterThanOrEqual(1);
    });
    expect(sink.settles).toEqual([]);
    await expect(session.retractOnHostOutcome("r1")).resolves.toBe("failed");
    expect(sink.settles).toEqual([]);
    session.close();
  });

  it("does not erase a composer draft synced to host A when host B bootstraps", async () => {
    const typed = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "keep me" }],
        },
      ],
    };
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-x"))]: {
          content: typed,
          selection: { from: 1, to: 8 },
          browserAnnotations: [],
          resetEpoch: 3,
          revision: 2,
          draftId: "draft-x",
          hostRevision: 4,
          lastTouchedAt: 1,
          generation: 1,
          syncedGeneration: 1,
          ownerHostId: null,
          origin: null,
          supersedes: null,
          publication: null,
          chatTitle: null,
          epicTitle: null,
        },
      },
    });
    const boundHostByChatId = new Map([["chat-x", "host-a"]]);
    let hostBDropped = false;
    const applyComposerUpsert: DraftMirrorSink["applyUpsert"] = (document) => {
      applyComposerHostDocument(document);
      return Promise.resolve();
    };
    const sink: DraftMirrorSink = {
      heldDraftIds: () => new Set(["draft-x"]),
      heldDraftsForHost: () => [],
      renumber: () => undefined,
      copySpentDraft: () => null,
      isDirty: (draftId) => composerDraftIsDirty(draftId),
      isDeletePending: () => false,
      pendingDeletesForHost: () => [],
      settleDelete: (_hostId, _draftId, _outcome) => {
        void _hostId;
        void _draftId;
        void _outcome;
      },
      applyUpsert: applyComposerUpsert,
      openListing: openListingThrough(
        queueThroughApply(applyComposerUpsert),
        () => undefined,
      ),
      flushEdit: () => undefined,
      applyDelete: (draftId) => {
        applyComposerHostDelete(draftId);
      },
      collectDirtyWrites: () => Promise.resolve([]),
      rememberSynced: () => undefined,
      prepareWrite: (_hostId, write) => Promise.resolve(write),
      dropAbsentFromList: (hostId, listedIds) => {
        if (hostId === "host-b") hostBDropped = true;
        dropComposerAbsentFromList(hostId, listedIds, boundHostByChatId);
      },
      adoptUnadoptedLandingDrafts: (_hostId, _wanted) => {
        void _hostId;
        void _wanted;
        return Promise.resolve();
      },
      applyCloudScope: () => undefined,
    };
    const listed: DraftDocument = {
      draftId: "draft-x",
      kind: "chat-composer",
      target: { epicId: "epic-1", chatId: "chat-x", blockId: null },
      revision: 4,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: typed,
        selection: { from: 1, to: 8 },
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    const sessionA = new DraftMirrorSession({
      hostId: "host-a",
      rpc: createRpc({
        list: () =>
          Promise.resolve(listResponse([listed], 3, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    const sessionB = new DraftMirrorSession({
      hostId: "host-b",
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    sessionA.start();
    await vi.waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat("chat-x"))
        ]?.draftId,
      ).toBe("draft-x");
    });
    const epochAfterA =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat("chat-x"))]
        ?.resetEpoch ?? -1;
    sessionB.start();
    await vi.waitFor(() => {
      expect(hostBDropped).toBe(true);
    });
    const afterB =
      useComposerDraftStore.getState().drafts[
        chatDraftKey(epic1Chat("chat-x"))
      ];
    expect(afterB?.content).toEqual(typed);
    expect(afterB?.resetEpoch).toBe(epochAfterA);
    expect(afterB?.selection).toEqual({ from: 1, to: 8 });
    sessionA.close();
    sessionB.close();
    useComposerDraftStore.setState({ drafts: {} });
  });

  it("clears stale composer content from a list tombstone after missing the delete frame", async () => {
    const typed = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "already sent" }],
        },
      ],
    };
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-x"))]: {
          content: typed,
          selection: { from: 1, to: 13 },
          browserAnnotations: [],
          resetEpoch: 3,
          revision: 2,
          draftId: "draft-x",
          hostRevision: 4,
          lastTouchedAt: 1,
          generation: 1,
          syncedGeneration: 1,
          ownerHostId: null,
          origin: null,
          supersedes: null,
          publication: null,
          chatTitle: null,
          epicTitle: null,
        },
      },
    });
    const boundHostByChatId = new Map([["chat-x", HOST_ID]]);
    const applyComposerUpsert: DraftMirrorSink["applyUpsert"] = (document) => {
      applyComposerHostDocument(document);
      return Promise.resolve();
    };
    const sink: DraftMirrorSink = {
      heldDraftIds: () => new Set(["draft-x"]),
      heldDraftsForHost: () => [],
      renumber: () => undefined,
      copySpentDraft: () => null,
      isDirty: (draftId) => composerDraftIsDirty(draftId),
      isDeletePending: () => false,
      pendingDeletesForHost: () => [],
      settleDelete: (_hostId, _draftId, _outcome) => {
        void _hostId;
        void _draftId;
        void _outcome;
      },
      applyUpsert: applyComposerUpsert,
      openListing: openListingThrough(
        queueThroughApply(applyComposerUpsert),
        () => undefined,
      ),
      flushEdit: () => undefined,
      applyDelete: (draftId) => {
        applyComposerHostDelete(draftId);
      },
      collectDirtyWrites: () => Promise.resolve([]),
      rememberSynced: () => undefined,
      prepareWrite: (_hostId, write) => Promise.resolve(write),
      dropAbsentFromList: (hostId, listedIds) => {
        dropComposerAbsentFromList(hostId, listedIds, boundHostByChatId);
      },
      adoptUnadoptedLandingDrafts: (_hostId, _wanted) => {
        void _hostId;
        void _wanted;
        return Promise.resolve();
      },
      applyCloudScope: () => undefined,
    };
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () =>
          Promise.resolve(
            listResponse([], 20, [{ draftId: "draft-x", revision: 5 }]),
          ),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat("chat-x"))
        ]?.resetEpoch,
      ).toBe(4);
    });
    const after =
      useComposerDraftStore.getState().drafts[
        chatDraftKey(epic1Chat("chat-x"))
      ];
    expect(after?.content).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    expect(after?.selection).toEqual({ from: 1, to: 1 });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 21,
      draftId: "draft-x",
      revision: 6,
      draft: {
        draftId: "draft-x",
        kind: "chat-composer",
        target: { epicId: "epic-1", chatId: "chat-x", blockId: null },
        revision: 6,
        lastTouchedAt: 2,
        workspace: null,
        supersedes: null,
        ownerHostId: HOST_ID,
        origin: "own",
        adoption: { state: "adopted", hostId: HOST_ID },
        publication: {
          status: "unpublished",
          lastPublishedAt: null,
          publishedRevision: null,
          halted: null,
        },
        portable: {
          content: typed,
          selection: { from: 1, to: 13 },
          runSettings: null,
          composerMode: "chat",
          blobHashes: [],
          closed: false,
        },
      },
    });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat("chat-x"))]
        ?.content,
    ).toEqual(typed);
    session.close();
    useComposerDraftStore.setState({ drafts: {} });
  });

  it("orders deletion behind an already-dispatched upsert", async () => {
    let finishUpsert: () => void = () => {
      throw new Error("upsert did not start");
    };
    const order: string[] = [];
    const write = landingWrite("ordered", 0);
    const sink = createSink({
      dirty: new Set([write.draftId]),
      writes: [{ write, generation: 1 }],
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, [])),
        upsert: async () => {
          order.push("upsert-start");
          await new Promise<void>((resolve) => {
            finishUpsert = resolve;
          });
          order.push("upsert-end");
          return {
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          };
        },
        delete: () => {
          order.push("delete");
          return Promise.resolve({ deleted: true });
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => expect(order).toEqual(["upsert-start"]));
    const deleting = session.deleteOnHost(write.draftId);
    await Promise.resolve();
    expect(order).toEqual(["upsert-start"]);
    finishUpsert();
    await deleting;
    expect(order).toEqual(["upsert-start", "upsert-end", "delete"]);
    session.close();
  });

  it.each(["submission", "sibling Clear", "interrupted Clear"])(
    "drops a collected write on %s during preparation",
    async (mode) => {
      const finishPrepare = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const { phoneDraftLifetimeKey } =
        await import("@/lib/persist/phone-draft-journal");
      const previous = window.localStorage.getItem(phoneDraftLifetimeKey);
      onTestFinished(() => {
        if (previous === null)
          window.localStorage.removeItem(phoneDraftLifetimeKey);
        else window.localStorage.setItem(phoneDraftLifetimeKey, previous);
      });
      const pendingDeletes = new Set<string>();
      const write = landingWrite("collected-before-submit", 0);
      let upsertCount = 0;
      const sink = createSink({
        dirty: new Set([write.draftId]),
        writes: [{ write, generation: 1 }],
        pendingDeletes,
        prepareWrite: async (_hostId, prepared) => {
          started.resolve();
          await finishPrepare.promise;
          return prepared;
        },
      });
      const session = new DraftMirrorSession({
        hostId: HOST_ID,
        rpc: createRpc({
          list: () => Promise.resolve(listResponse([], 1, [])),
          upsert: () => {
            upsertCount += 1;
            return Promise.resolve({
              draft: landingDocument({ draftId: write.draftId, revision: 1 }),
            });
          },
          delete: () => Promise.resolve({ deleted: true }),
        }),
        streamClient: createStreamHarness().client,
        sink,
        timing: { debounceMs: 0, maxWaitMs: 0 },
        now: () => 0,
      });
      const flush = session.flush([write.draftId]);
      await started.promise;
      if (mode === "submission") pendingDeletes.add(write.draftId);
      else
        window.localStorage.setItem(
          phoneDraftLifetimeKey,
          mode === "sibling Clear" ? "next" : "clearing:next",
        );
      finishPrepare.resolve();
      await flush;
      expect(sink.synced).toEqual([]);
      expect(upsertCount).toBe(0);
      session.close();
    },
  );

  it("sends nothing on the website when the draft became clean during preparation", async () => {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    const write = landingWrite("sent-by-another-tab", 0);
    const dirty = new Set([write.draftId]);
    let upsertCount = 0;
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, [])),
        upsert: () => {
          upsertCount += 1;
          return Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          });
        },
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink: createSink({
        dirty,
        writes: [{ write, generation: 1 }],
        pendingDeletes: new Set(),
        prepareWrite: (_hostId, prepared) => {
          dirty.delete(write.draftId);
          return Promise.resolve(prepared);
        },
      }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });

    await session.flush([write.draftId]);

    expect(upsertCount).toBe(0);
    session.close();
  });

  it("upserts a landing draft created after bootstrap by adopting on the sync path", async () => {
    const { status, contextMetadata } = useAuthStore.getState();
    onTestFinished(() => {
      useAuthStore.setState({ status, contextMetadata });
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "landing-owner", username: "owner" },
    });
    resetDraftMirrorCoordinatorForTests();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    bindLandingAdoptionHost(HOST_ID);
    const upserted: string[] = [];
    const rememberSynced: DraftMirrorSink["rememberSynced"] = (
      draftId,
      hostRevision,
      collectedGeneration,
      ownerHostId,
    ) => {
      landingDraftRememberSynced(draftId, hostRevision, collectedGeneration, {
        ownerHostId,
      });
    };
    const sink: DraftMirrorSink = {
      heldDraftIds: () => new Set(),
      heldDraftsForHost: () => [],
      renumber: () => undefined,
      copySpentDraft: () => null,
      isDeletePending: () => false,
      pendingDeletesForHost: () => [],
      settleDelete: (_hostId, _draftId, _outcome) => {
        void _hostId;
        void _draftId;
        void _outcome;
      },
      isDirty: (draftId) => landingDraftIsDirty(draftId),
      applyUpsert: () => Promise.resolve(),
      openListing: openListingThrough(
        queueThroughApply(() => Promise.resolve()),
        rememberSynced,
      ),
      flushEdit: () => undefined,
      applyDelete: () => undefined,
      collectDirtyWrites: (hostId) =>
        Promise.resolve(
          collectLandingDirtyWrites(hostId).map(({ draft }) => ({
            generation: draft.generation,
            write: composerDraftWrite({
              draftId: draft.id,
              kind: "landing",
              target: landingTarget(),
              revision: draft.hostRevision,
              lastTouchedAt: draft.lastTouchedAt,
              content: draft.content,
              selection: draft.selection,
              runSettings: draft.settings,
              workspace: draft.workspace,
              closed: draft.closed,
              supersedes: draft.supersedes,
            }),
          })),
        ),
      rememberSynced,
      prepareWrite: (_hostId, write) => Promise.resolve(write),
      dropAbsentFromList: () => undefined,
      adoptUnadoptedLandingDrafts: (hostId, wanted) =>
        adoptUnadoptedLandingDraftsForHost(hostId, wanted),
      applyCloudScope: () => undefined,
    };
    let listed = false;
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => {
          listed = true;
          return Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES));
        },
        upsert: (write) => {
          upserted.push(write.draftId);
          return Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: 1,
            }),
          });
        },
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(listed).toBe(true);
    });
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(
      id,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        ],
      },
      { from: 1, to: 6 },
    );
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)?.adoption,
    ).toEqual({ state: "unadopted" });
    session.noteDirty(id);
    await vi.waitFor(() => {
      expect(upserted).toEqual([id]);
    });
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)?.adoption,
    ).toEqual({ state: "adopted", hostId: HOST_ID });
    session.close();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    resetDraftMirrorCoordinatorForTests();
  });

  it("coalesces a newer landing save behind a stalled save to the latest snapshot", async () => {
    const draftId = "coalesced-landing";
    const first = landingWrite(draftId, 0);
    const latest: Extract<DraftWrite, { readonly kind: "landing" }> = {
      ...first,
      lastTouchedAt: 2,
      portable: {
        ...first.portable,
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "latest" }] },
          ],
        },
      },
    };
    const writes: DraftDirtyWrite[] = [{ write: first, generation: 1 }];
    const dirty = new Set([draftId]);
    let collectCalls = 0;
    let prepareCalls = 0;
    let finishFirstPrepare: (() => void) | undefined;
    const firstPrepare = new Promise<void>((resolve) => {
      finishFirstPrepare = resolve;
    });
    const sent: DraftWrite[] = [];
    const sink = createSink({
      dirty,
      writes,
      collectDirtyWrites: () => {
        collectCalls += 1;
        return Promise.resolve([...writes]);
      },
      prepareWrite: async (_hostId, write) => {
        prepareCalls += 1;
        if (prepareCalls === 1) await firstPrepare;
        return write;
      },
      rememberSynced: (draftId) => {
        dirty.delete(draftId);
      },
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) => {
          sent.push(write);
          return Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          });
        },
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    const firstFlush = session.flush([draftId]);
    await vi.waitFor(() => {
      expect(prepareCalls).toBe(1);
    });

    writes.splice(0, writes.length, { write: latest, generation: 2 });
    const latestFlush = session.flush([draftId]);
    await vi.waitFor(() => {
      expect(collectCalls).toBeGreaterThanOrEqual(2);
    });
    finishFirstPrepare?.();
    await Promise.all([firstFlush, latestFlush]);

    expect(sent).toEqual([first, latest]);
    session.close();
  });

  it("does not ACK an incoming landing row when a local edit lands during apply", async () => {
    const draftId = "incoming-apply-edit";
    const incoming = landingDocument({ draftId, revision: 2 });
    const stream = createStreamHarness();
    const dirty = new Set<string>();
    const applied: DraftDocument[] = [];
    let applyFinished = false;
    let finishApply: (() => void) | undefined;
    const applyGate = new Promise<void>((resolve) => {
      finishApply = resolve;
    });
    const sink = createSink({
      dirty,
      writes: [],
      applyUpsert: async (document) => {
        applied.push(document);
        await applyGate;
        applyFinished = true;
      },
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 0, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision + 1,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(stream.subscribeCalls.count).toBe(1);
    });

    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 1,
      draftId,
      revision: incoming.revision,
      draft: incoming,
    });
    await vi.waitFor(() => {
      expect(applied).toEqual([incoming]);
    });
    dirty.add(draftId);
    finishApply?.();
    await vi.waitFor(() => {
      expect(applyFinished).toBe(true);
    });
    await Promise.resolve();

    expect(sink.synced).toEqual([]);
    session.close();
  });

  it.each(["wait", "collection", "preparation"])(
    "recollects after phone recovery during %s and acknowledges the recovered generation",
    async (phase) => {
      const { PhoneDraftCommits } =
        await import("@/lib/persist/phone-draft-commits");
      const { installFakeWebLocks } =
        await import("@/lib/persist/test-support/fake-web-locks");
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const release = locks.holdGrants();
      const id = "recover-before-send";
      const first = landingWrite(id, 1);
      const latest = landingWrite(id, 2);
      const writes = [{ write: first, generation: 1 }];
      const sent: DraftWrite[] = [];
      const acknowledged: number[] = [];
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const sink = createSink({
        collectDirtyWrites: async () => {
          const snapshot = [...writes];
          if (phase === "collection" && snapshot[0].write === first) {
            paused.resolve();
            await resume.promise;
          }
          return snapshot;
        },
        prepareWrite: async (_host, write) => {
          if (phase === "preparation" && write === first) {
            paused.resolve();
            await resume.promise;
          }
          return write;
        },
        dirty: new Set(),
        writes,
        rememberSynced: (_id, _revision, generation) => {
          acknowledged.push(generation);
        },
      });
      const session = new DraftMirrorSession({
        hostId: HOST_ID,
        rpc: createRpc({
          list: () => Promise.resolve(listResponse([], 1, [])),
          upsert: (write) => {
            sent.push(write);
            return Promise.resolve({
              draft: landingDocument({ draftId: id, revision: 3 }),
            });
          },
          delete: () => Promise.resolve({ deleted: true }),
        }),
        streamClient: createStreamHarness().client,
        sink,
        timing: { debounceMs: 0, maxWaitMs: 0 },
        now: () => 0,
      });
      const queue = new PhoneDraftCommits(
        () => true,
        () => {
          writes.splice(0, 1, { write: latest, generation: 2 });
        },
      );

      const wait = queue.wait.bind(queue);
      vi.spyOn(queue, "wait").mockImplementation(() => {
        paused.resolve();
        return wait();
      });
      if (phase !== "preparation")
        queue.enqueue(() => undefined, new Set([id]));
      const flush = session.flush([id]);
      await paused.promise;
      if (phase === "preparation")
        queue.enqueue(() => undefined, new Set([id]));
      expect(sent).toEqual([]);
      const settled = navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      release();
      await settled;
      resume.resolve();
      await flush;
      expect(sent).toEqual([latest]);
      expect(acknowledged).toEqual([2]);
      session.close();
    },
  );

  it.each(["caret-only commit", "replacement content"])(
    "checks a same-generation %s during the RPC before acknowledgement",
    async (mode) => {
      const { PhoneDraftCommits } =
        await import("@/lib/persist/phone-draft-commits");
      const { installFakeWebLocks } =
        await import("@/lib/persist/test-support/fake-web-locks");
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const id = "caret-in-flight";
      const sent = Promise.withResolvers<void>();
      const response = Promise.withResolvers<{
        readonly draft: DraftDocument;
      }>();
      const write = landingWrite(id, 1);
      const writes = [{ write, generation: 1 }];
      const sink = createSink({ dirty: new Set([id]), writes });
      const session = new DraftMirrorSession({
        hostId: HOST_ID,
        rpc: createRpc({
          list: () => Promise.resolve(listResponse([], 1, [])),
          upsert: () => {
            sent.resolve();
            return response.promise;
          },
          delete: () => Promise.resolve({ deleted: true }),
        }),
        streamClient: createStreamHarness().client,
        sink,
        timing: { debounceMs: 0, maxWaitMs: 0 },
        now: () => 0,
      });
      onTestFinished(() => {
        session.close();
      });
      const flush = session.flush([id]);
      await sent.promise;
      const queue = new PhoneDraftCommits(
        () => true,
        () => {
          writes[0] = {
            generation: 1,
            write: {
              ...write,
              lastTouchedAt: 2,
              portable: {
                ...write.portable,
                content:
                  mode === "replacement content"
                    ? {
                        type: "doc",
                        content: [
                          {
                            type: "paragraph",
                            content: [{ type: "text", text: "new document" }],
                          },
                        ],
                      }
                    : write.portable.content,
                selection: { from: 1, to: 1 },
              },
            },
          };
        },
      );
      queue.enqueue(() => undefined, new Set([id]));
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      response.resolve({
        draft: landingDocument({ draftId: id, revision: 3 }),
      });
      await flush;
      expect(sink.synced).toEqual(
        mode === "replacement content"
          ? []
          : [{ draftId: id, hostRevision: 3 }],
      );
    },
  );
  it("ignores a successful upsert that answers after close", async () => {
    const draftId = "row-after-close";
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<{ readonly draft: DraftDocument }>();
    const sink = createSink({
      dirty: new Set(),
      writes: [{ write: landingWrite(draftId, 4), generation: 1 }],
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 0, EMPTY_LIST_TOMBSTONES)),
        delete: () => Promise.resolve({ deleted: true }),
        upsert: () => {
          started.resolve();
          return response.promise;
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    const flushed = session.flush([draftId]);
    await started.promise;
    session.close();
    response.resolve({ draft: landingDocument({ draftId, revision: 7 }) });
    await flushed;
    expect(sink.synced).toEqual([]);
  });

  it("advances the committed upsert frontier before acknowledging deletion", async () => {
    const draftId = "late-success-after-delete";
    const heldRow = landingDocument({ draftId, revision: 4 });
    const committedRow = landingDocument({ draftId, revision: 7 });
    const stream = createStreamHarness();
    const pendingDeletes = new Set<string>();
    const writes: DraftDirtyWrite[] = [];
    let upsertStarted = false;
    let resolveUpsert:
      | ((response: { readonly draft: DraftDocument }) => void)
      | undefined;
    const upsertResponse = new Promise<{ readonly draft: DraftDocument }>(
      (resolve) => {
        resolveUpsert = resolve;
      },
    );
    const sink = createSink({
      dirty: new Set(),
      writes,
      pendingDeletes,
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 0, EMPTY_LIST_TOMBSTONES)),
        upsert: () => {
          upsertStarted = true;
          return upsertResponse;
        },
        delete: (id) => {
          pendingDeletes.add(id);
          return Promise.resolve({ deleted: true });
        },
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(stream.subscribeCalls.count).toBe(1);
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 4,
      draftId,
      revision: heldRow.revision,
      draft: heldRow,
    });
    await Promise.resolve();
    expect(sink.upserts).toEqual([heldRow]);

    writes.push({ write: landingWrite(draftId, 4), generation: 1 });
    const upserting = session.flush([draftId]);
    await vi.waitFor(() => {
      expect(upsertStarted).toBe(true);
    });
    const deleting = session.deleteOnHost(draftId);
    resolveUpsert?.({ draft: committedRow });
    await deleting;
    pendingDeletes.delete(draftId);
    await upserting;

    // The delete ACK clears the chat-style pending receipt. Deletion must
    // include committed r7 in its tombstone frontier to reject the late echo.
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 7,
      draftId,
      revision: committedRow.revision,
      draft: committedRow,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(sink.upserts).toEqual([heldRow]);
    expect(sink.synced).toEqual([
      { draftId, hostRevision: 4 },
      { draftId, hostRevision: 0 },
    ]);
    session.close();
  });

  it("preserves a newer held row when an older retired upsert completes", async () => {
    const draftId = "late-upsert-after-delete";
    const heldRow = landingDocument({ draftId, revision: 4 });
    const committedRow = landingDocument({ draftId, revision: 7 });
    const stream = createStreamHarness();
    const pendingDeletes = new Set<string>();
    const writes: DraftDirtyWrite[] = [];
    let upsertStarted = false;
    let resolveUpsert:
      | ((response: { readonly draft: DraftDocument }) => void)
      | undefined;
    const upsertResponse = new Promise<{ readonly draft: DraftDocument }>(
      (resolve) => {
        resolveUpsert = resolve;
      },
    );
    const sink = createSink({
      dirty: new Set(),
      writes,
      pendingDeletes,
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 0, EMPTY_LIST_TOMBSTONES)),
        upsert: () => {
          upsertStarted = true;
          return upsertResponse;
        },
        delete: (id) => {
          pendingDeletes.add(id);
          return Promise.resolve({ deleted: true });
        },
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(stream.subscribeCalls.count).toBe(1);
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 4,
      draftId,
      revision: heldRow.revision,
      draft: heldRow,
    });
    await Promise.resolve();
    expect(sink.upserts).toEqual([heldRow]);

    writes.push({ write: landingWrite(draftId, 4), generation: 1 });
    const upserting = session.flush([draftId]);
    await vi.waitFor(() => {
      expect(upsertStarted).toBe(true);
    });
    const deleting = session.deleteOnHost(draftId);
    const newerHeldRow = landingDocument({ draftId, revision: 9 });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 9,
      draftId,
      revision: newerHeldRow.revision,
      draft: newerHeldRow,
    });
    await Promise.resolve();
    expect(sink.upserts).toEqual([heldRow, newerHeldRow]);
    resolveUpsert?.({ draft: committedRow });
    await deleting;
    pendingDeletes.delete(draftId);
    await upserting;

    // The chat-style pending receipt is cleared after the ACK. The held
    // tombstone, not a durable landing receipt, must still reject this late
    // echo and any older response.
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 7,
      draftId,
      revision: committedRow.revision,
      draft: committedRow,
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 9,
      draftId,
      revision: newerHeldRow.revision,
      draft: newerHeldRow,
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 6,
      draftId,
      revision: 6,
      draft: landingDocument({ draftId, revision: 6 }),
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(sink.upserts).toEqual([heldRow, newerHeldRow]);
    expect(sink.synced).toEqual([
      { draftId, hostRevision: 4 },
      { draftId, hostRevision: 0 },
    ]);
    session.close();
  });

  it("drops waiting landing saves at delete and gates generations appended after it", async () => {
    const draftId = "cancelled-landing";
    const first = landingWrite(draftId, 0);
    const second: Extract<DraftWrite, { readonly kind: "landing" }> = {
      ...first,
      lastTouchedAt: 2,
    };
    const third: Extract<DraftWrite, { readonly kind: "landing" }> = {
      ...first,
      lastTouchedAt: 3,
    };
    const writes: DraftDirtyWrite[] = [{ write: first, generation: 1 }];
    const dirty = new Set([draftId]);
    const pendingDeletes = new Set<string>();
    let collectCalls = 0;
    let finishFirstUpsert: (() => void) | undefined;
    let upsertStarted = false;
    const firstUpsert = new Promise<void>((resolve) => {
      finishFirstUpsert = resolve;
    });
    const sent: DraftWrite[] = [];
    const deletes: string[] = [];
    const sink = createSink({
      dirty,
      writes,
      pendingDeletes,
      collectDirtyWrites: () => {
        collectCalls += 1;
        return Promise.resolve([...writes]);
      },
      rememberSynced: (draftId) => {
        dirty.delete(draftId);
      },
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: (write) => {
          sent.push(write);
          upsertStarted = true;
          return firstUpsert.then(() => ({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }));
        },
        delete: (draftId) => {
          deletes.push(draftId);
          return Promise.resolve({ deleted: true });
        },
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    const firstFlush = session.flush([draftId]);
    await vi.waitFor(() => {
      expect(upsertStarted).toBe(true);
    });

    writes.splice(0, writes.length, { write: second, generation: 2 });
    const secondFlush = session.flush([draftId]);
    await vi.waitFor(() => {
      expect(collectCalls).toBeGreaterThanOrEqual(2);
    });
    pendingDeletes.add(draftId);
    const deleting = session.deleteOnHost(draftId);

    writes.splice(0, writes.length, { write: third, generation: 3 });
    const thirdFlush = session.flush([draftId]);
    await vi.waitFor(() => {
      expect(collectCalls).toBeGreaterThanOrEqual(3);
    });
    finishFirstUpsert?.();
    await Promise.all([firstFlush, secondFlush, thirdFlush, deleting]);

    expect(sent).toEqual([first]);
    expect(deletes).toEqual([draftId]);
    session.close();
  });

  // ─── F6: close() fences the blob memo ───────────────────────────────────

  const BLOB_HOST = "host-close-fence";
  const BLOB_OWNER = "owner-close-fence";

  it("F6 (10): close() fences a late putBlob acknowledgement - a confirmation that lands after close is not recorded", async () => {
    // Real bytes, a real upload dispatched, `close()` called while it is
    // still on the wire, and only THEN the response resolves.
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const hash = await putAndEnd(startImageWrite(), bytes);
    let releaseUpload: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const request = (async (_method, _params) => {
      await gate;
      return { ok: true as const };
    }) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const uploadPromise = putDraftBlobs(BLOB_HOST, client, [hash], BLOB_OWNER);
    // The request has dispatched (it is parked on `gate`, inside the
    // client's own `request` call) by the time we get here - synchronous up
    // to its first await, same as every other upload-in-flight fixture in
    // this suite.

    const session = new DraftMirrorSession({
      hostId: BLOB_HOST,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: () => Promise.reject(new Error("not used")),
        delete: () => Promise.reject(new Error("not used")),
      }),
      streamClient: createStreamHarness().client,
      sink: createSink({ dirty: new Set(), writes: [] }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.close();

    releaseUpload();
    const confirmed = await uploadPromise;

    // The acknowledgement is unconfirmed, so a later session may retry it.
    expect(confirmed).toEqual([]);
    // The memo agrees: the send gate must not trust bytes on a connection this
    // client has stopped talking to.
    expect(isDraftBlobConfirmed(BLOB_HOST, hash, BLOB_OWNER)).toBe(false);
  });

  it("re-lists once on the replacement stream after a Clear interrupts a reconnect, and ignores the old stream's late callbacks", async () => {
    const { status, contextMetadata } = useAuthStore.getState();
    onTestFinished(() => {
      useAuthStore.setState({ status, contextMetadata });
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "reconnect-owner", username: "owner" },
    });
    const clear: { handler: ((revision: number) => void) | null } = {
      handler: null,
    };
    const subscribed = vi
      .spyOn(preferences, "subscribeDraftsClear")
      .mockImplementation((listener) => {
        clear.handler = listener;
        return () => undefined;
      });
    onTestFinished(() => subscribed.mockRestore());
    const original = createStreamHarness();
    const replacement = createStreamHarness();
    // Closing a stream reports `closed` to it at once, as the transport does.
    const closing = vi
      .spyOn(original.session, "close")
      .mockImplementation(() => original.emitStatus("closed"));
    onTestFinished(() => closing.mockRestore());
    const sessions = [original.session, replacement.session];
    const client: DraftsStreamSubscribe = {
      subscribeAtVersion: () => {
        const next = sessions.shift();
        if (next === undefined) throw new Error("a third stream was opened");
        return next;
      },
    };
    const remote = landingDocument({ draftId: "remote", revision: 3 });
    const interrupted = Promise.withResolvers<DraftsListResponse>();
    const reconnectListing = Promise.withResolvers<void>();
    const freshListed = Promise.withResolvers<void>();
    const list = vi
      .fn<DraftsHostRpc["list"]>()
      .mockResolvedValueOnce(listResponse([], 1, []))
      .mockImplementationOnce(() => {
        reconnectListing.resolve();
        return interrupted.promise;
      })
      .mockResolvedValueOnce(listResponse([remote], 4, []));
    const sink = createSink({
      dirty: new Set(),
      writes: [],
      dropAbsentFromList: (_hostId, listedIds) => {
        if (listedIds.has(remote.draftId)) freshListed.resolve();
      },
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list,
        upsert: () => Promise.reject(new Error("not used")),
        delete: () => Promise.reject(new Error("not used")),
      }),
      streamClient: client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    onTestFinished(() => session.close());

    await session.refresh();
    // The first `open` belongs to the first listing; the second reconnects.
    original.emitStatus("open");
    original.emitStatus("open");
    await reconnectListing.promise;

    // A Clear ends the parked listing's lifetime, then reaches the session.
    endDraftMirrorWrites();
    if (!clear.handler) throw new Error("Missing drafts Clear listener");
    clear.handler(1);
    expect(sessions).toHaveLength(0);
    expect(session.hasStopped()).toBe(false);
    interrupted.resolve(listResponse([], 1, []));
    await freshListed.promise;
    expect(list).toHaveBeenCalledTimes(3);
    expect(sink.upserts).toEqual([remote]);
    expect(sink.synced).toEqual([{ draftId: "remote", hostRevision: 3 }]);

    // The old stream's late callbacks reach nothing.
    original.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 5,
      draftId: "stale",
      revision: 1,
      draft: landingDocument({ draftId: "stale", revision: 1 }),
    });
    original.emitStatus("open");
    original.emitStatus("closed");
    expect(list).toHaveBeenCalledTimes(3);
    expect(sink.upserts).toEqual([remote]);
    expect(session.hasStopped()).toBe(false);
  });

  it("a reconnect re-bootstrap re-probes the capability memos, not just the confirmations (DRIVE RED)", async () => {
    // A host that comes back on a reconnect can be a host that came back on a
    // new BUILD - a restart is how an upgrade lands. Acquisition already
    // re-probes for exactly that reason, and the reconnect path re-lists
    // without re-acquiring, so a host that GAINED `drafts.putBlob` stayed
    // short-circuited until the whole tile hierarchy unmounted.
    const host = "host-rebootstrap-capability";
    const hash = await putAndEnd(
      startImageWrite(),
      new Uint8Array([13, 14, 15, 16]),
    );

    // The host answers "I do not have these methods" once.
    let withholds = true;
    const request = ((_method, _params) =>
      withholds
        ? Promise.reject(unsupportedError("drafts.putBlob"))
        : Promise.resolve({
            ok: true as const,
          })) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };
    expect(await putDraftBlobs(host, client, [hash], BLOB_OWNER)).toEqual([]);
    expect(hostWithholdsDraftBlobs(host)).toBe(true);

    // The host restarts into a build that has them, and the mirror re-lists.
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: host,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES)),
        upsert: () => Promise.reject(new Error("not used")),
        delete: () => Promise.reject(new Error("not used")),
      }),
      streamClient: stream.client,
      sink: createSink({ dirty: new Set(), writes: [] }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await Promise.resolve();
    // The FIRST `open` is the subscribe itself, which `start()` already listed
    // for; the second is the reconnect that re-bootstraps.
    stream.emitStatus("open");
    stream.emitStatus("open");
    await Promise.resolve();

    expect(hostWithholdsDraftBlobs(host)).toBe(false);
    withholds = false;
    expect(await putDraftBlobs(host, client, [hash], BLOB_OWNER)).toEqual([
      hash,
    ]);
    session.close();
  });

  it("F6 positive control: without close(), the identical sequence DOES confirm", async () => {
    const bytes = new Uint8Array([5, 6, 7, 8]);
    const hash = await putAndEnd(startImageWrite(), bytes);
    let releaseUpload: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const request = (async (_method, _params) => {
      await gate;
      return { ok: true as const };
    }) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const uploadPromise = putDraftBlobs(
      "host-close-fence-control",
      client,
      [hash],
      BLOB_OWNER,
    );
    releaseUpload();
    const confirmed = await uploadPromise;

    expect(confirmed).toEqual([hash]);
    expect(
      isDraftBlobConfirmed("host-close-fence-control", hash, BLOB_OWNER),
    ).toBe(true);
  });

  it("sends the named set at DRAFTS_LIST_NAMED_IDS_MAX when held count equals the cap", async () => {
    const heldIds = new Set<string>();
    for (let index = 0; index < DRAFTS_LIST_NAMED_IDS_MAX; index += 1) {
      heldIds.add(`held-${index}`);
    }
    const listCalls: Array<ReadonlySet<string> | null> = [];
    let markBootDone: () => void = () => undefined;
    const bootDone = new Promise<void>((resolve) => {
      markBootDone = resolve;
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: (draftIds) => {
          listCalls.push(draftIds === null ? null : new Set(draftIds));
          return Promise.resolve(listResponse([], 5, EMPTY_LIST_TOMBSTONES));
        },
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink: createSink({
        dirty: new Set(),
        writes: [],
        heldDraftIds: () => new Set(heldIds),
        collectDirtyWrites: () => {
          markBootDone();
          return Promise.resolve([]);
        },
      }),
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });

    session.start();
    await bootDone;
    session.close();

    expect(listCalls).toHaveLength(1);
    expect(listCalls[0]?.size).toBe(DRAFTS_LIST_NAMED_IDS_MAX);
  });

  it("omits draftIds and skips the delta list when held count exceeds DRAFTS_LIST_NAMED_IDS_MAX", async () => {
    const heldIds = new Set<string>();
    for (let index = 0; index < DRAFTS_LIST_NAMED_IDS_MAX + 1; index += 1) {
      heldIds.add(`held-${index}`);
    }
    const listCalls: Array<ReadonlySet<string> | null> = [];
    let releaseList: () => void = () => undefined;
    const listPending = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    let markListStarted: () => void = () => undefined;
    const listStarted = new Promise<void>((resolve) => {
      markListStarted = resolve;
    });
    let markBootDone: () => void = () => undefined;
    const bootDone = new Promise<void>((resolve) => {
      markBootDone = resolve;
    });
    const sink = createSink({
      dirty: new Set(),
      writes: [],
      heldDraftIds: () => new Set(heldIds),
      collectDirtyWrites: () => {
        markBootDone();
        return Promise.resolve([]);
      },
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: async (draftIds) => {
          listCalls.push(draftIds === null ? null : new Set(draftIds));
          markListStarted();
          await listPending;
          return listResponse([], 9, [
            { draftId: "held-0", revision: 2 },
            { draftId: "gained-mid-list", revision: 1 },
          ]);
        },
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });

    session.start();
    await listStarted;
    heldIds.add("gained-mid-list");
    releaseList();
    await bootDone;
    session.close();

    expect(listCalls).toEqual([null]);
    expect(sink.deletes).toEqual(["held-0", "gained-mid-list"]);
  });

  it("preserves a newer delete subscribe tombstone when an older listed tombstone applies afterwards", async () => {
    const stream = createStreamHarness();
    let listCallCount = 0;
    let markApplyingRow: () => void = () => undefined;
    const applyingRow = new Promise<void>((resolve) => {
      markApplyingRow = resolve;
    });
    let releaseApplyRow: () => void = () => undefined;
    const applyRowGate = new Promise<void>((resolve) => {
      releaseApplyRow = resolve;
    });
    let markSubscribed: () => void = () => undefined;
    const subscribed = new Promise<void>((resolve) => {
      markSubscribed = resolve;
    });
    let markCanaryApplied: () => void = () => undefined;
    const canaryApplied = new Promise<void>((resolve) => {
      markCanaryApplied = resolve;
    });
    let markRev7Applied: () => void = () => undefined;
    const rev7Applied = new Promise<void>((resolve) => {
      markRev7Applied = resolve;
    });
    let markDeleteFrameApplied: () => void = () => undefined;
    const deleteFrameApplied = new Promise<void>((resolve) => {
      markDeleteFrameApplied = resolve;
    });

    const baseSink = createSink({
      dirty: new Set(),
      writes: [],
      heldDraftIds: () => new Set(["tomb-race"]),
      applyUpsert: async (document) => {
        baseSink.upserts.push(document);
        if (document.draftId === "yielding-row") {
          markApplyingRow();
          await applyRowGate;
        }
        if (document.draftId === "canary") {
          markCanaryApplied();
        }
        if (document.draftId === "tomb-race" && document.revision === 7) {
          markRev7Applied();
        }
      },
    });
    const sink: DraftMirrorSink & {
      readonly upserts: DraftDocument[];
      readonly deletes: string[];
    } = {
      ...baseSink,
      flushEdit: () => undefined,
      applyDelete: (draftId, revision, hostId) => {
        baseSink.applyDelete(draftId, revision, hostId);
        if (draftId === "tomb-race" && revision === 6) {
          markDeleteFrameApplied();
        }
      },
    };
    const streamClient: DraftsStreamSubscribe = {
      subscribeAtVersion: (method, version, params) => {
        const subscribedSession = stream.client.subscribeAtVersion?.(
          method,
          version,
          params,
        );
        if (subscribedSession === undefined) {
          throw new Error("expected stream session");
        }
        markSubscribed();
        return subscribedSession;
      },
    };
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => {
          listCallCount += 1;
          if (listCallCount === 1) {
            return Promise.resolve(listResponse([], 1, EMPTY_LIST_TOMBSTONES));
          }
          return Promise.resolve(
            listResponse(
              [landingDocument({ draftId: "yielding-row", revision: 1 })],
              10,
              [{ draftId: "tomb-race", revision: 4 }],
            ),
          );
        },
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({
              draftId: write.draftId,
              revision: write.revision,
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });

    session.start();
    await subscribed;
    const secondBoot = session.refresh();
    await applyingRow;

    stream.emit({
      kind: "delete",
      hasBinaryPayload: false,
      storeSeq: 11,
      draftId: "tomb-race",
      revision: 6,
    });
    await deleteFrameApplied;

    releaseApplyRow();
    await secondBoot;

    // Revision 5 beats the stale rev-4 tombstone from the list response, so
    // only preserving rev 6 from the subscribe delete keeps rev 5 rejected.
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 12,
      draftId: "tomb-race",
      revision: 5,
      draft: landingDocument({ draftId: "tomb-race", revision: 5 }),
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 13,
      draftId: "canary",
      revision: 1,
      draft: landingDocument({ draftId: "canary", revision: 1 }),
    });
    await canaryApplied;

    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 14,
      draftId: "tomb-race",
      revision: 7,
      draft: landingDocument({ draftId: "tomb-race", revision: 7 }),
    });
    await rev7Applied;
    session.close();

    expect(sink.deletes).toEqual(["tomb-race"]);
    expect(
      sink.upserts.map((draft) => ({
        draftId: draft.draftId,
        revision: draft.revision,
      })),
    ).toEqual([
      { draftId: "yielding-row", revision: 1 },
      { draftId: "canary", revision: 1 },
      { draftId: "tomb-race", revision: 7 },
    ]);
  });

  it("abandons gained-tombstone bootstrap work when it becomes stale during the await", async () => {
    const gained = new Set<string>();
    const dropped: string[][] = [];
    let releaseGained: (response: DraftsListResponse) => void = () => undefined;
    let markGainedRequested: () => void = () => undefined;
    const gainedRequested = new Promise<void>((resolve) => {
      markGainedRequested = resolve;
    });
    const gainedResponse = new Promise<DraftsListResponse>((resolve) => {
      releaseGained = resolve;
    });
    const sink = createSink({
      dirty: new Set(),
      writes: [],
      heldDraftIds: () => new Set(gained),
      dropAbsentFromList: (_hostId, ids) => dropped.push([...ids]),
    });
    let listCalls = 0;
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => {
          listCalls += 1;
          if (listCalls === 1) {
            gained.add("clean-mirror");
            return Promise.resolve(listResponse([], 1, []));
          }
          markGainedRequested();
          return gainedResponse;
        },
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });

    session.start();
    const bootstrap = session.refresh();
    await gainedRequested;
    releaseGained(listResponse([], 2, []));
    // The gained-list continuation applies first; this queued teardown then
    // lands before bootstrap resumes from its await of that continuation.
    queueMicrotask(() => session.close());
    await bootstrap;
    session.close();

    expect(dropped).toEqual([]);
  });

  it("does not mark a stale rejected bootstrap unsupported or settle its pending deletes", async () => {
    const pendingDeletes = new Set(["incoming-delete"]);
    const sink = createSink({ dirty: new Set(), writes: [], pendingDeletes });
    let rejectList: (error: unknown) => void = () => undefined;
    let markListRequested: () => void = () => undefined;
    const listRequested = new Promise<void>((resolve) => {
      markListRequested = resolve;
    });
    const list = new Promise<DraftsListResponse>((_resolve, reject) => {
      rejectList = reject;
    });
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => {
          markListRequested();
          return list;
        },
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: createStreamHarness().client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });

    session.start();
    const bootstrap = session.refresh();
    await listRequested;
    session.close();
    rejectList(unsupportedError("drafts.list"));
    await bootstrap;

    expect(pendingDeletes).toEqual(new Set(["incoming-delete"]));
    expect(sink.settles).toEqual([]);
  });

  it.each([
    { label: "delete frame", listedTombstone: false },
    { label: "listed tombstone", listedTombstone: true },
  ])(
    "flushes an editor before checking a $label",
    async ({ listedTombstone }) => {
      const id = "flush-before-delete";
      const events: string[] = [];
      const dirty = new Set<string>();
      const sink = createSink({
        dirty,
        writes: [],
        heldDraftIds: () => new Set([id]),
      });
      Object.defineProperty(sink, "flushEdit", {
        value: (draftId: string) => {
          events.push("flushEdit");
          dirty.add(draftId);
        },
      });
      Object.defineProperty(sink, "isDirty", {
        value: (draftId: string) => {
          events.push("isDirty");
          return dirty.has(draftId);
        },
      });
      Object.defineProperty(sink, "applyDelete", {
        value: (draftId: string) => {
          events.push("applyDelete");
          sink.deletes.push(draftId);
        },
      });
      const stream = createStreamHarness();
      const session = new DraftMirrorSession({
        hostId: HOST_ID,
        rpc: createRpc({
          list: () =>
            Promise.resolve(
              listResponse(
                [],
                0,
                listedTombstone ? [{ draftId: id, revision: 2 }] : [],
              ),
            ),
          upsert: (write) =>
            Promise.resolve({
              draft: landingDocument({ draftId: write.draftId, revision: 1 }),
            }),
          delete: () => Promise.resolve({ deleted: true }),
        }),
        streamClient: stream.client,
        sink,
        timing: { debounceMs: 0, maxWaitMs: 0 },
        now: () => 0,
      });
      session.start();
      await vi.waitFor(() => {
        expect(stream.subscribeCalls.count).toBe(1);
      });
      if (!listedTombstone) {
        stream.emit({
          kind: "delete",
          hasBinaryPayload: false,
          storeSeq: 1,
          draftId: id,
          revision: 2,
        });
      }
      await vi.waitFor(() => {
        expect(events).toEqual(["flushEdit", "isDirty"]);
      });

      expect(sink.deletes).toEqual([]);
      session.close();
    },
  );

  it.each([
    { label: "delete frame", listedTombstone: false },
    { label: "listed tombstone", listedTombstone: true },
  ])(
    "deletes after a throwing editor flush for a $label without an unhandled rejection",
    async ({ listedTombstone }) => {
      const id = "delete-with-full-storage";
      let deleted = false;
      const sink = createSink({
        dirty: new Set(),
        writes: [],
        heldDraftIds: () => (deleted ? new Set() : new Set([id])),
      });
      Object.defineProperty(sink, "flushEdit", {
        value: () => {
          throw new DOMException(
            "storage quota exceeded",
            "QuotaExceededError",
          );
        },
      });
      Object.defineProperty(sink, "applyDelete", {
        value: (draftId: string) => {
          sink.deletes.push(draftId);
          deleted = true;
        },
      });
      let listCalls = 0;
      const stream = createStreamHarness();
      const session = new DraftMirrorSession({
        hostId: HOST_ID,
        rpc: createRpc({
          list: () => {
            listCalls += 1;
            return Promise.resolve(
              listResponse(
                [],
                41,
                listedTombstone ? [{ draftId: id, revision: 2 }] : [],
              ),
            );
          },
          upsert: (write) =>
            Promise.resolve({
              draft: landingDocument({ draftId: write.draftId, revision: 1 }),
            }),
          delete: () => Promise.resolve({ deleted: true }),
        }),
        streamClient: stream.client,
        sink,
        timing: { debounceMs: 0, maxWaitMs: 0 },
        now: () => 0,
      });
      const unhandled = captureUnhandledRejections();
      try {
        session.start();
        await session.refresh();
        if (!listedTombstone) {
          stream.emit({
            kind: "delete",
            hasBinaryPayload: false,
            storeSeq: 42,
            draftId: id,
            revision: 2,
          });
        }
        await drainRejections();

        expect(sink.deletes).toEqual([id]);
        expect(unhandled.seen).toEqual([]);
        if (listedTombstone) {
          expect(listCalls).toBe(2);
          expect(stream.subscribeCalls.count).toBe(1);
        }
      } finally {
        unhandled.stop();
        session.close();
      }
    },
  );

  it("does not flush edits for an upsert or a row absent from the list", async () => {
    const events: string[] = [];
    const sink = createSink({ dirty: new Set(), writes: [] });
    Object.defineProperty(sink, "flushEdit", {
      value: (draftId: string) => {
        events.push(draftId);
      },
    });
    const stream = createStreamHarness();
    const session = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: createRpc({
        list: () => Promise.resolve(listResponse([], 21, [])),
        upsert: (write) =>
          Promise.resolve({
            draft: landingDocument({ draftId: write.draftId, revision: 1 }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
      }),
      streamClient: stream.client,
      sink,
      timing: { debounceMs: 0, maxWaitMs: 0 },
      now: () => 0,
    });
    session.start();
    await vi.waitFor(() => {
      expect(stream.subscribeCalls.count).toBe(1);
    });
    await session.refresh();
    const document = landingDocument({
      draftId: "ordinary-upsert",
      revision: 1,
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 22,
      draftId: document.draftId,
      revision: document.revision,
      draft: document,
    });
    await vi.waitFor(() => {
      expect(sink.upserts.map(({ draftId }) => draftId)).toEqual([
        "ordinary-upsert",
      ]);
    });
    await session.refresh();

    expect(events).toEqual([]);
    session.close();
  });
});
