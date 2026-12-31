import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { savedDraftEntries } from "./draft-listing-test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  DraftDocument,
  DraftsListResponse,
  HostRpcRegistry,
} from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { resetCloudDraftImageRecoveryForTests } from "@/lib/drafts/cloud-draft-image-recovery";
import { resetCloudDraftReadAdmissionForTests } from "@/lib/drafts/cloud-draft-read-admission";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import {
  acquireDraftMirrorSession,
  applyIncomingDraftDocument,
  beginCloudDraftHeadRead,
  captureDraftMirrorApplyLifetime,
  draftsCloudScopeId,
  hasDraftMirrorSession,
  holdDraftMirrorSession,
  ingestCloudDraftSummary,
  resetDraftMirrorCoordinatorForTests,
  subscribeDraftMirrorSessions,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  DraftMirrorSession,
  type DraftMirrorSink,
} from "@/lib/drafts/draft-mirror-session";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
} from "@/lib/drafts/draft-mirror-write-lifetime";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { interviewDraftKeyPrefix } from "@/lib/persist/keys";
import {
  useAuthStore,
  type AuthContextMetadata,
  type AuthProfile,
} from "@/stores/auth/auth-store";
import {
  readStoredComposerDraftContent,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  readInterviewDraftSnapshot,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  NEW_CONVERSATION_DRAFTS_KEY,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  landingDraftsUseDesktopProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";

const ACCT_A = "acct-a";
const ACCT_B = "acct-b";
const EMAIL_A = "a@example.test";
const EMAIL_B = "b@example.test";

const HOST_ID = "host-sync-1";
const EPIC_ID = "epic-sync-1";
const CHAT_ID = "chat-sync-1";
const BLOCK_ID = "block-sync-1";
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID } as const;
const CHAT_KEY = chatDraftKey(ADDRESS);

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52,
]);
const PNG_BASE64 = btoa(String.fromCharCode(...PNG_BYTES));
const BLOB_HASH = "a".repeat(64);
const CLOUD_HEAD_SHA = "b".repeat(64);

function authProfile(userId: string, email: string): AuthProfile {
  return { userId, userName: userId, email };
}

function authContext(userId: string, username: string): AuthContextMetadata {
  return { userId, username };
}

function signInAccount(userId: string, email: string): void {
  useAuthStore
    .getState()
    .setSignedIn(authProfile(userId, email), authContext(userId, userId), []);
}

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function typedWithImage(text: string, hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "imageAttachment",
            attrs: {
              id: "sync-img-1",
              fileName: "sync.png",
              b64content: null,
              hash,
              mimeType: "image/png",
              size: PNG_BYTES.byteLength,
              byHashEligible: true,
            },
          },
        ],
      },
    ],
  };
}

function stampedKey(owner: string, key: string): string {
  return `@${encodeURIComponent(owner)}/${key}`;
}

function readStoredDraftRows(
  storageKey: string,
  field: string,
): Record<string, unknown> {
  const entries = new Map<string, unknown>();
  const rows = savedDraftEntries(storageKey);
  const legacy = window.localStorage.getItem(storageKey);
  if (legacy !== null) rows.set(storageKey, legacy);
  for (const raw of rows.values()) {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.state)) continue;
    const map = parsed.state[field];
    if (isRecord(map))
      for (const [key, value] of Object.entries(map)) entries.set(key, value);
  }
  return Object.fromEntries(entries);
}

function interviewKeysForOwner(owner: string): string[] {
  const ownerPrefix = `${interviewDraftKeyPrefix()}@${encodeURIComponent(owner)}/`;
  const matched: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key !== null && key.startsWith(ownerPrefix)) matched.push(key);
  }
  return matched;
}

function publicationUnpublished(): DraftDocument["publication"] {
  return {
    status: "unpublished",
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  };
}

function makeChatComposerDoc(input: {
  readonly draftId: string;
  readonly revision: number;
  readonly text: string;
  readonly hostId?: string;
  readonly blobHashes?: readonly string[];
}): Extract<DraftDocument, { kind: "chat-composer" }> {
  const ownerHostId = input.hostId ?? HOST_ID;
  const blobHashes = [...(input.blobHashes ?? [])];
  const firstHash = blobHashes.at(0);
  return {
    draftId: input.draftId,
    kind: "chat-composer",
    target: { epicId: EPIC_ID, chatId: CHAT_ID, blockId: null },
    revision: input.revision,
    lastTouchedAt: 1_700_000_000_000,
    workspace: null,
    supersedes: null,
    ownerHostId,
    origin: "own",
    adoption: { state: "adopted", hostId: ownerHostId },
    publication: publicationUnpublished(),
    portable: {
      content:
        firstHash !== undefined
          ? typedWithImage(input.text, firstHash)
          : typed(input.text),
      selection: { from: 1, to: 1 },
      runSettings: null,
      composerMode: "chat",
      blobHashes,
      closed: false,
    },
  };
}

function makeNewChatDoc(input: {
  readonly draftId: string;
  readonly revision: number;
  readonly text: string;
  readonly hostId?: string;
  readonly blobHashes?: readonly string[];
}): Extract<DraftDocument, { kind: "new-chat" }> {
  const ownerHostId = input.hostId ?? HOST_ID;
  const blobHashes = [...(input.blobHashes ?? [])];
  const firstHash = blobHashes.at(0);
  return {
    draftId: input.draftId,
    kind: "new-chat",
    target: { epicId: EPIC_ID, chatId: null, blockId: null },
    revision: input.revision,
    lastTouchedAt: 1_700_000_000_000,
    workspace: null,
    supersedes: null,
    ownerHostId,
    origin: "own",
    adoption: { state: "adopted", hostId: ownerHostId },
    publication: publicationUnpublished(),
    portable: {
      content:
        firstHash !== undefined
          ? typedWithImage(input.text, firstHash)
          : typed(input.text),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes,
      closed: false,
    },
  };
}

function makeInterviewDoc(input: {
  readonly draftId: string;
  readonly revision: number;
  readonly answerLabel: string;
  readonly hostId?: string;
}): Extract<DraftDocument, { kind: "interview" }> {
  const ownerHostId = input.hostId ?? HOST_ID;
  return {
    draftId: input.draftId,
    kind: "interview",
    target: { epicId: EPIC_ID, chatId: CHAT_ID, blockId: BLOCK_ID },
    revision: input.revision,
    lastTouchedAt: 1_700_000_000_000,
    workspace: null,
    supersedes: null,
    ownerHostId,
    origin: "own",
    adoption: { state: "adopted", hostId: ownerHostId },
    publication: publicationUnpublished(),
    portable: {
      pageIndex: 0,
      answers: [
        {
          selected: [input.answerLabel],
          otherText: "",
          otherSelected: false,
        },
      ],
    },
  };
}

function summaryForOwner(
  draftId: string,
  ownerHostId: string,
  ownerUserId: string,
): CloudChatSummary {
  return {
    identity: {
      taskId: "scp_testdraftsscopeid000001",
      chatId: draftId,
      ownerUserId,
    },
    ownerHostId,
    createdAt: 1,
    visibility: "private",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: CLOUD_HEAD_SHA,
    publishedAt: 1,
    throughRecordSeq: 1,
    isOwnedByViewer: true,
  };
}

interface TestStreamHarness {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly subscribeCount: () => number;
  readonly closedCount: () => number;
  readonly subscribedPromise: Promise<void>;
  readonly emitFrame: (frame: StreamFrameEnvelope) => void;
}

function createTestStream(): TestStreamHarness {
  let onFrame: ServerFrameHandler | null = null;
  let onStatus: StatusChangeHandler | null = null;
  let subscribes = 0;
  let closes = 0;
  const subscribed = Promise.withResolvers<void>();

  const session: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: (handler) => {
      onFrame = handler;
    },
    onStatusChange: (handler) => {
      onStatus = handler;
    },
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => {
      closes += 1;
    },
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };

  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribeAtVersion: () => {
      subscribes += 1;
      subscribed.resolve();
      void onStatus;
      return session;
    },
  } as never;

  return {
    client,
    subscribeCount: () => subscribes,
    closedCount: () => closes,
    subscribedPromise: subscribed.promise,
    emitFrame: (frame) => {
      onFrame?.(frame, null);
    },
  };
}

function createHostClient(options: {
  readonly owner: string | null;
  readonly listHandler?: (
    draftIds: ReadonlySet<string> | null,
  ) => Promise<DraftsListResponse>;
  readonly readBlobHandler?: (sha256: string) => Promise<{
    readonly ok: boolean;
    readonly bytesBase64: string;
  }>;
}): {
  readonly requester: VersionedHostRequester<HostRpcRegistry>;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const request = vi.fn(async (method: string, params: unknown) => {
    calls.push(method);
    if (method === "drafts.list") {
      if (options.listHandler !== undefined) {
        const raw = isRecord(params) ? params.draftIds : null;
        const draftIds = Array.isArray(raw)
          ? new Set(raw.filter((x): x is string => typeof x === "string"))
          : null;
        return options.listHandler(draftIds);
      }
      return { drafts: [], tombstones: [], snapshotSeq: 0, scopeId: null };
    }
    if (method === "drafts.readBlob") {
      const sha =
        isRecord(params) && typeof params.sha256 === "string"
          ? params.sha256
          : "";
      if (options.readBlobHandler !== undefined) {
        return options.readBlobHandler(sha);
      }
      return { ok: true, bytesBase64: PNG_BASE64 };
    }
    if (method === "drafts.delete") return { deleted: true };
    if (method === "drafts.retract") return { retracted: true };
    return Promise.reject(new Error(`unexpected RPC method: ${method}`));
  });

  const requester: VersionedHostRequester<HostRpcRegistry> = {
    request,
    requestAsVersion: request,
    requestWithSignal: request,
    getRequestContextUserId: () => options.owner,
  } as never;

  return { requester, calls };
}

function emptyListResponse(
  snapshotSeq: number,
  scopeId: string | null,
): DraftsListResponse {
  return { drafts: [], tombstones: [], snapshotSeq, scopeId };
}

function createRecordingSink(): DraftMirrorSink & {
  readonly upserts: DraftDocument[];
  readonly scopes: string[];
} {
  const upserts: DraftDocument[] = [];
  const scopes: string[] = [];
  return {
    upserts,
    scopes,
    heldDraftIds: () => new Set(),
    heldDraftsForHost: () => [],
    renumber: () => undefined,
    copySpentDraft: () => null,
    isDirty: () => false,
    isDeletePending: () => false,
    pendingDeletesForHost: () => [],
    settleDelete: () => undefined,
    applyUpsert: (document) => {
      upserts.push(document);
      return Promise.resolve();
    },
    openListing: () => ({
      queueUpsert: (document) => {
        upserts.push(document);
        return Promise.resolve({ installed: Promise.resolve() });
      },
      install: () => undefined,
      rememberSynced: () => undefined,
    }),
    flushEdit: () => undefined,
    applyDelete: () => undefined,
    collectDirtyWrites: () => Promise.resolve([]),
    rememberSynced: () => undefined,
    prepareWrite: (_hostId, write) => Promise.resolve(write),
    dropAbsentFromList: () => undefined,
    adoptUnadoptedLandingDrafts: () => Promise.resolve(),
    applyCloudScope: (_hostId, scopeId) => {
      scopes.push(scopeId);
    },
  };
}

function resetAllTestState(): void {
  setLandingDraftDesktopProjectionBridge(null);
  resetDraftMirrorCoordinatorForTests();
  resetCloudDraftImageRecoveryForTests();
  resetCloudDraftReadAdmissionForTests();
  resetLandingDraftRetirementsForTests();
  resetDraftBlobTransportForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useNewConversationModalStore.getState().resetForTests();
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
  window.sessionStorage.clear();
}

describe("per-account task drafts (host mirror sync & session hardening)", () => {
  beforeEach(installDraftStorageLock);
  beforeEach(() => {
    installFreshIndexedDb();
    resetAllTestState();
  });

  afterEach(() => {
    resetAllTestState();
  });

  it("drops Account A sync upsert frames and async blob-read/microtask yields arriving after Account B binds across chat-composer, new-chat, and interview", async () => {
    expect(landingDraftsUseDesktopProjection()).toBe(false);

    const blobGate = Promise.withResolvers<{
      readonly ok: boolean;
      readonly bytesBase64: string;
    }>();
    const clientA = createHostClient({
      owner: ACCT_A,
      readBlobHandler: () => blobGate.promise,
    });
    const streamA = createTestStream();

    signInAccount(ACCT_A, EMAIL_A);
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: clientA.requester,
      streamClient: streamA.client,
      timing: undefined,
    });
    await streamA.subscribedPromise;

    // 1. Begin async apply under Account A that yields on blob read / microtask for all three kinds.
    const composerAsync = makeChatComposerDoc({
      draftId: "c-async-a",
      revision: 1,
      text: "A composer async leak",
      blobHashes: [BLOB_HASH],
    });
    const newChatAsync = makeNewChatDoc({
      draftId: "nc-async-a",
      revision: 1,
      text: "A new-chat async leak",
      blobHashes: [BLOB_HASH],
    });
    const interviewAsync = makeInterviewDoc({
      draftId: "iv-async-a",
      revision: 1,
      answerLabel: "A interview async leak",
    });

    const pComposer = applyIncomingDraftDocument(composerAsync);
    const pNewChat = applyIncomingDraftDocument(newChatAsync);
    const pInterview = applyIncomingDraftDocument(interviewAsync);

    // Account B binds while Account A's blob read & microtask applies are still in flight.
    signInAccount(ACCT_B, EMAIL_B);

    blobGate.resolve({ ok: true, bytesBase64: PNG_BASE64 });
    await Promise.all([pComposer, pNewChat, pInterview]);

    // 2. A session whose host client belongs to Account A delivers live upsert frames
    // for all three kinds after Account B binds — must never stamp under Account B.
    const lateClientA = createHostClient({ owner: ACCT_A });
    const lateStreamA = createTestStream();
    vi.useFakeTimers();
    try {
      acquireDraftMirrorSession({
        hostId: "host-sync-late-a",
        client: lateClientA.requester,
        streamClient: lateStreamA.client,
        timing: undefined,
      });
      await vi.advanceTimersByTimeAsync(100);
      if (lateStreamA.subscribeCount() > 0) {
        lateStreamA.emitFrame({
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 2,
          draftId: "c-late-a-frame",
          revision: 1,
          draft: makeChatComposerDoc({
            draftId: "c-late-a-frame",
            revision: 1,
            hostId: "host-sync-late-a",
            text: "A composer late frame leak",
          }),
        });
        lateStreamA.emitFrame({
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 3,
          draftId: "nc-late-a-frame",
          revision: 1,
          draft: makeNewChatDoc({
            draftId: "nc-late-a-frame",
            revision: 1,
            hostId: "host-sync-late-a",
            text: "A new-chat late frame leak",
          }),
        });
        lateStreamA.emitFrame({
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 4,
          draftId: "iv-late-a-frame",
          revision: 1,
          draft: makeInterviewDoc({
            draftId: "iv-late-a-frame",
            revision: 1,
            hostId: "host-sync-late-a",
            answerLabel: "A interview late frame leak",
          }),
        });
        await vi.advanceTimersByTimeAsync(100);
      }
    } finally {
      vi.useRealTimers();
    }

    // 3. Also simulate a direct DraftMirrorSession started under A receiving subscribe
    // upsert frames after B binds, before passive close runs.
    signInAccount(ACCT_A, EMAIL_A);
    const rawSink = createRecordingSink();
    const rawStream = createTestStream();
    const rawSession = new DraftMirrorSession({
      hostId: "host-raw-session",
      rpc: {
        list: () => Promise.resolve(emptyListResponse(1, null)),
        upsert: (w) =>
          Promise.resolve({
            draft: makeChatComposerDoc({
              draftId: w.draftId,
              revision: 1,
              text: "noop",
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
        retract: () => Promise.resolve({ retracted: true }),
        listCloud: () => null,
      },
      streamClient: rawStream.client,
      sink: rawSink,
      timing: undefined,
      now: undefined,
    });
    rawSession.start();
    await rawStream.subscribedPromise;

    signInAccount(ACCT_B, EMAIL_B);
    rawStream.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 2,
      draftId: "c-sub-a",
      revision: 1,
      draft: makeChatComposerDoc({
        draftId: "c-sub-a",
        revision: 1,
        text: "A composer subscribe leak",
      }),
    });
    rawStream.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 3,
      draftId: "nc-sub-a",
      revision: 1,
      draft: makeNewChatDoc({
        draftId: "nc-sub-a",
        revision: 1,
        text: "A new-chat subscribe leak",
      }),
    });
    rawStream.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 4,
      draftId: "iv-sub-a",
      revision: 1,
      draft: makeInterviewDoc({
        draftId: "iv-sub-a",
        revision: 1,
        answerLabel: "A interview subscribe leak",
      }),
    });
    await Promise.resolve();
    await Promise.resolve();
    rawSession.close();

    expect(rawSink.upserts).toEqual([]);
    expect(readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();
    expect(readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)).toBeNull();

    const composerMap = readStoredDraftRows(COMPOSER_KEY, "drafts");
    expect(composerMap[stampedKey(ACCT_B, CHAT_KEY)]).toBeUndefined();
    expect(composerMap[CHAT_KEY]).toBeUndefined();

    const ncMap = readStoredDraftRows(
      NEW_CONVERSATION_DRAFTS_KEY,
      "draftPatchesByEpicId",
    );
    expect(ncMap[stampedKey(ACCT_B, EPIC_ID)]).toBeUndefined();
    expect(ncMap[EPIC_ID]).toBeUndefined();

    expect(interviewKeysForOwner(ACCT_B)).toEqual([]);
  });

  it("drops Account A drafts.list bootstrap response across all three kinds when it resolves after Account B binds", async () => {
    // 1. Listing started under Account A resolves after Account B binds.
    const pendingListA = Promise.withResolvers<DraftsListResponse>();
    const clientA = createHostClient({
      owner: ACCT_A,
      listHandler: () => pendingListA.promise,
    });
    const streamA = createTestStream();

    signInAccount(ACCT_A, EMAIL_A);
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: clientA.requester,
      streamClient: streamA.client,
      timing: undefined,
    });

    signInAccount(ACCT_B, EMAIL_B);

    const aBootstrapDrafts: readonly DraftDocument[] = [
      makeChatComposerDoc({
        draftId: "list-c-a",
        revision: 1,
        text: "A listed composer",
      }),
      makeNewChatDoc({
        draftId: "list-nc-a",
        revision: 1,
        text: "A listed modal",
      }),
      makeInterviewDoc({
        draftId: "list-iv-a",
        revision: 1,
        answerLabel: "A listed interview",
      }),
    ];

    vi.useFakeTimers();
    try {
      pendingListA.resolve({
        scopeId: "scp_from_a",
        snapshotSeq: 3,
        tombstones: [],
        drafts: [...aBootstrapDrafts],
      });
      await vi.advanceTimersByTimeAsync(100);

      // 2. Listing initiated through Account A's client after Account B binds.
      const pendingListStale = Promise.withResolvers<DraftsListResponse>();
      const staleClientA = createHostClient({
        owner: ACCT_A,
        listHandler: () => pendingListStale.promise,
      });
      const staleStreamA = createTestStream();
      acquireDraftMirrorSession({
        hostId: HOST_ID,
        client: staleClientA.requester,
        streamClient: staleStreamA.client,
        timing: undefined,
      });
      pendingListStale.resolve({
        scopeId: "scp_from_a_stale",
        snapshotSeq: 4,
        tombstones: [],
        drafts: [...aBootstrapDrafts],
      });
      await vi.advanceTimersByTimeAsync(100);
    } finally {
      vi.useRealTimers();
    }

    expect(readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();
    expect(readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)).toBeNull();
    expect(draftsCloudScopeId(HOST_ID)).toBeNull();
    expect(
      readStoredDraftRows(COMPOSER_KEY, "drafts")[stampedKey(ACCT_B, CHAT_KEY)],
    ).toBeUndefined();
    expect(
      readStoredDraftRows(NEW_CONVERSATION_DRAFTS_KEY, "draftPatchesByEpicId")[
        stampedKey(ACCT_B, EPIC_ID)
      ],
    ).toBeUndefined();
    expect(interviewKeysForOwner(ACCT_B)).toEqual([]);
  });

  it("drops a scope subscribe frame on Account A's session after Account B binds so B's cloud scope is never overwritten", async () => {
    signInAccount(ACCT_A, EMAIL_A);
    const sink = createRecordingSink();
    const streamA = createTestStream();
    const sessionA = new DraftMirrorSession({
      hostId: HOST_ID,
      rpc: {
        list: () => Promise.resolve(emptyListResponse(1, null)),
        upsert: (w) =>
          Promise.resolve({
            draft: makeChatComposerDoc({
              draftId: w.draftId,
              revision: 1,
              text: "noop",
            }),
          }),
        delete: () => Promise.resolve({ deleted: true }),
        retract: () => Promise.resolve({ retracted: true }),
        listCloud: () => null,
      },
      streamClient: streamA.client,
      sink,
      timing: undefined,
      now: undefined,
    });
    sessionA.start();
    await streamA.subscribedPromise;

    signInAccount(ACCT_B, EMAIL_B);
    const clientB = createHostClient({
      owner: ACCT_B,
      listHandler: () => Promise.resolve(emptyListResponse(1, "scp_b")),
    });
    const streamB = createTestStream();
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: clientB.requester,
      streamClient: streamB.client,
      timing: undefined,
    });
    await streamB.subscribedPromise;
    expect(draftsCloudScopeId(HOST_ID)).toBe("scp_b");

    // Stale scope frame arrives from A's still-open session before passive close.
    streamA.emitFrame({
      kind: "scope",
      hasBinaryPayload: false,
      scopeId: "scp_a_stale",
    });
    await Promise.resolve();
    sessionA.close();

    expect(sink.scopes).toEqual([]);
    expect(draftsCloudScopeId(HOST_ID)).toBe("scp_b");
  });

  it("refuses acquireDraftMirrorSession and holdDraftMirrorSession on client-owner mismatch without disturbing an open session for B", async () => {
    signInAccount(ACCT_B, EMAIL_B);

    const mismatchA = createHostClient({ owner: ACCT_A });
    const streamMismatchA = createTestStream();
    acquireDraftMirrorSession({
      hostId: "host-mismatch",
      client: mismatchA.requester,
      streamClient: streamMismatchA.client,
      timing: undefined,
    });

    const mismatchNull = createHostClient({ owner: null });
    const streamMismatchNull = createTestStream();
    const releaseNull = holdDraftMirrorSession({
      hostId: "host-mismatch",
      client: mismatchNull.requester,
      streamClient: streamMismatchNull.client,
      timing: undefined,
    });
    releaseNull();

    expect(mismatchA.calls).toEqual([]);
    expect(streamMismatchA.subscribeCount()).toBe(0);
    expect(mismatchNull.calls).toEqual([]);
    expect(streamMismatchNull.subscribeCount()).toBe(0);
    expect(hasDraftMirrorSession("host-mismatch")).toBe(false);

    // Open a legitimate session for B, then attempt mismatched acquire/hold on the same host.
    const clientB = createHostClient({
      owner: ACCT_B,
      listHandler: () =>
        Promise.resolve({
          scopeId: "scp_b",
          snapshotSeq: 1,
          tombstones: [],
          drafts: [
            makeChatComposerDoc({
              draftId: "b-open",
              revision: 1,
              text: "B existing session",
            }),
          ],
        }),
    });
    const streamB = createTestStream();
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: clientB.requester,
      streamClient: streamB.client,
      timing: undefined,
    });
    await streamB.subscribedPromise;
    expect(hasDraftMirrorSession(HOST_ID)).toBe(true);
    expect(readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B existing session"),
    );

    const intrusiveA = createHostClient({
      owner: ACCT_A,
      listHandler: () =>
        Promise.resolve({
          scopeId: "scp_a",
          snapshotSeq: 9,
          tombstones: [],
          drafts: [
            makeChatComposerDoc({
              draftId: "a-intruder",
              revision: 9,
              text: "A intruder overwrite",
            }),
          ],
        }),
    });
    const intrusiveStream = createTestStream();
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: intrusiveA.requester,
      streamClient: intrusiveStream.client,
      timing: undefined,
    });
    const releaseHold = holdDraftMirrorSession({
      hostId: HOST_ID,
      client: mismatchNull.requester,
      streamClient: intrusiveStream.client,
      timing: undefined,
    });
    releaseHold();

    expect(intrusiveA.calls).toEqual([]);
    expect(intrusiveStream.subscribeCount()).toBe(0);
    expect(streamB.closedCount()).toBe(0);
    expect(hasDraftMirrorSession(HOST_ID)).toBe(true);
    expect(readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B existing session"),
    );
  });

  it("drops ingestCloudDraftSummary when summary.identity.ownerUserId belongs to Account A while Account B is bound", async () => {
    signInAccount(ACCT_B, EMAIL_B);

    const summaryA = summaryForOwner("nc-cloud-a", "remote-host-a", ACCT_A);
    beginCloudDraftHeadRead(summaryA);

    await ingestCloudDraftSummary({
      hostId: POOL_HOST_ID,
      summary: summaryA,
      document: makeNewChatDoc({
        draftId: "nc-cloud-a",
        revision: 0,
        text: "A cloud modal leaked",
        hostId: "remote-host-a",
      }),
      readOwner: ACCT_B,
    });

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();
    expect(
      readStoredDraftRows(NEW_CONVERSATION_DRAFTS_KEY, "draftPatchesByEpicId")[
        stampedKey(ACCT_B, EPIC_ID)
      ],
    ).toBeUndefined();
  });

  it("installs accepted synced rows for chat-composer, new-chat, and interview and persists them under @acct-a/... when session owner matches", async () => {
    const clientA = createHostClient({
      owner: ACCT_A,
      listHandler: () =>
        Promise.resolve({
          scopeId: "scp_a",
          snapshotSeq: 1,
          tombstones: [],
          drafts: [
            makeChatComposerDoc({
              draftId: "a-sync-c",
              revision: 1,
              text: "A listed composer",
            }),
            makeNewChatDoc({
              draftId: "a-sync-nc",
              revision: 1,
              text: "A listed modal",
            }),
          ],
        }),
    });
    const streamA = createTestStream();

    signInAccount(ACCT_A, EMAIL_A);
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: clientA.requester,
      streamClient: streamA.client,
      timing: undefined,
    });
    await streamA.subscribedPromise;

    streamA.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 2,
      draftId: "a-sync-iv",
      revision: 1,
      draft: makeInterviewDoc({
        draftId: "a-sync-iv",
        revision: 1,
        answerLabel: "A synced interview",
      }),
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A listed composer"),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content,
    ).toEqual(typed("A listed modal"));
    expect(
      readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]?.selected,
    ).toEqual(["A synced interview"]);

    const composerMap = readStoredDraftRows(COMPOSER_KEY, "drafts");
    expect(composerMap[stampedKey(ACCT_A, CHAT_KEY)]).toBeDefined();
    expect(composerMap[CHAT_KEY]).toBeUndefined();

    const ncMap = readStoredDraftRows(
      NEW_CONVERSATION_DRAFTS_KEY,
      "draftPatchesByEpicId",
    );
    expect(ncMap[stampedKey(ACCT_A, EPIC_ID)]).toBeDefined();
    expect(ncMap[EPIC_ID]).toBeUndefined();

    expect(interviewKeysForOwner(ACCT_A)).toHaveLength(1);
    expect(interviewKeysForOwner(ACCT_B)).toEqual([]);

    // Switching to B clears A's synced rows from memory cleanly without deleting @acct-a/...
    signInAccount(ACCT_B, EMAIL_B);
    expect(readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId,
    ).toEqual({});
    expect(readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)).toBeNull();
    expect(
      readStoredDraftRows(COMPOSER_KEY, "drafts")[stampedKey(ACCT_A, CHAT_KEY)],
    ).toBeDefined();
  });

  it("resets deletedComposerLines and retiredNewChatDraftIds across account switch so B's same-id drafts are never suppressed", async () => {
    const sharedComposerId = "shared-draft-composer";
    const sharedNewChatId = "shared-draft-new-chat";

    const clientA = createHostClient({
      owner: ACCT_A,
      listHandler: () =>
        Promise.resolve({
          scopeId: null,
          snapshotSeq: 10,
          tombstones: [],
          drafts: [
            makeChatComposerDoc({
              draftId: sharedComposerId,
              revision: 4,
              text: "A composer to delete",
            }),
            makeNewChatDoc({
              draftId: sharedNewChatId,
              revision: 3,
              text: "A modal to delete",
            }),
          ],
        }),
    });
    const streamA = createTestStream();

    signInAccount(ACCT_A, EMAIL_A);
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: clientA.requester,
      streamClient: streamA.client,
      timing: undefined,
    });
    await streamA.subscribedPromise;
    expect(readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A composer to delete"),
    );

    // Tombstone both shared IDs under Account A at revisions 5 and 4.
    streamA.emitFrame({
      kind: "delete",
      hasBinaryPayload: false,
      storeSeq: 11,
      draftId: sharedComposerId,
      revision: 5,
    });
    streamA.emitFrame({
      kind: "delete",
      hasBinaryPayload: false,
      storeSeq: 12,
      draftId: sharedNewChatId,
      revision: 4,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(
      useComposerDraftStore.getState().drafts[CHAT_KEY]?.draftId,
    ).toBeNull();
    expect(readStoredComposerDraftContent(ADDRESS)).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();

    // Switch to Account B with drafts carrying the exact same ids at lower revisions.
    signInAccount(ACCT_B, EMAIL_B);
    expect(hasDraftMirrorSession(HOST_ID)).toBe(false);
    const clientB = createHostClient({
      owner: ACCT_B,
      listHandler: () =>
        Promise.resolve({
          scopeId: null,
          snapshotSeq: 2,
          tombstones: [],
          drafts: [
            makeChatComposerDoc({
              draftId: sharedComposerId,
              revision: 2,
              text: "B composer with shared id",
            }),
            makeNewChatDoc({
              draftId: sharedNewChatId,
              revision: 1,
              text: "B modal with shared id",
            }),
          ],
        }),
    });
    const streamB = createTestStream();
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: clientB.requester,
      streamClient: streamB.client,
      timing: undefined,
    });
    await streamB.subscribedPromise;

    expect(readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B composer with shared id"),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content,
    ).toEqual(typed("B modal with shared id"));
  });

  it("enforces phone mirror lifetime parity (#6459) on account switch when landingDraftsUseDesktopProjection() is false", async () => {
    expect(landingDraftsUseDesktopProjection()).toBe(false);

    const clientA = createHostClient({ owner: ACCT_A });
    const streamA = createTestStream();
    const sessionListener = vi.fn();
    const unsubscribeSessions = subscribeDraftMirrorSessions(sessionListener);

    try {
      signInAccount(ACCT_A, EMAIL_A);
      acquireDraftMirrorSession({
        hostId: HOST_ID,
        client: clientA.requester,
        streamClient: streamA.client,
        timing: undefined,
      });
      await streamA.subscribedPromise;
      expect(hasDraftMirrorSession(HOST_ID)).toBe(true);

      const lifetimeAtA = captureDraftMirrorApplyLifetime();
      const writeSignalAtA = draftMirrorWriteSignal();
      expect(lifetimeAtA()).toBe(true);
      expect(writeSignalAtA.aborted).toBe(false);
      expect(draftMirrorWriteIsCurrent(writeSignalAtA)).toBe(true);
      sessionListener.mockClear();

      // Switch to B on phone: closes A's session, bumps account lifetime, and aborts mirror writes.
      signInAccount(ACCT_B, EMAIL_B);
      expect(hasDraftMirrorSession(HOST_ID)).toBe(false);
      expect(streamA.closedCount()).toBe(1);
      expect(lifetimeAtA()).toBe(false);
      expect(sessionListener).toHaveBeenCalled();
      expect(writeSignalAtA.aborted).toBe(true);
      expect(draftMirrorWriteIsCurrent(writeSignalAtA)).toBe(false);

      // B can acquire its own session cleanly without reusing A's closed session.
      const clientB = createHostClient({ owner: ACCT_B });
      const streamB = createTestStream();
      acquireDraftMirrorSession({
        hostId: HOST_ID,
        client: clientB.requester,
        streamClient: streamB.client,
        timing: undefined,
      });
      await streamB.subscribedPromise;
      expect(streamB.subscribeCount()).toBe(1);
      expect(hasDraftMirrorSession(HOST_ID)).toBe(true);

      const lifetimeAtB = captureDraftMirrorApplyLifetime();
      const writeSignalAtB = draftMirrorWriteSignal();
      useAuthStore.getState().setSignedOut();
      expect(hasDraftMirrorSession(HOST_ID)).toBe(false);
      expect(streamB.closedCount()).toBe(1);
      expect(lifetimeAtB()).toBe(false);
      expect(writeSignalAtB.aborted).toBe(true);
    } finally {
      unsubscribeSessions();
    }
  });
});
