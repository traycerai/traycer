import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  resumePendingSandboxMessageReturn,
  returnPendingSandboxMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { MESSAGE_CONTENT, pendingSend } from "./pending-send-fixtures";

const ADDRESS = { epicId: "epic-1", chatId: "existing-chat" };
const SEND_ID = "send-1";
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

let locks: ComposerWebLocks;

function draft() {
  return useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];
}

function holdOwnedMessage(): Promise<() => void> {
  return holdOwnedRequest({ kind: "message", chatId: ADDRESS.chatId });
}

async function holdOwnedRequest(
  request: Parameters<typeof pendingSend>[0]["request"],
): Promise<() => void> {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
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

function refuseStorage(bucket: "private" | "shared") {
  const session = sessionStorage.setItem.bind(sessionStorage);
  const local = localStorage.setItem.bind(localStorage);
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    const privateWrite = this === sessionStorage;
    if (
      bucket === "private"
        ? privateWrite
        : !privateWrite && key === "traycer-composer:v1"
    )
      throw new DOMException("full", "QuotaExceededError");
    (privateWrite ? session : local)(key, value);
  });
}

beforeEach(async () => {
  locks = installComposerWebLocks();
  localStorage.clear();
  sessionStorage.clear();
  await useComposerDraftStore.persist.rehydrate();
  usePendingSandboxSendStore.setState({ sends: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  removeComposerWebLocks();
});

describe("returnPendingSandboxMessage into an existing chat's composer, when the browser cannot save", () => {
  it("keeps the pending record through a refused save and a rehydrate, then returns the text exactly once on retry", async () => {
    const release = await holdOwnedMessage();
    const quota = refuseStorage("shared");

    const refused = await returnPendingSandboxMessage(SEND_ID, false, true);
    await locks.idle();
    await useComposerDraftStore.persist.rehydrate();
    await usePendingSandboxSendStore.persist.rehydrate();

    expect(refused).toEqual({ kind: "none" });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(draft()?.content ?? null).not.toEqual(MESSAGE_CONTENT);

    quota.mockRestore();
    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toMatchObject({
      kind: "chat",
      chatId: ADDRESS.chatId,
    });
    await locks.idle();
    await useComposerDraftStore.persist.rehydrate();
    await usePendingSandboxSendStore.persist.rehydrate();

    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("rejects a stale tab's write over a sibling tab's edit of the same chat, keeping the pending record and the sibling's text", async () => {
    const release = await holdOwnedMessage();
    // A sibling tab: a second module graph over the same Local Storage.
    vi.resetModules();
    const sibling = await import("@/stores/composer/composer-draft-store");
    await sibling.useComposerDraftStore.persist.rehydrate();
    sibling.useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, SIBLING_DOC, null);
    await locks.idle();

    const refused = await returnPendingSandboxMessage(SEND_ID, false, true);
    await locks.idle();
    await useComposerDraftStore.persist.rehydrate();
    await usePendingSandboxSendStore.persist.rehydrate();

    expect(refused).toEqual({ kind: "none" });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(draft()?.content).toEqual(SIBLING_DOC);
    release();
  });

  it.each([
    {
      name: "consumed",
      change: () => useComposerDraftStore.getState().clearDraft(ADDRESS),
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
      expect(pending.getState().beginReturn(SEND_ID, false, null)).toBe(true);
      // The composer commit lands, then the process ends before the removal.
      const remove = pending.getState().remove;
      pending.setState({ remove: () => undefined });
      await expect(resumePendingSandboxMessageReturn(SEND_ID)).resolves.toEqual(
        { kind: "none" },
      );
      await locks.idle();
      pending.setState({ remove });
      expect(draft()?.content).toEqual(MESSAGE_CONTENT);
      expect(pending.getState().sends[SEND_ID]).toBeDefined();

      change();
      await locks.idle();
      await pending.persist.rehydrate();
      await useComposerDraftStore.persist.rehydrate();
      const afterChange = draft()?.content;
      await resumePendingSandboxMessageReturn(SEND_ID);
      await locks.idle();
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
      usePendingSandboxSendStore.getState().beginReturn(SEND_ID, false, null),
    ).toBe(true);
    const selection = { from: 2, to: 4 };
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, MESSAGE_CONTENT, selection);
    await locks.idle();

    const returned = await resumePendingSandboxMessageReturn(SEND_ID);
    await locks.idle();
    await useComposerDraftStore.persist.rehydrate();

    expect(returned.kind).toBe("landing-draft");
    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expect(draft()?.selection).toEqual(selection);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("holds a return with a canvas card when this tab's private storage refuses it, then returns it without putting it in the shared composer bytes", async () => {
    const release = await holdOwnedRequest({
      kind: "message",
      chatId: ADDRESS.chatId,
      browserAnnotations: [CANVAS],
    });
    const denied = refuseStorage("private");

    const refused = await returnPendingSandboxMessage(SEND_ID, false, true);
    await locks.idle();

    expect(refused).toEqual({ kind: "none" });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(draft()?.content ?? null).not.toEqual(MESSAGE_CONTENT);

    // Private storage works again; only the shared composer record is refused.
    denied.mockRestore();
    const sharedRefused = refuseStorage("shared");
    const privateBytes = () => JSON.stringify({ ...window.sessionStorage });
    await returnPendingSandboxMessage(SEND_ID, false, true);
    await locks.idle();
    const afterFirst = privateBytes();
    expect(afterFirst).toContain(CANVAS.annotationId);
    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toEqual({ kind: "none" });
    await locks.idle();
    expect(privateBytes()).toBe(afterFirst);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();

    sharedRefused.mockRestore();
    await expect(
      returnPendingSandboxMessage(SEND_ID, false, true),
    ).resolves.toMatchObject({ kind: "chat", chatId: ADDRESS.chatId });
    await locks.idle();
    await useComposerDraftStore.persist.rehydrate();

    expect(draft()?.content).toEqual(MESSAGE_CONTENT);
    expect(draft()?.browserAnnotations.map((r) => r.annotationId)).toEqual([
      CANVAS.annotationId,
    ]);
    expect(localStorage.getItem("traycer-composer:v1")).not.toContain(
      CANVAS.annotationId,
    );
    release();
  });
});
