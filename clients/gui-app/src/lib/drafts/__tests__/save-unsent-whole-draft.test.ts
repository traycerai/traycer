import { serializeDraftHeadDocumentV11 } from "@traycer/protocol/persistence/draft/document";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { installAcknowledgedWholeDraft } from "../save-unsent-whole-draft";
import {
  pendingWholeDraftAcceptances,
  recordWholeDraftAcceptance,
  settleWholeDraftAcceptance,
  submittedWholeDraftWitness,
} from "../landing-draft-retirement";
import {
  deleteWholeLandingDraft,
  flushWholeLandingDrafts,
} from "../whole-landing-draft-mirror";
import {
  LANDING_DRAFT_PERSIST_KEY,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextType } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  browserAnnotationRecordSchema,
  canvasAnnotationRecordSchema,
} from "@traycer/protocol/persistence/epic/schemas";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  pendingSend,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import { NO_DRAFT_IMAGE_BYTE_TARGET } from "@/lib/drafts/resolve-draft-image-bytes";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  prepareUnsentWholeDraft,
  saveUnsentWholeDraft,
} from "../save-unsent-whole-draft";

const boundary = vi.hoisted(() => ({
  request: vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  putDraftBlobs:
    vi.fn<
      (
        hostId: string,
        client: unknown,
        hashes: ReadonlyArray<string>,
        userId: string,
      ) => Promise<ReadonlyArray<string>>
    >(),
  putImageBytesAtHash:
    vi.fn<(hash: string, bytes: ImageBytes) => Promise<boolean>>(),
  resolveDraftImageBytes:
    vi.fn<(hash: string, source: unknown) => Promise<Uint8Array | null>>(),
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
vi.mock("@/lib/host/binding-host-client", () => ({
  resolvePoolTierHostClient: () => ({ request: boundary.request }),
}));
vi.mock("@/lib/host/read-negotiated-method-version", () => ({
  readNegotiatedMethodVersion: () => ({ major: 1, minor: 0 }),
}));
vi.mock("@/lib/drafts/draft-blob-transport", async (load) => ({
  ...(await load<typeof import("@/lib/drafts/draft-blob-transport")>()),
  putDraftBlobs: boundary.putDraftBlobs,
}));
vi.mock("@/lib/composer/landing-image-store", async (load) => ({
  ...(await load<typeof import("@/lib/composer/landing-image-store")>()),
  putImageBytesAtHash: boundary.putImageBytesAtHash,
}));
vi.mock("@/lib/drafts/resolve-draft-image-bytes", async (load) => ({
  ...(await load<typeof import("@/lib/drafts/resolve-draft-image-bytes")>()),
  resolveDraftImageBytes: boundary.resolveDraftImageBytes,
}));

const DRAFT_ID = "draft-1";
const INLINE_HASH = "a".repeat(64);
const SHARED_HASH = "b".repeat(64);
const CROP_HASH = "c".repeat(64);
const BYTES = new Uint8Array([1, 2, 3]);

function image(id: string, hash: string): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id,
      fileName: `${id}.png`,
      hash,
      mimeType: "image/png",
      size: 3,
    },
  };
}

const CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "see " },
        { type: "fileAttachment", attrs: { fileName: "report.pdf" } },
        { type: "text", text: " and " },
        {
          type: "mention",
          attrs: {
            contextType: ContextType.File,
            label: "app.ts",
            path: "/other-machine/src/app.ts",
          },
        },
        { type: "text", text: " then " },
        {
          type: "slashCommand",
          attrs: { commandName: "review", path: "/other-machine/review.md" },
        },
        image("inline", INLINE_HASH),
        image("shared", SHARED_HASH),
      ],
    },
  ],
};

const PORTABLE_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "see " },
        { type: "text", text: "report.pdf" },
        { type: "text", text: " and " },
        { type: "text", text: "app.ts" },
        { type: "text", text: " then " },
        { type: "text", text: "/review" },
        image("inline", INLINE_HASH),
        image("shared", SHARED_HASH),
      ],
    },
  ],
};

const COMMON = {
  kind: "browser-annotation",
  capturedAt: 1,
  comment: "note",
  counts: { elements: 0, regions: 0, strokes: 0 },
  elements: [],
};
const ANNOTATIONS: ReadonlyArray<BrowserAnnotationRecord> = [
  canvasAnnotationRecordSchema.parse({
    ...COMMON,
    annotationId: "ann-canvas",
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    imageFileName: "canvas-selection.png",
    imageHash: SHARED_HASH,
  }),
  browserAnnotationRecordSchema.parse({
    ...COMMON,
    annotationId: "ann-browser",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example",
    imageFileName: "browser-annotation-ann-browser.png",
    imageHash: CROP_HASH,
  }),
];

const MESSAGE_SEND = pendingSend({
  content: CONTENT,
  request: {
    kind: "message",
    chatId: "chat-1",
    browserAnnotations: ANNOTATIONS,
  },
});

const always = (): boolean => true;

async function save(send: PendingSandboxSend, stillCurrent: () => boolean) {
  const head = await prepareUnsentWholeDraft(
    send,
    NO_DRAFT_IMAGE_BYTE_TARGET,
    1_000,
    { stillCurrent, rootInlineImages: always },
  );
  if (head === null) return null;
  return saveUnsentWholeDraft(
    { draftId: DRAFT_ID, head },
    send.userId,
    stillCurrent,
  );
}

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  boundary.request.mockReset();
  boundary.request.mockResolvedValue({
    kind: "saved",
    draftId: DRAFT_ID,
    outcome: "written",
  });
  boundary.putDraftBlobs.mockReset();
  boundary.putDraftBlobs.mockImplementation((_host, _client, hashes) =>
    Promise.resolve(hashes),
  );
  boundary.putImageBytesAtHash.mockReset();
  boundary.putImageBytesAtHash.mockResolvedValue(true);
  boundary.resolveDraftImageBytes.mockReset();
  boundary.resolveDraftImageBytes.mockResolvedValue(BYTES);
});

describe("saveUnsentWholeDraft", () => {
  it("saves the exact head: dead machine references stay as words in place, cards keep their order, blob hashes are the deduplicated union", async () => {
    const result = await save(MESSAGE_SEND, always);
    expect(result?.outcome).toBe("written");
    const head = result?.head;

    expect(head?.portable.content).toEqual(PORTABLE_CONTENT);
    expect(head?.portable.annotations.map((a) => a.annotationId)).toEqual([
      "ann-canvas",
      "ann-browser",
    ]);
    expect(head?.portable.runSettings).toMatchObject({
      harnessId: PICKED_SETTINGS.harnessId,
      model: PICKED_SETTINGS.model,
    });
    const expectedHashes = [INLINE_HASH, SHARED_HASH, CROP_HASH];
    expect(head?.portable.blobHashes).toEqual(expectedHashes);
    expect(boundary.putDraftBlobs.mock.calls[0]?.[2]).toEqual(expectedHashes);
    expect(
      boundary.putImageBytesAtHash.mock.calls.map((call) => call[0]),
    ).toEqual(expectedHashes);
    expect(boundary.request).toHaveBeenCalledExactlyOnceWith(
      "drafts.mutateWhole",
      { kind: "save", draftId: DRAFT_ID, head },
    );
  });

  it.each([
    ["chat", { kind: "chat", parentId: null, placement: null }, true],
    ["terminal", { kind: "terminal" }, false],
  ] as const)("a %s request is saved: %s", async (_name, request, saved) => {
    const result = await save(
      pendingSend({ content: CONTENT, request }),
      always,
    );
    expect(result !== null).toBe(saved);
    expect(boundary.request).toHaveBeenCalledTimes(saved ? 1 : 0);
  });

  it("a blob that cannot be had or stored stops before the host is asked to save", async () => {
    boundary.resolveDraftImageBytes.mockImplementation((hash) =>
      Promise.resolve(hash === CROP_HASH ? null : BYTES),
    );
    expect(await save(MESSAGE_SEND, always)).toBeNull();

    boundary.resolveDraftImageBytes.mockResolvedValue(BYTES);
    boundary.putDraftBlobs.mockImplementation((_host, _client, hashes) =>
      Promise.resolve(hashes.slice(1)),
    );
    expect(await save(MESSAGE_SEND, always)).toBeNull();

    expect(boundary.request).not.toHaveBeenCalled();
  });

  it("an acknowledgement for anything but this saved draft is not a save", async () => {
    boundary.request.mockResolvedValue({
      kind: "saved",
      draftId: "other",
      outcome: "written",
    });
    expect(await save(MESSAGE_SEND, always)).toBeNull();

    boundary.request.mockResolvedValue({ kind: "conflict" });
    expect(await save(MESSAGE_SEND, always)).toBeNull();
  });

  it("losing the current attempt while blobs upload stops the save", async () => {
    let current = true;
    boundary.putDraftBlobs.mockImplementation((_host, _client, hashes) => {
      current = false;
      return Promise.resolve(hashes);
    });

    expect(await save(MESSAGE_SEND, () => current)).toBeNull();
    expect(boundary.request).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

it("edits and explicitly deletes a whole draft through the pool while its published image is cold", async () => {
  const draftId = "7c7624a3-e400-4d6a-ab20-a0848508eb09";
  const userId = "pool-draft-owner";
  const scopeId = "scp_TESTDRAFTSSCOPEID000001";
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
  const base = await prepareUnsentWholeDraft(
    MESSAGE_SEND,
    NO_DRAFT_IMAGE_BYTE_TARGET,
    1_000,
    { stillCurrent: always, rootInlineImages: always },
  );
  if (base === null) throw new Error("whole draft was not prepared");
  const stored = serializeDraftHeadDocumentV11({
    ...base,
    operationId: "2b5fb79d-c41b-437f-804a-0f505138820f",
    requestSha256: "ab".repeat(32),
  });
  const sha256 = await webCryptoSha256Hex(utf8Bytes(stored));
  expect(
    installAcknowledgedWholeDraft(draftId, base, {
      sha256,
      settings: null,
      scopeId,
    }),
  ).toBe(true);
  const edited: JsonContent = {
    ...base.portable.content,
    content: [
      ...(base.portable.content.content ?? []),
      {
        type: "paragraph",
        content: [{ type: "text", text: "edited offline" }],
      },
    ],
  };
  useLandingDraftStore.getState().setDraftContent(draftId, edited, null);
  boundary.request.mockRejectedValueOnce(new Error("pool disconnected"));
  expect(
    await flushWholeLandingDrafts(
      () => scopeId,
      null,
      () => undefined,
      () => undefined,
    ),
  ).toEqual([draftId]);
  const beforeRestart = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (beforeRestart === undefined)
    throw new Error("dirty whole draft is missing");
  const snapshot = localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  if (snapshot === null) throw new Error("dirty whole draft was not persisted");
  useLandingDraftStore.setState({ drafts: [] });
  localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, snapshot);
  await useLandingDraftStore.persist.rehydrate();
  const restored = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  expect(restored?.content).toEqual(edited);
  expect(restored?.lastTouchedAt).toBe(beforeRestart.lastTouchedAt);

  boundary.request.mockImplementation((method, params) => {
    if (method === "epic.resolveCloudChatHead") {
      expect(params).toEqual({
        taskId: scopeId,
        chatId: draftId,
        ownerUserId: userId,
      });
      return Promise.resolve({
        outcome: { status: "ok", head: stored, headSha256: sha256 },
      });
    }
    return Promise.resolve({ kind: "saved", draftId, outcome: "written" });
  });

  expect(
    await flushWholeLandingDrafts(
      () => scopeId,
      null,
      () => undefined,
      () => undefined,
    ),
  ).toEqual([]);
  const sent = boundary.request.mock.lastCall;
  expect(sent?.[0]).toBe("drafts.mutateWhole");
  expect(sent?.[1]).toMatchObject({
    kind: "save",
    draftId,
    head: {
      lastTouchedAt: beforeRestart.lastTouchedAt,
      hostLocal: { hostId: POOL_HOST_ID, workspace: null },
      portable: {
        content: edited,
        annotations: base.portable.annotations,
        blobHashes: base.portable.blobHashes,
      },
    },
  });
  expect(boundary.putDraftBlobs.mock.calls.at(-1)?.[2]).toEqual([]);
  expect(
    JSON.parse(localStorage.getItem(LANDING_DRAFT_PERSIST_KEY) ?? "{}"),
  ).toMatchObject({
    state: { wholeDraftEdits: [] },
  });
  boundary.request.mockResolvedValueOnce({ kind: "deleted", draftId });
  expect(await deleteWholeLandingDraft(draftId)).toBe(true);
  expect(boundary.request).toHaveBeenLastCalledWith("drafts.mutateWhole", {
    kind: "delete",
    draftId,
  });
  expect(useLandingDraftStore.getState().drafts).toEqual([]);
});

it("keeps the edited text local when an acknowledged deletion proves the whole id is dead", async () => {
  const draftId = "8d9d3f2e-e6e3-41c7-be38-643415080a73";
  const userId = "pool-draft-owner";
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
  const base = await prepareUnsentWholeDraft(
    MESSAGE_SEND,
    NO_DRAFT_IMAGE_BYTE_TARGET,
    1_000,
    { stillCurrent: always, rootInlineImages: always },
  );
  if (base === null) throw new Error("whole draft was not prepared");
  expect(
    installAcknowledgedWholeDraft(draftId, base, {
      sha256: "dd".repeat(32),
      settings: null,
      scopeId: undefined,
    }),
  ).toBe(true);
  const row = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (row === undefined) throw new Error("whole projection was not installed");
  expect(
    recordWholeDraftAcceptance({
      draftId,
      userId,
      actionId: "sent-by-another-window",
      witness: submittedWholeDraftWitness(row),
      localHeadDiffers: false,
    }),
  ).toBe(true);
  const receipt = pendingWholeDraftAcceptances(userId, draftId)[0];
  settleWholeDraftAcceptance(receipt, "deleted");
  const edited: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "new local text" }],
      },
    ],
  };
  useLandingDraftStore.getState().setDraftContent(draftId, edited, null);

  expect(
    await flushWholeLandingDrafts(
      () => "scp_TESTDRAFTSSCOPEID000001",
      null,
      () => undefined,
      () => undefined,
    ),
  ).toEqual([]);
  expect(boundary.request).not.toHaveBeenCalled();
  expect(
    useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId),
  ).toMatchObject({ content: edited, wholeDraftDeleted: true });
  useLandingDraftStore.getState().dropLocalMirror(draftId);
});
