/**
 * The website's backup of start-page drafts: what is saved, what is restored,
 * and above all that nothing is deleted without a note and no text is lost.
 */
import "fake-indexeddb/auto";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { withPool } from "@/hooks/account-settings/__tests__/account-settings-surface";
import { CloudDraftCopiesMount } from "@/hooks/drafts/use-cloud-draft-copies";
import { DEFAULT_DRAFT_MIRROR_TIMING } from "@/lib/drafts/draft-mirror-timing";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  createHostRpcTierPlan,
  NO_SERVING_PEER_DECISION,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { WholeDraftMutation } from "@traycer/protocol/host/drafts/contracts";
import type { DraftDocument } from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  cloudCopyVersion,
  copiedNewChatDraft,
  cloudDraftCopyIsFinished,
  draftTakesCloudCopy,
  readCloudDraftCopies,
  writeCloudDraftCopy,
  type CloudDraftCopy,
} from "@/lib/drafts/cloud-draft-copies";
import {
  resetCloudDraftCopySyncForTests,
  restoreCloudDraftCopies,
  syncCloudDraftCopies,
  type CloudDraftCopyPeer,
} from "@/lib/drafts/cloud-draft-copy-sync";
import {
  applyNewChatHostDocument,
  putBackNewChatCopy,
  savedNewChatDrafts,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { deleteNewChatDraftRow } from "@/lib/drafts/draft-inventory-actions";
import {
  newChatDocument,
  typed as doc,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { pendingPhoneDraftWrite } from "@/lib/persist/phone-draft-commits";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { readWholeCloudDraft } from "@/lib/drafts/cloud-draft-reader";
import { putDraftBlobsWithProgress } from "@/lib/drafts/draft-blob-transport";
import { setWebApp } from "@/lib/mobile-app";
import {
  draftMirrorSignalWhile,
  endDraftMirrorWrites,
} from "@/lib/drafts/draft-mirror-write-lifetime";
import { landingDraftKey } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  handPendingSandboxSend,
  returnPendingSandboxSend,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { markOpenedDraftAsNewTask } from "@/components/task-bots/intro-drafts";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

import {
  acquireDraftMirrorSession,
  bindLandingAdoptionHost,
  bindNewChatDraftHost,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { checkedLandingHost } from "@/lib/drafts/__tests__/checked-landing-host";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  forgetDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";

vi.mock("@/lib/drafts/cloud-draft-reader", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWholeCloudDraft: vi.fn(),
}));
const local = vi.hoisted(() => ({
  scopeId: "scope" as string | null,
  pictures: new Set<string>(),
  client: null as HostClient<HostRpcRegistry> | null,
  chats: [] as readonly CloudChatSummary[],
  refetch: () => undefined,
}));
vi.mock("@/hooks/host/use-pool-viewer-client", () => ({
  usePoolViewerClient: () => ({ client: local.client, viewer: USER }),
}));
vi.mock("@/hooks/drafts/use-pool-drafts", () => ({
  usePoolDraftList: () => ({ refetch: local.refetch }),
}));
vi.mock("@/hooks/drafts/use-cloud-drafts-directory", () => ({
  useCloudDraftsDirectory: () => ({ settled: true, chats: local.chats }),
}));
vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getImageBytes: (hash: string) =>
    Promise.resolve(local.pictures.has(hash) ? new Uint8Array([1]) : undefined),
}));
vi.mock("@/lib/drafts/draft-mirror-coordinator", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  draftsCloudScopeId: () => local.scopeId,
}));
vi.mock("@/lib/drafts/draft-blob-transport", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  putDraftBlobsWithProgress: vi.fn(),
}));
vi.mock("@/lib/drafts/cloud-draft-image-recovery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recoverCloudDraftImages: vi.fn(() => Promise.resolve()),
}));

const USER = "cloud-copy-user";
type LandingDocument = Extract<DraftDocument, { kind: "landing" }>;
const HASH = "ab".repeat(32);

const pictureDoc = (): JsonContent => ({
  type: "doc",
  content: [
    {
      type: "imageAttachment",
      attrs: { id: "i1", hash: HASH, mimeType: "image/png" },
    },
    ...(doc("hello").content ?? []),
  ],
});

/** Web Locks jsdom lacks: one holder per name, the rest queued in order. */
const lockTails = new Map<string, Promise<unknown>>();
const locks = {
  request: <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
    const next = (lockTails.get(name) ?? Promise.resolve()).then(run);
    lockTails.set(
      name,
      next.catch(() => undefined),
    );
    return next;
  },
};

const store = () => useLandingDraftStore.getState();

function type(id: string, text: string): void {
  store().setDraftContent(id, doc(text), null);
}

function create(id: string, text: string): void {
  store().createDraftWithId(id, null);
  type(id, text);
}

function patch(id: string, change: Partial<LandingDraftTab>): void {
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((draft) =>
      draft.id === id ? { ...draft, ...change } : draft,
    ),
  }));
}

/** A computer has adopted draft `id` and acknowledged the text it holds. */
function acknowledge(id: string): void {
  const draft = draftOf(id);
  patch(id, {
    adoption: { state: "adopted", hostId: "host-1" },
    ownerHostId: "host-1",
    hostRevision: 1,
    syncedGeneration: draft.generation,
  });
}

function draftOf(id: string): LandingDraftTab {
  const draft = store().drafts.find((entry) => entry.id === id);
  if (draft === undefined) throw new Error(`no draft ${id}`);
  return draft;
}

const textsHere = (): string[] =>
  store().drafts.map((draft) => JSON.stringify(draft.content));

function onlyCopy(): CloudDraftCopy {
  const copies = readCloudDraftCopies(USER);
  expect(copies).toHaveLength(1);
  return copies[0];
}

const isFinished = (copy: CloudDraftCopy): boolean =>
  cloudDraftCopyIsFinished(USER, copy.copyId);

interface FakeCloud {
  readonly peer: CloudDraftCopyPeer;
  readonly mutate: Mock<
    (method: string, mutation: WholeDraftMutation) => unknown
  >;
  readonly refreshScope: Mock<() => void>;
  readonly sent: (kind: "save" | "delete") => WholeDraftMutation[];
  signedIn: boolean;
  /** Puts `text` under `copyId`, as a save from some device would. */
  readonly put: (copyId: string, text: string, lastTouchedAt: number) => void;
  /** The same for the "new agent" box of task `epicId`. */
  readonly putBox: (
    copyId: string,
    epicId: string,
    text: string,
    lastTouchedAt: number,
  ) => void;
  /** Keeps what `mutation` saves, for a save whose answer gets lost. */
  readonly keep: (mutation: WholeDraftMutation) => void;
  /** The text the cloud holds under `copyId`. */
  readonly holds: (copyId: string) => unknown;
}

function fakeCloud(): FakeCloud {
  // The last head of each copy, given back when it is resolved.
  const heads = new Map<string, unknown>();
  // The server's rule: the later save wins, a delete is unconditional.
  const mutate = vi.fn<
    (method: string, mutation: WholeDraftMutation) => unknown
  >((_method, mutation) => {
    const stored = heads.get(mutation.draftId) as
      | { readonly lastTouchedAt: number }
      | undefined;
    if (
      mutation.kind === "delete" ||
      stored === undefined ||
      mutation.head.lastTouchedAt > stored.lastTouchedAt
    )
      return { kind: "saved", outcome: "written" };
    return {
      kind: "saved",
      outcome:
        JSON.stringify(stored) === JSON.stringify(mutation.head)
          ? "replayed"
          : "kept",
    };
  });
  const refreshScope = vi.fn<() => void>();
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: () => null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req",
      handlers: {},
    }),
  });
  const keep = (mutation: WholeDraftMutation): void => {
    if (mutation.kind === "save") heads.set(mutation.draftId, mutation.head);
    else heads.delete(mutation.draftId);
  };
  vi.mocked(readWholeCloudDraft).mockImplementation(({ identity }) => {
    const head = heads.get(identity.chatId);
    return Promise.resolve(
      head === undefined
        ? { kind: "unpublished" }
        : { kind: "ok", record: head as never },
    );
  });
  vi.spyOn(client, "requestWithOptions").mockImplementation(
    async (method, params) => {
      const mutation = params as WholeDraftMutation;
      const answer = await mutate(method, mutation);
      if ((answer as { outcome?: string }).outcome === "written")
        keep(mutation);
      return answer as never;
    },
  );
  const cloud: FakeCloud = {
    signedIn: true,
    keep,
    holds: (copyId) =>
      (
        heads.get(copyId) as
          | { readonly portable: { readonly content: unknown } }
          | undefined
      )?.portable.content,
    putBox: (copyId, epicId, text, lastTouchedAt) => {
      heads.set(copyId, {
        surfaceKind: "new-chat",
        target: { epicId, chatId: null, blockId: null },
        lastTouchedAt,
        portable: {
          content: doc(text),
          selection: null,
          runSettings: null,
          blobHashes: [],
        },
      });
    },
    put: (copyId, text, lastTouchedAt) => {
      heads.set(copyId, {
        surfaceKind: "landing",
        lastTouchedAt,
        portable: {
          content: doc(text),
          selection: null,
          runSettings: null,
          blobHashes: [],
        },
      });
    },
    mutate,
    refreshScope,
    peer: {
      userId: USER,
      client,
      refreshScope,
      current: () => cloud.signedIn,
      get lifetime() {
        return draftMirrorSignalWhile(() => cloud.signedIn);
      },
    },
    sent: (kind) =>
      mutate.mock.calls
        .map(([, mutation]) => mutation)
        .filter((mutation) => mutation.kind === kind),
  };
  return cloud;
}

const sync = (cloud: FakeCloud) => syncCloudDraftCopies(cloud.peer, () => true);

async function holdSave(cloud: FakeCloud, outcome: "kept" | "written") {
  const sent = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  cloud.mutate.mockImplementationOnce(async () => {
    sent.resolve();
    await held.promise;
    return { kind: "saved", outcome };
  });
  const saving = sync(cloud);
  await sent.promise;
  return { saving, release: held.resolve };
}

function failure(
  code: "NOT_FOUND" | "E_HOST_UNSUPPORTED" | "E_INVALID_ARGUMENT" | "RPC_ERROR",
) {
  return () => {
    throw new HostRpcError({
      code,
      message: code,
      requestId: "r",
      method: "drafts.mutateWhole",
      fatalDetails: null,
    });
  };
}

function listed(copyId: string, headSha256: string): CloudChatSummary {
  return {
    identity: { taskId: "scope", chatId: copyId, ownerUserId: USER },
    ownerHostId: POOL_HOST_ID,
    createdAt: 1,
    visibility: "private",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256,
    publishedAt: 1,
    throughRecordSeq: null,
    isOwnedByViewer: true,
  };
}

/** The text every head read answers with. */
function cloudHolds(text: string, lastTouchedAt: number): void {
  vi.mocked(readWholeCloudDraft).mockResolvedValue({
    kind: "ok",
    record: {
      surfaceKind: "landing",
      lastTouchedAt,
      portable: {
        content: doc(text),
        selection: null,
        runSettings: null,
        blobHashes: [],
      },
    } as never,
  });
}

beforeEach(() => {
  window.localStorage.clear();
  lockTails.clear();
  local.scopeId = "scope";
  local.pictures.clear();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: locks,
  });
  setWebApp(true);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER, username: USER },
  });
  vi.mocked(putDraftBlobsWithProgress).mockReset().mockResolvedValue([]);
  vi.mocked(readWholeCloudDraft).mockReset();
  resetCloudDraftCopySyncForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  local.client = null;
  vi.restoreAllMocks();
  draftRuntimeRegistry.resetForTesting();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalOpenStore.getState().close();
  useStagedSandboxStore.setState({ bySurface: {} });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  setWebApp(false);
  Reflect.deleteProperty(navigator, "locks");
});

describe("saving a start-page draft to the cloud", () => {
  it("notes the copy before the upload, then saves the text once", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    cloud.mutate.mockImplementation(() => {
      expect(readCloudDraftCopies(USER)).toHaveLength(1);
      return { kind: "saved", outcome: "written" };
    });

    await expect(sync(cloud)).resolves.toBe("done");
    await expect(sync(cloud)).resolves.toBe("done");

    const copy = onlyCopy();
    expect(copy.draftId).toBe("d1");
    expect(copy.copyId).not.toBe("d1");
    expect(cloud.sent("save")).toHaveLength(1);
    expect(cloud.sent("save")[0]).toMatchObject({
      draftId: copy.copyId,
      head: { surfaceKind: "landing", portable: { content: doc("hello") } },
    });
  });

  it("saves a draft that has a sandbox staged under its own id", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    useStagedSandboxStore.getState().stage(landingDraftOwnSurfaceKey("d1"), {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: null,
      },
      name: "",
      wakeString: null,
    });

    await sync(cloud);

    expect(cloud.sent("save")).toHaveLength(1);
  });

  it.each<[string, Partial<LandingDraftTab>]>([
    ["named for one computer", { namedHostId: "host-1" }],
    ["a sandbox setup's", { sandboxSetupOrigin: {} as never }],
    ["empty", { content: doc("") }],
  ])("makes no copy of a draft that is %s", (_name, change) => {
    create("d1", "hello");

    expect(draftTakesCloudCopy(draftOf("d1"), false)).toBe(true);
    expect(draftTakesCloudCopy({ ...draftOf("d1"), ...change }, false)).toBe(
      false,
    );
  });

  it("copies an adopted draft only for typing the computer has not acknowledged", () => {
    create("d1", "hello");
    patch("d1", {
      adoption: { state: "adopted", hostId: "host-1" },
      ownerHostId: "host-1",
      hostRevision: 1,
    });
    expect(draftTakesCloudCopy(draftOf("d1"), false)).toBe(true);

    acknowledge("d1");

    expect(draftTakesCloudCopy(draftOf("d1"), false)).toBe(false);
  });

  it("waits for a picture that is still being read in", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    store().setDraftContent(
      "d1",
      {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: { id: "i1", b64content: "aGk=", mimeType: "image/png" },
          },
          ...(doc("hello").content ?? []),
        ],
      },
      null,
    );

    await sync(cloud);

    expect(cloud.mutate).not.toHaveBeenCalled();
  });

  it("uploads nothing when the entry cannot be saved", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    const write = Storage.prototype.setItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key.includes("cloud-copies")) throw new Error("quota");
      write(key, value);
    });

    await sync(cloud);

    expect(cloud.mutate).not.toHaveBeenCalled();
    expect(putDraftBlobsWithProgress).not.toHaveBeenCalled();
  });
});

describe("the cloud's answer to a save", () => {
  async function savedOnce(): Promise<FakeCloud> {
    const cloud = fakeCloud();
    create("d1", "first");
    await sync(cloud);
    type("d1", "second");
    return cloud;
  }

  it("gives a draft a new copy and keeps the cloud's later text, on `kept`", async () => {
    const cloud = await savedOnce();
    const old = onlyCopy();
    cloud.mutate.mockReturnValueOnce({ kind: "saved", outcome: "kept" });

    await expect(sync(cloud)).resolves.toBe("retry");
    await sync(cloud);

    expect(onlyCopy().copyId).not.toBe(old.copyId);
    expect(cloud.sent("delete")).toEqual([]);
    expect(textsHere()).toEqual([JSON.stringify(doc("second"))]);
  });

  it("starts a new copy when a saved one is gone", async () => {
    const cloud = await savedOnce();
    const old = onlyCopy();
    cloud.mutate.mockImplementationOnce(failure("NOT_FOUND"));
    cloud.mutate.mockImplementationOnce(failure("NOT_FOUND"));

    await expect(sync(cloud)).resolves.toBe("retry");

    expect(onlyCopy().copyId).not.toBe(old.copyId);
  });

  it("keeps the id of a copy that was never saved, and sends the pictures again", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    local.pictures.add(HASH);
    store().setDraftContent("d1", pictureDoc(), null);
    vi.mocked(putDraftBlobsWithProgress).mockResolvedValue([HASH]);
    cloud.mutate.mockImplementation(failure("NOT_FOUND"));

    await sync(cloud);
    const first = onlyCopy();
    await sync(cloud);

    expect(onlyCopy().copyId).toBe(first.copyId);
    expect(
      vi
        .mocked(putDraftBlobsWithProgress)
        .mock.calls.map(([call]) => call.hashes),
    ).toEqual([[HASH], [HASH], [HASH], [HASH]]);
  });

  it("saves the text without a picture this browser no longer has", async () => {
    const cloud = fakeCloud();
    create("d1", "first");
    store().setDraftContent(
      "d1",
      {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: { id: "i1", hash: HASH, mimeType: "image/png" },
          },
          ...(doc("first").content ?? []),
        ],
      },
      null,
    );
    cloud.mutate.mockImplementationOnce(failure("NOT_FOUND"));
    cloud.mutate.mockImplementationOnce(failure("NOT_FOUND"));

    await expect(sync(cloud)).resolves.toBe("done");

    expect(cloud.sent("save")[2]).toMatchObject({
      head: { portable: { blobHashes: [], content: doc("first") } },
    });
    expect(JSON.stringify(draftOf("d1").content)).toContain(HASH);
    expect(onlyCopy().savedVersion).not.toBeNull();
  });

  it.each([
    ["E_HOST_UNSUPPORTED", "unserved"],
    ["RPC_ERROR", "retry"],
  ] as const)("answers %s with %s", async (code, result) => {
    const cloud = fakeCloud();
    create("d1", "first");
    cloud.mutate.mockImplementation(failure(code));

    await expect(sync(cloud)).resolves.toBe(result);
    expect(textsHere()).toEqual([JSON.stringify(doc("first"))]);
  });

  it("reads the scope again after it moved", async () => {
    const cloud = fakeCloud();
    create("d1", "first");
    cloud.mutate.mockImplementation(() => {
      throw new HostRpcError({
        code: "CHAT_PUBLICATION_STALE_AUTHORITY",
        message: "moved",
        requestId: "r",
        method: "drafts.mutateWhole",
        fatalDetails: null,
      });
    });

    await expect(sync(cloud)).resolves.toBe("retry");
    expect(cloud.refreshScope).toHaveBeenCalledTimes(1);
  });
});

describe("deleting a copy", () => {
  async function saved(): Promise<FakeCloud> {
    const cloud = fakeCloud();
    create("d1", "hello");
    await sync(cloud);
    return cloud;
  }

  it("deletes after a discard here, and tries again until the cloud answers", async () => {
    const cloud = await saved();
    const copy = onlyCopy();
    store().deleteDraft("d1");
    expect(isFinished(copy)).toBe(true);
    cloud.mutate.mockImplementationOnce(failure("RPC_ERROR"));

    await expect(sync(cloud)).resolves.toBe("retry");
    expect(readCloudDraftCopies(USER)).toHaveLength(1);
    resetCloudDraftCopySyncForTests();
    await expect(sync(cloud)).resolves.toBe("done");

    expect(cloud.sent("delete")).toEqual([
      { kind: "delete", draftId: copy.copyId },
      { kind: "delete", draftId: copy.copyId },
    ]);
    expect(readCloudDraftCopies(USER)).toEqual([]);
  });

  it("keeps the copy of a draft a computer's list deleted", async () => {
    const cloud = await saved();

    store().applyHostDelete("d1");
    await sync(cloud);

    expect(cloud.sent("delete")).toEqual([]);
    expect(readCloudDraftCopies(USER)).toHaveLength(1);
  });

  it("deletes an adopted draft's copy only for the text the computer acknowledged", async () => {
    const cloud = await saved();
    patch("d1", {
      adoption: { state: "adopted", hostId: "host-1" },
      ownerHostId: "host-1",
      hostRevision: 1,
    });
    type("d1", "typed on");

    await syncCloudDraftCopies(cloud.peer, () => false);
    expect(cloud.sent("delete")).toEqual([]);

    acknowledge("d1");
    await syncCloudDraftCopies(cloud.peer, () => false);

    expect(cloud.sent("delete")).toHaveLength(1);
    expect(textsHere()).toEqual([JSON.stringify(doc("typed on"))]);
  });

  it("waits for the pictures of an acknowledged draft", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    store().setDraftContent(
      "d1",
      {
        type: "doc",
        content: [
          {
            type: "imageAttachment",
            attrs: { id: "i1", hash: HASH, mimeType: "image/png" },
          },
        ],
      },
      null,
    );
    await sync(cloud);
    acknowledge("d1");

    await expect(sync(cloud)).resolves.toBe("done");

    expect(cloud.sent("delete")).toEqual([]);
    expect(isFinished(onlyCopy())).toBe(true);
  });

  it.each<[string, (cloud: FakeCloud) => Promise<unknown>]>([
    [
      "the copy is missing from a full listing",
      (cloud) => restoreCloudDraftCopies(cloud.peer, []),
    ],
    [
      "the listing stops halfway",
      (cloud) => {
        vi.mocked(readWholeCloudDraft).mockRejectedValue(new Error("cut"));
        return restoreCloudDraftCopies(cloud.peer, [
          listed(crypto.randomUUID(), "h"),
        ]);
      },
    ],
    [
      "the drafts in the browser are gone",
      async (cloud) => {
        window.localStorage.removeItem(
          landingDraftRowKey(landingDraftKey(USER), "d1", false),
        );
        useLandingDraftStore.setState({ drafts: [] });
        await sync(cloud);
      },
    ],
    [
      "this tab does not hold the account's drafts",
      async (cloud) => {
        useAuthStore.setState({ status: "signed-out", contextMetadata: null });
        await sync(cloud);
      },
    ],
  ])("sends no delete when %s", async (_name, run) => {
    const cloud = await saved();

    await run(cloud);

    expect(cloud.sent("delete")).toEqual([]);
    expect(readCloudDraftCopies(USER)).toHaveLength(1);
  });
});

describe("a sign-out in the middle of a save", () => {
  it("leaves the copy as it was, whatever the cloud then answers", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    await sync(cloud);
    const copy = onlyCopy();
    type("d1", "hello more");
    cloud.mutate.mockImplementationOnce(() => {
      cloud.signedIn = false;
      return { kind: "saved", outcome: "kept" };
    });

    await sync(cloud);

    expect(cloud.sent("save")).toHaveLength(2);
    expect(onlyCopy().copyId).toBe(copy.copyId);
  });
});

describe("two tabs", () => {
  it("make one copy of the same new draft", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");

    await Promise.all([sync(cloud), sync(cloud)]);

    expect(readCloudDraftCopies(USER)).toHaveLength(1);
    expect(cloud.sent("save")).toHaveLength(1);
  });

  it("restore the same copy as one draft", async () => {
    const cloud = fakeCloud();
    cloudHolds("from the cloud", 10);
    const row = listed(crypto.randomUUID(), "h");

    await Promise.all([
      restoreCloudDraftCopies(cloud.peer, [row]),
      restoreCloudDraftCopies(cloud.peer, [row]),
    ]);

    expect(store().drafts).toHaveLength(1);
  });

  it("do not bring a copy back when one sends while the other saves", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    let release = (): void => undefined;
    const sent = Promise.withResolvers<void>();
    cloud.mutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          sent.resolve();
          release = () => resolve({ kind: "saved", outcome: "written" });
        }),
    );
    const saving = sync(cloud);
    await sent.promise;
    const copy = onlyCopy();

    store().deleteDraft("d1");
    release();
    await saving;
    expect(isFinished(copy)).toBe(true);
    // Listed still, until the delete arrives.
    cloudHolds("hello", 10);
    await restoreCloudDraftCopies(cloud.peer, [listed(copy.copyId, "h")]);
    await sync(cloud);
    await sync(cloud);

    expect(cloud.sent("delete")).toHaveLength(1);
    expect(cloud.sent("save")).toHaveLength(1);
    expect(store().drafts).toEqual([]);
  });
});

describe("restoring from the cloud", () => {
  it("puts an unknown copy into the Drafts list, closed, and does not send it back", async () => {
    const cloud = fakeCloud();
    cloudHolds("from the cloud", 10);
    const copyId = crypto.randomUUID();

    await restoreCloudDraftCopies(cloud.peer, [listed(copyId, "h")]);
    await sync(cloud);

    expect(store().drafts).toHaveLength(1);
    expect(store().drafts[0]).toMatchObject({
      closed: true,
      content: doc("from the cloud"),
    });
    expect(onlyCopy().from?.copyId).toBe(copyId);
    expect(cloud.mutate).not.toHaveBeenCalled();
  });

  const PICK = {
    harnessId: "claude",
    model: "sonnet-5.5",
    permissionMode: "supervised",
    reasoningEffort: "low",
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  } as const;

  it.each([
    ["its pick", PICK, { ...PICK, ultracode: false }],
    [
      "ultracode off, though it was on",
      { ...PICK, ultracode: true },
      { ...PICK, ultracode: false },
    ],
    [
      "no pick when it was bound to an account",
      {
        ...PICK,
        profileBinding: {
          kind: "environment-profile",
          environmentProfileId: "env-profile-1",
        },
      },
      null,
    ],
  ])("restores a draft with %s", async (_name, runSettings, settings) => {
    const cloud = fakeCloud();
    vi.mocked(readWholeCloudDraft).mockResolvedValue({
      kind: "ok",
      record: {
        surfaceKind: "landing",
        lastTouchedAt: 10,
        portable: {
          content: doc("from the cloud"),
          selection: null,
          runSettings,
          blobHashes: [],
        },
      } as never,
    });

    await restoreCloudDraftCopies(cloud.peer, [
      listed(crypto.randomUUID(), "h"),
    ]);

    expect(store().drafts[0].content).toEqual(doc("from the cloud"));
    expect(store().drafts[0].settings).toEqual(settings);
  });

  async function savedThenLater(): Promise<{
    readonly cloud: FakeCloud;
    readonly copy: CloudDraftCopy;
  }> {
    const cloud = fakeCloud();
    create("d1", "mine");
    await sync(cloud);
    const copy = onlyCopy();
    cloudHolds("theirs", (copy.savedAt ?? 0) + 1_000);
    return { cloud, copy };
  }

  it("takes a later text when nothing was edited here", async () => {
    const { cloud, copy } = await savedThenLater();

    await restoreCloudDraftCopies(cloud.peer, [listed(copy.copyId, "h2")]);

    expect(draftOf("d1").content).toEqual(doc("theirs"));
    expect(store().drafts).toHaveLength(1);
  });

  it("keeps what was typed here since the last save", async () => {
    const { cloud, copy } = await savedThenLater();
    // Typed after the save, by the clock the draft is stamped with.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2);
    type("d1", "typed here");

    await restoreCloudDraftCopies(cloud.peer, [listed(copy.copyId, "h2")]);

    expect(draftOf("d1").content).toEqual(doc("typed here"));
  });

  it("leaves a draft alone while an open box holds it", async () => {
    const { cloud, copy } = await savedThenLater();
    const box = draftRuntimeRegistry.getOrHydrate("d1");
    if (box === null) throw new Error("no box for d1");
    // Something the person asked of the box is still on its way into it.
    const finish = box.beginWork();

    await restoreCloudDraftCopies(cloud.peer, [listed(copy.copyId, "h2")]);

    expect(draftOf("d1").content).toEqual(doc("mine"));
    expect(box.store.getState().content).toEqual(doc("mine"));
    finish();
  });

  it("leaves a listed draft that a computer owns where it is", async () => {
    const cloud = fakeCloud();
    cloudHolds("a computer's", 10);

    await restoreCloudDraftCopies(cloud.peer, [
      { ...listed(crypto.randomUUID(), "h"), ownerHostId: "host-1" },
    ]);

    expect(store().drafts).toEqual([]);
  });

  it("keeps both when the draft here holds a file the cloud's text does not", async () => {
    const cloud = fakeCloud();
    create("d1", "mine");
    const withFile: JsonContent = {
      type: "doc",
      content: [
        {
          type: "fileAttachment",
          attrs: { id: "f1", fileName: "a.txt", hash: HASH },
        },
        ...(doc("mine").content ?? []),
      ],
    };
    store().setDraftContent("d1", withFile, null);
    await sync(cloud);
    const copy = onlyCopy();
    cloudHolds("theirs", (copy.savedAt ?? 0) + 1_000);
    const row = listed(copy.copyId, "h2");

    await restoreCloudDraftCopies(cloud.peer, [row]);
    await restoreCloudDraftCopies(cloud.peer, [row]);

    expect(draftOf("d1").content).toEqual(withFile);
    expect(textsHere()).toContain(JSON.stringify(doc("theirs")));
    expect(cloud.sent("delete")).toEqual([]);
  });
});

describe("two devices that hold one copy", () => {
  it("keeps both texts when one edits an old one after the other saved", async () => {
    const cloud = fakeCloud();
    const copyId = crypto.randomUUID();
    cloud.put(copyId, "hello", 10);
    await restoreCloudDraftCopies(cloud.peer, [listed(copyId, "h1")]);
    const [mine] = store().drafts;
    cloud.put(copyId, "hello world", 20);

    type(mine.id, "hello!");
    await sync(cloud);
    await sync(cloud);
    await restoreCloudDraftCopies(cloud.peer, [listed(copyId, "h2")]);

    expect(cloud.holds(copyId)).toEqual(doc("hello world"));
    expect(cloud.sent("delete")).toEqual([]);
    expect(draftOf(mine.id).content).toEqual(doc("hello!"));
    expect(textsHere()).toContain(JSON.stringify(doc("hello world")));
  });

  it("sends nothing for a moved caret", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    await sync(cloud);
    // Typed after the save, by the clock the draft is stamped with.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2);

    store().setDraftSelection("d1", { from: 2, to: 2 });
    await sync(cloud);

    expect(cloud.sent("save")).toHaveLength(1);
  });

  it("keeps the copy id when the answer to a save gets lost", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    cloud.mutate.mockImplementationOnce((_method, mutation) => {
      cloud.keep(mutation);
      return failure("RPC_ERROR")();
    });
    await sync(cloud);
    const copy = onlyCopy();
    expect(copy.sentAt).toHaveLength(1);

    type("d1", "hello more");
    await expect(sync(cloud)).resolves.toBe("done");

    expect(onlyCopy().copyId).toBe(copy.copyId);
    expect(cloud.sent("save")).toHaveLength(2);
    expect(store().drafts).toHaveLength(1);
  });

  it("leaves no entry for a draft sent while its save comes back `kept`", async () => {
    const cloud = fakeCloud();
    create("d1", "hello");
    const { release, saving } = await holdSave(cloud, "kept");

    store().deleteDraft("d1");
    release();
    await saving;

    expect(readCloudDraftCopies(USER)).toEqual([]);
  });
});

describe("text that must not be lost", () => {
  it("does not publish erased text after its first upload finishes", async () => {
    const cloud = fakeCloud();
    create("d1", "erase me");
    local.pictures.add(HASH);
    store().setDraftContent("d1", pictureDoc(), null);
    const upload = Promise.withResolvers<string[]>();
    const reached = Promise.withResolvers<void>();
    vi.mocked(putDraftBlobsWithProgress).mockImplementationOnce(() => {
      reached.resolve();
      return upload.promise;
    });
    const saving = sync(cloud);
    await reached.promise;
    type("d1", "");
    upload.resolve([]);
    await saving;

    expect(cloud.sent("save")).toEqual([]);
  });

  async function saved(text: string): Promise<FakeCloud> {
    const cloud = fakeCloud();
    create("d1", text);
    await sync(cloud);
    return cloud;
  }

  it("does not delete a later text of another device on an acknowledgement", async () => {
    const cloud = await saved("mine");
    const copy = onlyCopy();
    cloud.put(copy.copyId, "theirs", (copy.savedAt ?? 0) + 1_000);
    acknowledge("d1");

    await sync(cloud);
    expect(cloud.sent("delete")).toEqual([]);
    expect(readCloudDraftCopies(USER)).toEqual([]);
    await restoreCloudDraftCopies(cloud.peer, [listed(copy.copyId, "h2")]);

    expect(textsHere()).toContain(JSON.stringify(doc("mine")));
    expect(textsHere()).toContain(JSON.stringify(doc("theirs")));
  });

  it("retries an incomplete picture backup on the mounted timer without another event", async () => {
    vi.useFakeTimers();
    withPool(true);
    const cloud = fakeCloud();
    local.client = cloud.peer.client;
    vi.spyOn(cloud.peer.client, "getRequestContextUserId").mockReturnValue(
      USER,
    );
    local.pictures.add(HASH);
    create("d1", "hello");
    store().setDraftContent("d1", pictureDoc(), null);
    cloud.mutate.mockImplementationOnce(failure("NOT_FOUND"));
    cloud.mutate.mockImplementationOnce(failure("NOT_FOUND"));
    render(createElement(CloudDraftCopiesMount));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEFAULT_DRAFT_MIRROR_TIMING.debounceMs);
    });
    expect(onlyCopy().savedVersion).toBeNull();
    expect(cloud.sent("save").at(-1)).toMatchObject({
      head: { portable: { blobHashes: [] } },
    });

    vi.mocked(putDraftBlobsWithProgress).mockResolvedValue([HASH]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        DEFAULT_DRAFT_MIRROR_TIMING.retryBackoffMs,
      );
    });

    expect(cloud.sent("save").at(-1)).toMatchObject({
      head: { portable: { blobHashes: [HASH] } },
    });
    expect(onlyCopy().savedVersion).not.toBeNull();
  });

  it("asks for the drafts scope and retries while it is unknown", async () => {
    const cloud = fakeCloud();
    local.scopeId = null;
    create("d1", "hello");

    await expect(sync(cloud)).resolves.toBe("retry");

    expect(cloud.refreshScope).toHaveBeenCalledTimes(1);
    expect(cloud.mutate).not.toHaveBeenCalled();
  });

  it("leaves a copy whose head it cannot read, and takes a new one", async () => {
    const cloud = await saved("first");
    const old = onlyCopy();
    type("d1", "second");
    vi.mocked(readWholeCloudDraft).mockResolvedValueOnce({
      kind: "corrupt",
      reason: "head-digest-mismatch",
      message: "Unreadable draft",
      diagnostic: "Digest mismatch",
    });

    await expect(sync(cloud)).resolves.toBe("retry");

    expect(onlyCopy().copyId).not.toBe(old.copyId);
    expect(cloud.sent("save")).toHaveLength(1);
  });

  it("keeps typed text that a full storage refused over a later cloud text", async () => {
    const cloud = await saved("mine");
    const copy = onlyCopy();
    const write = Storage.prototype.setItem.bind(window.localStorage);
    const row = landingDraftRowKey(landingDraftKey(USER), "d1", false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key === row) throw new DOMException("full", "QuotaExceededError");
      write(key, value);
    });
    type("d1", "typed");
    expect(window.localStorage.getItem(row)).not.toContain('"typed"');
    cloud.put(copy.copyId, "theirs", (copy.savedAt ?? 0) + 1_000);

    await restoreCloudDraftCopies(cloud.peer, [listed(copy.copyId, "h2")]);

    expect(draftOf("d1").content).toEqual(doc("typed"));
  });

  it.each(["typing", "storage event"])(
    "leaves in the cloud a text another tab took and this one writes over on %s",
    async (cause) => {
      const cloud = await saved("v1");
      const copy = onlyCopy();
      const row = landingDraftRowKey(landingDraftKey(USER), "d1", false);
      const other = (window.localStorage.getItem(row) ?? "").replace(
        '"v1"',
        '"v2"',
      );
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2);
      // Simultaneous writes can leave the older tab's row in storage last.
      if (cause === "storage event") type("d1", "later");
      window.localStorage.setItem(row, other);
      writeCloudDraftCopy(USER, {
        ...copy,
        savedVersion: cloudCopyVersion({
          content: doc("v2"),
          settings: draftOf("d1").settings,
        }),
      });
      cloud.put(copy.copyId, "v2", copy.savedAt ?? 0);
      if (cause === "typing") type("d1", "later");
      else
        window.dispatchEvent(
          new StorageEvent("storage", { key: row, newValue: other }),
        );
      await sync(cloud);

      expect(window.localStorage.getItem(row)).toContain('"later"');
      expect(onlyCopy().copyId).not.toBe(copy.copyId);
      expect(
        cloud.sent("save").filter((save) => save.draftId === copy.copyId),
      ).toHaveLength(1);
    },
  );

  it.each<[string, (cloud: FakeCloud) => void, number]>([
    [
      "the cloud calls the save invalid",
      (cloud) => {
        cloud.mutate.mockImplementation(failure("E_INVALID_ARGUMENT"));
      },
      1,
    ],
    [
      "the text is over a megabyte",
      () => {
        type("d1", "x".repeat(1_100_000));
      },
      0,
    ],
  ])("does not retry for ever when %s", async (_name, arrange, saves) => {
    const cloud = fakeCloud();
    create("d1", "hello");
    arrange(cloud);

    await expect(sync(cloud)).resolves.toBe("done");

    expect(cloud.mutate).toHaveBeenCalledTimes(saves);
  });

  it("keeps the entry when the cloud calls a delete invalid", async () => {
    const cloud = await saved("hello");
    store().deleteDraft("d1");
    cloud.mutate.mockImplementation(failure("E_INVALID_ARGUMENT"));

    await expect(sync(cloud)).resolves.toBe("done");

    expect(readCloudDraftCopies(USER)).toHaveLength(1);
  });
});

describe('the "new agent" box of a task', () => {
  const EPIC = "epic-1";
  const boxes = () => useNewConversationModalStore.getState();
  const box = () => boxes().draftPatchesByEpicId[EPIC];
  const boxText = () => JSON.stringify(box()?.content ?? null);
  const text = (value: string) => JSON.stringify(doc(value));

  async function saved(): Promise<void> {
    await pendingPhoneDraftWrite(box()?.draftId ?? "");
  }

  async function typeBox(value: string): Promise<void> {
    boxes().setContent(EPIC, doc(value));
    await saved();
  }

  /** The box is sent or thrown away. */
  async function clear(): Promise<void> {
    const id = box()?.draftId ?? "";
    boxes().clearDraft(EPIC, press);
    await pendingPhoneDraftWrite(id);
  }

  const press: WritePress = {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };

  function open(): void {
    useNewConversationModalOpenStore.getState().open({
      epicId: EPIC,
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
  }

  /** A copy of this box's text that the cloud lists and this browser lacks. */
  function elsewhere(cloud: FakeCloud, value: string): CloudChatSummary {
    const copyId = crypto.randomUUID();
    cloud.putBox(copyId, EPIC, value, 10);
    return listed(copyId, `head-${value}`);
  }

  async function restore(
    cloud: FakeCloud,
    ...rows: CloudChatSummary[]
  ): Promise<void> {
    await restoreCloudDraftCopies(cloud.peer, rows);
    await saved();
  }

  it("is saved as a new-chat draft of its task", async () => {
    const cloud = fakeCloud();
    await typeBox("hello");

    await expect(sync(cloud)).resolves.toBe("done");

    expect(onlyCopy().taskId).toBe(EPIC);
    expect(cloud.sent("save")[0]).toMatchObject({
      head: {
        surfaceKind: "new-chat",
        target: { epicId: EPIC, chatId: null },
        portable: { content: doc("hello") },
      },
    });
  });

  it("is restored into an empty box as a draft no computer has, and not sent back", async () => {
    const cloud = fakeCloud();
    open();

    await restore(cloud, elsewhere(cloud, "from the cloud"));
    await sync(cloud);

    expect(boxText()).toBe(text("from the cloud"));
    expect(box()).toMatchObject({
      generation: 1,
      syncedGeneration: 0,
      ownerHostId: null,
    });
    expect(box()?.draftId).toBe(onlyCopy().draftId);
    expect(cloud.mutate).not.toHaveBeenCalled();
  });

  it("leaves other text alone, keeps the waiting copy, and restores it once the box is free", async () => {
    const cloud = fakeCloud();
    await typeBox("typed here");
    const row = elsewhere(cloud, "waiting");

    await restore(cloud, row);
    await sync(cloud);

    expect(boxText()).toBe(text("typed here"));
    expect(cloud.sent("delete")).toEqual([]);
    expect(
      readCloudDraftCopies(USER).map((copy) => copy.from?.copyId),
    ).toContain(row.identity.chatId);

    await clear();
    await restore(cloud, row);

    expect(boxText()).toBe(text("waiting"));
  });

  it("deletes the copy after a send, also after a reload", async () => {
    const cloud = fakeCloud();
    await typeBox("hello");
    await sync(cloud);
    const copy = onlyCopy();

    await clear();
    expect(isFinished(copy)).toBe(true);
    resetCloudDraftCopySyncForTests();
    await sync(cloud);

    expect(cloud.sent("delete")).toEqual([
      { kind: "delete", draftId: copy.copyId },
    ]);
  });

  it("sends no delete for a box that is simply not there", async () => {
    const cloud = fakeCloud();
    await typeBox("hello");
    await sync(cloud);

    const { draftId } = onlyCopy();
    useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
    await pendingPhoneDraftWrite(draftId);
    expect(savedNewChatDrafts(USER)).toEqual([]);
    await sync(cloud);
    await restoreCloudDraftCopies(cloud.peer, []);

    expect(cloud.sent("delete")).toEqual([]);
    expect(readCloudDraftCopies(USER)).toHaveLength(1);
  });

  it("does not put erased text back under an open box", async () => {
    const cloud = fakeCloud();
    await typeBox("hello");
    await sync(cloud);
    const row = listed(onlyCopy().copyId, "h");
    open();
    await typeBox("");

    await restore(cloud, row);

    expect(boxText()).toBe(text(""));
  });

  it("gives a closed, erased box to a waiting copy and deletes the erased one", async () => {
    const cloud = fakeCloud();
    await typeBox("erase me");
    await sync(cloud);
    const mine = onlyCopy();
    await typeBox("");

    await restore(cloud, elsewhere(cloud, "waiting"));
    await sync(cloud);

    expect(boxText()).toBe(text("waiting"));
    expect(cloud.sent("delete")).toEqual([
      { kind: "delete", draftId: mine.copyId },
    ]);
  });

  it("follows the id a computer gives the draft while a save is under way", async () => {
    const cloud = fakeCloud();
    await typeBox("hello");
    const { release, saving } = await holdSave(cloud, "written");
    // A computer's new id names the draft it replaces; one that names none is
    // another draft.
    applyNewChatHostDocument({
      ...newChatDocument("computer-id", 1, EPIC),
      supersedes: box()?.draftId ?? null,
    });
    await saved();
    release();
    await saving;

    expect(box()?.draftId).toBe("computer-id");
    expect(onlyCopy().draftId).toBe("computer-id");
  });

  it("does not bring back a message sent while its first save was under way", async () => {
    const cloud = fakeCloud();
    await typeBox("send me");
    const { release, saving } = await holdSave(cloud, "written");
    const copy = onlyCopy();

    await clear();
    release();
    await saving;
    await restore(cloud, listed(copy.copyId, "h"));
    await sync(cloud);

    expect(box()).toBeUndefined();
    expect(cloud.sent("delete")).toHaveLength(1);
  });

  it("gets the discarded text back on Undo after a waiting copy took the box", async () => {
    const cloud = fakeCloud();
    await typeBox("discard me");
    const row = elsewhere(cloud, "waiting");
    await restore(cloud, row);
    const draftId = box()?.draftId ?? "";

    const outcome = deleteNewChatDraftRow(
      { epicId: EPIC, draftId, ownerHostId: null },
      null,
      press,
    );
    await pendingPhoneDraftWrite(draftId);
    await restore(cloud, row);
    expect(boxText()).toBe(text("waiting"));
    if (!outcome.deleted || outcome.undo === null) throw new Error("no undo");
    await outcome.undo(press);
    await saved();

    expect(boxText()).toBe(text("discard me"));
    await restore(cloud, row);
    expect(boxText()).toBe(text("discard me"));
    expect(cloud.sent("delete").map((entry) => entry.draftId)).not.toContain(
      row.identity.chatId,
    );
  });

  it("makes way for the computer's own draft while nobody has edited the restored text", async () => {
    const cloud = fakeCloud();
    const row = elsewhere(cloud, "restored");
    await restore(cloud, row);

    applyNewChatHostDocument(newChatDocument("computer-id", 1, EPIC));
    await saved();

    expect(boxText()).toBe(JSON.stringify(doc("listed")));
    expect(cloud.sent("delete")).toEqual([]);
    expect(
      readCloudDraftCopies(USER).map((copy) => copy.from?.copyId),
    ).toContain(row.identity.chatId);
  });

  it("keeps an edited restored text against the computer's draft", async () => {
    const cloud = fakeCloud();
    await restore(cloud, elsewhere(cloud, "restored"));
    await typeBox("edited");

    applyNewChatHostDocument(newChatDocument("computer-id", 1, EPIC));
    await saved();

    expect(boxText()).toBe(text("edited"));
  });

  it("takes a restored text out of the box again only while unedited", async () => {
    const cloud = fakeCloud();
    await restore(cloud, elsewhere(cloud, "restored"));
    await typeBox("edited");

    expect(putBackNewChatCopy(EPIC)).toBe(false);
    expect(boxText()).toBe(text("edited"));
  });

  it.each([
    ["nothing was edited here", null, "theirs"],
    ["the text was edited here", "mine now", "mine now"],
  ])(
    "takes another device's later text only when %s",
    async (_name, edit, shown) => {
      const cloud = fakeCloud();
      const row = elsewhere(cloud, "restored");
      await restore(cloud, row);
      const before = box()?.draftId;
      if (edit !== null) await typeBox(edit);
      cloud.putBox(row.identity.chatId, EPIC, "theirs", 20);

      await restore(cloud, { ...row, headSha256: "head-later" });

      expect(boxText()).toBe(text(shown));
      // Under a new id, so a tab with the old text cannot write over it.
      expect(box()?.draftId === before).toBe(edit !== null);
    },
  );

  it("reads the head of a listed copy that is gone only once", async () => {
    const cloud = fakeCloud();
    const row = listed(crypto.randomUUID(), "gone");

    await restore(cloud, row);
    await restore(cloud, row);

    expect(readWholeCloudDraft).toHaveBeenCalledTimes(1);
  });

  it("does not copy text a computer has acknowledged", () => {
    const patch = {
      content: doc("held"),
      selection: null,
      settings: null,
      workspace: null,
      epicTitle: null,
      ownerHostId: "host-1",
      revision: 1,
      draftId: "d",
      hostRevision: 1,
      lastTouchedAt: 1,
      generation: 1,
      syncedGeneration: 1,
    };
    const copied = copiedNewChatDraft({
      epicId: EPIC,
      draftId: "d",
      content: patch.content,
      patch,
    });

    expect(copied.takesCopy(false)).toBe(false);
  });
});

/**
 * A real client over a messenger, so that what reaches the messenger is what
 * would have left this browser. The first save is refused for a picture.
 */
function realClient() {
  const pool = poolHostDirectoryEntry("wss://pool.example.invalid/rpc");
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req",
    handlers: {
      "drafts.mutateWhole": ({ draftId }) => {
        if (messenger.calls.length === 1) return failure("NOT_FOUND")();
        return { kind: "saved", draftId, outcome: "written" };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: () => pool,
    messenger,
    routing: {
      plan: createHostRpcTierPlan(pool),
      selectedHostId: () => null,
      serving: () => NO_SERVING_PEER_DECISION,
    },
  });
  spine.setRequestContext(
    createRequestContext({
      identity: identityFromAuthenticatedUser(
        createAuthenticatedUserFixture(undefined),
      ),
      bearerToken: "tok",
      origin: "renderer",
      connectionId: undefined,
      operationId: undefined,
      externalAbortSignal: undefined,
      cloudAuthorized: true,
    }),
  );
  return { client: spine.createRequesterForHostId(POOL_HOST_ID), messenger };
}

describe("a backup that outlives its sign-in or its text", () => {
  const signedInAsUser = (): boolean =>
    useAuthStore.getState().contextMetadata?.userId === USER;

  function peerOver(
    client: CloudDraftCopyPeer["client"],
    current: () => boolean,
    live: () => boolean,
  ): CloudDraftCopyPeer {
    return {
      userId: USER,
      client,
      refreshScope: () => {},
      current,
      lifetime: draftMirrorSignalWhile(live),
    };
  }

  /** The upload that follows the refused save waits for `release`. */
  function holdSecondUpload() {
    const second = Promise.withResolvers<string[]>();
    const reached = Promise.withResolvers<void>();
    vi.mocked(putDraftBlobsWithProgress)
      .mockResolvedValueOnce([])
      .mockImplementationOnce(() => {
        reached.resolve();
        return second.promise;
      });
    return { reached: reached.promise, release: () => second.resolve([]) };
  }

  it.each<[string, () => void]>([
    [
      "another account signs in",
      () => {
        useAuthStore.setState({
          contextMetadata: { userId: "next", username: "next" },
        });
      },
    ],
    ["local data is cleared", endDraftMirrorWrites],
  ])("sends nothing more once %s during the upload", async (_name, end) => {
    fakeCloud();
    const { client, messenger } = realClient();
    create("d1", "first");
    const held = holdSecondUpload();
    const peer: CloudDraftCopyPeer = peerOver(
      client,
      () => signedInAsUser() && !peer.lifetime.aborted,
      signedInAsUser,
    );
    const pass = syncCloudDraftCopies(peer, () => true);
    await held.reached;
    expect(messenger.calls).toHaveLength(1);

    end();
    held.release();
    await pass;

    expect(messenger.calls).toHaveLength(1);
  });

  it("refuses at dispatch a save whose lifetime already ended", async () => {
    fakeCloud();
    const { client, messenger } = realClient();
    create("d1", "first");
    // Only the dispatch check can see this: `current` still says yes.
    let live = true;
    const peer = peerOver(
      client,
      () => true,
      () => live,
    );
    live = false;

    await syncCloudDraftCopies(peer, () => true);

    expect(messenger.calls).toHaveLength(0);
  });

  it("does not send the old text again after an edit during the upload", async () => {
    fakeCloud();
    const { client, messenger } = realClient();
    create("d1", "first");
    const held = holdSecondUpload();
    const peer = peerOver(client, signedInAsUser, signedInAsUser);
    const pass = syncCloudDraftCopies(peer, () => true);
    await held.reached;

    type("d1", "second");
    held.release();
    await pass;
    expect(messenger.calls).toHaveLength(1);

    await syncCloudDraftCopies(peer, () => true);

    expect(messenger.calls).toHaveLength(2);
    expect(messenger.calls[1].params).toMatchObject({
      head: { portable: { content: doc("second") } },
    });
  });
});

describe("a message that waits for its sandbox", () => {
  const EPIC = "epic-1";
  const SURFACE = "landing:window-1";

  afterEach(() => {
    usePendingSandboxSendStore.setState({ sends: {} });
  });

  beforeEach(() => {
    installFakeWebLocks();
  });

  /** The sandbox came up and took the message. */
  async function deliver(id: string): Promise<boolean> {
    const ownership = holdPendingSandboxSendOwnership(id);
    await ownership.ready;
    const delivery = {
      chatId: "chat-1",
      hostId: "sandbox-host",
      sandboxId: "sandbox-1",
      readySeconds: 1,
    };
    useStagedSandboxStore.getState().report(pendingSendSurfaceKey(id), {
      phase: "handoff",
      createdSandboxId: "sandbox-1",
      createdHostId: "sandbox-host",
    });
    usePendingSandboxSendStore.getState().beginDispatch(id, {
      input: {
        epicId: EPIC,
        hostId: "sandbox-host",
        parentId: null,
        title: "",
        chatId: "chat-1",
        workspaceMode: "folderless",
        worktreeIntent: null,
        settings: PICKED_SETTINGS,
        initialMessage: {
          messageId: "message-1",
          clientActionId: "action-1",
          content: sendable(doc("submitted")),
          sender: { type: "user", userId: USER },
          settings: PICKED_SETTINGS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
        },
      },
      status: "sending",
      delivery,
    });
    const delivered = usePendingSandboxSendStore
      .getState()
      .markDelivered(id, delivery);
    ownership.release();
    return delivered;
  }

  /** Hands the staged message of `draft` to its sandbox, as Send does. */
  function send(
    draft: { draftId: string; taskId: string | null },
    text: string,
    epicConfirmed: boolean,
  ): string {
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: null,
      },
      name: "",
      wakeString: null,
    });
    const id = handPendingSandboxSend({
      fromSurfaceKey: SURFACE,
      epicId: EPIC,
      request: { kind: "chat", parentId: null, placement: null },
      content: doc(text),
      text,
      settings: PICKED_SETTINGS,
      draft,
      epicConfirmed,
      now: 5_000,
    });
    if (id === null) throw new Error("the message was not handed over");
    return id;
  }

  const boxDraft = () =>
    useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC];

  async function typeInBox(text: string): Promise<string> {
    useNewConversationModalStore.getState().setContent(EPIC, doc(text));
    const id = boxDraft()?.draftId;
    if (typeof id !== "string") throw new Error("the box has no draft");
    await pendingPhoneDraftWrite(id);
    return id;
  }

  /** The start page, or the "new agent" box of a task: typed, backed up, sent. */
  async function sent(where: "start page" | "box", epicConfirmed: boolean) {
    const cloud = fakeCloud();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER, userName: USER, email: "u@example.com" },
        { userId: USER, username: USER },
        [],
      );
    if (where === "start page") create("d1", "typed");
    const draftId = where === "box" ? await typeInBox("typed") : "d1";
    await sync(cloud);
    const id = send(
      { draftId, taskId: where === "box" ? EPIC : null },
      "submitted",
      epicConfirmed,
    );
    if (where === "box") {
      useNewConversationModalStore.getState().clearDraft(EPIC, {
        signIn: null,
        notice: { shows: () => false, hold: () => undefined },
        legs: new PressLegs(),
      });
      await pendingPhoneDraftWrite(draftId);
    } else {
      store().deleteDraft(draftId);
    }
    await sync(cloud);
    return { cloud, id, copy: onlyCopy() };
  }

  const restore = (cloud: FakeCloud, copy: CloudDraftCopy) =>
    restoreCloudDraftCopies(cloud.peer, [listed(copy.copyId, "h")]);

  const nothingCameBack = (): void => {
    expect(store().drafts).toEqual([]);
    expect(boxDraft()).toBeUndefined();
  };

  it.each(["start page", "box"] as const)(
    "keeps its cloud copy until it has arrived (%s)",
    async (where) => {
      const { cloud, id, copy } = await sent(where, true);
      await restore(cloud, copy);
      await sync(cloud);

      expect(cloud.sent("delete")).toEqual([]);
      expect(cloud.sent("save").at(-1)).toMatchObject({
        draftId: copy.copyId,
        head: { portable: { content: doc("submitted") } },
      });
      nothingCameBack();

      expect(await deliver(id)).toBe(true);
      // Listed still, until the delete arrives.
      await restore(cloud, copy);
      await sync(cloud);
      await sync(cloud);

      expect(cloud.sent("delete")).toEqual([
        { kind: "delete", draftId: copy.copyId },
      ]);
      nothingCameBack();
    },
  );

  it.each(["start page", "box"] as const)(
    "does not bring back a delivered prompt whose copy was never noted finished (%s)",
    async (where) => {
      const { cloud, id, copy } = await sent(where, true);
      // The receipt is saved and the note about the copy is not.
      setWebApp(false);
      expect(await deliver(id)).toBe(true);
      setWebApp(true);
      expect(isFinished(copy)).toBe(false);

      await restore(cloud, copy);
      nothingCameBack();
      await sync(cloud);
      await sync(cloud);

      expect(cloud.sent("delete")).toEqual([
        { kind: "delete", draftId: copy.copyId },
      ]);
      nothingCameBack();
    },
  );

  it.each(["start page", "box"] as const)(
    "hands its copy to the draft that gets the message back (%s)",
    async (where) => {
      // The task was never made, so the message goes back.
      const { cloud, id, copy } = await sent(where, false);

      const returned = returnPendingSandboxSend(id);
      if (returned.kind !== "landing-draft")
        throw new Error("the message was not given back to Drafts");
      const { draftId } = returned;
      await pendingPhoneDraftWrite(draftId);
      await sync(cloud);
      await restore(cloud, copy);
      await sync(cloud);

      expect(cloud.sent("delete")).toEqual([]);
      expect(onlyCopy()).toMatchObject({ copyId: copy.copyId, draftId });
      expect(store().drafts.length + (boxDraft() === undefined ? 0 : 1)).toBe(
        1,
      );

      store().deleteDraft(draftId);
      await pendingPhoneDraftWrite(draftId);
      await sync(cloud);

      expect(cloud.sent("delete")).toEqual([
        { kind: "delete", draftId: copy.copyId },
      ]);
    },
  );
});

describe("a draft read back from another browser's copy", () => {
  /** Restored here from the copy another browser made of "theirs". */
  async function restored() {
    const cloud = fakeCloud();
    const source = crypto.randomUUID();
    cloud.put(source, "theirs", 10);
    await restoreCloudDraftCopies(cloud.peer, [listed(source, "h1")]);
    const [mine] = store().drafts;
    return { cloud, source, id: mine.id };
  }

  const savedTo = (cloud: FakeCloud) =>
    cloud.sent("save").map((save) => save.draftId);

  it("leaves a later text there when a computer takes the draft here", async () => {
    const { cloud, source, id } = await restored();
    const server = cloud.mutate.getMockImplementation();
    // Saved there after this browser read the head, before it writes.
    cloud.mutate.mockImplementationOnce((method, mutation) => {
      cloud.put(source, "theirs, typed on", 20);
      return server?.(method, mutation);
    });

    acknowledge(id);
    await sync(cloud);

    expect(cloud.holds(source)).toEqual(doc("theirs, typed on"));
  });

  it("leaves that copy alone while its own is not saved", async () => {
    const { cloud, source, id } = await restored();
    type(id, "mine");
    cloud.mutate.mockImplementationOnce(failure("RPC_ERROR"));

    await expect(sync(cloud)).resolves.toBe("retry");

    expect(savedTo(cloud)).not.toContain(source);
    expect(cloud.holds(source)).toEqual(doc("theirs"));
  });

  it("tries again until that copy is let go, after its own is saved", async () => {
    const { cloud, source, id } = await restored();
    type(id, "mine");
    cloud.mutate.mockImplementationOnce(() => ({
      kind: "saved",
      outcome: "written",
    }));
    cloud.mutate.mockImplementationOnce(failure("RPC_ERROR"));

    await expect(sync(cloud)).resolves.toBe("retry");
    await expect(sync(cloud)).resolves.toBe("done");

    expect(savedTo(cloud)).toEqual([onlyCopy().copyId, source, source]);
    expect(onlyCopy().copyId).not.toBe(source);
    expect(cloud.holds(source)).not.toEqual(doc("theirs"));
    expect(cloud.holds(onlyCopy().copyId)).toEqual(doc("mine"));
    expect(cloud.sent("delete")).toEqual([]);
  });
});

describe("a draft that another open browser backed up", () => {
  const COMPUTER = "host-1";
  const texts = new Map<string, unknown>();

  beforeEach(() => {
    texts.clear();
    registerPersonalDraftComputers(USER, [COMPUTER]);
    bindLandingAdoptionHost(COMPUTER);
  });
  afterEach(() => {
    resetDraftMirrorCoordinatorForTests();
    forgetDraftComputers();
  });

  /** Everything this browser would save to its computer is saved. */
  async function savesToComputer(draftIds: readonly string[]): Promise<void> {
    const storeId = checkedLandingHost(COMPUTER);
    const session = acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: withDraftTestRequestMethods({
        request: (
          method: string,
          { draft }: { readonly draft: LandingDocument },
        ) => {
          if (method !== "drafts.upsert")
            return Promise.resolve({
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
              storeId,
            });
          texts.set(draft.draftId, draft.portable.content);
          return Promise.resolve({
            draft: { ...draft, ownerHostId: COMPUTER, revision: 1 },
          });
        },
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await session.flush(draftIds);
  }

  /** The other browser's copy `text`, taken into the Drafts list here. */
  async function taken(cloud: FakeCloud, text: string) {
    const copyId = crypto.randomUUID();
    cloud.put(copyId, text, 10);
    await restoreCloudDraftCopies(cloud.peer, [listed(copyId, "h")]);
    const draft = store().drafts.at(-1);
    if (draft === undefined) throw new Error("the copy was not taken");
    return { copyId, draftId: draft.id };
  }

  it("is not saved to a computer from here, however many there are, and its backup stays", async () => {
    const cloud = fakeCloud();
    const copies = [
      await taken(cloud, "half"),
      await taken(cloud, "half typed"),
    ];
    // Opened, looked at and closed again.
    store().openDraft(copies[0].draftId);
    store().setDraftSelection(copies[0].draftId, { from: 2, to: 2 });
    store().closeDraft(copies[0].draftId);

    await savesToComputer(copies.map(({ draftId }) => draftId));
    await sync(cloud);

    expect(texts).toEqual(new Map());
    expect(cloud.mutate).not.toHaveBeenCalled();
    expect(textsHere()).toEqual(
      ["half", "half typed"].map((text) => JSON.stringify(doc(text))),
    );
  });

  it("is not saved from here when the storage is full right after it was taken", async () => {
    const cloud = fakeCloud();
    const write = Storage.prototype.setItem.bind(window.localStorage);
    let copies = 0;
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key.includes(":cloud-copies") && (copies += 1) > 1)
          throw new DOMException("quota", "QuotaExceededError");
        write(key, value);
      });
    const { draftId } = await taken(cloud, "half");
    expect(copies).toBeGreaterThan(1);
    full.mockRestore();

    await savesToComputer([draftId]);

    expect(texts).toEqual(new Map());
  });

  it("is saved once it is edited here", async () => {
    const cloud = fakeCloud();
    const { draftId } = await taken(cloud, "half");
    type(draftId, "half, and more");

    await savesToComputer([draftId]);

    expect(texts).toEqual(new Map([[draftId, doc("half, and more")]]));
  });

  it("is not saved from the box of its task either", async () => {
    const cloud = fakeCloud();
    const copyId = crypto.randomUUID();
    cloud.putBox(copyId, "epic-1", "half", 10);
    await restoreCloudDraftCopies(cloud.peer, [listed(copyId, "h")]);
    const boxId = () =>
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.draftId ?? "";
    await pendingPhoneDraftWrite(boxId());
    bindNewChatDraftHost("epic-1", COMPUTER);

    await savesToComputer([boxId()]);
    expect(texts).toEqual(new Map());

    useNewConversationModalStore
      .getState()
      .setContent("epic-1", doc("half, and more"));
    await pendingPhoneDraftWrite(boxId());
    await savesToComputer([boxId()]);
    expect(texts).toEqual(new Map([[boxId(), doc("half, and more")]]));
  });
});

describe("a draft whose computer is connected and cannot save it", () => {
  const COMPUTER = "host-1";
  let computerWorks: boolean;

  beforeEach(() => {
    computerWorks = true;
    vi.useFakeTimers();
    withPool(true);
    registerPersonalDraftComputers(USER, [COMPUTER]);
    bindLandingAdoptionHost(COMPUTER);
    mountTestSelectionAuthority({
      hosts: [
        { hostId: COMPUTER, kind: "remote", teamOwned: false, route: "relay" },
      ],
    }).connectComputer(COMPUTER);
  });
  afterEach(() => {
    resetDraftMirrorCoordinatorForTests();
    forgetDraftComputers();
  });

  /** In steps, as what a step mounts starts its work only in the next one. */
  async function pass(ms: number): Promise<void> {
    for (let passed = 0; passed < ms; passed += 500)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
  }

  async function connected(): Promise<FakeCloud> {
    const cloud = fakeCloud();
    local.client = cloud.peer.client;
    vi.spyOn(cloud.peer.client, "getRequestContextUserId").mockReturnValue(
      USER,
    );
    const storeId = checkedLandingHost(COMPUTER);
    let revision = 0;
    acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: withDraftTestRequestMethods({
        request: (
          method: string,
          { draft }: { readonly draft: LandingDocument },
        ) => {
          if (method !== "drafts.upsert")
            return Promise.resolve({
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
              storeId,
            });
          if (!computerWorks)
            return Promise.reject(new Error("no space left on device"));
          revision += 1;
          return Promise.resolve({
            draft: { ...draft, ownerHostId: COMPUTER, revision },
          });
        },
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    render(createElement(CloudDraftCopiesMount));
    await pass(1_000);
    return cloud;
  }

  it("is saved in the cloud with no further typing, until the computer has it", async () => {
    const cloud = await connected();
    create("d1", "one");
    await pass(3_000);
    expect(cloud.sent("save")).toEqual([]);

    computerWorks = false;
    type("d1", "one two");
    await pass(5_000);

    const copy = onlyCopy();
    expect(cloud.holds(copy.copyId)).toEqual(doc("one two"));

    computerWorks = true;
    await pass(30_000);
    expect(cloud.sent("delete")).toEqual([
      { kind: "delete", draftId: copy.copyId },
    ]);
  });
});

describe("a draft opened with New task", () => {
  beforeEach(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER, userName: USER, email: "u@example.com" },
        { userId: USER, username: USER },
        [],
      );
  });

  /** A new draft, marked the way opening one marks it. */
  function openNewTask(): void {
    store().createDraftWithId("d1", null);
    markOpenedDraftAsNewTask("d1");
    expect(draftOf("d1").intro).toBeDefined();
  }

  it("is backed up once something is typed, and comes back as a plain draft", async () => {
    const cloud = fakeCloud();
    openNewTask();
    await sync(cloud);
    expect(cloud.sent("save")).toEqual([]);

    type("d1", "hello");
    await sync(cloud);
    expect(cloud.sent("save")).toHaveLength(1);
    const { copyId } = onlyCopy();

    // Another browser: nothing but the cloud's copy.
    window.localStorage.clear();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    await restoreCloudDraftCopies(cloud.peer, [listed(copyId, "h")]);

    expect(store().drafts).toHaveLength(1);
    expect(store().drafts[0].content).toEqual(doc("hello"));
    expect(store().drafts[0].intro).toBeUndefined();
  });

  it("is not backed up for another account than the one that opened it", async () => {
    const cloud = fakeCloud();
    openNewTask();
    const { intro } = draftOf("d1");
    if (intro === undefined) throw new Error("not marked");
    type("d1", "theirs");
    store().setDraftIntro("d1", { ...intro, accountId: "somebody-else" });

    await sync(cloud);

    expect(cloud.sent("save")).toEqual([]);
  });
});
