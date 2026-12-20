import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type {
  DraftDocument,
  DraftsDeleteRequest,
  DraftsDeleteResponse,
  DraftsListRequestV21,
  DraftsListResponse,
  DraftsReadBlobRequest,
  DraftsReadBlobResponse,
  DraftsUpsertRequest,
  DraftsUpsertResponse,
} from "@traycer/protocol/host";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/index";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  HostRpcError,
  selectUnaryPeerVersion,
  type HostRequestOptions,
  type IHostMessenger,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  decodeResponsePayload,
  prepareRequestPayload,
} from "@traycer-clients/shared/host-transport/ws-rpc-client";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  __resetPendingIngestImageRootsForTests,
  pendingIngestImageHashRoots,
} from "@/lib/composer/pending-ingest-image-roots";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  completeLandingDraftDelete,
  landingDraftAdmission,
  resetLandingDraftRetirementsForTests,
  resolveLandingDraftRetirementOwner,
  retireLandingDraft,
} from "@/lib/drafts/landing-draft-retirement";
import {
  configureTabRecoveryHistory,
  recordClosedHeaderTab,
  resetTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyComposerHostDocument,
  composerDraftIsDirty,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  applyInterviewHostDocument,
  readInterviewDraftSnapshot,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  applyNewChatHostDocument,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  applyLandingHostDocument,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";

const HOST_ID = "draft-listing-tombstones-host";
const USER_ID = "user-tombstone-tests";

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function imageDoc(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: `img-${hash.slice(0, 8)}`,
              fileName: "shot.png",
              hash,
            },
          },
        ],
      },
    ],
  };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function landingDoc(input: {
  readonly draftId: string;
  readonly revision: number;
  readonly content: JsonContent;
  readonly blobHashes: readonly string[];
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
      content: input.content,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [...input.blobHashes],
      closed: false,
    },
  };
}

function composerDoc(input: {
  readonly draftId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly revision: number;
  readonly content: JsonContent;
}): DraftDocument {
  return {
    draftId: input.draftId,
    kind: "chat-composer",
    target: { epicId: input.epicId, chatId: input.chatId, blockId: null },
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
      content: input.content,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function interviewDoc(input: {
  readonly draftId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly blockId: string;
  readonly revision: number;
}): DraftDocument {
  return {
    draftId: input.draftId,
    kind: "interview",
    target: {
      epicId: input.epicId,
      chatId: input.chatId,
      blockId: input.blockId,
    },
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
      pageIndex: 0,
      answers: [],
    },
  };
}

function newChatDoc(input: {
  readonly draftId: string;
  readonly epicId: string;
  readonly revision: number;
  readonly content: JsonContent;
  readonly blobHashes: readonly string[];
}): DraftDocument {
  return {
    draftId: input.draftId,
    kind: "new-chat",
    target: { epicId: input.epicId, chatId: null, blockId: null },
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
      content: input.content,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [...input.blobHashes],
      closed: false,
    },
  };
}

interface WireListRequestRecord {
  readonly version: SchemaVersion;
  readonly payload: unknown;
}

type RpcHandlerMap = {
  [M in keyof HostRpcRegistry & string]?: (
    params: RequestOfMethod<HostRpcRegistry, M>,
    options: HostRequestOptions,
  ) => Promise<ResponseOfMethod<HostRpcRegistry, M>>;
};

class SignalStreamClient extends FakeStreamClient {
  private readonly onSubscribeOpen: () => void;

  constructor(onSubscribeOpen: () => void) {
    super(true);
    this.onSubscribeOpen = onSubscribeOpen;
  }

  override subscribeAtVersion(
    method: keyof HostStreamRpcRegistry & string,
    schemaVersion: SchemaVersion,
    params: unknown,
  ) {
    const session = super.subscribeAtVersion(method, schemaVersion, params);
    this.onSubscribeOpen();
    return session;
  }
}

interface WireClientDeps {
  readonly selectUnaryPeerVersion: typeof selectUnaryPeerVersion;
  readonly HostRpcErrorCtor: typeof HostRpcError;
  readonly prepareRequestPayload: typeof prepareRequestPayload;
  readonly decodeResponsePayload: typeof decodeResponsePayload;
  readonly hostRpcRegistry: typeof hostRpcRegistry;
  readonly HostClientCtor: typeof HostClient<HostRpcRegistry>;
  readonly hostEntry: typeof mockLocalHostEntry;
  readonly createRequestContext: typeof createRequestContextFixture;
}

function parseWireListRequest(
  registry: typeof hostRpcRegistry,
  version: SchemaVersion,
  payload: unknown,
): unknown {
  if (version.major === 1 && version.minor === 0) {
    return registry["drafts.list"][1].versions[0].contract.requestSchema.parse(
      payload,
    );
  }
  if (version.major === 2 && version.minor === 0) {
    return registry["drafts.list"][2].versions[0].contract.requestSchema.parse(
      payload,
    );
  }
  if (version.major === 2 && version.minor === 1) {
    return registry["drafts.list"][2].versions[1].contract.requestSchema.parse(
      payload,
    );
  }
  throw new Error(
    `Unexpected drafts.list wire request version ${version.major}.${version.minor}`,
  );
}

function parseWireListResponse(
  registry: typeof hostRpcRegistry,
  version: SchemaVersion,
  response: unknown,
): unknown {
  if (version.major === 1 && version.minor === 0) {
    return registry["drafts.list"][1].versions[0].contract.responseSchema.parse(
      response,
    );
  }
  if (version.major === 2 && version.minor === 0) {
    return registry["drafts.list"][2].versions[0].contract.responseSchema.parse(
      response,
    );
  }
  if (version.major === 2 && version.minor === 1) {
    return registry["drafts.list"][2].versions[1].contract.responseSchema.parse(
      response,
    );
  }
  throw new Error(
    `Unexpected drafts.list wire response version ${version.major}.${version.minor}`,
  );
}

function createWireClientWithDeps(
  deps: WireClientDeps,
  config: {
    readonly hostListVersion: SchemaVersion;
    readonly onList: (
      wirePayload: unknown,
      callIndex: number,
    ) => Promise<unknown>;
    readonly onUpsert: (
      params: DraftsUpsertRequest,
    ) => Promise<DraftsUpsertResponse>;
    readonly onDelete: (
      params: DraftsDeleteRequest,
    ) => Promise<DraftsDeleteResponse>;
    readonly onReadBlob: (
      params: DraftsReadBlobRequest,
    ) => Promise<DraftsReadBlobResponse>;
  },
): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly wireListRequests: WireListRequestRecord[];
} {
  const wireListRequests: WireListRequestRecord[] = [];
  let requestCounter = 0;

  const handlers: RpcHandlerMap = {
    "drafts.list": async (
      params: DraftsListRequestV21,
      options: HostRequestOptions,
    ) => {
      requestCounter += 1;
      const callerVersion = options.callerContract?.callerVersion ?? {
        major: 2,
        minor: 1,
      };
      const requestId = `req-${requestCounter}`;
      const negotiated = deps.selectUnaryPeerVersion(
        config.hostListVersion,
        options.callerContract,
        "drafts.list",
        requestId,
      );
      if (negotiated instanceof deps.HostRpcErrorCtor) {
        throw negotiated;
      }
      if (negotiated === undefined) {
        throw new Error("Expected negotiated peer version for drafts.list");
      }
      const prepared = deps.prepareRequestPayload(
        deps.hostRpcRegistry["drafts.list"],
        callerVersion,
        negotiated,
        params,
        requestId,
        "drafts.list",
      );
      const validatedWirePayload = parseWireListRequest(
        deps.hostRpcRegistry,
        prepared.onWireVersion,
        prepared.onWirePayload,
      );
      wireListRequests.push({
        version: prepared.onWireVersion,
        payload: structuredClone(validatedWirePayload),
      });
      const wireResponse = await config.onList(
        validatedWirePayload,
        wireListRequests.length,
      );
      const validatedWireResponse = parseWireListResponse(
        deps.hostRpcRegistry,
        prepared.onWireVersion,
        wireResponse,
      );
      return deps.decodeResponsePayload<DraftsListResponse>(
        deps.hostRpcRegistry["drafts.list"],
        callerVersion,
        negotiated,
        validatedWireResponse,
        requestId,
        "drafts.list",
      );
    },
    "drafts.upsert": (params) => config.onUpsert(params),
    "drafts.delete": (params) => config.onDelete(params),
    "drafts.readBlob": (params) => config.onReadBlob(params),
  };

  const messenger: IHostMessenger<HostRpcRegistry> = {
    request: <M extends keyof HostRpcRegistry & string>(
      method: M,
      params: RequestOfMethod<HostRpcRegistry, M>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, M>> => {
      const handler = handlers[method];
      if (handler === undefined) {
        return Promise.reject(
          new Error(`Unhandled test host RPC method: ${method}`),
        );
      }
      return handler(params, options);
    },
    requestWithResponseTimeout: <M extends keyof HostRpcRegistry & string>(
      method: M,
      params: RequestOfMethod<HostRpcRegistry, M>,
      _timeoutMs: number,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, M>> =>
      messenger.request(method, params, options),
  };

  const hostEntry = { ...deps.hostEntry, hostId: HOST_ID };
  const spine = new deps.HostClientCtor({
    registry: deps.hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    messenger,
    findHostById: (hostId) => (hostId === HOST_ID ? hostEntry : null),
  });
  spine.setRequestContext(
    deps.createRequestContext({
      origin: "renderer",
      bearerToken: "draft-tombstone-token",
    }),
  );

  return {
    client: spine.createRequester(hostEntry),
    wireListRequests,
  };
}

function createWireClient(config: {
  readonly hostListVersion: SchemaVersion;
  readonly onList: (
    wirePayload: unknown,
    callIndex: number,
  ) => Promise<unknown>;
  readonly onUpsert: (
    params: DraftsUpsertRequest,
  ) => Promise<DraftsUpsertResponse>;
  readonly onDelete: (
    params: DraftsDeleteRequest,
  ) => Promise<DraftsDeleteResponse>;
  readonly onReadBlob: (
    params: DraftsReadBlobRequest,
  ) => Promise<DraftsReadBlobResponse>;
}): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly wireListRequests: WireListRequestRecord[];
} {
  return createWireClientWithDeps(
    {
      selectUnaryPeerVersion,
      HostRpcErrorCtor: HostRpcError,
      prepareRequestPayload,
      decodeResponsePayload,
      hostRpcRegistry,
      HostClientCtor: HostClient,
      hostEntry: mockLocalHostEntry,
      createRequestContext: createRequestContextFixture,
    },
    config,
  );
}

function defaultReadBlob(): Promise<DraftsReadBlobResponse> {
  return Promise.resolve({ ok: false, reason: "missing" });
}

function defaultDelete(): Promise<DraftsDeleteResponse> {
  return Promise.resolve({ deleted: true });
}

function defaultUpsert(
  params: DraftsUpsertRequest,
): Promise<DraftsUpsertResponse> {
  return Promise.resolve({
    draft: landingDoc({
      draftId: params.draft.draftId,
      revision: params.draft.revision + 1,
      content: EMPTY_DOC,
      blobHashes: [],
    }),
  });
}

function sortedIds(value: unknown): string[] {
  if (
    typeof value !== "object" ||
    value === null ||
    !("draftIds" in value) ||
    !Array.isArray(value.draftIds)
  ) {
    return [];
  }
  return value.draftIds
    .filter((item): item is string => typeof item === "string")
    .sort();
}

async function resetWebDraftState(): Promise<void> {
  releaseDraftMirrorSession(HOST_ID);
  resetDraftMirrorCoordinatorForTests();
  resetDraftBlobTransportForTests();
  __resetPendingIngestImageRootsForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.getState().resetForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  await resetTabRecoveryHistory();
  window.localStorage.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
}

beforeEach(async () => {
  installComposerWebLocks();
  window.localStorage.removeItem("traycer-composer:v1");
  await useComposerDraftStore.persist.rehydrate();
});

afterEach(() => {
  removeComposerWebLocks();
});

describe("draft listing @2.1 tombstone filtering and coordinator shrink", () => {
  beforeEach(() => {
    installFreshIndexedDb();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: USER_ID, username: USER_ID },
    });
  });

  afterEach(async () => {
    await resetWebDraftState();
    vi.restoreAllMocks();
  });

  it("strips draftIds for an old @2.0 host, applies held and W1-gained tombstones, ignores unheld stores, and makes one list call", async () => {
    applyInterviewHostDocument(
      interviewDoc({
        draftId: "held-interview",
        epicId: "epic-1",
        chatId: "chat-1",
        blockId: "block-1",
        revision: 1,
      }),
    );
    const liveComposer = composerDoc({
      draftId: "live-composer",
      epicId: "epic-1",
      chatId: "chat-live",
      revision: 1,
      content: textDoc("kept live"),
    });
    applyComposerHostDocument(liveComposer);

    const listStarted = Promise.withResolvers<void>();
    const listGate = Promise.withResolvers<void>();
    const subscribed = Promise.withResolvers<void>();
    const streamClient = new SignalStreamClient(() => subscribed.resolve());

    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 2, minor: 0 },
      onList: async () => {
        listStarted.resolve();
        await listGate.promise;
        return {
          drafts: [liveComposer],
          tombstones: [
            { draftId: "held-interview", revision: 2 },
            { draftId: "gained-w1-newchat", revision: 2 },
            { draftId: "unheld-other", revision: 2 },
          ],
          snapshotSeq: 5,
          scopeId: null,
        };
      },
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: defaultReadBlob,
    });

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    await listStarted.promise;
    // W1: new clean draft enters store while drafts.list is in flight.
    applyNewChatHostDocument(
      newChatDoc({
        draftId: "gained-w1-newchat",
        epicId: "epic-w1",
        revision: 1,
        content: EMPTY_DOC,
        blobHashes: [],
      }),
    );
    listGate.resolve();
    await subscribed.promise;

    expect(wireListRequests).toEqual([
      { version: { major: 2, minor: 0 }, payload: {} },
    ]);
    expect(
      readInterviewDraftSnapshot(
        { epicId: "epic-1", chatId: "chat-1" },
        "block-1",
      ),
    ).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-w1"],
    ).toBeUndefined();
    expect(
      readComposerDraftSnapshot({ epicId: "epic-1", chatId: "chat-live" })
        .draftId,
    ).toBe("live-composer");
    expect(landingDraftAdmission("unheld-other")).toBe("allowed");
  });

  it("drops draftIds across majors for a @1.0 host and applies held tombstones without a T2 delta call", async () => {
    applyLandingHostDocument(
      landingDoc({
        draftId: "held-landing-v10",
        revision: 1,
        content: textDoc("to tombstone"),
        blobHashes: [],
      }),
      textDoc("to tombstone"),
    );
    const liveLanding = landingDoc({
      draftId: "live-landing-v10",
      revision: 1,
      content: textDoc("kept v10"),
      blobHashes: [],
    });

    const subscribed = Promise.withResolvers<void>();
    const streamClient = new SignalStreamClient(() => subscribed.resolve());

    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 1, minor: 0 },
      onList: () =>
        Promise.resolve({
          drafts: [liveLanding],
          tombstones: [
            { draftId: "held-landing-v10", revision: 2 },
            { draftId: "unheld-v10", revision: 1 },
          ],
          snapshotSeq: 4,
        }),
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: defaultReadBlob,
    });

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    await subscribed.promise;

    expect(wireListRequests).toEqual([
      { version: { major: 1, minor: 0 }, payload: {} },
    ]);
    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.id),
    ).toEqual(["live-landing-v10"]);
    expect(landingDraftAdmission("unheld-v10")).toBe("allowed");
  });

  it("preserves unsent dirty composer content on a listed tombstone and revives it via drafts.upsert", async () => {
    const address = { epicId: "epic-1", chatId: "chat-dirty" };
    bindComposerDraftHost(address, HOST_ID);
    applyComposerHostDocument(
      composerDoc({
        draftId: "dirty-composer",
        epicId: address.epicId,
        chatId: address.chatId,
        revision: 1,
        content: textDoc("initial host copy"),
      }),
    );
    const editedDoc = textDoc("unsent local edit");
    useComposerDraftStore.getState().setSnapshot(address, editedDoc, null);

    applyInterviewHostDocument(
      interviewDoc({
        draftId: "clean-interview",
        epicId: "epic-1",
        chatId: "chat-clean",
        blockId: "block-1",
        revision: 1,
      }),
    );

    const upsertCalls: DraftsUpsertRequest[] = [];
    const dirtyAcked = Promise.withResolvers<void>();
    const unsubscribeStore = useComposerDraftStore.subscribe(() => {
      if (!composerDraftIsDirty("dirty-composer")) {
        dirtyAcked.resolve();
      }
    });

    const streamClient = new SignalStreamClient(() => undefined);
    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: () =>
        Promise.resolve({
          drafts: [],
          tombstones: [
            { draftId: "dirty-composer", revision: 2 },
            { draftId: "clean-interview", revision: 2 },
          ],
          snapshotSeq: 6,
          scopeId: null,
        }),
      onUpsert: (params) => {
        upsertCalls.push(params);
        return Promise.resolve({
          draft: composerDoc({
            draftId: params.draft.draftId,
            epicId: address.epicId,
            chatId: address.chatId,
            revision: 3,
            content: editedDoc,
          }),
        });
      },
      onDelete: defaultDelete,
      onReadBlob: defaultReadBlob,
    });

    try {
      acquireDraftMirrorSession({
        hostId: HOST_ID,
        client,
        streamClient,
        timing: { debounceMs: 0, maxWaitMs: 0 },
      });

      await dirtyAcked.promise;
    } finally {
      unsubscribeStore();
    }

    expect(wireListRequests).toHaveLength(1);
    expect(wireListRequests[0]?.version).toEqual({ major: 2, minor: 1 });
    expect(sortedIds(wireListRequests[0]?.payload)).toEqual([
      "clean-interview",
      "dirty-composer",
    ]);
    expect(
      readInterviewDraftSnapshot(
        { epicId: "epic-1", chatId: "chat-clean" },
        "block-1",
      ),
    ).toBeNull();
    expect(upsertCalls).toHaveLength(1);
    expect(upsertCalls[0]?.draft.draftId).toBe("dirty-composer");
    expect(readComposerDraftSnapshot(address).content).toEqual(editedDoc);
    expect(readComposerDraftSnapshot(address).hostRevision).toBe(3);
    expect(composerDraftIsDirty("dirty-composer")).toBe(false);
  });

  it("queries only newly gained W1 clean ids in a single T2 delta list and skips the delta when gained ids are already live", async () => {
    applyInterviewHostDocument(
      interviewDoc({
        draftId: "initial-clean",
        epicId: "epic-1",
        chatId: "chat-init",
        blockId: "block-1",
        revision: 1,
      }),
    );

    const liveW1Doc = newChatDoc({
      draftId: "live-w1",
      epicId: "epic-live-w1",
      revision: 1,
      content: textDoc("already live"),
      blobHashes: [],
    });

    const list1Started = Promise.withResolvers<void>();
    const list1Gate = Promise.withResolvers<void>();
    const subscribed1 = Promise.withResolvers<void>();
    const stream1 = new SignalStreamClient(() => subscribed1.resolve());

    const wire1 = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: async (_wirePayload, callIndex) => {
        if (callIndex === 1) {
          list1Started.resolve();
          await list1Gate.promise;
          return {
            drafts: [liveW1Doc],
            tombstones: [{ draftId: "initial-clean", revision: 2 }],
            snapshotSeq: 10,
            scopeId: null,
          };
        }
        return {
          drafts: [],
          tombstones: [{ draftId: "gained-w1", revision: 2 }],
          snapshotSeq: 11,
          scopeId: null,
        };
      },
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: defaultReadBlob,
    });

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: wire1.client,
      streamClient: stream1,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    await list1Started.promise;
    applyInterviewHostDocument(
      interviewDoc({
        draftId: "gained-w1",
        epicId: "epic-1",
        chatId: "chat-gained",
        blockId: "block-gained",
        revision: 1,
      }),
    );
    applyNewChatHostDocument(liveW1Doc);
    list1Gate.resolve();
    await subscribed1.promise;

    expect(wire1.wireListRequests).toHaveLength(2);
    expect(sortedIds(wire1.wireListRequests[0]?.payload)).toEqual([
      "initial-clean",
    ]);
    expect(sortedIds(wire1.wireListRequests[1]?.payload)).toEqual([
      "gained-w1",
    ]);
    expect(
      readInterviewDraftSnapshot(
        { epicId: "epic-1", chatId: "chat-init" },
        "block-1",
      ),
    ).toBeNull();
    expect(
      readInterviewDraftSnapshot(
        { epicId: "epic-1", chatId: "chat-gained" },
        "block-gained",
      ),
    ).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-live-w1"
      ]?.draftId,
    ).toBe("live-w1");

    // Negative control: when every W1-gained id is present in listed.drafts, no delta call runs.
    await resetWebDraftState();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: USER_ID, username: USER_ID },
    });

    const liveNegDoc = newChatDoc({
      draftId: "live-only-w1",
      epicId: "epic-live-neg",
      revision: 1,
      content: textDoc("present in live list"),
      blobHashes: [],
    });
    const negStarted = Promise.withResolvers<void>();
    const negGate = Promise.withResolvers<void>();
    const negSubscribed = Promise.withResolvers<void>();
    const stream2 = new SignalStreamClient(() => negSubscribed.resolve());

    const wire2 = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: async () => {
        negStarted.resolve();
        await negGate.promise;
        return {
          drafts: [liveNegDoc],
          tombstones: [],
          snapshotSeq: 15,
          scopeId: null,
        };
      },
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: defaultReadBlob,
    });

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: wire2.client,
      streamClient: stream2,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    await negStarted.promise;
    applyNewChatHostDocument(liveNegDoc);
    negGate.resolve();
    await negSubscribed.promise;

    expect(wire2.wireListRequests).toHaveLength(1);
    expect(wire2.wireListRequests[0]?.payload).toEqual({ draftIds: [] });
  });

  it("handles a W2 clean gain during blob prefetch and preserves snapshotSeq from the first list", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const hash = sha256Hex(bytes);
    const blobDoc = newChatDoc({
      draftId: "blob-row",
      epicId: "epic-blob",
      revision: 1,
      content: imageDoc(hash),
      blobHashes: [hash],
    });

    const readBlobStarted = Promise.withResolvers<void>();
    const readBlobGate = Promise.withResolvers<void>();
    const subscribed = Promise.withResolvers<void>();
    const streamClient = new SignalStreamClient(() => subscribed.resolve());

    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: (_wirePayload, callIndex) => {
        if (callIndex === 1) {
          return Promise.resolve({
            drafts: [blobDoc],
            tombstones: [],
            snapshotSeq: 10,
            scopeId: null,
          });
        }
        return Promise.resolve({
          drafts: [],
          tombstones: [{ draftId: "gained-w2", revision: 3 }],
          snapshotSeq: 12,
          scopeId: null,
        });
      },
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: async () => {
        readBlobStarted.resolve();
        await readBlobGate.promise;
        return { ok: true, bytesBase64: bytesToBase64(bytes) };
      },
    });

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    // W2: drafts.list #1 resolved with snapshotSeq 10 and applyListedRows is suspended on readBlob.
    await readBlobStarted.promise;
    applyInterviewHostDocument(
      interviewDoc({
        draftId: "gained-w2",
        epicId: "epic-w2",
        chatId: "chat-w2",
        blockId: "block-w2",
        revision: 1,
      }),
    );
    readBlobGate.resolve();
    await subscribed.promise;

    expect(wireListRequests).toHaveLength(2);
    expect(sortedIds(wireListRequests[1]?.payload)).toEqual(["gained-w2"]);
    expect(
      readInterviewDraftSnapshot(
        { epicId: "epic-w2", chatId: "chat-w2" },
        "block-w2",
      ),
    ).toBeNull();

    // A subscribe frame whose storeSeq falls between first snapshotSeq (10) and delta snapshotSeq (12) still applies.
    const postW2Installed = Promise.withResolvers<void>();
    const unsubscribe = useInterviewDraftStore.subscribe(() => {
      if (
        readInterviewDraftSnapshot(
          { epicId: "epic-post-w2", chatId: "chat-post-w2" },
          "block-post-w2",
        )?.draftId === "post-w2-live"
      ) {
        postW2Installed.resolve();
      }
    });
    try {
      const subscribeSession = streamClient.sessions[0];
      expect(subscribeSession).toBeDefined();
      subscribeSession.emit(
        {
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 11,
          draftId: "post-w2-live",
          revision: 1,
          draft: interviewDoc({
            draftId: "post-w2-live",
            epicId: "epic-post-w2",
            chatId: "chat-post-w2",
            blockId: "block-post-w2",
            revision: 1,
          }),
        },
        null,
      );
      await postW2Installed.promise;
    } finally {
      unsubscribe();
    }
  });

  it("includes an in-flight applyHostDocument id via applyingDraftIds, receives its tombstone, and fences late blob completion", async () => {
    const bytesInflight = new Uint8Array([10, 20, 30, 40]);
    const hashInflight = sha256Hex(bytesInflight);
    const bytesControl = new Uint8Array([11, 22, 33, 44]);
    const hashControl = sha256Hex(bytesControl);

    const subscribed = Promise.withResolvers<void>();
    const inflightReadStarted = Promise.withResolvers<void>();
    const inflightReadGate = Promise.withResolvers<void>();
    const streamClient = new SignalStreamClient(() => subscribed.resolve());

    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: (_wirePayload, callIndex) => {
        if (callIndex === 1) {
          return Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 1,
            scopeId: null,
          });
        }
        if (callIndex === 2) {
          return Promise.resolve({
            drafts: [],
            tombstones: [{ draftId: "nc-inflight", revision: 2 }],
            snapshotSeq: 3,
            scopeId: null,
          });
        }
        return Promise.resolve({
          drafts: [],
          tombstones: [],
          snapshotSeq: 4,
          scopeId: null,
        });
      },
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: async (params) => {
        if (params.sha256 === hashInflight) {
          inflightReadStarted.resolve();
          await inflightReadGate.promise;
          return { ok: true, bytesBase64: bytesToBase64(bytesInflight) };
        }
        if (params.sha256 === hashControl) {
          return { ok: true, bytesBase64: bytesToBase64(bytesControl) };
        }
        return { ok: false, reason: "missing" };
      },
    });

    const session = acquireDraftMirrorSession({
      hostId: HOST_ID,
      client,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await subscribed.promise;

    const subscribeSession = streamClient.sessions[0];
    expect(subscribeSession).toBeDefined();
    subscribeSession.emit(
      {
        kind: "upsert",
        hasBinaryPayload: false,
        storeSeq: 2,
        draftId: "nc-inflight",
        revision: 1,
        draft: newChatDoc({
          draftId: "nc-inflight",
          epicId: "epic-inflight",
          revision: 1,
          content: imageDoc(hashInflight),
          blobHashes: [hashInflight],
        }),
      },
      null,
    );

    await inflightReadStarted.promise;
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-inflight"
      ],
    ).toBeUndefined();

    await session.refresh();
    expect(sortedIds(wireListRequests[1]?.payload)).toEqual(["nc-inflight"]);

    inflightReadGate.resolve();
    await vi.waitFor(() => {
      expect(pendingIngestImageHashRoots()).not.toContain(hashInflight);
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-inflight"
      ],
    ).toBeUndefined();

    const controlInstalled = Promise.withResolvers<void>();
    const unsubscribe = useNewConversationModalStore.subscribe((state) => {
      if (
        state.draftPatchesByEpicId["epic-control"]?.draftId === "nc-control"
      ) {
        controlInstalled.resolve();
      }
    });
    try {
      subscribeSession.emit(
        {
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 4,
          draftId: "nc-control",
          revision: 1,
          draft: newChatDoc({
            draftId: "nc-control",
            epicId: "epic-control",
            revision: 1,
            content: imageDoc(hashControl),
            blobHashes: [hashControl],
          }),
        },
        null,
      );
      await controlInstalled.promise;
    } finally {
      unsubscribe();
    }

    await session.refresh();
    expect(sortedIds(wireListRequests[2]?.payload)).toEqual(["nc-control"]);
  });

  it("omits deletedComposerLines and settled retirements, prunes retired knownLandingDraftIds, and keeps unsettled receipts until settled", async () => {
    applyComposerHostDocument(
      composerDoc({
        draftId: "comp-del",
        epicId: "epic-comp",
        chatId: "chat-comp",
        revision: 1,
        content: textDoc("to be deleted"),
      }),
    );
    retireLandingDraft("land-unsettled-no-owner", null);
    retireLandingDraft("land-unsettled-pending", HOST_ID);

    const deleteFailedAttempt = Promise.withResolvers<void>();
    let failDeleteOnce = true;
    const subscribed = Promise.withResolvers<void>();
    const streamClient = new SignalStreamClient(() => subscribed.resolve());

    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: (_wirePayload, callIndex) => {
        if (callIndex === 1) {
          return Promise.resolve({
            drafts: [
              landingDoc({
                draftId: "land-listed",
                revision: 1,
                content: EMPTY_DOC,
                blobHashes: [],
              }),
            ],
            tombstones: [{ draftId: "comp-del", revision: 2 }],
            snapshotSeq: 5,
            scopeId: null,
          });
        }
        if (callIndex === 2) {
          return Promise.resolve({
            drafts: [],
            tombstones: [{ draftId: "land-listed", revision: 2 }],
            snapshotSeq: 6,
            scopeId: null,
          });
        }
        return Promise.resolve({
          drafts: [],
          tombstones: [],
          snapshotSeq: 7,
          scopeId: null,
        });
      },
      onUpsert: defaultUpsert,
      onDelete: () => {
        if (failDeleteOnce) {
          failDeleteOnce = false;
          deleteFailedAttempt.resolve();
          return Promise.reject(new Error("transient delete failure"));
        }
        return Promise.resolve({ deleted: true });
      },
      onReadBlob: defaultReadBlob,
    });

    const session = acquireDraftMirrorSession({
      hostId: HOST_ID,
      client,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    await subscribed.promise;
    await deleteFailedAttempt.promise;
    expect(sortedIds(wireListRequests[0]?.payload)).toEqual([
      "comp-del",
      "land-unsettled-no-owner",
      "land-unsettled-pending",
    ]);

    // Refresh #2: comp-del (deletedComposerLines) must be absent; unsettled receipts and land-listed (knownLandingDraftIds) remain.
    // Host returns tombstone for land-listed (retiring it) and drafts.delete settles land-unsettled-pending.
    await session.refresh();
    expect(sortedIds(wireListRequests[1]?.payload)).toEqual([
      "land-listed",
      "land-unsettled-no-owner",
      "land-unsettled-pending",
    ]);

    // Settle the ownerless retirement receipt too, then refresh #3.
    resolveLandingDraftRetirementOwner("land-unsettled-no-owner", HOST_ID);
    completeLandingDraftDelete("land-unsettled-no-owner");

    await session.refresh();
    // knownLandingDraftIds entry land-listed and both settled receipts are omitted and pruned.
    expect(sortedIds(wireListRequests[2]?.payload)).toEqual([]);
  });

  it("includes recoveryDraftIds in draftIds on web", async () => {
    await configureTabRecoveryHistory(USER_ID);
    recordClosedHeaderTab({
      kind: "draft",
      draftId: "rec-web-1",
      hostId: HOST_ID,
      index: 0,
    });

    const subscribed = Promise.withResolvers<void>();
    const streamClient = new SignalStreamClient(() => subscribed.resolve());
    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: () =>
        Promise.resolve({
          drafts: [],
          tombstones: [],
          snapshotSeq: 1,
          scopeId: null,
        }),
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: defaultReadBlob,
    });

    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    await subscribed.promise;
    expect(sortedIds(wireListRequests[0]?.payload)).toEqual(["rec-web-1"]);
  });

  it("omits recoveryDraftIds from draftIds on desktop", async () => {
    await resetWebDraftState();
    vi.resetModules();

    try {
      const [
        { installDesktopLandingSends },
        { LandingSendsTestMain },
        { installFreshIndexedDb: installFreshDb },
        coordinator,
        tabHistory,
        authModule,
        sharedHostClient,
        sharedMessenger,
        sharedHostDir,
        sharedCtx,
        sharedStream,
        sharedWsCodec,
        protocolHost,
      ] = await Promise.all([
        import("@/lib/persist/landing-sends-port"),
        import("@/lib/persist/__tests__/landing-sends-test-main"),
        import("@/lib/composer/__tests__/fake-idb"),
        import("@/lib/drafts/draft-mirror-coordinator"),
        import("@/lib/tab-recovery/history"),
        import("@/stores/auth/auth-store"),
        import("@traycer-clients/shared/host-client/host-client"),
        import("@traycer-clients/shared/host-transport/host-messenger"),
        import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
        import("@traycer-clients/shared/test-fixtures/request-context"),
        import("@traycer-clients/shared/host-transport/__testing__/fake-stream-client"),
        import("@traycer-clients/shared/host-transport/ws-rpc-client"),
        import("@traycer/protocol/host/index"),
      ]);

      installFreshDb();
      authModule.useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: USER_ID, username: USER_ID },
      });

      const main = await LandingSendsTestMain.start(null);
      try {
        const port = main.openWindow("desktop-tombstone-win");
        installDesktopLandingSends(port.landingSends);

        await tabHistory.configureTabRecoveryHistory(USER_ID);
        tabHistory.recordClosedHeaderTab({
          kind: "draft",
          draftId: "rec-desktop-1",
          hostId: HOST_ID,
          index: 0,
        });

        const subscribed = Promise.withResolvers<void>();
        class FreshStreamClient extends sharedStream.FakeStreamClient {
          override subscribeAtVersion(
            method: keyof HostStreamRpcRegistry & string,
            schemaVersion: SchemaVersion,
            params: unknown,
          ) {
            const session = super.subscribeAtVersion(
              method,
              schemaVersion,
              params,
            );
            subscribed.resolve();
            return session;
          }
        }

        const { client, wireListRequests } = createWireClientWithDeps(
          {
            selectUnaryPeerVersion: sharedMessenger.selectUnaryPeerVersion,
            HostRpcErrorCtor: sharedMessenger.HostRpcError,
            prepareRequestPayload: sharedWsCodec.prepareRequestPayload,
            decodeResponsePayload: sharedWsCodec.decodeResponsePayload,
            hostRpcRegistry: protocolHost.hostRpcRegistry,
            HostClientCtor: sharedHostClient.HostClient,
            hostEntry: sharedHostDir.mockLocalHostEntry,
            createRequestContext: sharedCtx.createRequestContextFixture,
          },
          {
            hostListVersion: { major: 2, minor: 1 },
            onList: () =>
              Promise.resolve({
                drafts: [],
                tombstones: [],
                snapshotSeq: 1,
                scopeId: null,
              }),
            onUpsert: defaultUpsert,
            onDelete: defaultDelete,
            onReadBlob: defaultReadBlob,
          },
        );

        try {
          coordinator.acquireDraftMirrorSession({
            hostId: HOST_ID,
            client,
            streamClient: new FreshStreamClient(true),
            timing: { debounceMs: 0, maxWaitMs: 0 },
          });

          await subscribed.promise;
          expect(wireListRequests).toEqual([
            { version: { major: 2, minor: 1 }, payload: { draftIds: [] } },
          ]);
        } finally {
          coordinator.releaseDraftMirrorSession(HOST_ID);
          coordinator.resetDraftMirrorCoordinatorForTests();
          await tabHistory.resetTabRecoveryHistory();
          authModule.useAuthStore.setState(
            authModule.useAuthStore.getInitialState(),
            true,
          );
        }
      } finally {
        await main.remove();
      }
    } finally {
      vi.resetModules();
    }
  });

  it("preserves a live landing draft delivered on drafts.subscribe while the T2 delta list is in flight", async () => {
    const initialSubscribed = Promise.withResolvers<void>();
    const refreshList1Started = Promise.withResolvers<void>();
    const refreshList1Gate = Promise.withResolvers<void>();
    const deltaListStarted = Promise.withResolvers<void>();
    const deltaListGate = Promise.withResolvers<void>();

    const streamClient = new SignalStreamClient(() =>
      initialSubscribed.resolve(),
    );

    const { client, wireListRequests } = createWireClient({
      hostListVersion: { major: 2, minor: 1 },
      onList: async (_wirePayload, callIndex) => {
        if (callIndex === 1) {
          return {
            drafts: [],
            tombstones: [],
            snapshotSeq: 1,
            scopeId: null,
          };
        }
        if (callIndex === 2) {
          refreshList1Started.resolve();
          await refreshList1Gate.promise;
          return {
            drafts: [],
            tombstones: [],
            snapshotSeq: 5,
            scopeId: null,
          };
        }
        deltaListStarted.resolve();
        await deltaListGate.promise;
        return {
          drafts: [],
          tombstones: [{ draftId: "gained-during-refresh", revision: 2 }],
          snapshotSeq: 7,
          scopeId: null,
        };
      },
      onUpsert: defaultUpsert,
      onDelete: defaultDelete,
      onReadBlob: defaultReadBlob,
    });

    const session = acquireDraftMirrorSession({
      hostId: HOST_ID,
      client,
      streamClient,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await initialSubscribed.promise;

    const refreshing = session.refresh();
    await refreshList1Started.promise;

    applyInterviewHostDocument(
      interviewDoc({
        draftId: "gained-during-refresh",
        epicId: "epic-w3",
        chatId: "chat-w3",
        blockId: "block-w3",
        revision: 1,
      }),
    );
    refreshList1Gate.resolve();

    // W3: delta `drafts.list` for `gained-during-refresh` is now in flight while `drafts.subscribe` is open.
    await deltaListStarted.promise;

    const liveDuringW3Installed = Promise.withResolvers<void>();
    const unsubscribeLanding = useLandingDraftStore.subscribe((state) => {
      if (state.drafts.some((draft) => draft.id === "live-during-w3")) {
        liveDuringW3Installed.resolve();
      }
    });
    try {
      const subscribeSession = streamClient.sessions[0];
      expect(subscribeSession).toBeDefined();
      subscribeSession.emit(
        {
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 6,
          draftId: "live-during-w3",
          revision: 1,
          draft: landingDoc({
            draftId: "live-during-w3",
            revision: 1,
            content: textDoc("arrived on subscribe during delta list"),
            blobHashes: [],
          }),
        },
        null,
      );
      await liveDuringW3Installed.promise;
    } finally {
      unsubscribeLanding();
    }

    deltaListGate.resolve();
    await refreshing;

    expect(wireListRequests).toHaveLength(3);
    expect(sortedIds(wireListRequests[2]?.payload)).toEqual([
      "gained-during-refresh",
    ]);
    expect(
      readInterviewDraftSnapshot(
        { epicId: "epic-w3", chatId: "chat-w3" },
        "block-w3",
      ),
    ).toBeNull();
    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.id),
    ).toEqual(["live-during-w3"]);
  });
});
