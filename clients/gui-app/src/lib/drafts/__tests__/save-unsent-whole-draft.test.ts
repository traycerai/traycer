import { afterEach, expect, it, vi } from "vitest";
import { v4 as uuidv4 } from "uuid";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  wholeDraftMutationSchema,
  type WholeDraftMutation,
} from "@traycer/protocol/host/drafts/contracts";
import { wholeDraftCard } from "./whole-draft-card";
import { draftComposerHeadSchemaV11 } from "@traycer/protocol/persistence/draft/schemas";
import {
  DRAFT_HEAD_DIALECT,
  DRAFT_HEAD_SCHEMA_VERSION_V11,
} from "@traycer/protocol/persistence/draft/version";
import { persistKey } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { getAppHostClientSnapshot } from "@/lib/host/runtime";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  collectUnadoptedLandingDrafts,
  emptyLandingDraftWorkspaceSnapshot,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import {
  startImageWrite,
  sha256Hex,
  getImageBytes,
} from "@/lib/composer/landing-image-store";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { resetDraftBlobTransportForTests } from "../draft-blob-transport";
import { resetLandingDraftRetirementsForTests } from "../landing-draft-retirement";
import {
  installPoolWholeDraft,
  reconcilePoolWholeDrafts,
  watchWholeDrafts,
} from "../save-unsent-whole-draft";

const transport = vi.hoisted(() => ({
  request: vi.fn<(method: string, body: unknown) => Promise<unknown>>(),
  requestWithOptions:
    vi.fn<(method: string, body: unknown) => Promise<unknown>>(),
  available: false,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => ({
    ...(await original<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({
      pool: transport.available ? {} : null,
    }),
  }),
);
vi.mock("@/lib/host/read-negotiated-method-version", async (original) => ({
  ...(await original<
    typeof import("@/lib/host/read-negotiated-method-version")
  >()),
  readNegotiatedMethodVersion: (host: string, method: string) =>
    host === "pool" && method === "drafts.mutateWhole"
      ? { major: 1, minor: 0 }
      : null,
}));
vi.mock("@/lib/host/runtime", async (original) => ({
  ...(await original<typeof import("@/lib/host/runtime")>()),
  getAppHostClientSnapshot: () => ({
    createRequesterForHostId: (host: string) => {
      if (host !== "pool") throw new Error("Expected pool requester");
      return transport;
    },
  }),
}));

const previousAuth = useAuthStore.getState();
afterEach(() => {
  resetLandingDraftsForTests();
  resetLandingDraftRetirementsForTests();
  resetDraftBlobTransportForTests();
  useAuthStore.setState(previousAuth, true);
  transport.available = false;
  vi.resetAllMocks();
  localStorage.clear();
});

function prepareLocalDraft() {
  installFreshIndexedDb();
  const owner = uuidv4();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: owner, username: owner },
  });
  const content = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Keep the title" }],
      },
    ],
  };
  const row = {
    content,
    selection: null,
    settings: null,
    lastTouchedAt: 1,
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    durability: "saved" as const,
  };
  return { owner, row };
}

it("resumes a local recovery through the pool, restores a verified crop on another device and retires the sent row", async () => {
  const { owner, row } = prepareLocalDraft();
  const { content } = row;
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 4, 5, 6]);
  const hash = await putAndEnd(startImageWrite(), bytes);
  const card = wholeDraftCard(hash);
  const draftId = uuidv4();
  const ordinaryId = uuidv4();
  const store = useLandingDraftStore.getState();
  store.installLandingDraft({ ...row, id: ordinaryId });
  store.installLandingDraft({
    ...row,
    id: draftId,
    wholeDraftOwnerId: owner,
    wholeDraftAnnotations: [card],
  });
  await useLandingDraftStore.persist.rehydrate();
  expect(collectUnadoptedLandingDrafts().map((draft) => draft.id)).toEqual([
    ordinaryId,
  ]);
  const mutations: WholeDraftMutation[] = [];
  const calls: string[] = [];
  transport.requestWithOptions.mockImplementation((method, body) => {
    calls.push(method);
    if (method === "drafts.putBlob") {
      expect(body).toEqual({ sha256: hash, bytesBase64: bytesToBase64(bytes) });
      return Promise.resolve({ ok: true });
    }
    return Promise.resolve({ ok: true, bytesBase64: bytesToBase64(bytes) });
  });
  transport.request.mockImplementation((method, body) => {
    calls.push(method);
    const mutation = wholeDraftMutationSchema.parse(body);
    mutations.push(mutation);
    return Promise.resolve(
      mutation.kind === "save"
        ? { kind: "saved", draftId, outcome: "written" }
        : { kind: "deleted", draftId },
    );
  });
  const stop = watchWholeDrafts();
  try {
    transport.available = true;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(mutations).toHaveLength(1));
    const saved = mutations[0];
    expect(calls).toEqual(["drafts.putBlob", "drafts.mutateWhole"]);
    if (saved.kind !== "save") throw new Error("Missing whole draft save");
    expect(saved.draftId).toBe(draftId);
    expect(saved.head.hostLocal.hostId).toBe(POOL_HOST_ID);
    expect(saved.head.portable).toMatchObject({
      annotations: [card],
      content,
      blobHashes: [hash],
    });
    const surface = getAppHostClientSnapshot();
    if (surface === null) throw new Error("Expected a host client");
    const remote = {
      poolClient: resolvePoolTierHostClient(surface),
      draftId,
      head: saved.head,
      answeredStamp: null,
      owner,
      signal: new AbortController().signal,
      stillCurrent: () => true,
    };
    await installPoolWholeDraft({
      ...remote,
      draftId: ordinaryId,
      head: { ...saved.head, lastTouchedAt: 2 },
    });
    const ordinary = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === ordinaryId);
    expect(ordinary?.wholeDraftAnnotations).toBeUndefined();
    expect(ordinary?.content).toEqual(content);
    resetLandingDraftsForTests();
    transport.requestWithOptions.mockResolvedValueOnce({
      ok: true,
      bytesBase64: bytesToBase64(bytes.slice(0, -1)),
    });
    await expect(installPoolWholeDraft(remote)).rejects.toThrow();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    await installPoolWholeDraft(remote);
    expect(calls.at(-1)).toBe("drafts.readBlob");
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { id: draftId, wholeDraftAnnotations: [card], content, closed: true },
    ]);
    expect(await getImageBytes(hash)).toEqual(bytes);
    // A directory that left before publication cannot remove the new copy.
    const otherId = uuidv4();
    await installPoolWholeDraft({ ...remote, draftId: otherId });
    const listing = new Map([[otherId, new Set([POOL_HOST_ID])]]);
    reconcilePoolWholeDrafts(listing, 2);
    reconcilePoolWholeDrafts(new Map(), 1);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
    reconcilePoolWholeDrafts(new Map(), 3);
    expect(useLandingDraftStore.getState().drafts.map((row) => row.id)).toEqual(
      [draftId],
    );
    useLandingDraftStore.getState().deleteDraft(draftId);
    await vi.waitFor(() =>
      expect(mutations.slice(1)).toEqual([{ kind: "delete", draftId }]),
    );
  } finally {
    stop();
  }
});

it("retries a kept head after one failed crop read without delaying later saves or a delete", async () => {
  const { owner, row } = prepareLocalDraft();
  const local = wholeDraftCard(null);
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 12]);
  const hash = await sha256Hex(bytes);
  const remote = wholeDraftCard(hash);
  const draftId = uuidv4();
  const laterId = uuidv4();
  const retiredId = uuidv4();
  const store = useLandingDraftStore.getState();
  const install = (id: string) =>
    store.installLandingDraft({
      ...row,
      id,
      wholeDraftOwnerId: owner,
      wholeDraftAnnotations: [local],
    });
  const events: string[] = [];
  transport.available = true;
  transport.request.mockImplementation((_method, body) => {
    const mutation = wholeDraftMutationSchema.parse(body);
    const id = mutation.draftId;
    events.push(mutation.kind + id);
    if (mutation.kind === "delete")
      return Promise.resolve({ kind: "deleted", draftId: id });
    if (id !== draftId)
      return Promise.resolve({
        kind: "saved",
        draftId: id,
        outcome: "written",
      });
    return Promise.resolve({
      kind: "saved",
      draftId,
      outcome: "kept",
      head: {
        ...mutation.head,
        lastTouchedAt: 2,
        portable: {
          ...mutation.head.portable,
          annotations: [remote],
          blobHashes: [hash],
        },
      },
    });
  });
  transport.requestWithOptions
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValue({ ok: true, bytesBase64: bytesToBase64(bytes) });
  install(retiredId);
  const stop = watchWholeDrafts();
  try {
    await vi.waitFor(() => expect(events).toEqual(["save" + retiredId]));
    store.deleteDraft(retiredId);
    install(draftId);
    install(laterId);
    await vi.waitFor(() =>
      expect(events).toEqual([
        "save" + retiredId,
        "save" + draftId,
        "save" + laterId,
        "delete" + retiredId,
      ]),
    );
    const current = () =>
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
    expect(current()?.wholeDraftAnnotations).toEqual([local]);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() =>
      expect(current()?.wholeDraftAnnotations).toEqual([remote]),
    );
    expect(events.slice(4)).toEqual(["save" + draftId]);
    expect(await getImageBytes(hash)).toEqual(bytes);
  } finally {
    stop();
  }
});

it("continues deleting other retired drafts and retries only the failed delete", async () => {
  const { owner, row } = prepareLocalDraft();
  const store = useLandingDraftStore.getState();
  const ids = [uuidv4(), uuidv4()];
  for (const id of ids) {
    store.installLandingDraft({
      ...row,
      id,
      wholeDraftOwnerId: owner,
      wholeDraftAnnotations: [wholeDraftCard(null)],
    });
  }
  const saved: string[] = [];
  const deleted: string[] = [];
  transport.available = true;
  transport.request.mockImplementation((_method, body) => {
    const { kind, draftId } = wholeDraftMutationSchema.parse(body);
    if (kind === "save") {
      saved.push(draftId);
      return Promise.resolve({ kind: "saved", draftId, outcome: "written" });
    }
    deleted.push(draftId);
    if (deleted.length === 1) return Promise.reject(new Error("Unavailable"));
    return Promise.resolve({ kind: "deleted", draftId });
  });
  const stop = watchWholeDrafts();
  try {
    await vi.waitFor(() => expect(saved).toEqual(ids));
    for (const id of ids) store.deleteDraft(id);
    await vi.waitFor(() => expect(new Set(deleted)).toEqual(new Set(ids)));
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(deleted).toHaveLength(3));
    expect(deleted[2]).toBe(deleted[0]);
  } finally {
    stop();
  }
});

it("leaves a draft whose receipt cannot be read as it is, and still removes another draft the pool stopped listing", async () => {
  const { owner, row } = prepareLocalDraft();
  const unreadableId = uuidv4();
  const listedId = uuidv4();
  const card = wholeDraftCard(null);
  useLandingDraftStore.getState().installLandingDraft({
    ...row,
    id: unreadableId,
    wholeDraftOwnerId: owner,
    wholeDraftAnnotations: [card],
  });
  localStorage.setItem(
    recordMapStorageKey(persistKey("whole-draft-receipts"), unreadableId),
    "{",
  );
  const head = draftComposerHeadSchemaV11.parse({
    dialect: DRAFT_HEAD_DIALECT,
    schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
    kind: "draft",
    surfaceKind: "landing",
    lastTouchedAt: 2,
    target: { epicId: null, chatId: null, blockId: null },
    hostLocal: { hostId: POOL_HOST_ID, workspace: null },
    portable: {
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Remote" }] },
        ],
      },
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: true,
      annotations: [card],
    },
  });
  const surface = getAppHostClientSnapshot();
  if (surface === null) throw new Error("Expected a host client");
  const remote = {
    poolClient: resolvePoolTierHostClient(surface),
    head,
    answeredStamp: null,
    owner,
    signal: new AbortController().signal,
    stillCurrent: () => true,
  };
  expect(await installPoolWholeDraft({ ...remote, draftId: listedId })).toBe(
    "installed",
  );

  expect(
    await installPoolWholeDraft({ ...remote, draftId: unreadableId }),
  ).toBe("refused");
  reconcilePoolWholeDrafts(
    new Map([
      [unreadableId, new Set([POOL_HOST_ID])],
      [listedId, new Set([POOL_HOST_ID])],
    ]),
    1,
  );
  reconcilePoolWholeDrafts(new Map(), 2);

  expect(useLandingDraftStore.getState().drafts).toMatchObject([
    { id: unreadableId, content: row.content },
  ]);
});

it.each([
  { reply: "accepted", lost: false },
  { reply: "lost", lost: true },
])(
  "saves an undo made while this device's save was in flight ($reply), and does not bring the overtaken save back",
  async ({ lost }) => {
    const { owner, row } = prepareLocalDraft();
    const draftId = uuidv4();
    const store = useLandingDraftStore.getState();
    store.installLandingDraft({
      ...row,
      id: draftId,
      wholeDraftOwnerId: owner,
      wholeDraftAnnotations: [wholeDraftCard(null)],
    });
    const saves: Extract<WholeDraftMutation, { kind: "save" }>[] = [];
    const replies: Array<() => void> = [];
    transport.available = true;
    transport.request.mockImplementation((_method, body) => {
      const mutation = wholeDraftMutationSchema.parse(body);
      if (mutation.kind !== "save")
        return Promise.resolve({ kind: "deleted", draftId });
      saves.push(mutation);
      const reply = { kind: "saved", draftId, outcome: "written" };
      if (saves.length !== 2) return Promise.resolve(reply);
      return new Promise((resolve, reject) => {
        replies.push(() =>
          lost ? reject(new Error("Reply lost")) : resolve(reply),
        );
      });
    });
    const stop = watchWholeDrafts();
    try {
      await vi.waitFor(() => expect(saves).toHaveLength(1));
      const typed = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "S2" }] },
        ],
      };
      store.setDraftContent(draftId, typed, null);
      window.dispatchEvent(new Event("online"));
      await vi.waitFor(() => expect(replies).toHaveLength(1));
      store.setDraftContent(draftId, row.content, null);
      replies[0]();

      window.dispatchEvent(new Event("online"));
      await vi.waitFor(() => expect(saves).toHaveLength(3));
      expect(saves[2].head.portable.content).toEqual(row.content);

      const surface = getAppHostClientSnapshot();
      if (surface === null) throw new Error("Expected a host client");
      expect(
        await installPoolWholeDraft({
          poolClient: resolvePoolTierHostClient(surface),
          draftId,
          head: saves[1].head,
          answeredStamp: null,
          owner,
          signal: new AbortController().signal,
          stillCurrent: () => true,
        }),
      ).toBe("refused");
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.content,
      ).toEqual(row.content);
    } finally {
      stop();
    }
  },
);
