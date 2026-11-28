import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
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
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import {
  getImageBytes,
  putImage,
  sha256Hex,
} from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  wholeDraftMutationSchema,
  type WholeDraftMutationResult,
} from "@traycer/protocol/host/drafts/contracts";
import type { DraftComposerHeadV11 } from "@traycer/protocol/persistence/draft/schemas";
import {
  pendingSandboxRecoveryDraftId,
  resumePendingSandboxMessageReturn,
  returnPendingSandboxMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import { handLandingSandboxSend } from "@/components/home/hooks/landing-sandbox-send-handoff";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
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
  mutate: vi.fn<(payload: unknown) => Promise<WholeDraftMutationResult>>(),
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
      if (method === "drafts.readBlob") return pool.read(payload);
      if (method !== "drafts.mutateWhole") throw new Error(method);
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
  it("returns the text and its annotations to that chat, names the chat, and removes the pending record", async () => {
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [ANNOTATION],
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
    expect(draft?.browserAnnotations).toEqual([ANNOTATION]);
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

async function ownWholeSend(): Promise<{ release: () => void; crop: string }> {
  const crop = await putImage(new Uint8Array([1, 2, 3]));
  const release = await ownedMessageSend({
    kind: "chat",
    parentId: null,
    placement: null,
    browserAnnotations: [
      { ...CANVAS_CARD, imageFileName: "crop.png", imageHash: crop },
    ],
  });
  return { release, crop };
}

describe("a new agent's whole-draft save", () => {
  it("replaces a clean projection when the acknowledged head has the same timestamp and a larger digest", async () => {
    const { release } = await ownWholeSend();
    let winningContent: JsonContent | undefined;
    pool.mutate.mockImplementationOnce(async (payload) => {
      const op = wholeDraftMutationSchema.parse(payload);
      if (op.kind !== "save") throw new Error("expected a whole save");
      const alternate = {
        ...op.head,
        portable: { ...op.head.portable, content: OCCUPIED_DOC },
      };
      if (!isJsonValue(op.head) || !isJsonValue(alternate))
        throw new Error("expected decoded JSON heads");
      const incomingSha = await webCryptoSha256Hex(
        utf8Bytes(canonicalJsonStringify(op.head)),
      );
      const alternateSha = await webCryptoSha256Hex(
        utf8Bytes(canonicalJsonStringify(alternate)),
      );
      const alternateWins = alternateSha > incomingSha;
      const lower = alternateWins ? op.head : alternate;
      const winner = alternateWins ? alternate : op.head;
      winningContent = winner.portable.content;
      expect(
        useLandingDraftStore.getState().installLandingDraft({
          id: op.draftId,
          wholeDraftAnnotations: lower.portable.annotations,
          wholeDraftHeadSha256: alternateWins ? incomingSha : alternateSha,
          content: lower.portable.content,
          selection: null,
          lastTouchedAt: lower.lastTouchedAt,
          settings: null,
          composerMode: "chat",
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          closed: true,
          returnedSandbox: null,
          namedHostId: null,
          durability: "saved",
        }),
      ).toBe(true);
      return alternateWins
        ? { kind: "saved", draftId: op.draftId, outcome: "kept", head: winner }
        : { kind: "saved", draftId: op.draftId, outcome: "written" };
    });
    try {
      expect(
        await returnPendingSandboxMessage(SEND_ID, true, true, undefined),
      ).toEqual({
        kind: "landing-draft",
        draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      });
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        { content: winningContent },
      ]);
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    } finally {
      release();
    }
  });

  it("replays its sealed head after a lost receipt and restart, and installs the pool's newer winner", async () => {
    const { release, crop } = await ownWholeSend();
    const recoveryId = pendingSandboxRecoveryDraftId(SEND_ID);
    let committed: DraftComposerHeadV11 | null = null;
    pool.mutate.mockImplementationOnce((payload) => {
      const op = wholeDraftMutationSchema.parse(payload);
      if (op.kind !== "save") throw new Error("expected a save");
      expect(op.draftId).toBe(recoveryId);
      expect(landingLiveImageRootHashes()).toContain(crop);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID].returnRequested
          ?.save,
      ).toEqual({
        draftId: op.draftId,
        head: op.head,
      });
      committed = op.head;
      return Promise.reject(new Error("reply lost"));
    });
    expect(
      await returnPendingSandboxMessage(SEND_ID, true, true, undefined),
    ).toEqual({
      kind: "none",
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(landingLiveImageRootHashes()).toContain(crop);
    await restartPendingReturn(SEND_ID);
    const editedCrop = await sha256Hex(new Uint8Array([4, 5, 6]));
    pool.read.mockResolvedValueOnce({ ok: true, bytesBase64: "BAUG" });
    pool.mutate.mockImplementationOnce((payload) => {
      const op = wholeDraftMutationSchema.parse(payload);
      if (op.kind !== "save" || committed === null)
        throw new Error("expected a replay");
      expect(op.head).toEqual(committed);
      expect(op.draftId).toBe(recoveryId);
      return Promise.resolve({
        kind: "saved",
        draftId: op.draftId,
        outcome: "kept",
        head: {
          ...op.head,
          lastTouchedAt: op.head.lastTouchedAt + 1,
          portable: {
            ...op.head.portable,
            content: OCCUPIED_DOC,
            blobHashes: [editedCrop],
            annotations: [
              {
                ...CANVAS_CARD,
                imageFileName: "edited-crop.png",
                imageHash: editedCrop,
              },
            ],
          },
        },
      });
    });
    expect(await resumePendingSandboxMessageReturn(SEND_ID)).toEqual({
      kind: "landing-draft",
      draftId: recoveryId,
    });
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      {
        id: recoveryId,
        content: OCCUPIED_DOC,
        closed: true,
        wholeDraftAnnotations: [{ imageHash: editedCrop }],
      },
    ]);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(pool.read).toHaveBeenCalledExactlyOnceWith({ sha256: editedCrop });
    expect(Array.from((await getImageBytes(editedCrop)) ?? [])).toEqual([
      4, 5, 6,
    ]);
    expect(landingLiveImageRootHashes()).toContain(editedCrop);
    useAuthStore.getState().setSignedOut();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    release();
  });

  it.each(["CHAT_PUBLICATION_STALE_AUTHORITY", "NOT_FOUND"] as const)(
    "uploads its crop again after %s and clears the pending send only after the same save is acknowledged",
    async (code) => {
      const { release, crop } = await ownWholeSend();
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

  it("saves a web tab's message with a file node whole, never locally", async () => {
    setMobileApp(false);
    const release = await ownedChatSend();
    pool.method = false;

    expect(
      await returnPendingSandboxMessage(SEND_ID, false, true, undefined),
    ).toEqual({
      kind: "none",
    });
    expect(pool.mutate).not.toHaveBeenCalled();
    expect(handoff).not.toHaveBeenCalled();
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested,
    ).toMatchObject({
      wholeDraft: true,
    });
    pool.method = true;
    expect(await resumePendingSandboxMessageReturn(SEND_ID)).toMatchObject({
      kind: "landing-draft",
    });
    expect(pool.mutate).toHaveBeenCalledTimes(1);
    expect(handoff).not.toHaveBeenCalled();
    release();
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
      await returnPendingSandboxMessage(handed.id, false, true, undefined),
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
