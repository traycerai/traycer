import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import {
  COMPOSER_DRAFTS_KEY,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  pendingSandboxRecoveryDraftId,
  resumePendingSandboxMessageReturn,
  returnPendingSandboxMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { MESSAGE_CONTENT, pendingSend } from "./pending-send-fixtures";

const ADDRESS = { epicId: "epic-1", chatId: "existing-chat" };
const SEND_ID = "send-1";
const OWNER = "user-1";
const STAMPED = stampDraftKey(OWNER, chatDraftKey(ADDRESS));
const ROW_KEY = phoneDraftRowKey(COMPOSER_DRAFTS_KEY, OWNER, "drafts", STAMPED);
const ACTIVE_KEY = phoneDraftRowKey(
  COMPOSER_DRAFTS_KEY,
  OWNER,
  "pending",
  "active",
);
const CONFLICT_KEY = phoneDraftRowKey(
  COMPOSER_DRAFTS_KEY,
  OWNER,
  "conflict",
  STAMPED,
);
const SIBLING_DOC = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph" as const,
      content: [{ type: "text" as const, text: "sibling tab's text" }],
    },
  ],
};

const CANVAS = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-ann",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "canvas note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

let locks: FakeWebLocks;

function draft() {
  return useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];
}

function signInAsOwner(auth: typeof useAuthStore): void {
  auth
    .getState()
    .setSignedIn(
      { userId: OWNER, userName: "U", email: "u@example.com" },
      { userId: OWNER, username: "U" },
      [],
    );
}

// Queue behind the owner writes without releasing the held send reservation.
const settled = (): Promise<void> => requireAccountStorageLock(() => undefined);

function expectSavedText(content: typeof MESSAGE_CONTENT): void {
  const raw = localStorage.getItem(ROW_KEY);
  if (raw === null) throw new Error("Missing owner draft");
  const parsed: unknown = JSON.parse(raw);
  expect(parsed).toMatchObject({
    state: { drafts: { [STAMPED]: { content } } },
  });
}

function expectConflict(id: string, content: typeof MESSAGE_CONTENT): void {
  const raw = localStorage.getItem(CONFLICT_KEY);
  if (raw === null) throw new Error("Missing owner conflict");
  const held: unknown = JSON.parse(raw);
  if (!isRecord(held)) throw new Error("Unreadable owner conflict");
  expect(Object.keys(held)).toEqual([id]);
  const row = held[id];
  if (!isRecord(row)) throw new Error("Unreadable conflict draft");
  expect(row.draftId).toBe(id);
  expect(row.content).toEqual(content);
}

// A rehydrate alone keeps the editor's unsaved writes. End its lifetime first.
async function restart(): Promise<void> {
  useAuthStore.getState().setSignedOut();
  signInAsOwner(useAuthStore);
  await settled();
  await useComposerDraftStore.persist.rehydrate();
  await usePendingSandboxSendStore.persist.rehydrate();
}

/** A second module graph shares storage without refreshing the first editor. */
async function openSiblingTab() {
  vi.resetModules();
  const siblingAuth = await import("@/stores/auth/auth-store");
  signInAsOwner(siblingAuth.useAuthStore);
  const { useComposerDraftStore: sibling } =
    await import("@/stores/composer/composer-draft-store");
  await sibling.persist.rehydrate();
  return sibling;
}

async function editInSiblingTab() {
  const sibling = await openSiblingTab();
  sibling.getState().replaceDraft(ADDRESS, SIBLING_DOC, null);
  await settled();
  return sibling;
}

function consumeDraft(store: typeof useComposerDraftStore): void {
  const id = store.getState().drafts[chatDraftKey(ADDRESS)]?.draftId;
  if (!id) throw new Error("Missing submitted draft");
  // Clearing the editor alone leaves its identity in the slot.
  store.getState().clearDraft(ADDRESS);
  store.getState().fenceAndDetachSubmittedDraft(ADDRESS, id, null);
}

function holdOwnedMessage(): Promise<() => void> {
  return holdOwnedRequest({ kind: "message", chatId: ADDRESS.chatId });
}

async function holdOwnedRequest(
  request: Parameters<typeof pendingSend>[0]["request"],
): Promise<() => void> {
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: SEND_ID,
      request,
    }),
  );
  const owner = holdPendingSandboxSendOwnership(SEND_ID);
  expect(await owner.ready).toBe(true);
  return owner.release;
}

function refuseStorage(bucket: "private" | "shared" | "conflict") {
  const session = sessionStorage.setItem.bind(sessionStorage);
  const local = localStorage.setItem.bind(localStorage);
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    const privateWrite = this === sessionStorage;
    if (
      (privateWrite && bucket === "private") ||
      (!privateWrite && bucket === "shared" && key === ACTIVE_KEY) ||
      (!privateWrite && bucket === "conflict" && key === CONFLICT_KEY)
    )
      throw new DOMException("full", "QuotaExceededError");
    (privateWrite ? session : local)(key, value);
  });
}

beforeEach(async () => {
  locks = installFakeWebLocks();
  localStorage.clear();
  sessionStorage.clear();
  signInAsOwner(useAuthStore);
  await settled();
  await useComposerDraftStore.persist.rehydrate();
  usePendingSandboxSendStore.setState({ sends: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.getState().setSignedOut();
  locks.releaseAll();
  locks.restore();
});

describe("returnPendingSandboxMessage into an existing chat's composer, when the browser cannot save", () => {
  it("keeps the send across sign-out after a refused journal append and returns the text once on retry", async () => {
    const release = await holdOwnedMessage();
    const quota = refuseStorage("shared");

    const refused = await returnPendingSandboxMessage(SEND_ID, false, true);
    await settled();

    expect(refused).toEqual({ kind: "none" });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(localStorage.getItem(ROW_KEY)).toBeNull();

    await restart();
    expect(draft()?.content ?? null).not.toEqual(MESSAGE_CONTENT);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();

    quota.mockRestore();
    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toMatchObject({
      kind: "chat",
      chatId: ADDRESS.chatId,
    });
    await settled();
    await useComposerDraftStore.persist.rehydrate();
    await usePendingSandboxSendStore.persist.rehydrate();

    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expectSavedText(MESSAGE_CONTENT);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("mirrors the returned message in a stale tab and recovers that tab's later edit once after submission", async () => {
    const release = await holdOwnedMessage();
    const sibling = await openSiblingTab();
    const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
    const siblingDraft = () => sibling.getState().drafts[chatDraftKey(ADDRESS)];
    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toMatchObject({ kind: "chat", chatId: ADDRESS.chatId });
    await settled();
    const returnedId = pendingSandboxRecoveryDraftId(`message:${SEND_ID}`);

    // Capture the local identity before the account grant reprojects the winner.
    expect(siblingDraft()).toBeUndefined();
    sibling.getState().replaceDraft(ADDRESS, SIBLING_DOC, null);
    const conflictId = siblingDraft()?.draftId;
    if (!conflictId) throw new Error("Missing sibling edit");
    expect(conflictId).not.toBe(returnedId);
    await settled();

    expectSavedText(MESSAGE_CONTENT);
    expect(siblingDraft()).toMatchObject({
      draftId: returnedId,
      content: MESSAGE_CONTENT,
    });
    mirror.bindComposerDraftHost(ADDRESS, "host-a");
    const dirty = mirror.collectDraftMirrorDirtyWrites("host-a");
    mirror.unbindComposerDraftHost(ADDRESS, "host-a");
    expect(dirty).toMatchObject([
      {
        write: {
          draftId: returnedId,
          kind: "chat-composer",
          target: ADDRESS,
          portable: { content: MESSAGE_CONTENT },
        },
      },
    ]);
    expectConflict(conflictId, SIBLING_DOC);

    consumeDraft(useComposerDraftStore);
    await settled();
    await sibling.persist.rehydrate();
    await settled();
    expect(siblingDraft()).toMatchObject({
      draftId: conflictId,
      content: SIBLING_DOC,
    });
    expect(localStorage.getItem(CONFLICT_KEY)).toBeNull();
    await restart();
    expect(draft()).toMatchObject({
      draftId: conflictId,
      content: SIBLING_DOC,
    });
    expect(localStorage.getItem(CONFLICT_KEY)).toBeNull();
    release();
  });

  it("retains the send after a successful journal append until its refused conflict write recovers", async () => {
    const release = await holdOwnedMessage();
    await editInSiblingTab();
    const failing = refuseStorage("conflict");

    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toEqual({ kind: "none" });
    await settled();

    const id = pendingSandboxRecoveryDraftId(`message:${SEND_ID}`);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(localStorage.getItem(ACTIVE_KEY)).toContain(id);
    expect(localStorage.getItem(CONFLICT_KEY)).toBeNull();
    expectSavedText(SIBLING_DOC);

    failing.mockRestore();
    await restart();
    expectConflict(id, MESSAGE_CONTENT);
    expect(localStorage.getItem(ACTIVE_KEY)).toBeNull();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();

    await expect(resumePendingSandboxMessageReturn(SEND_ID)).resolves.toEqual({
      kind: "none",
    });
    await settled();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(draft()?.content).toEqual(SIBLING_DOC);
    expectSavedText(SIBLING_DOC);
    release();
  });

  it("keeps the send and the sibling's text when the stale tab cannot save its conflict", async () => {
    const release = await holdOwnedMessage();
    await editInSiblingTab();
    refuseStorage("shared");

    const refused = await returnPendingSandboxMessage(SEND_ID, false, true);
    await settled();

    expect(refused).toEqual({ kind: "none" });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(localStorage.getItem(CONFLICT_KEY)).toBeNull();
    expectSavedText(SIBLING_DOC);
    await restart();
    expect(draft()?.content).toEqual(SIBLING_DOC);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    release();
  });

  it("retires a stale tab's send into one owner conflict and restores it once the sibling frees the slot", async () => {
    const release = await holdOwnedMessage();
    const sibling = await editInSiblingTab();

    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toEqual({ kind: "none" });
    await settled();

    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(draft()?.content).toEqual(SIBLING_DOC);
    expectSavedText(SIBLING_DOC);
    const id = pendingSandboxRecoveryDraftId(`message:${SEND_ID}`);
    expectConflict(id, MESSAGE_CONTENT);

    consumeDraft(sibling);
    await settled();
    await restart();
    expect(draft()).toMatchObject({ draftId: id, content: MESSAGE_CONTENT });
    expect(localStorage.getItem(CONFLICT_KEY)).toBeNull();
    await restart();
    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expect(localStorage.getItem(CONFLICT_KEY)).toBeNull();
    release();
  });

  it.each([
    {
      name: "consumed",
      change: () => consumeDraft(useComposerDraftStore),
    },
    {
      name: "edited",
      change: () =>
        useComposerDraftStore
          .getState()
          .replaceDraft(ADDRESS, SIBLING_DOC, null),
    },
  ])(
    "replays a durable return whose removal never ran after the draft was $name, with no second draft and no landing stash",
    async ({ change }) => {
      const release = await holdOwnedMessage();
      const pending = usePendingSandboxSendStore;
      expect(pending.getState().beginReturn(SEND_ID, false, null, false)).toBe(
        true,
      );
      // The composer commit lands, then the process ends before the removal.
      const remove = pending.getState().remove;
      try {
        pending.setState({ remove: () => undefined });
        await expect(
          resumePendingSandboxMessageReturn(SEND_ID),
        ).resolves.toEqual({ kind: "none" });
        await settled();
      } finally {
        pending.setState({ remove });
      }
      expect(draft()?.content).toEqual(MESSAGE_CONTENT);
      expect(pending.getState().sends[SEND_ID]).toBeDefined();

      change();
      await settled();
      await pending.persist.rehydrate();
      await useComposerDraftStore.persist.rehydrate();
      const afterChange = draft()?.content;
      await resumePendingSandboxMessageReturn(SEND_ID);
      await settled();
      await useComposerDraftStore.persist.rehydrate();

      expect(pending.getState().sends).toEqual({});
      expect(draft()?.content).toEqual(afterChange);
      expect(draft()?.content).not.toEqual(MESSAGE_CONTENT);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      release();
    },
  );

  it("keeps independently typed identical text and its selection when no claim was saved", async () => {
    const release = await holdOwnedMessage();
    expect(
      usePendingSandboxSendStore
        .getState()
        .beginReturn(SEND_ID, false, null, false),
    ).toBe(true);
    const selection = { from: 2, to: 4 };
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, MESSAGE_CONTENT, selection);
    await settled();

    const returned = await resumePendingSandboxMessageReturn(SEND_ID);
    await settled();
    await useComposerDraftStore.persist.rehydrate();

    expect(returned.kind).toBe("landing-draft");
    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expect(draft()?.selection).toEqual(selection);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("keeps saved text visible after a private write fails and restores the canvas card only in this tab", async () => {
    const release = await holdOwnedRequest({
      kind: "message",
      chatId: ADDRESS.chatId,
      browserAnnotations: [CANVAS],
    });
    const denied = refuseStorage("private");

    const refused = await returnPendingSandboxMessage(SEND_ID, false, true);
    await settled();

    expect(refused).toEqual({ kind: "none" });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expectSavedText(MESSAGE_CONTENT);
    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expect(draft()?.browserAnnotations).toEqual([]);
    expect(localStorage.getItem(ROW_KEY)).not.toContain(CANVAS.annotationId);

    // An interrupted removal leaves the source available for another repair.
    denied.mockRestore();
    const pending = usePendingSandboxSendStore;
    const remove = pending.getState().remove;
    const cardIds = () =>
      draft()?.browserAnnotations.map((r) => r.annotationId);
    const privateBytes = () => JSON.stringify({ ...window.sessionStorage });
    try {
      pending.setState({ remove: () => undefined });
      await returnPendingSandboxMessage(SEND_ID, false, true);
      await settled();
      const afterFirst = privateBytes();
      expect(afterFirst).toContain(CANVAS.annotationId);
      expect(pending.getState().sends[SEND_ID]).toBeDefined();
      await useComposerDraftStore.persist.rehydrate();
      expect(cardIds()).toEqual([CANVAS.annotationId]);
      await expect(
        returnPendingSandboxMessage(SEND_ID, false, true),
      ).resolves.toEqual({ kind: "none" });
      await settled();
      expect(privateBytes()).toBe(afterFirst);
      expect(cardIds()).toEqual([CANVAS.annotationId]);
      expect(pending.getState().sends[SEND_ID]).toBeDefined();
    } finally {
      pending.setState({ remove });
    }
    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toMatchObject({ kind: "chat", chatId: ADDRESS.chatId });
    await settled();
    await useComposerDraftStore.persist.rehydrate();

    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expect(cardIds()).toEqual([CANVAS.annotationId]);
    expect(localStorage.getItem(ROW_KEY)).not.toContain(CANVAS.annotationId);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("keeps the unsaved canvas card pending after submission without restoring the text or changing a replacement", async () => {
    const release = await holdOwnedRequest({
      kind: "message",
      chatId: ADDRESS.chatId,
      browserAnnotations: [CANVAS],
    });
    const denied = refuseStorage("private");
    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toEqual({ kind: "none" });
    await settled();
    expectSavedText(MESSAGE_CONTENT);

    consumeDraft(useComposerDraftStore);
    await settled();
    denied.mockRestore();
    await restart();

    const expectOnlyPending = () => {
      const send = usePendingSandboxSendStore.getState().sends[SEND_ID];
      expect(send).toMatchObject({
        userId: OWNER,
        request: {
          kind: "message",
          chatId: ADDRESS.chatId,
          browserAnnotations: [CANVAS],
        },
        returnRequested: { saveInDrafts: false },
      });
      expect(JSON.stringify({ ...sessionStorage })).not.toContain(
        CANVAS.annotationId,
      );
      expect(localStorage.getItem(ROW_KEY)).not.toContain(CANVAS.annotationId);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    };
    expectOnlyPending();

    const empty = draft();
    expect(empty?.draftId).toBeNull();
    expect(empty?.content).not.toEqual(MESSAGE_CONTENT);
    await expect(resumePendingSandboxMessageReturn(SEND_ID)).resolves.toEqual({
      kind: "none",
    });
    await settled();
    expect(draft()).toEqual(empty);
    expectOnlyPending();

    useComposerDraftStore.getState().replaceDraft(ADDRESS, SIBLING_DOC, null);
    await settled();
    await expect(resumePendingSandboxMessageReturn(SEND_ID)).resolves.toEqual({
      kind: "none",
    });
    await settled();
    await restart();
    expect(draft()?.content).toEqual(SIBLING_DOC);
    expect(draft()?.browserAnnotations).toEqual([]);
    expectOnlyPending();
    release();
  });
});
