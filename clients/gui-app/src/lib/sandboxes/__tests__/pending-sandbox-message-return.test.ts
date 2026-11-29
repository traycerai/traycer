import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { IDBObjectStore as FakeIDBObjectStore } from "fake-indexeddb";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  buildUnrecordedPromptHandoff,
  type PromptHandoffOutcome,
} from "@/lib/drafts/unrecorded-prompt-handoff";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { setMobileApp } from "@/lib/mobile-app";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { serializeDraftHeadDocumentV11 } from "@traycer/protocol/persistence/draft/document";
import type { DraftComposerHeadV11 } from "@traycer/protocol/persistence/draft/schemas";
import { DRAFT_HEAD_SCHEMA_VERSION_V11 } from "@traycer/protocol/persistence/draft/version";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import { putImage } from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { installAcknowledgedWholeDraft } from "@/lib/drafts/save-unsent-whole-draft";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  wholeDraftMutationSchema,
  type WholeDraftMutation,
  type WholeDraftMutationResult,
} from "@traycer/protocol/host/drafts/contracts";
import {
  pendingSandboxRecoveryDraftId,
  resumePendingSandboxMessageReturn,
  returnPendingSandboxMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import { handLandingSandboxSend } from "@/components/home/hooks/landing-sandbox-send-handoff";
import { drainWholeLandingDraftEdits } from "@/lib/drafts/whole-landing-draft-mirror";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "./pending-send-fixtures";

vi.mock("@/lib/drafts/unrecorded-prompt-handoff", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/drafts/unrecorded-prompt-handoff")
  >()),
  buildUnrecordedPromptHandoff: vi.fn(),
}));

const pool = vi.hoisted(() => ({
  method: true,
  scopeId: "scope-return-original" as string | null,
  scopeReads: [] as Array<string | null>,
  calls: [] as Array<"drafts.list" | "drafts.mutateWhole">,
  mutate: vi.fn<(payload: unknown) => Promise<WholeDraftMutationResult>>(),
  resolveHead: vi.fn<(payload: unknown) => Promise<unknown>>(),
  upload: vi.fn<(payload: unknown) => Promise<{ ok: boolean }>>(),
  read: vi.fn<
    (payload: unknown) => Promise<{ ok: true; bytesBase64: string }>
  >(),
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (load) => ({
    ...(await load<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({ pool: {} }),
  }),
);
vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  getAppHostClientSnapshot: () => ({}),
}));
vi.mock("@/lib/host/read-negotiated-method-version", () => ({
  readNegotiatedMethodVersion: () =>
    pool.method ? { major: 1, minor: 0 } : null,
}));
vi.mock("@/lib/host/binding-host-client", async (load) => ({
  ...(await load<typeof import("@/lib/host/binding-host-client")>()),
  resolvePoolTierHostClient: () => ({
    request: (method: string, payload: unknown) => {
      if (method === "drafts.list") {
        pool.calls.push("drafts.list");
        pool.scopeReads.push(pool.scopeId);
        return Promise.resolve({ scopeId: pool.scopeId });
      }
      if (method === "epic.resolveCloudChatHead")
        return pool.resolveHead(payload);
      if (method === "drafts.readBlob") return pool.read(payload);
      if (method !== "drafts.mutateWhole") throw new Error(method);
      pool.calls.push("drafts.mutateWhole");
      return pool.mutate(payload);
    },
    requestWithOptions: (method: string, payload: unknown) => {
      if (method !== "drafts.putBlob") throw new Error(method);
      return pool.upload(payload);
    },
  }),
}));

const handoff = vi.mocked(buildUnrecordedPromptHandoff);

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const OCCUPIED_DOC = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph" as const,
      content: [{ type: "text" as const, text: "keep my newer draft" }],
    },
  ],
};

/**
 * Cancelling a pending message to an existing chat returns it asynchronously:
 * to that chat's own composer when it is free (with the sidecars and a
 * qualification of what the pending send carried that cannot return), or
 * through the unrecorded-prompt handoff to a saved draft when it is not.
 * Real stores throughout; a focused file because the handoff and the image
 * reads are the only boundaries it may need to hold.
 */

const CHAT_ID = "existing-chat";
const SEND_ID = "send-1";

const ANNOTATION: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "annotation-1",
  tabId: "tab-1",
  sessionId: "session-1",
  origin: "https://example.test",
  pageUrl: "https://example.test/page",
  pageTitle: "Example",
  source: {
    kind: "browser",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.test",
    pageUrl: "https://example.test/page",
    pageTitle: "Example",
  },
  capturedAt: 1,
  comment: "this button",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: "crop.png",
  imageHash: "c".repeat(64),
  droppedElementCount: 0,
};

const CANVAS_CARD = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-card",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

const INTENT: WorktreeIntent = {
  entries: [
    {
      kind: "worktree",
      scripts: null,
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "feat-staged",
        source: "main",
        carryUncommittedChanges: false,
      },
    },
  ],
};

const EMPTY_DOC = { type: "doc" as const, content: [] };
const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");

async function ownedMessageSend(
  request: Parameters<typeof pendingSend>[0]["request"],
): Promise<() => void> {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  usePendingSandboxSendStore
    .getState()
    .add(pendingSend({ id: SEND_ID, request }));
  const owner = holdPendingSandboxSendOwnership(SEND_ID);
  expect(await owner.ready).toBe(true);
  return owner.release;
}

beforeEach(() => {
  handoff.mockReset();
  setMobileApp(true);
  pool.method = true;
  pool.scopeId = "scope-return-original";
  pool.scopeReads = [];
  pool.calls = [];
  pool.resolveHead.mockReset();
  pool.upload.mockReset().mockResolvedValue({ ok: true });
  pool.read.mockReset();
  pool.mutate.mockReset().mockImplementation((payload) => {
    const op = wholeDraftMutationSchema.parse(payload);
    if (op.kind === "delete") throw new Error("unexpected delete");
    return Promise.resolve({
      kind: "saved",
      draftId: op.draftId,
      outcome: "written",
    });
  });
  resetDraftBlobTransportForTests();
  installFreshIndexedDb();
  localStorage.clear();
  usePendingSandboxSendStore.persist.clearStorage();
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  // clearDraft drops the annotation sidecar too: an earlier case's annotations
  // would otherwise make this composer read as occupied.
  useComposerDraftStore.setState({ drafts: {} });
  useComposerDraftStore.getState().replaceDraft(CHAT_ID, EMPTY_DOC, null);
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (
        _name: string,
        _options: LockOptions,
        callback: () => Promise<void>,
      ) => callback(),
    },
  });
});

afterEach(() => {
  setMobileApp(false);
  if (originalLocks === undefined) {
    Reflect.deleteProperty(navigator, "locks");
  } else {
    Object.defineProperty(navigator, "locks", originalLocks);
  }
});

describe("returnPendingSandboxMessage into a free chat composer", () => {
  it("retains the Send when a write could have landed but the box proof is gone", async () => {
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
    });
    const sendKey = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      SEND_ID,
    );
    const realWrite = Storage.prototype.setItem.bind(localStorage);
    const blockTombstone = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === sendKey && value === "null")
          throw new Error("tombstone refused");
        realWrite(key, value);
      });
    try {
      expect(
        await returnPendingSandboxMessage(SEND_ID, false, false, undefined),
      ).toEqual({ kind: "none" });
      expect(
        useComposerDraftStore.getState().drafts[CHAT_ID]?.returnedSendId,
      ).toBe(SEND_ID);

      blockTombstone.mockRestore();
      // An older window's snapshot write removed the proof before the relaunch.
      useComposerDraftStore.setState({ drafts: {} });
      await usePendingSandboxSendStore.persist.rehydrate();
      expect(await resumePendingSandboxMessageReturn(SEND_ID)).toEqual({
        kind: "none",
      });
      expect(localStorage.getItem(sendKey)).not.toBe("null");
      expect(useComposerDraftStore.getState().drafts[CHAT_ID]).toBeUndefined();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(pool.mutate).not.toHaveBeenCalled();
    } finally {
      blockTombstone.mockRestore();
      release();
    }
  });

  it("returns the text and its annotations to that chat, names the chat, and removes the pending record", async () => {
    const annotation = {
      ...ANNOTATION,
      imageHash: await putImage(new Uint8Array([1, 2, 3])),
    };
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [annotation],
    });

    const returned = await returnPendingSandboxMessage(
      SEND_ID,
      false,
      true,
      undefined,
    );

    expect(returned).toMatchObject({ kind: "chat", chatId: CHAT_ID });
    const draft = useComposerDraftStore.getState().drafts[CHAT_ID];
    expect(draft?.content).toEqual(MESSAGE_CONTENT);
    expect(draft?.browserAnnotations).toEqual([annotation]);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    release();
  });

  it("on the installed phone keeps the pending send when the composer write fails, then returns the exact card on retry", async () => {
    setMobileApp(true);
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [CANVAS_CARD],
    });
    const realSetItem = Storage.prototype.setItem.bind(window.localStorage);
    // The pending record uses its own key and can still persist.
    const blocked = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === persistKey(STORE_KEYS.composerDraft)) {
          throw new Error("quota");
        }
        realSetItem(key, value);
      });
    try {
      expect(
        await returnPendingSandboxMessage(SEND_ID, false, true, undefined),
      ).toEqual({
        kind: "none",
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      const untouched = useComposerDraftStore.getState().drafts[CHAT_ID];
      expect(untouched?.browserAnnotations ?? []).toEqual([]);
      expect(untouched?.content).toEqual(EMPTY_DOC);

      blocked.mockRestore();
      expect(await resumePendingSandboxMessageReturn(SEND_ID)).toMatchObject({
        kind: "chat",
        chatId: CHAT_ID,
      });
      const draft = useComposerDraftStore.getState().drafts[CHAT_ID];
      expect(draft?.browserAnnotations).toEqual([CANVAS_CARD]);
      expect(draft?.content).toEqual(MESSAGE_CONTENT);
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    } finally {
      blocked.mockRestore();
      setMobileApp(false);
      release();
    }
  });

  it("answers the same promise to a second Cancel while the first is still returning", async () => {
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
    });

    const first = returnPendingSandboxMessage(SEND_ID, false, true, undefined);
    const second = returnPendingSandboxMessage(SEND_ID, false, true, undefined);

    expect(second).toBe(first);
    await first;
    expect(Object.keys(useComposerDraftStore.getState().drafts)).toContain(
      CHAT_ID,
    );
    release();
  });

  it("never wakes or stages again: a returned message leaves no staged sandbox and no pending record behind", async () => {
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      worktreeIntent: INTENT,
    });

    await returnPendingSandboxMessage(SEND_ID, false, true, undefined);

    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(useStagedSandboxStore.getState().bySurface).toEqual({});
    release();
  });
});

describe("returnPendingSandboxMessage qualifies what cannot come back", () => {
  it("appends the staged worktree paths and branch and a re-pick to the restored text, and stages nothing", async () => {
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      worktreeIntent: INTENT,
    });

    await returnPendingSandboxMessage(SEND_ID, false, true, undefined);

    const rendered = JSON.stringify(
      useComposerDraftStore.getState().drafts[CHAT_ID]?.content,
    );
    expect(rendered).toContain("/repo");
    expect(rendered).toContain("feat-staged");
    expect(rendered.toLowerCase()).toContain("pick");
    expect(useStagedSandboxStore.getState().bySurface).toEqual({});
    release();
  });

  it("leaves a message without a worktree intent unqualified", async () => {
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
    });

    await returnPendingSandboxMessage(SEND_ID, false, true, undefined);

    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      MESSAGE_CONTENT,
    );
    release();
  });
});

const FILE_CONTENT: JsonContent = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph" as const,
      content: [
        {
          type: "fileAttachment" as const,
          attrs: {
            id: "file-1",
            hash: "e".repeat(64),
            fileName: "notes.txt",
            mediaType: "text/plain",
            size: 3,
          },
        },
      ],
    },
  ],
};

async function ownedFileMessageSend(
  request: Parameters<typeof pendingSend>[0]["request"],
): Promise<() => void> {
  const release = await ownedMessageSend(request);
  usePendingSandboxSendStore.setState((state) => ({
    sends: {
      ...state.sends,
      [SEND_ID]: { ...state.sends[SEND_ID], content: FILE_CONTENT },
    },
  }));
  return release;
}

describe("returnPendingSandboxMessage through the unrecorded-prompt handoff", () => {
  // A native app returns locally a message that names a file.
  beforeEach(() => setMobileApp(true));
  afterEach(() => setMobileApp(false));

  it("hands an occupied composer's message over with its stable recovery draft and keeps the pending record until the import and its reads settle", async () => {
    useComposerDraftStore.getState().replaceDraft(CHAT_ID, OCCUPIED_DOC, null);
    const release = await ownedFileMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [CANVAS_CARD],
    });
    const outcome = deferred<PromptHandoffOutcome>();
    const reads = deferred<void>();
    handoff.mockReturnValue(outcome.promise);

    const returning = returnPendingSandboxMessage(
      SEND_ID,
      false,
      true,
      undefined,
    );

    expect(handoff).toHaveBeenCalledTimes(1);
    const input = handoff.mock.calls[0][0];
    expect(input.recovery).toEqual({
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      settings: PICKED_SETTINGS,
    });
    expect(input.content).toEqual(FILE_CONTENT);
    expect(input.browserAnnotations).toEqual([CANVAS_CARD]);
    expect(input.reasonIsRemovedProfile).toBe(false);
    // Held: the record is still the message's only copy.
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();

    outcome.resolve({
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      readsSettled: reads.promise,
    });
    await Promise.resolve();
    await Promise.resolve();
    // The text is installed but the image reads are not done: still held.
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();

    reads.resolve();
    const returned = await returning;
    expect(returned).toEqual({
      kind: "landing-draft",
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
    });
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("a background Stop (saveInDrafts) always takes the handoff, even for an empty composer", async () => {
    const release = await ownedFileMessageSend({
      kind: "message",
      chatId: CHAT_ID,
    });
    handoff.mockResolvedValue({
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      readsSettled: Promise.resolve(),
    });

    const returned = await returnPendingSandboxMessage(
      SEND_ID,
      true,
      true,
      undefined,
    );

    expect(returned).toEqual({
      kind: "landing-draft",
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
    });
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      EMPTY_DOC,
    );
    release();
  });

  it("a second Cancel while the import is held joins the first promise and starts no second handoff", async () => {
    useComposerDraftStore.getState().replaceDraft(CHAT_ID, OCCUPIED_DOC, null);
    const release = await ownedFileMessageSend({
      kind: "message",
      chatId: CHAT_ID,
    });
    const outcome = deferred<PromptHandoffOutcome>();
    handoff.mockReturnValue(outcome.promise);

    const first = returnPendingSandboxMessage(SEND_ID, false, true, undefined);
    const second = returnPendingSandboxMessage(SEND_ID, false, true, undefined);

    expect(second).toBe(first);
    expect(handoff).toHaveBeenCalledTimes(1);
    outcome.resolve({
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      readsSettled: Promise.resolve(),
    });
    await first;
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("persists returnRequested before the import starts, so a reload can resume it", async () => {
    useComposerDraftStore.getState().replaceDraft(CHAT_ID, OCCUPIED_DOC, null);
    const release = await ownedFileMessageSend({
      kind: "message",
      chatId: CHAT_ID,
    });
    const outcome = deferred<PromptHandoffOutcome>();
    handoff.mockReturnValue(outcome.promise);

    const returning = returnPendingSandboxMessage(
      SEND_ID,
      true,
      true,
      undefined,
    );

    const intent =
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested;
    // Settle it: a per-id return left pending would be joined by every later
    // case that reuses this send id.
    outcome.resolve({
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      readsSettled: Promise.resolve(),
    });
    await returning;
    release();
    expect(intent).toMatchObject({ saveInDrafts: true, destination: null });
  });
  it("an ended send (its host row gone) takes the handoff to a saved draft even for an empty composer", async () => {
    const release = await ownedFileMessageSend({
      kind: "message",
      chatId: CHAT_ID,
    });
    usePendingSandboxSendStore.setState((state) => ({
      sends: {
        ...state.sends,
        [SEND_ID]: { ...state.sends[SEND_ID], ended: true },
      },
    }));
    handoff.mockResolvedValue({
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      readsSettled: Promise.resolve(),
    });

    const returned = await returnPendingSandboxMessage(
      SEND_ID,
      false,
      true,
      undefined,
    );

    expect(handoff).toHaveBeenCalledTimes(1);
    expect(returned).toEqual({
      kind: "landing-draft",
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
    });
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      EMPTY_DOC,
    );
    release();
  });
});

async function restartPendingReturn(id: string): Promise<void> {
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    id,
  );
  const record = localStorage.getItem(key);
  if (record === null) throw new Error("return not recorded");
  usePendingSandboxSendStore.setState({ sends: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  localStorage.setItem(key, record);
  await usePendingSandboxSendStore.persist.rehydrate();
}

const SHARED_WHOLE_SOURCE = "f38d3960-25dc-47a6-aefa-e4879e9745a1";

async function ownWholeSend(
  sourceDraftId: string | undefined,
): Promise<{ release: () => void; crop: string }> {
  const crop = await putImage(new Uint8Array([1, 2, 3]));
  const release = await ownedMessageSend({
    kind: "chat",
    parentId: null,
    placement: null,
    sourceWholeDraftId: sourceDraftId,
    browserAnnotations: [
      { ...CANVAS_CARD, imageFileName: "crop.png", imageHash: crop },
    ],
  });
  return { release, crop };
}

describe("a new agent's whole-draft save", () => {
  it("replaces a clean projection when the acknowledged head has the same timestamp and a larger digest", async () => {
    const { release } = await ownWholeSend(undefined);
    pool.mutate.mockImplementationOnce((payload) => {
      const op = wholeDraftMutationSchema.parse(payload);
      if (op.kind !== "save") throw new Error("expected a whole save");
      expect(
        useLandingDraftStore.getState().installLandingDraft({
          id: op.draftId,
          wholeDraftAnnotations: op.head.portable.annotations,
          wholeDraftHeadSha256: "0".repeat(64),
          content: OCCUPIED_DOC,
          selection: null,
          lastTouchedAt: op.head.lastTouchedAt,
          settings: null,
          composerMode: "chat",
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          closed: true,
          returnedSandbox: null,
          namedHostId: null,
          durability: "saved",
        }),
      ).toBe(true);
      return Promise.resolve({
        kind: "saved",
        draftId: op.draftId,
        outcome: "written",
      });
    });
    try {
      expect(
        await returnPendingSandboxMessage(SEND_ID, true, true, undefined),
      ).toEqual({
        kind: "landing-draft",
        draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      });
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        { content: MESSAGE_CONTENT },
      ]);
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    } finally {
      release();
    }
  });

  it("rekeys a held first save after a competing Send and store rehydrate", async () => {
    const { release } = await ownWholeSend(SHARED_WHOLE_SOURCE);
    const competingId = "competing-send";
    const recoveryId = pendingSandboxRecoveryDraftId(SEND_ID);
    const firstEntered = deferred<void>();
    const finishFirst = deferred<void>();
    const store = usePendingSandboxSendStore.getState();
    const source = store.sends[SEND_ID];
    const winner = deferred<
      Extract<WholeDraftMutationResult, { outcome: "kept" }>["head"] | null
    >();
    pool.mutate.mockImplementation(async (payload) => {
      const op = wholeDraftMutationSchema.parse(payload);
      if (op.kind !== "save") throw new Error("expected a whole save");
      if (op.draftId === SHARED_WHOLE_SOURCE) {
        if (
          JSON.stringify(op.head.portable.content) ===
          JSON.stringify(MESSAGE_CONTENT)
        ) {
          firstEntered.resolve(undefined);
          await finishFirst.promise;
          const head = await winner.promise;
          if (head === null)
            throw new Error("the competing save did not commit");
          return {
            kind: "saved",
            draftId: op.draftId,
            outcome: "kept",
            head,
          };
        }
        winner.resolve(op.head);
      }
      return { kind: "saved", draftId: op.draftId, outcome: "written" };
    });
    const returning = returnPendingSandboxMessage(
      SEND_ID,
      true,
      false,
      undefined,
    );
    try {
      await firstEntered.promise;
      const originalHead =
        usePendingSandboxSendStore.getState().sends[SEND_ID].returnRequested
          ?.save?.head;
      store.add({ ...source, id: competingId, content: OCCUPIED_DOC });
      const otherOwner = holdPendingSandboxSendOwnership(competingId);
      try {
        expect(await otherOwner.ready).toBe(true);
        expect(
          await returnPendingSandboxMessage(
            competingId,
            true,
            false,
            undefined,
          ),
        ).toEqual({
          kind: "landing-draft",
          draftId: SHARED_WHOLE_SOURCE,
        });
      } finally {
        otherOwner.release();
      }
      await usePendingSandboxSendStore.persist.rehydrate();
      const rehydrated =
        usePendingSandboxSendStore.getState().sends[SEND_ID].returnRequested
          ?.save?.head;
      expect(rehydrated).toEqual(originalHead);
      expect(rehydrated).not.toBe(originalHead);
      finishFirst.resolve(undefined);
      expect(await returning).toEqual({
        kind: "landing-draft",
        draftId: recoveryId,
      });
      const [first, competing, replay] = pool.mutate.mock.calls.map(([input]) =>
        wholeDraftMutationSchema.parse(input),
      );
      expect(competing).toMatchObject({
        kind: "save",
        draftId: SHARED_WHOLE_SOURCE,
        head: { portable: { content: OCCUPIED_DOC } },
      });
      expect(replay).toEqual({ ...first, draftId: recoveryId });
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.id),
      ).toEqual([SHARED_WHOLE_SOURCE, recoveryId]);
    } finally {
      finishFirst.resolve(undefined);
      winner.resolve(null);
      release();
    }
  });

  it("keeps its original sealed source pending after a lost reply and an intervening edit", async () => {
    const { release, crop } = await ownWholeSend(SHARED_WHOLE_SOURCE);
    pool.mutate.mockImplementationOnce((payload) => {
      expect(landingLiveImageRootHashes()).toContain(crop);
      const op = wholeDraftMutationSchema.parse(payload);
      if (op.kind !== "save") throw new Error("expected a whole save");
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID].returnRequested
          ?.save,
      ).toEqual({ draftId: SHARED_WHOLE_SOURCE, head: op.head });
      return Promise.reject(new Error("reply lost"));
    });
    try {
      expect(
        await returnPendingSandboxMessage(SEND_ID, true, false, undefined),
      ).toEqual({ kind: "none" });
      expect(landingLiveImageRootHashes()).toContain(crop);
      await restartPendingReturn(SEND_ID);
      pool.mutate.mockImplementationOnce((payload) => {
        const op = wholeDraftMutationSchema.parse(payload);
        if (op.kind !== "save") throw new Error("expected a replay");
        return Promise.resolve({
          kind: "saved",
          draftId: op.draftId,
          outcome: "kept",
          head: {
            ...op.head,
            lastTouchedAt: op.head.lastTouchedAt + 1,
            portable: { ...op.head.portable, content: OCCUPIED_DOC },
          },
        });
      });
      expect(await resumePendingSandboxMessageReturn(SEND_ID)).toEqual({
        kind: "none",
      });
      expect(pool.mutate).toHaveBeenCalledTimes(2);
      expect(pool.mutate.mock.calls[1]).toEqual(pool.mutate.mock.calls[0]);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested
          ?.save?.draftId,
      ).toBe(SHARED_WHOLE_SOURCE);
    } finally {
      release();
    }
  });

  it.each(["CHAT_PUBLICATION_STALE_AUTHORITY", "NOT_FOUND"] as const)(
    "uploads its crop again after %s and clears the pending send only after the same save is acknowledged",
    async (code) => {
      const { release, crop } = await ownWholeSend(undefined);
      pool.mutate.mockRejectedValueOnce(
        HostRpcError.fromWireEnvelope(
          { code, message: "unavailable" },
          "req-1",
          "drafts.mutateWhole",
        ),
      );
      expect(
        await returnPendingSandboxMessage(SEND_ID, true, true, undefined),
      ).toEqual({
        kind: "none",
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(pool.upload).toHaveBeenCalledTimes(1);
      expect(await resumePendingSandboxMessageReturn(SEND_ID)).toMatchObject({
        kind: "landing-draft",
      });
      expect(pool.upload.mock.calls.map(([payload]) => payload)).toEqual([
        expect.objectContaining({ sha256: crop }),
        expect.objectContaining({ sha256: crop }),
      ]);
      expect(pool.mutate.mock.calls[1]).toEqual(pool.mutate.mock.calls[0]);
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      release();
    },
  );
});

describe("where a new agent's returned message goes", () => {
  async function ownedChatSend(): Promise<() => void> {
    const release = await ownedMessageSend({
      kind: "chat",
      parentId: null,
      placement: null,
      browserAnnotations: [CANVAS_CARD],
    });
    usePendingSandboxSendStore.setState((state) => ({
      sends: {
        ...state.sends,
        [SEND_ID]: { ...state.sends[SEND_ID], content: FILE_CONTENT },
      },
    }));
    return release;
  }

  afterEach(() => setMobileApp(false));

  it("hands a native app's file nodes and local cards to the existing handoff whole, and never to the pool", async () => {
    setMobileApp(true);
    handoff.mockResolvedValue({
      draftId: "local-draft",
      readsSettled: Promise.resolve(),
    });
    const release = await ownedChatSend();

    expect(
      await returnPendingSandboxMessage(SEND_ID, true, true, undefined),
    ).toEqual({
      kind: "landing-draft",
      draftId: "local-draft",
    });

    expect(handoff.mock.calls[0]?.[0]).toMatchObject({
      content: FILE_CONTENT,
      browserAnnotations: [CANVAS_CARD],
    });
    expect(pool.mutate).not.toHaveBeenCalled();
    release();
  });

  it.each(["web", "whole source"] as const)(
    "keeps a %s return pending until the pool negotiates whole saves",
    async (surface) => {
      setMobileApp(surface !== "web");
      pool.method = false;
      const sourceId =
        surface === "whole source" ? SHARED_WHOLE_SOURCE : undefined;
      const release = await ownedMessageSend({
        kind: "chat",
        parentId: null,
        placement: null,
        sourceWholeDraftId: sourceId,
      });
      handoff.mockImplementationOnce(
        (
          await vi.importActual<
            typeof import("@/lib/drafts/unrecorded-prompt-handoff")
          >("@/lib/drafts/unrecorded-prompt-handoff")
        ).buildUnrecordedPromptHandoff,
      );
      try {
        const draftId = sourceId ?? pendingSandboxRecoveryDraftId(SEND_ID);
        expect(
          await returnPendingSandboxMessage(SEND_ID, true, false, undefined),
        ).toEqual({ kind: "none" });
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested,
        ).toMatchObject({ wholeDraft: true });
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(handoff).not.toHaveBeenCalled();
        expect(pool.mutate).not.toHaveBeenCalled();

        pool.method = true;
        expect(await resumePendingSandboxMessageReturn(SEND_ID)).toEqual({
          kind: "landing-draft",
          draftId,
        });
        expect(useLandingDraftStore.getState().drafts).toMatchObject([
          { id: draftId, content: MESSAGE_CONTENT, wholeDraftAnnotations: [] },
        ]);
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      } finally {
        release();
      }
    },
  );

  it("keeps a native Cancel from a whole draft on its live sandbox", async () => {
    setMobileApp(true);
    const release = await ownedMessageSend({
      kind: "chat",
      parentId: null,
      placement: null,
      sourceWholeDraftId: SHARED_WHOLE_SOURCE,
    });
    useStagedSandboxStore.getState().stage(pendingSendSurfaceKey(SEND_ID), {
      kind: "existing",
      hostId: "sandbox-host",
      sandboxId: "sandbox-1",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    handoff.mockImplementationOnce(
      (
        await vi.importActual<
          typeof import("@/lib/drafts/unrecorded-prompt-handoff")
        >("@/lib/drafts/unrecorded-prompt-handoff")
      ).buildUnrecordedPromptHandoff,
    );
    try {
      expect(
        await returnPendingSandboxMessage(SEND_ID, true, true, undefined),
      ).toMatchObject({ kind: "landing-draft" });
      expect(
        useLandingDraftStore.getState().drafts[0]?.returnedSandbox,
      ).toMatchObject({
        target: { kind: "existing", sandboxId: "sandbox-1" },
      });
      expect(pool.mutate).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("retries a web return already sealed for the pool without falling back to a local draft", async () => {
    setMobileApp(false);
    const release = await ownedChatSend();
    pool.mutate.mockRejectedValueOnce(new Error("save reply lost"));

    expect(
      await returnPendingSandboxMessage(SEND_ID, false, true, undefined),
    ).toEqual({
      kind: "none",
    });
    expect(pool.mutate).toHaveBeenCalledTimes(1);
    expect(handoff).not.toHaveBeenCalled();
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested,
    ).toMatchObject({
      wholeDraft: true,
    });
    pool.method = false;
    expect(await resumePendingSandboxMessageReturn(SEND_ID)).toEqual({
      kind: "none",
    });
    expect(handoff).not.toHaveBeenCalled();
    pool.method = true;
    expect(await resumePendingSandboxMessageReturn(SEND_ID)).toMatchObject({
      kind: "landing-draft",
    });
    expect(pool.mutate).toHaveBeenCalledTimes(2);
    expect(handoff).not.toHaveBeenCalled();
    release();
  });

  it("keeps an offline edit bound to the scope proven by Return when the same id exists in a replacement scope", async () => {
    setMobileApp(false);
    const originalScope = "scope-return-original";
    const replacementScope = "scope-return-replaced";
    pool.scopeId = originalScope;
    const release = await ownedMessageSend({
      kind: "chat",
      parentId: null,
      placement: null,
    });
    try {
      const returned = await returnPendingSandboxMessage(
        SEND_ID,
        false,
        true,
        undefined,
      );
      expect(returned.kind).toBe("landing-draft");
      if (returned.kind !== "landing-draft")
        throw new Error("whole Return did not install a landing draft");
      const draftId = returned.draftId;
      expect(pool.scopeReads.slice(0, 2)).toEqual([
        originalScope,
        originalScope,
      ]);
      expect(pool.calls.slice(0, 3)).toEqual([
        "drafts.list",
        "drafts.mutateWhole",
        "drafts.list",
      ]);
      const operation = wholeDraftMutationSchema.parse(
        pool.mutate.mock.calls[0][0],
      );
      expect(operation).toMatchObject({ kind: "save", draftId });
      expect(operation).not.toHaveProperty("editScopeId");

      const returnedDraft = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect(returnedDraft?.wholeDraftScopeId).toBe(originalScope);
      useLandingDraftStore.getState().openDraft(draftId);
      pool.scopeId = replacementScope;

      const replacementHead: DraftComposerHeadV11 = {
        dialect: "draft/v1",
        schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
        kind: "draft",
        surfaceKind: "landing",
        lastTouchedAt: 90,
        target: { epicId: null, chatId: null, blockId: null },
        hostLocal: { hostId: POOL_HOST_ID, workspace: null },
        portable: {
          content: MESSAGE_CONTENT,
          selection: null,
          runSettings: null,
          composerMode: "chat",
          blobHashes: [],
          annotations: [],
          closed: true,
        },
      };
      const serialized = serializeDraftHeadDocumentV11({
        ...replacementHead,
        operationId: "76fe561a-0422-49c2-958e-018bd3dc1e58",
        requestSha256: "ab".repeat(32),
      });
      const digest = await webCryptoSha256Hex(utf8Bytes(serialized));
      pool.resolveHead.mockResolvedValue({
        chat: {
          identity: {
            taskId: replacementScope,
            chatId: draftId,
            ownerUserId: "user-1",
          },
          ownerHostId: POOL_HOST_ID,
          createdAt: 1,
          visibility: "private",
          title: null,
          isTitleEditedByUser: false,
          parentChatId: null,
          isArchived: false,
          runSettingsSummary: null,
          metadataUpdatedAt: 1,
          headSha256: digest,
          publishedAt: 1,
          throughRecordSeq: 1,
          isOwnedByViewer: true,
        },
        outcome: { status: "ok", head: serialized, headSha256: digest },
      });

      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, OCCUPIED_DOC, { from: 1, to: 5 });
      await drainWholeLandingDraftEdits("user-1");

      const afterDrain = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect(afterDrain?.content).toEqual(OCCUPIED_DOC);
      expect(afterDrain?.wholeDraftScopeId).toBe(originalScope);
      expect(pool.mutate).toHaveBeenCalledTimes(1);
      expect(pool.resolveHead).not.toHaveBeenCalled();
      expect(pool.scopeId).toBe(replacementScope);
    } finally {
      release();
    }
  });

  it("keeps a newer known-scope head when an older Return ACK cannot reprove scope", async () => {
    setMobileApp(false);
    const initialScope = "scope-return-original";
    const recoveryId = pendingSandboxRecoveryDraftId(SEND_ID);
    pool.scopeId = initialScope;
    const acknowledgement = deferred<WholeDraftMutationResult>();
    const mutationStarted = deferred<WholeDraftMutation>();
    pool.mutate.mockImplementationOnce((payload) => {
      const operation = wholeDraftMutationSchema.parse(payload);
      mutationStarted.resolve(operation);
      return acknowledgement.promise;
    });
    const release = await ownedMessageSend({
      kind: "chat",
      parentId: null,
      placement: null,
    });
    const returning = returnPendingSandboxMessage(
      SEND_ID,
      false,
      true,
      undefined,
    );
    try {
      const operation = await mutationStarted.promise;
      if (operation.kind !== "save")
        throw new Error("whole Return did not send a save");
      expect(pool.scopeReads).toEqual([initialScope]);
      expect(operation).toMatchObject({ kind: "save", draftId: recoveryId });
      expect(operation).not.toHaveProperty("editScopeId");

      const newerHead: DraftComposerHeadV11 = {
        ...operation.head,
        lastTouchedAt: operation.head.lastTouchedAt + 1,
        portable: { ...operation.head.portable, content: OCCUPIED_DOC },
      };
      const stored = serializeDraftHeadDocumentV11({
        ...newerHead,
        operationId: "a357c704-4df4-4bf0-883b-b01c3c383249",
        requestSha256: "cd".repeat(32),
      });
      const headSha256 = await webCryptoSha256Hex(utf8Bytes(stored));
      expect(
        installAcknowledgedWholeDraft(recoveryId, newerHead, {
          sha256: headSha256,
          settings: null,
          scopeId: initialScope,
        }),
      ).toBe(true);
      useLandingDraftStore.getState().openDraft(recoveryId);

      pool.scopeId = null;
      acknowledgement.resolve({
        kind: "saved",
        draftId: recoveryId,
        outcome: "written",
      });
      expect(await returning).toEqual({
        kind: "landing-draft",
        draftId: recoveryId,
      });

      expect(pool.scopeReads).toEqual([initialScope, null]);
      expect(pool.calls.slice(0, 3)).toEqual([
        "drafts.list",
        "drafts.mutateWhole",
        "drafts.list",
      ]);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === recoveryId),
      ).toMatchObject({
        content: OCCUPIED_DOC,
        lastTouchedAt: newerHead.lastTouchedAt,
        wholeDraftScopeId: initialScope,
      });
    } finally {
      acknowledgement.resolve({
        kind: "saved",
        draftId: recoveryId,
        outcome: "written",
      });
      release();
    }
  });

  it("returns a staged whole draft under its own identity when the real landing handoff carried it, not a recovery draft", async () => {
    const sourceId = "f38d3960-25dc-47a6-aefa-e4879e9745a1";
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    const installed = useLandingDraftStore.getState().installLandingDraft({
      id: sourceId,
      wholeDraftAnnotations: [CANVAS_CARD],
      content: MESSAGE_CONTENT,
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      composerMode: "chat",
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    });
    expect(installed).toBe(true);
    useLandingDraftStore.getState().openDraft(sourceId);
    useLandingDraftStore
      .getState()
      .setDraftContent(sourceId, OCCUPIED_DOC, null);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(sourceId);
    useStagedSandboxStore.getState().stage("landing:window-1", {
      kind: "existing",
      hostId: "sandbox-host",
      sandboxId: "sandbox-1",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    const handoff = handLandingSandboxSend({
      fromSurfaceKey: "landing:window-1",
      epicId: "epic-1",
      content: OCCUPIED_DOC,
      text: "notes",
      settings: PICKED_SETTINGS,
      now: 1,
      browserAnnotations: [CANVAS_CARD],
      sourceDraftId: sourceId,
    });
    expect(handoff).not.toBeNull();
    const [handed] = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(handed.request).toMatchObject({
      kind: "chat",
      sourceWholeDraftId: sourceId,
    });
    const owner = holdPendingSandboxSendOwnership(handed.id);
    expect(await owner.ready).toBe(true);
    pool.mutate.mockRejectedValueOnce(new Error("save failed"));
    expect(
      await returnPendingSandboxMessage(handed.id, false, false, undefined),
    ).toEqual({
      kind: "none",
    });
    await restartPendingReturn(handed.id);

    expect(await resumePendingSandboxMessageReturn(handed.id)).toEqual({
      kind: "landing-draft",
      draftId: sourceId,
    });
    const operations = pool.mutate.mock.calls.map(([payload]) =>
      wholeDraftMutationSchema.parse(payload),
    );
    expect(operations).toHaveLength(2);
    for (const operation of operations) {
      expect(operation).toMatchObject({
        kind: "save",
        draftId: sourceId,
        head: { portable: { content: OCCUPIED_DOC } },
      });
    }
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { id: sourceId, content: OCCUPIED_DOC },
    ]);
    owner.release();
  });
});

async function loadReturnRenderer() {
  vi.resetModules();
  const images = await import("@/lib/composer/landing-image-store");
  const { usePendingSandboxSendStore: sends } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  const actions = await import("@/lib/sandboxes/pending-sandbox-send");
  const { useAuthStore: auth } = await import("@/stores/auth/auth-store");
  auth
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  return { images, sends, actions };
}

function inlineSendRecord(): unknown {
  const raw = localStorage.getItem(
    recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), SEND_ID),
  );
  return raw === null ? null : JSON.parse(raw);
}

async function inlineReturn(sourceWholeDraftId: string | undefined) {
  const writer = await loadReturnRenderer();
  const inline = await Promise.all(
    [new Uint8Array([21, 22, 23]), new Uint8Array([24, 25, 26])].map(
      async (bytes) => ({ bytes, hash: await webCryptoSha256Hex(bytes) }),
    ),
  );
  const content: JsonContent = {
    type: "doc",
    content: [
      ...(MESSAGE_CONTENT.content ?? []),
      {
        type: "paragraph",
        content: inline.map(({ bytes, hash }) => ({
          type: "imageAttachment",
          attrs: {
            id: hash,
            fileName: "image.png",
            mimeType: "image/png",
            b64content: btoa(String.fromCharCode(...bytes)),
          },
        })),
      },
    ],
  };
  const send = pendingSend({
    id: SEND_ID,
    content,
    request: {
      kind: "chat",
      parentId: null,
      placement: null,
      sourceWholeDraftId,
    },
  });
  const owner = await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  writer.sends.getState().add(send);
  const ownership = owner.holdPendingSandboxSendOwnership(SEND_ID);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    ownership.release();
  };
  onTestFinished(release);
  expect(await ownership.ready).toBe(true);
  // The mounted owner can still have inline bytes after its dispatch ends.
  writer.sends.getState().add(send);
  return {
    writer,
    inline,
    hashes: inline.map(({ hash }) => hash),
    release,
    start: () =>
      writer.actions.returnPendingSandboxMessage(
        SEND_ID,
        false,
        false,
        undefined,
      ),
  };
}

function holdInlineImageWrite(target: Uint8Array<ArrayBuffer>) {
  const writing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<boolean>();
  const realDigest = crypto.subtle.digest.bind(crypto.subtle);
  const targetKey = target.join(",");
  let hashed = false;
  const digest = vi
    .spyOn(crypto.subtle, "digest")
    .mockImplementation(async (algorithm, data) => {
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      if (bytes.join(",") === targetKey) {
        if (hashed) {
          writing.resolve();
          if (!(await finish.promise)) throw new Error("writer stopped");
        }
        hashed = true;
      }
      return realDigest(algorithm, data);
    });
  return {
    writing: writing.promise,
    finish: finish.resolve,
    restore: () => digest.mockRestore(),
  };
}

describe("an unsealed whole return's inline images", () => {
  it.each([0, 1] as const)(
    "resumes after a restart with %i of the staged images written",
    async (written) => {
      const { writer, inline, hashes, start, release } =
        await inlineReturn(undefined);
      const hold = holdInlineImageWrite(inline[written].bytes);
      const returning = start();
      try {
        await Promise.race([hold.writing, returning]);
        expect(inlineSendRecord()).not.toHaveProperty("returnRequested.save");
        expect(inlineSendRecord()).toMatchObject({
          returnRequested: { stagedImageHashes: hashes },
        });
        expect(await writer.images.imageHashKeys()).toEqual(
          hashes.slice(0, written),
        );
        expect(pool.mutate).not.toHaveBeenCalled();
      } finally {
        hold.finish(false);
        hold.restore();
        await returning.catch(() => undefined);
        release();
      }

      const restarted = await loadReturnRenderer();
      const saved = Promise.withResolvers<unknown>();
      const acknowledge = Promise.withResolvers<void>();
      pool.mutate.mockImplementationOnce(async (payload) => {
        const op = wholeDraftMutationSchema.parse(payload);
        if (op.kind !== "save") throw new Error("expected a whole save");
        saved.resolve(op);
        await acknowledge.promise;
        return { kind: "saved", draftId: op.draftId, outcome: "written" };
      });
      const resumed =
        restarted.actions.resumePendingSandboxMessageReturn(SEND_ID);
      try {
        expect(await Promise.race([saved.promise, resumed])).toMatchObject({
          kind: "save",
          head: {
            portable: {
              content: {
                type: "doc",
                content: [
                  ...(MESSAGE_CONTENT.content ?? []),
                  { type: "paragraph", content: [] },
                ],
              },
              blobHashes: [],
            },
          },
        });
        expect(inlineSendRecord()).toHaveProperty("returnRequested.save");
        expect(inlineSendRecord()).not.toHaveProperty(
          "returnRequested.stagedImageHashes",
        );
      } finally {
        acknowledge.resolve();
        await resumed;
      }
      expect(await resumed).toMatchObject({ kind: "landing-draft" });
    },
  );

  it("can recover to a different id after a refused byte write and a first save conflict", async () => {
    const { writer, hashes, start } = await inlineReturn(SHARED_WHOLE_SOURCE);
    const storage = vi
      .spyOn(FakeIDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new DOMException("image write refused", "QuotaExceededError");
      });
    try {
      expect(await start()).toEqual({ kind: "none" });
      expect(storage.mock.calls[0]?.[1]).toBe(hashes[0]);
      expect(inlineSendRecord()).toMatchObject({
        returnRequested: { stagedImageHashes: hashes },
      });
      expect(inlineSendRecord()).not.toHaveProperty("returnRequested.save");
      expect(pool.mutate).not.toHaveBeenCalled();
    } finally {
      storage.mockRestore();
    }

    pool.mutate.mockImplementationOnce((payload) => {
      const op = wholeDraftMutationSchema.parse(payload);
      if (op.kind !== "save") throw new Error("expected a whole save");
      expect(inlineSendRecord()).toMatchObject({
        returnRequested: { save: { draftId: SHARED_WHOLE_SOURCE } },
      });
      expect(inlineSendRecord()).not.toHaveProperty(
        "returnRequested.stagedImageHashes",
      );
      return Promise.resolve({
        kind: "saved",
        draftId: op.draftId,
        outcome: "kept",
        head: {
          ...op.head,
          portable: {
            ...op.head.portable,
            content: OCCUPIED_DOC,
            blobHashes: [],
          },
        },
      });
    });
    const recoveryId = writer.actions.pendingSandboxRecoveryDraftId(SEND_ID);
    expect(
      await writer.actions.resumePendingSandboxMessageReturn(SEND_ID),
    ).toEqual({
      kind: "landing-draft",
      draftId: recoveryId,
    });
    expect(
      pool.mutate.mock.calls.map(([input]) =>
        wholeDraftMutationSchema.parse(input),
      ),
    ).toMatchObject([
      {
        kind: "save",
        draftId: SHARED_WHOLE_SOURCE,
        head: { portable: { blobHashes: hashes } },
      },
      {
        kind: "save",
        draftId: recoveryId,
        head: { portable: { blobHashes: hashes } },
      },
    ]);
  });

  it("keeps the staged bytes through another renderer's sweep before sealing", async () => {
    const { writer, inline, hashes, start } = await inlineReturn(undefined);
    const [first, second] = inline;
    await writer.images.putImage(new Uint8Array([27, 28, 29]));
    const hold = holdInlineImageWrite(second.bytes);
    const returning = start();
    try {
      await Promise.race([hold.writing, returning]);
      expect(await writer.images.imageHashKeys()).toContain(first.hash);
      expect(inlineSendRecord()).not.toHaveProperty("returnRequested.save");

      vi.resetModules();
      const otherStore = await import("@/lib/composer/landing-image-store");
      const otherGc = await import("@/lib/composer/landing-image-gc");
      expect(otherStore.sessionHashKeys()).toEqual([]);
      otherGc.markLandingDraftsReady();
      await otherGc.reconcile();
      expect(await otherStore.imageHashKeys()).toEqual([first.hash]);
      expect(
        Array.from((await otherStore.getImageBytes(first.hash)) ?? []),
      ).toEqual(Array.from(first.bytes));
    } finally {
      hold.finish(true);
      hold.restore();
      await returning;
    }
    expect(await returning).toMatchObject({ kind: "landing-draft" });
    expect(
      pool.mutate.mock.calls.map(([operation]) =>
        wholeDraftMutationSchema.parse(operation),
      ),
    ).toMatchObject([
      { kind: "save", head: { portable: { blobHashes: hashes } } },
    ]);
  });
});
