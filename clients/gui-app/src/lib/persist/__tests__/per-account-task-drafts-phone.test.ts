import { installDraftStorageLock } from "../test-support/draft-storage-lock";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished as afterCase,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type {
  AuthContextMetadata,
  AuthProfile,
  useAuthStore as AuthStoreHook,
} from "@/stores/auth/auth-store";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { ImageAttachmentRewrite } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  CLAIM_TAKEN,
  applyDevicePreferenceOperation,
} from "@/lib/persist/apply-device-preference-operation";
import {
  recordMapStorageKey,
  composerCanvasAnnotationsKey,
  composerCanvasAnnotationsKeyPrefix,
  interviewDraftKey,
  interviewDraftKeyPrefix,
  retiredInterviewDraftKeyPrefix,
} from "@/lib/persist/keys";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const NEW_CONVERSATION_KEY = "traycer-gui-app:new-conversation-drafts";

const ACCT_A = "acct-a";
const ACCT_B = "acct-b";
const EMAIL_A = "a@example.test";
const EMAIL_B = "b@example.test";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const BLOCK_ID = "block-1";
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID } as const;
const CHAT_KEY = chatDraftKey(ADDRESS);

function authProfile(userId: string, email: string): AuthProfile {
  return {
    userId,
    userName: userId,
    email,
  };
}

function authContext(userId: string, username: string): AuthContextMetadata {
  return {
    userId,
    username,
  };
}

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function hashedImageDoc(
  text: string,
  imageId: string,
  hash: string,
): JsonContent {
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
              id: imageId,
              fileName: "capture.png",
              b64content: null,
              hash,
              mimeType: "image/png",
              size: 16,
              byHashEligible: true,
            },
          },
        ],
      },
    ],
  };
}

function pendingImageDoc(text: string, imageId: string): JsonContent {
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
              id: imageId,
              fileName: "capture.png",
              b64content: "data:image/png;base64,AAAA",
              hash: null,
              mimeType: "image/png",
              size: 16,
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

function readJsonRecord(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : null;
}

function readZustandMap(
  storageKey: string,
  field: string,
): Record<string, unknown> {
  const root = readJsonRecord(window.localStorage.getItem(storageKey));
  if (root === null || !isRecord(root.state)) return {};
  const map = root.state[field];
  return isRecord(map) ? map : {};
}

function readComposerOwnerlessClaim(): unknown {
  const root = readJsonRecord(window.localStorage.getItem(COMPOSER_KEY));
  if (root === null || !isRecord(root.state)) return undefined;
  return root.state.ownerlessClaim;
}

function readSessionCanvasRecord(): Record<string, unknown> {
  const parsed = readJsonRecord(
    window.sessionStorage.getItem(composerCanvasAnnotationsKey("session")),
  );
  return parsed ?? {};
}

function snapshotStorage(storage: Storage): Record<string, string> {
  const entries: Array<readonly [string, string]> = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key === null) continue;
    const value = storage.getItem(key);
    if (value !== null) entries.push([key, value]);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

function interviewStorageKeysForOwner(owner: string): string[] {
  const ownerPrefix = `${interviewDraftKeyPrefix()}@${encodeURIComponent(owner)}/`;
  const matched: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key !== null && key.startsWith(ownerPrefix)) matched.push(key);
  }
  return matched.sort();
}

function rawComposerRow(draftId: string, text: string) {
  return {
    content: typed(text),
    selection: { from: 1, to: 1 },
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    chatTitle: null,
    epicTitle: null,
  };
}

function rawNewChatPatch(draftId: string, text: string) {
  return {
    content: typed(text),
    selection: null,
    settings: null,
    workspace: null,
    revision: 1,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    epicTitle: null,
    ownerHostId: null,
  };
}

function rawInterviewDraft(draftId: string, label: string) {
  return {
    pageIndex: 0,
    answers: [{ selected: [label], otherText: "", otherSelected: false }],
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
  };
}

function makeAnnotation(id: string, comment: string): CanvasAnnotationRecord {
  const hash = id.padEnd(64, "a").slice(0, 64);
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: id,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1_700_000_000_000,
    comment,
    counts: { elements: 0, regions: 1, strokes: 0 },
    elements: [],
    imageFileName: `${id}.png`,
    imageHash: hash,
  });
}

async function loadPhoneModules() {
  vi.resetModules();
  const [
    authMod,
    composerMod,
    canvasMod,
    newChatMod,
    interviewMod,
    desktopDraftsMod,
  ] = await Promise.all([
    import("@/stores/auth/auth-store"),
    import("@/stores/composer/composer-draft-store"),
    import("@/stores/composer/composer-canvas-persistence"),
    import("@/stores/epics/new-conversation-modal-store"),
    import("@/stores/composer/interview-draft-store"),
    import("@/lib/persist/desktop-drafts"),
  ]);
  expect(desktopDraftsMod.draftsServedByMainProcess()).toBe(false);
  return {
    useAuthStore: authMod.useAuthStore,
    composerMod,
    canvasMod,
    newChatMod,
    interviewMod,
  };
}

function signInVerified(
  useAuthStore: typeof AuthStoreHook,
  userId: string,
  email: string,
): void {
  useAuthStore
    .getState()
    .setSignedIn(authProfile(userId, email), authContext(userId, userId), []);
}

function signInUnverified(
  useAuthStore: typeof AuthStoreHook,
  userId: string,
  email: string,
): void {
  useAuthStore
    .getState()
    .setUnverifiedSession(
      authProfile(userId, email),
      authContext(userId, userId),
    );
}

describe("per-account task drafts (phone / localStorage path)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    return installDraftStorageLock();
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("isolates task composer drafts per account across switches and keeps @acct-a and @acct-b side by side in localStorage", async () => {
    const { useAuthStore, composerMod } = await loadPhoneModules();

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("A edit 1"), { from: 1, to: 1 });
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("A last edit"), { from: 2, to: 2 });
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A last edit"),
    );

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      composerMod.selectComposerDraft(
        composerMod.useComposerDraftStore.getState().drafts,
        ADDRESS,
      ),
    ).toBeUndefined();

    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("B draft"), { from: 1, to: 1 });
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B draft"),
    );

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A last edit"),
    );

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B draft"),
    );

    for (const owner of [ACCT_A, ACCT_B]) {
      const rows = readZustandMap(
        recordMapStorageKey(
          recordMapStorageKey(COMPOSER_KEY, owner),
          JSON.stringify(["drafts", stampedKey(owner, CHAT_KEY)]),
        ),
        "drafts",
      );
      expect(Object.keys(rows)).toEqual([stampedKey(owner, CHAT_KEY)]);
    }
  });

  it("isolates new-conversation drafts per account across switches and keeps @acct-a and @acct-b side by side in localStorage", async () => {
    const { useAuthStore, newChatMod } = await loadPhoneModules();

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("A modal 1"));
    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("A modal final"));

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ],
    ).toBeUndefined();

    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("B modal"));
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("B modal"));

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("A modal final"));

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("B modal"));

    for (const owner of [ACCT_A, ACCT_B]) {
      const rows = readZustandMap(
        recordMapStorageKey(
          recordMapStorageKey(NEW_CONVERSATION_KEY, owner),
          JSON.stringify(["draftPatchesByEpicId", stampedKey(owner, EPIC_ID)]),
        ),
        "draftPatchesByEpicId",
      );
      expect(Object.keys(rows)).toEqual([stampedKey(owner, EPIC_ID)]);
    }
  });

  it("isolates interview drafts per account across switches and keeps @acct-a and @acct-b side by side in localStorage", async () => {
    const { useAuthStore, interviewMod } = await loadPhoneModules();

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    interviewMod.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, BLOCK_ID, {
        pageIndex: 0,
        answers: [
          { selected: ["A choice 1"], otherText: "", otherSelected: false },
        ],
      });
    interviewMod.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, BLOCK_ID, {
        pageIndex: 1,
        answers: [
          { selected: ["A last"], otherText: "extra", otherSelected: true },
        ],
      });

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toBeNull();

    interviewMod.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, BLOCK_ID, {
        pageIndex: 0,
        answers: [
          { selected: ["B choice"], otherText: "", otherSelected: false },
        ],
      });
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["B choice"]);

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toMatchObject({
      pageIndex: 1,
      answers: [
        { selected: ["A last"], otherText: "extra", otherSelected: true },
      ],
    });

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["B choice"]);

    expect(interviewStorageKeysForOwner(ACCT_A)).toHaveLength(1);
    expect(interviewStorageKeysForOwner(ACCT_B)).toHaveLength(1);
    expect(
      window.localStorage.getItem(
        interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
      ),
    ).toBeNull();
  });

  it("isolates phone canvas annotations per account across switches and keeps @acct-a and @acct-b side by side in storage", async () => {
    const { useAuthStore, composerMod, canvasMod } = await loadPhoneModules();
    const annA = makeAnnotation("ann-a", "Account A alignment note");
    const annB = makeAnnotation("ann-b", "Account B alignment note");

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    composerMod.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(ADDRESS, annA);
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annA]);

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toBeUndefined();

    composerMod.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(ADDRESS, annB);
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annB]);

    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annA]);

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annB]);

    const rawCanvas = readSessionCanvasRecord();
    expect(Object.keys(rawCanvas).sort()).toEqual([
      stampedKey(ACCT_A, CHAT_KEY),
      stampedKey(ACCT_B, CHAT_KEY),
    ]);
    expect(rawCanvas[CHAT_KEY]).toBeUndefined();
  });

  it.each([
    ["held", "attached"],
    ["denied", "attached"],
    ["held", "legacy"],
    ["denied", "legacy"],
  ] as const)(
    "keeps an annotation-only draft's saved canvas card when the grant for its first typed character is %s and its card was %s",
    async (mode, seed) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const settled = () =>
        navigator.locks.request("traycer-account-retirement", () => undefined);
      const card = makeAnnotation("cafe02", "Saved before typing");
      const cardIds = (
        drafts: Partial<
          Record<
            string,
            { browserAnnotations: readonly { annotationId: string }[] }
          >
        >,
      ): string[] =>
        (drafts[CHAT_KEY]?.browserAnnotations ?? []).map(
          (record) => record.annotationId,
        );
      // A legacy sidecar is an unversioned session record, claimed at sign-in.
      if (seed === "legacy")
        window.sessionStorage.setItem(
          composerCanvasAnnotationsKey("session"),
          JSON.stringify({ [CHAT_KEY]: [card] }),
        );
      const tab = await loadPhoneModules();
      signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
      const store = tab.composerMod.useComposerDraftStore;
      if (seed === "attached")
        store.getState().addBrowserAnnotation(ADDRESS, card);
      await settled();
      await store.persist.rehydrate();
      await settled();
      // The draft is annotation-only: a saved card and no draft identity yet.
      expect(store.getState().drafts[CHAT_KEY]?.draftId ?? null).toBeNull();
      expect(cardIds(store.getState().drafts)).toEqual([card.annotationId]);
      expect(tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        card,
      ]);

      // The next grant is held or denied while the first character is typed.
      const unblock =
        mode === "held" ? locks.holdGrants() : locks.refuseRequests();
      afterCase(unblock);
      store.getState().setSnapshot(ADDRESS, typed("x"), { from: 2, to: 2 });
      expect(store.getState().drafts[CHAT_KEY]?.draftId).not.toBeNull();

      // Another account sees none of it, then the grant ends and A returns.
      signInVerified(tab.useAuthStore, ACCT_B, EMAIL_B);
      expect(store.getState().drafts[CHAT_KEY]).toBeUndefined();
      expect(
        tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY],
      ).toBeUndefined();
      unblock();
      await settled();
      signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
      await settled();

      // The earlier saved card remains. Only the ungranted keystroke may go.
      expect(cardIds(store.getState().drafts)).toEqual([card.annotationId]);
      expect(tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        card,
      ]);

      // A cold start reads the same: A keeps its card, B still has nothing.
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      const reloaded = next.composerMod.useComposerDraftStore;
      expect(cardIds(reloaded.getState().drafts)).toEqual([card.annotationId]);
      expect(next.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        card,
      ]);
      signInVerified(next.useAuthStore, ACCT_B, EMAIL_B);
      await settled();
      expect(reloaded.getState().drafts[CHAT_KEY]).toBeUndefined();
      expect(
        next.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY],
      ).toBeUndefined();
    },
  );

  // Two tabs of one account share localStorage and keep their own session
  // storage. The case runs both in turn, swapping which one is current.
  function enterSession(snapshot: Record<string, string>): void {
    window.sessionStorage.clear();
    for (const [key, value] of Object.entries(snapshot))
      window.sessionStorage.setItem(key, value);
  }

  function cardIdsAt(
    drafts: Partial<
      Record<
        string,
        { browserAnnotations: readonly { annotationId: string }[] }
      >
    >,
  ): string[] {
    return (drafts[CHAT_KEY]?.browserAnnotations ?? []).map(
      (record) => record.annotationId,
    );
  }

  it.each(["attached", "legacy"] as const)(
    "keeps a distinct draft returned in another session free of the card an annotation-only draft saved in this one when its card was %s",
    async (seed) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const settled = () =>
        navigator.locks.request("traycer-account-retirement", () => undefined);
      const card = makeAnnotation("cafe03", "Saved by the first session");
      if (seed === "legacy")
        window.sessionStorage.setItem(
          composerCanvasAnnotationsKey("session"),
          JSON.stringify({ [CHAT_KEY]: [card] }),
        );
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const firstStore = first.composerMod.useComposerDraftStore;
      if (seed === "attached")
        firstStore.getState().addBrowserAnnotation(ADDRESS, card);
      await settled();
      expect(
        firstStore.getState().drafts[CHAT_KEY]?.draftId ?? null,
      ).toBeNull();
      expect(cardIdsAt(firstStore.getState().drafts)).toEqual([
        card.annotationId,
      ]);
      const firstSession = snapshotStorage(window.sessionStorage);

      // The second session returns a message of its own to the same chat.
      window.sessionStorage.clear();
      const second = await loadPhoneModules();
      signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      const secondStore = second.composerMod.useComposerDraftStore;
      const { installPhoneDraftReturn } =
        await import("../phone-draft-journal");
      const { pendingSandboxRecoveryDraftId } =
        await import("@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id");
      const returned = pendingSandboxRecoveryDraftId("message:other-session");
      installPhoneDraftReturn(returned, () =>
        second.composerMod.restorePhoneComposerDraft(
          ADDRESS,
          returned,
          typed("Returned in the second session"),
          [],
        ),
      );
      await settled();
      expect(secondStore.getState().drafts[CHAT_KEY]?.draftId).toBe(returned);
      expect(cardIdsAt(secondStore.getState().drafts)).toEqual([]);
      const secondSession = snapshotStorage(window.sessionStorage);

      // The first session reads the returned draft back. The card belongs to
      // the draft it was saved with, not to this one.
      enterSession(firstSession);
      await firstStore.persist.rehydrate();
      await settled();
      expect(firstStore.getState().drafts[CHAT_KEY]).toMatchObject({
        draftId: returned,
        content: typed("Returned in the second session"),
      });
      expect(cardIdsAt(firstStore.getState().drafts)).toEqual([]);
      expect(
        first.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);

      // A reload of either session reads the same.
      for (const session of [firstSession, secondSession]) {
        enterSession(session);
        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await settled();
        const drafts =
          reloaded.composerMod.useComposerDraftStore.getState().drafts;
        expect(drafts[CHAT_KEY]?.draftId).toBe(returned);
        expect(cardIdsAt(drafts)).toEqual([]);
        expect(
          reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
        ).toEqual([]);
      }
    },
  );

  it("does not reattach a saved card to an empty chat after another session deletes the draft its first keystroke created", async () => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const settled = () =>
      navigator.locks.request("traycer-account-retirement", () => undefined);
    const card = makeAnnotation("cafe04", "Saved before the first keystroke");
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    const firstStore = first.composerMod.useComposerDraftStore;
    firstStore.getState().addBrowserAnnotation(ADDRESS, card);
    await settled();
    // One first keystroke, granted and saved.
    firstStore.getState().setSnapshot(ADDRESS, typed("x"), { from: 2, to: 2 });
    await settled();
    const minted = firstStore.getState().drafts[CHAT_KEY]?.draftId;
    if (!minted) throw new Error("Expected the first edit to mint a draft");
    expect(cardIdsAt(firstStore.getState().drafts)).toEqual([
      card.annotationId,
    ]);
    const firstSession = snapshotStorage(window.sessionStorage);

    // The other session deletes that draft before this one edits again.
    window.sessionStorage.clear();
    const second = await loadPhoneModules();
    signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
    await settled();
    const secondStore = second.composerMod.useComposerDraftStore;
    expect(secondStore.getState().drafts[CHAT_KEY]?.draftId).toBe(minted);
    const { deleteComposerDraftRow } =
      await import("@/lib/drafts/draft-inventory-actions");
    expect(
      deleteComposerDraftRow(
        { ...ADDRESS, draftId: minted, ownerHostId: null, foreign: false },
        null,
      ).deleted,
    ).toBe(true);
    await settled();
    expect(secondStore.getState().drafts[CHAT_KEY]?.draftId).toBeNull();

    // The first session reloads onto an empty chat with no old card.
    enterSession(firstSession);
    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    await settled();
    const store = reloaded.composerMod.useComposerDraftStore;
    expect(store.getState().drafts[CHAT_KEY]?.draftId).toBeNull();
    expect(cardIdsAt(store.getState().drafts)).toEqual([]);
    expect(
      reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
    ).toEqual([]);

    // The next message starts clean.
    store.getState().setSnapshot(ADDRESS, typed("fresh"), { from: 2, to: 2 });
    await settled();
    expect(cardIdsAt(store.getState().drafts)).toEqual([]);
    expect(
      reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
    ).toEqual([]);
  });

  it("keeps an annotation-only draft's unassigned card through another session's return and that return's removal", async () => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const settled = () =>
      navigator.locks.request("traycer-account-retirement", () => undefined);
    const card = makeAnnotation("cafe06", "Saved before another return");
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    const firstStore = first.composerMod.useComposerDraftStore;
    firstStore.getState().addBrowserAnnotation(ADDRESS, card);
    await settled();
    expect(firstStore.getState().drafts[CHAT_KEY]?.draftId ?? null).toBeNull();
    const savedSession = snapshotStorage(window.sessionStorage);

    // The other session returns a distinct draft to the chat.
    window.sessionStorage.clear();
    const second = await loadPhoneModules();
    signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
    await settled();
    const secondStore = second.composerMod.useComposerDraftStore;
    const { installPhoneDraftReturn } = await import("../phone-draft-journal");
    const { pendingSandboxRecoveryDraftId } =
      await import("@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id");
    const returned = pendingSandboxRecoveryDraftId("message:other-session");
    installPhoneDraftReturn(returned, () =>
      second.composerMod.restorePhoneComposerDraft(
        ADDRESS,
        returned,
        typed("Returned elsewhere"),
        [],
      ),
    );
    await settled();
    expect(secondStore.getState().drafts[CHAT_KEY]?.draftId).toBe(returned);

    const secondSession = snapshotStorage(window.sessionStorage);

    // This session rehydrates the return: the card is not on it.
    enterSession(savedSession);
    await firstStore.persist.rehydrate();
    await settled();
    expect(firstStore.getState().drafts[CHAT_KEY]?.draftId).toBe(returned);
    expect(cardIdsAt(firstStore.getState().drafts)).toEqual([]);
    // What this session holds after reading the return is the real state
    // the removal below meets.
    const afterReturn = snapshotStorage(window.sessionStorage);

    // The other session removes the return.
    enterSession(secondSession);
    const { deleteComposerDraftRow } =
      await import("@/lib/drafts/draft-inventory-actions");
    expect(
      deleteComposerDraftRow(
        { ...ADDRESS, draftId: returned, ownerHostId: null, foreign: false },
        null,
      ).deleted,
    ).toBe(true);
    await settled();
    expect(secondStore.getState().drafts[CHAT_KEY]?.draftId).toBeNull();

    // This session reads the empty chat: its own card is still its own.
    enterSession(afterReturn);
    await firstStore.persist.rehydrate();
    await settled();
    expect(firstStore.getState().drafts[CHAT_KEY]?.draftId ?? null).toBeNull();
    expect(cardIdsAt(firstStore.getState().drafts)).toEqual([
      card.annotationId,
    ]);
    expect(first.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
      card,
    ]);
    // And so does a reload, for this account only.
    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    await settled();
    const reloadedStore = reloaded.composerMod.useComposerDraftStore;
    expect(cardIdsAt(reloadedStore.getState().drafts)).toEqual([
      card.annotationId,
    ]);
    signInVerified(reloaded.useAuthStore, ACCT_B, EMAIL_B);
    await settled();
    expect(cardIdsAt(reloadedStore.getState().drafts)).toEqual([]);
    expect(
      reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY],
    ).toBeUndefined();
  });

  it("keeps a legacy card, claimed only at its tab's first sign-in, off the draft another session returned before that claim", async () => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const settled = () =>
      navigator.locks.request("traycer-account-retirement", () => undefined);
    const card = makeAnnotation("cafe07", "Unclaimed legacy card");
    window.sessionStorage.setItem(
      composerCanvasAnnotationsKey("session"),
      JSON.stringify({ [CHAT_KEY]: [card] }),
    );
    const legacySession = snapshotStorage(window.sessionStorage);

    // The other session returns first, with its own session storage.
    window.sessionStorage.clear();
    const second = await loadPhoneModules();
    signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
    await settled();
    const secondStore = second.composerMod.useComposerDraftStore;
    const { installPhoneDraftReturn } = await import("../phone-draft-journal");
    const { pendingSandboxRecoveryDraftId } =
      await import("@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id");
    const returned = pendingSandboxRecoveryDraftId("message:other-session");
    installPhoneDraftReturn(returned, () =>
      second.composerMod.restorePhoneComposerDraft(
        ADDRESS,
        returned,
        typed("Returned before the claim"),
        [],
      ),
    );
    await settled();
    expect(secondStore.getState().drafts[CHAT_KEY]?.draftId).toBe(returned);

    // The legacy tab signs in for the first time, and only now claims.
    enterSession(legacySession);
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    await settled();
    const firstStore = first.composerMod.useComposerDraftStore;
    expect(firstStore.getState().drafts[CHAT_KEY]).toMatchObject({
      draftId: returned,
      content: typed("Returned before the claim"),
    });
    expect(cardIdsAt(firstStore.getState().drafts)).toEqual([]);
    expect(
      first.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
    ).toEqual([]);

    // A reload of that tab, and another account in it, read the same.
    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    await settled();
    const reloadedStore = reloaded.composerMod.useComposerDraftStore;
    expect(reloadedStore.getState().drafts[CHAT_KEY]?.draftId).toBe(returned);
    expect(cardIdsAt(reloadedStore.getState().drafts)).toEqual([]);
    signInVerified(reloaded.useAuthStore, ACCT_B, EMAIL_B);
    await settled();
    expect(cardIdsAt(reloadedStore.getState().drafts)).toEqual([]);
    expect(
      reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY],
    ).toBeUndefined();
  });

  it.each(["reload", "retry"] as const)(
    "keeps the one saved card when the session write is refused during the first typed edit of an annotation-only draft, then %s",
    async (then) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const settled = () =>
        navigator.locks.request("traycer-account-retirement", () => undefined);
      const card = makeAnnotation("cafe05", "Saved before the refused edit");
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const store = first.composerMod.useComposerDraftStore;
      store.getState().addBrowserAnnotation(ADDRESS, card);
      await settled();
      expect(store.getState().drafts[CHAT_KEY]?.draftId ?? null).toBeNull();
      expect(first.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        card,
      ]);

      // Only session storage refuses; localStorage and the grants succeed.
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      afterCase(() => {
        report.mockRestore();
      });
      const write = localStorage.setItem.bind(localStorage);
      const refuse = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (this === window.sessionStorage)
            throw new Error("session storage is full");
          write(key, value);
        });
      afterCase(() => {
        refuse.mockRestore();
      });
      store.getState().setSnapshot(ADDRESS, typed("x"), { from: 2, to: 2 });
      await settled();
      // The card the session already holds is still readable and still one.
      expect(first.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        card,
      ]);
      expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
      refuse.mockRestore();
      const notice = report.mock.calls.find(
        ([message]) => message === "Your draft hasn't been saved.",
      );
      expect(notice?.[1]?.action).toMatchObject({ label: "Retry" });
      if (then === "retry") {
        clickSaveRetry(notice?.[1]?.action);
        await settled();
        expect(store.getState().drafts[CHAT_KEY]?.content).toEqual(typed("x"));
        expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
      }
      const kept = snapshotStorage(window.sessionStorage);

      // A reload of this session keeps the card once.
      const reloaded = await loadPhoneModules();
      signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      const reloadedStore = reloaded.composerMod.useComposerDraftStore;
      expect(cardIdsAt(reloadedStore.getState().drafts)).toEqual([
        card.annotationId,
      ]);
      expect(
        reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([card]);
      if (then === "retry")
        expect(reloadedStore.getState().drafts[CHAT_KEY]?.content).toEqual(
          typed("x"),
        );

      // No other session can use the card, whatever it makes of the draft.
      window.sessionStorage.clear();
      const sibling = await loadPhoneModules();
      signInVerified(sibling.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      expect(
        cardIdsAt(sibling.composerMod.useComposerDraftStore.getState().drafts),
      ).toEqual([]);
      expect(
        sibling.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);
      enterSession(kept);
      const back = await loadPhoneModules();
      signInVerified(back.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      expect(
        cardIdsAt(back.composerMod.useComposerDraftStore.getState().drafts),
      ).toEqual([card.annotationId]);
    },
  );

  it.each(["held grant", "refused session write"] as const)(
    "keeps the removed card out after the first edit's %s, reload and inventory deletion",
    async (failure) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const settled = () =>
        navigator.locks.request("traycer-account-retirement", () => undefined);
      const card = makeAnnotation("cafe08", "Removed while its grant was held");
      const tab = await loadPhoneModules();
      signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
      const store = tab.composerMod.useComposerDraftStore;
      store.getState().addBrowserAnnotation(ADDRESS, card);
      await settled();
      expect(tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        card,
      ]);

      // The first typed edit waits on its grant; the person removes the card.
      const release = failure === "held grant" ? locks.holdGrants() : null;
      if (release) afterCase(release);
      const write = localStorage.setItem.bind(localStorage);
      const refusal =
        failure === "refused session write"
          ? vi
              .spyOn(Storage.prototype, "setItem")
              .mockImplementation(function (this: Storage, key, value) {
                if (this === window.sessionStorage)
                  throw new Error("session storage is full");
                write(key, value);
              })
          : null;
      afterCase(() => {
        refusal?.mockRestore();
      });
      store.getState().setSnapshot(ADDRESS, typed("x"), { from: 2, to: 2 });
      const minted = store.getState().drafts[CHAT_KEY]?.draftId;
      if (!minted) throw new Error("Expected the first edit to mint a draft");
      if (refusal) {
        await settled();
        refusal.mockRestore();
      }
      store.getState().removeBrowserAnnotation(ADDRESS, card.annotationId);
      expect(cardIdsAt(store.getState().drafts)).toEqual([]);
      // The held requests join the lock queue asynchronously on release.
      // Await this draft's commit instead of racing it with a new request.
      const { pendingPhoneDraftWrite } = await import("../phone-draft-commits");
      const committed = pendingPhoneDraftWrite(minted);
      release?.();
      if (release) expect(await committed).toBe(true);
      else await settled();
      expect(cardIdsAt(store.getState().drafts)).toEqual([]);
      expect(
        tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);

      // A reload after the grant does not bring it back.
      const reloaded = await loadPhoneModules();
      signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      const reloadedStore = reloaded.composerMod.useComposerDraftStore;
      expect(reloadedStore.getState().drafts[CHAT_KEY]?.draftId).toBe(minted);
      expect(cardIdsAt(reloadedStore.getState().drafts)).toEqual([]);
      expect(
        reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);

      // Nor does a reload after the draft is deleted from the inventory.
      const { deleteComposerDraftRow } =
        await import("@/lib/drafts/draft-inventory-actions");
      expect(
        deleteComposerDraftRow(
          { ...ADDRESS, draftId: minted, ownerHostId: null, foreign: false },
          null,
        ).deleted,
      ).toBe(true);
      await settled();
      const after = await loadPhoneModules();
      signInVerified(after.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      expect(
        after.composerMod.useComposerDraftStore.getState().drafts[CHAT_KEY]
          ?.draftId,
      ).toBeNull();
      expect(
        after.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);
    },
  );

  it.each(["card only", "with text"] as const)(
    "starts a quote without cleared cards or text before the storage event and after reload (%s)",
    async (prior) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const settled = () =>
        navigator.locks.request("traycer-account-retirement", () => undefined);
      const card = makeAnnotation("cafe0a", "Saved before the late Clear");
      const tab = await loadPhoneModules();
      const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
      const { appendQuoteToDraft } =
        await import("@/components/chat/quote/append-quote-to-draft");
      signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
      const store = tab.composerMod.useComposerDraftStore;
      store.getState().addBrowserAnnotation(ADDRESS, card);
      await settled();
      expect(store.getState().drafts[CHAT_KEY]?.draftId ?? null).toBeNull();
      expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);

      if (prior === "with text") {
        store
          .getState()
          .setSnapshot(ADDRESS, typed("old text"), { from: 2, to: 2 });
        await settled();
        expect(store.getState().drafts[CHAT_KEY]?.content).toEqual(
          typed("old text"),
        );
      }
      // Another tab's Clear has swept localStorage and set a new lifetime. This
      // tab has not heard of it: no storage event reaches it.
      localStorage.clear();
      localStorage.setItem(phoneDraftLifetimeKey, "late-clear");
      const quoted = "Quoted after the Clear";
      const block = {
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "text", text: quoted }] },
        ],
      };
      appendQuoteToDraft(ADDRESS, block);
      const expected = { type: "doc", content: [block, { type: "paragraph" }] };
      await settled();

      // The quote is the whole draft; the card and its sidecar are gone.
      expect(store.getState().drafts[CHAT_KEY]?.content).toEqual(expected);
      expect(cardIdsAt(store.getState().drafts)).toEqual([]);
      expect(
        tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);

      // A reload reads the same.
      const reloaded = await loadPhoneModules();
      signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      const reloadedStore = reloaded.composerMod.useComposerDraftStore;
      expect(reloadedStore.getState().drafts[CHAT_KEY]?.content).toEqual(
        expected,
      );
      expect(cardIdsAt(reloadedStore.getState().drafts)).toEqual([]);
      expect(
        reloaded.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);
    },
  );

  it.each(["event", "missed event"] as const)(
    "drops a tab's session canvas annotations when another tab clears drafts and this tab hears of it by %s",
    async (delivery) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const settled = () =>
        navigator.locks.request("traycer-account-retirement", () => undefined);
      const tab = await loadPhoneModules();
      const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
      signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
      const note = makeAnnotation("ann-clear", "Comment from before Clear");
      tab.composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, note);
      await settled();
      expect(tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        note,
      ]);

      // The other tab's sweep empties the shared localStorage. This tab's own
      // session storage is out of its reach.
      localStorage.clear();
      localStorage.setItem(phoneDraftLifetimeKey, "other-tab-clear");
      if (delivery === "event") {
        window.dispatchEvent(
          new StorageEvent("storage", {
            storageArea: localStorage,
            key: phoneDraftLifetimeKey,
            newValue: "other-tab-clear",
          }),
        );
        await settled();
        expect(
          tab.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
        ).toEqual([]);
        expect(
          tab.composerMod.useComposerDraftStore.getState().drafts[CHAT_KEY],
        ).toBeUndefined();
      }

      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await settled();
      const store = next.composerMod.useComposerDraftStore;
      expect(
        next.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);
      // An annotation with no draft must not bring an absent draft back.
      expect(store.getState().drafts[CHAT_KEY]).toBeUndefined();

      // The next message attaches nothing from before Clear.
      store.getState().setSnapshot(ADDRESS, typed("after clear"), null);
      await settled();
      expect(
        store.getState().drafts[CHAT_KEY]?.browserAnnotations ?? [],
      ).toEqual([]);
      expect(
        next.canvasMod.readWindowCanvasAnnotations()[CHAT_KEY] ?? [],
      ).toEqual([]);
    },
  );

  it.each(["initial", "post-Clear"] as const)(
    "roots a session canvas crop as a phone task draft image across an account switch and a cold start in the %s lifetime",
    async (lifetime) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const settled = () =>
        navigator.locks.request("traycer-account-retirement", () => undefined);
      const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
      if (lifetime === "post-Clear")
        localStorage.setItem(phoneDraftLifetimeKey, "after-clear");
      const tab = await loadPhoneModules();
      const { landingLiveImageRootHashes } =
        await import("@/lib/composer/landing-image-budget");
      const { registerPhoneTaskDraftImageRootSource } =
        await import("@/lib/composer/stored-image-hashes");
      registerPhoneTaskDraftImageRootSource();
      signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
      // A hash no other root names: only this sidecar can account for it.
      const crop = makeAnnotation("c0ffee", "Crop saved in this lifetime");
      if (crop.imageHash === null)
        throw new Error("Expected the stored crop hash");
      tab.composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, crop);
      await settled();
      expect(landingLiveImageRootHashes().has(crop.imageHash)).toBe(true);
      if (lifetime === "post-Clear") {
        // The sidecar is not under the initial lifetime's name, so only a
        // root source that follows the lifetime can see it.
        expect(
          window.sessionStorage.getItem(
            composerCanvasAnnotationsKey("session"),
          ),
        ).toBeNull();
      }

      signInVerified(tab.useAuthStore, ACCT_B, EMAIL_B);
      await settled();
      expect(landingLiveImageRootHashes().has(crop.imageHash)).toBe(true);

      // A cold start roots it before any draft store has loaded or any
      // account has signed in.
      vi.resetModules();
      const coldBudget = await import("@/lib/composer/landing-image-budget");
      const coldSources = await import("@/lib/composer/stored-image-hashes");
      coldSources.registerPhoneTaskDraftImageRootSource();
      expect(coldBudget.landingLiveImageRootHashes().has(crop.imageHash)).toBe(
        true,
      );

      // An unreadable sidecar holds the roots instead of answering without it.
      const local = localStorage.getItem.bind(localStorage);
      const session = sessionStorage.getItem.bind(sessionStorage);
      const unreadable = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(function (this: Storage, key) {
          if (
            this === window.sessionStorage &&
            key.startsWith(composerCanvasAnnotationsKeyPrefix())
          )
            throw new Error("session storage is unreadable");
          return this === sessionStorage ? session(key) : local(key);
        });
      afterCase(() => {
        unreadable.mockRestore();
      });
      expect(() => coldBudget.landingLiveImageRootHashes()).toThrow(
        coldBudget.LandingImageRootsUnreadableError,
      );
    },
  );

  it.each([
    ["save", ACCT_A],
    ["remove", ACCT_A],
    ["save", ACCT_B],
    ["remove", ACCT_B],
  ] as const)(
    "keeps an interleaved draft after A's %s while the other tab uses %s",
    async (operation, owner) => {
      const epic = owner === ACCT_A ? "epic:two/@::%" : EPIC_ID;
      const other = { ...ADDRESS, epicId: epic };
      const a = await loadPhoneModules();
      signInVerified(a.useAuthStore, ACCT_A, EMAIL_A);
      const composer = a.composerMod.useComposerDraftStore;
      const modal = a.newChatMod.useNewConversationModalStore;
      composer
        .getState()
        .setSnapshot(ADDRESS, typed("A initial"), { from: 1, to: 1 });
      modal.getState().setContent(EPIC_ID, typed("A modal initial"));
      const b = await loadPhoneModules();
      signInVerified(
        b.useAuthStore,
        owner,
        owner === ACCT_A ? EMAIL_A : EMAIL_B,
      );
      const doc = hashedImageDoc("B composer", "img-b", "b".repeat(64));
      const annotation = makeAnnotation("ann-b", "B annotation");
      const writes = new Set<string>();
      function interleave(key: string): void {
        for (const record of [COMPOSER_KEY, NEW_CONVERSATION_KEY]) {
          if (
            key !== record &&
            !key.startsWith(recordMapStorageKey(record, ACCT_A))
          )
            continue;
          if (writes.has(record)) continue;
          writes.add(record);
          if (record === COMPOSER_KEY) {
            const store = b.composerMod.useComposerDraftStore;
            store.getState().setSnapshot(other, doc, { from: 2, to: 2 });
            store.getState().addBrowserAnnotation(other, annotation);
          } else {
            b.newChatMod.useNewConversationModalStore
              .getState()
              .setContent(epic, typed("B modal"));
          }
        }
      }
      if (operation === "save") {
        const local = window.localStorage.setItem.bind(window.localStorage);
        const session = window.sessionStorage.setItem.bind(
          window.sessionStorage,
        );
        const spy = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation(function (this: Storage, key, value) {
            if (this === window.localStorage) interleave(key);
            (this === window.localStorage ? local : session)(key, value);
          });
        composer
          .getState()
          .setSnapshot(ADDRESS, typed("A new"), { from: 1, to: 1 });
        modal.getState().setContent(EPIC_ID, typed("A modal new"));
        spy.mockRestore();
      } else {
        const local = window.localStorage.removeItem.bind(window.localStorage);
        const session = window.sessionStorage.removeItem.bind(
          window.sessionStorage,
        );
        const spy = vi
          .spyOn(Storage.prototype, "removeItem")
          .mockImplementation(function (this: Storage, key) {
            if (this === window.localStorage) interleave(key);
            (this === window.localStorage ? local : session)(key);
          });
        composer.persist.clearStorage();
        modal.persist.clearStorage();
        spy.mockRestore();
      }
      expect(writes).toEqual(new Set([COMPOSER_KEY, NEW_CONVERSATION_KEY]));
      const next = await loadPhoneModules();
      signInVerified(
        next.useAuthStore,
        owner,
        owner === ACCT_A ? EMAIL_A : EMAIL_B,
      );
      expect(next.composerMod.readStoredComposerDraftContent(other)).toEqual(
        doc,
      );
      expect(
        next.canvasMod.readWindowCanvasAnnotations()[chatDraftKey(other)],
      ).toEqual([annotation]);
      expect(
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[epic]?.content,
      ).toEqual(typed("B modal"));
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      expect(next.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        operation === "save" ? typed("A new") : null,
      );
      expect(
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID]?.content,
      ).toEqual(operation === "save" ? typed("A modal new") : undefined);
    },
  );

  it.each(["initial hydration", "a delayed legacy claim"])(
    "keeps the other tab's newer draft after %s when this tab edits a different row",
    async (schedule) => {
      const locks = installFakeWebLocks();
      try {
        const first = await loadPhoneModules();
        signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
        const composer = first.composerMod.useComposerDraftStore;
        const modal = first.newChatMod.useNewConversationModalStore;
        composer.getState().setSnapshot(ADDRESS, typed("initial X"), null);
        modal.getState().setContent(EPIC_ID, typed("initial modal"));
        const grant = locks.holdGrants();
        const stale = await loadPhoneModules();
        if (schedule === "a delayed legacy claim") {
          window.localStorage.setItem(
            COMPOSER_KEY,
            JSON.stringify({
              version: 1,
              state: {
                drafts: {
                  "legacy:another": rawComposerRow("legacy", "claim me"),
                },
              },
            }),
          );
        }
        // Queue the newer writes before the delayed claim. The stale window
        // still reads X until those writes get the grant.
        composer.getState().setSnapshot(ADDRESS, typed("newer X"), null);
        modal.getState().setContent(EPIC_ID, typed("newer modal"));
        signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          stale.composerMod.readComposerDraftSnapshot(ADDRESS).content,
        ).toEqual(typed("initial X"));
        const done = navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        grant();
        await done;
        if (schedule === "a delayed legacy claim") {
          expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
          expect(
            stale.composerMod.readComposerDraftSnapshot(ADDRESS).content,
          ).toEqual(typed("newer X"));
          expect(
            stale.newChatMod.useNewConversationModalStore.getState()
              .draftPatchesByEpicId[EPIC_ID]?.content,
          ).toEqual(typed("newer modal"));
        }
        stale.composerMod.useComposerDraftStore
          .getState()
          .setSnapshot({ ...ADDRESS, chatId: "other" }, typed("other Y"), null);
        stale.newChatMod.useNewConversationModalStore
          .getState()
          .setContent("another-epic", typed("other modal"));
        const next = await loadPhoneModules();
        signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          next.composerMod.readStoredComposerDraftContent(ADDRESS),
        ).toEqual(typed("newer X"));
        expect(
          next.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID]?.content,
        ).toEqual(typed("newer modal"));
      } finally {
        locks.restore();
      }
    },
  );

  it("retains the last durable rows after an owner write is refused", async ({
    onTestFinished,
  }) => {
    const { useAuthStore, composerMod } = await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const composer = composerMod.useComposerDraftStore;
    composer
      .getState()
      .setSnapshot(ADDRESS, typed("saved"), { from: 1, to: 1 });
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key.startsWith(recordMapStorageKey(COMPOSER_KEY, ACCT_A)))
          throw new DOMException("quota", "QuotaExceededError");
        (this === window.localStorage ? local : session)(key, value);
      });
    onTestFinished(() => spy.mockRestore());
    expect(() =>
      composer
        .getState()
        .setSnapshot(ADDRESS, typed("refused"), { from: 1, to: 1 }),
    ).toThrow("quota");
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("saved"),
    );
  });

  it("survives sign-out, signed-out rehydration, simulated module reload, and account B writes/edits/deletes for all kinds", async () => {
    const annA = makeAnnotation("ann-survive-a", "Keep A annotation");
    const annB = makeAnnotation("ann-survive-b", "B annotation");

    {
      const { useAuthStore, composerMod, newChatMod, interviewMod } =
        await loadPhoneModules();
      signInVerified(useAuthStore, ACCT_A, EMAIL_A);
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("A composer survived"), { from: 1, to: 1 });
      composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, annA);
      newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("A modal survived"));
      interviewMod.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, {
          pageIndex: 0,
          answers: [
            { selected: ["A survived"], otherText: "", otherSelected: false },
          ],
        });

      useAuthStore.getState().setSignedOut();
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
      ).toEqual({});
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
      ).toBeNull();

      await composerMod.useComposerDraftStore.persist.rehydrate();
      await newChatMod.useNewConversationModalStore.persist.rehydrate();
      interviewMod.rehydrateInterviewDraftsFromStorage();
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
      ).toEqual({});
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
      ).toBeNull();
    }

    // Simulated reload while signed out: nothing decoded/loaded; then B writes, edits, deletes.
    {
      const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
        await loadPhoneModules();
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
      ).toEqual({});
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
      ).toBeNull();
      expect(canvasMod.readWindowCanvasAnnotations()).toEqual({});

      signInVerified(useAuthStore, ACCT_B, EMAIL_B);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(canvasMod.readWindowCanvasAnnotations()).toEqual({});

      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("B temp"), { from: 1, to: 1 });
      composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, annB);
      composerMod.useComposerDraftStore.getState().clearDraft(ADDRESS);

      newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("B modal"));
      newChatMod.useNewConversationModalStore
        .getState()
        .clearDraft(EPIC_ID, null);

      interviewMod.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, {
          pageIndex: 0,
          answers: [
            { selected: ["B temp"], otherText: "", otherSelected: false },
          ],
        });
      interviewMod.useInterviewDraftStore
        .getState()
        .clearDraft(ADDRESS, BLOCK_ID);
    }

    // Simulated reload into Account A: all three draft kinds and canvas annotations survive untouched.
    {
      const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
        await loadPhoneModules();
      signInVerified(useAuthStore, ACCT_A, EMAIL_A);

      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("A composer survived"),
      );
      expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annA]);
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ]?.content,
      ).toEqual(typed("A modal survived"));
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
          ?.selected,
      ).toEqual(["A survived"]);
    }
  });

  it("ignores mutations while signed out without writing storage or overwriting either account", async () => {
    const annA = makeAnnotation("ann-guard-a", "A annotation");
    {
      const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
        await loadPhoneModules();

      signInVerified(useAuthStore, ACCT_A, EMAIL_A);
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("A original"), { from: 1, to: 1 });
      composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, annA);
      newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("A nc original"));
      interviewMod.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, {
          pageIndex: 0,
          answers: [
            {
              selected: ["A iv original"],
              otherText: "",
              otherSelected: false,
            },
          ],
        });

      signInVerified(useAuthStore, ACCT_B, EMAIL_B);
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("B original"), { from: 1, to: 1 });

      useAuthStore.getState().setSignedOut();
      const localSnapshotBefore = snapshotStorage(window.localStorage);
      const sessionSnapshotBefore = snapshotStorage(window.sessionStorage);

      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("signed-out overwrite"), {
          from: 1,
          to: 1,
        });
      composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(
          ADDRESS,
          makeAnnotation("ann-signed-out", "signed-out"),
        );
      canvasMod.persistWindowCanvasAnnotations(
        composerMod.useComposerDraftStore.getState().drafts,
      );
      newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("signed-out nc"));
      interviewMod.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, {
          pageIndex: 0,
          answers: [
            {
              selected: ["signed-out iv"],
              otherText: "",
              otherSelected: false,
            },
          ],
        });

      expect(snapshotStorage(window.localStorage)).toEqual(localSnapshotBefore);
      expect(snapshotStorage(window.sessionStorage)).toEqual(
        sessionSnapshotBefore,
      );
    }

    const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
      await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A original"),
    );
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annA]);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("A nc original"));
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["A iv original"]);

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B original"),
    );
  });

  it("prevents a late image settle, late selection write, or late annotation after A->B switch from landing under B or corrupting A, while applying for same-account control", async () => {
    vi.resetModules();
    const [rtl, authMod, composerMod, canvasMod, editorFixtureMod, hookMod] =
      await Promise.all([
        import("@testing-library/react"),
        import("@/stores/auth/auth-store"),
        import("@/stores/composer/composer-draft-store"),
        import("@/stores/composer/composer-canvas-persistence"),
        import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures"),
        import("@/components/chat/composer/use-chat-composer-draft"),
      ]);

    const { act, cleanup, renderHook } = rtl;
    const annA = makeAnnotation("ann-late-a", "A kept annotation");
    const annB = makeAnnotation("ann-late-b", "B kept annotation");
    const annALate = makeAnnotation("ann-late-a-control", "A control flush");
    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);

    const pendingContent = pendingImageDoc("draft from A", "img-a-1");
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, pendingContent, { from: 1, to: 1 });
    composerMod.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(ADDRESS, annA);

    const fakeEditor = editorFixtureMod.createFakeComposerPromptEditorHandle({
      ready: true,
      content: pendingContent,
      selection: { from: 1, to: 1 },
      isEmpty: false,
      onFocus: null,
      onClear: null,
    });

    let capturedDocHandler: (
      next: JsonContent,
      selection: { from: number; to: number },
    ) => void = () => undefined;

    let docHandlerCalls = 0;
    const handleWithSettle: ComposerPromptEditorHandle = {
      ...fakeEditor.handle,
      rewriteImageAttachmentHashById: (
        id: string,
        rewrite: ImageAttachmentRewrite,
      ): boolean => {
        const current = fakeEditor.getContent();
        const raw = JSON.stringify(current);
        if (!raw.includes(id)) return false;
        const settled: JsonContent = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "draft from A" },
                {
                  type: "imageAttachment",
                  attrs: {
                    id,
                    fileName: rewrite.fileName,
                    b64content: null,
                    hash: rewrite.hash,
                    mimeType: rewrite.mimeType,
                    size: rewrite.size,
                    byHashEligible: rewrite.byHashEligible,
                  },
                },
              ],
            },
          ],
        };
        fakeEditor.setContent(settled, { from: 1, to: 1 });
        docHandlerCalls += 1;
        capturedDocHandler(settled, { from: 1, to: 1 });
        return true;
      },
    };
    fakeEditor.editorRef.current = handleWithSettle;

    try {
      const { result } = renderHook(() =>
        hookMod.useChatComposerDraft({
          address: ADDRESS,
          hostId: "host-1",
          followsStoredDraft: true,
          editorRef: fakeEditor.editorRef,
          editorReadyTick: 1,
          chatTitle: "Chat",
          epicTitle: "Epic",
        }),
      );

      // Capture A's actual callbacks BEFORE switching to B.
      capturedDocHandler = result.current.handleDocumentChange;
      const capturedSelectionHandlerA = result.current.handleSelectionChange;
      const lateSelection = { from: 4, to: 4 } as const;

      // Switch to Account B and give B its own draft, selection, and canvas annotation at ADDRESS.
      act(() => {
        signInVerified(authMod.useAuthStore, ACCT_B, EMAIL_B);
        composerMod.useComposerDraftStore
          .getState()
          .setSnapshot(ADDRESS, typed("draft from B"), { from: 2, to: 2 });
        composerMod.useComposerDraftStore
          .getState()
          .addBrowserAnnotation(ADDRESS, annB);
      });

      // Keep A's pending image content in the editor so rewriteImageAttachmentHashById
      // actually reaches its write path (capturedDocHandler -> handleDocumentChange).
      fakeEditor.setContent(pendingContent, { from: 1, to: 1 });

      // Invoke all 3 captured Account A callbacks AFTER Account B is bound.
      act(() => {
        const rewrote = handleWithSettle.rewriteImageAttachmentHashById(
          "img-a-1",
          {
            hash: "f".repeat(64),
            fileName: "capture.png",
            mimeType: "image/png",
            size: 16,
            byHashEligible: true,
          },
        );
        expect(rewrote).toBe(true);
        expect(docHandlerCalls).toBe(1);
        capturedSelectionHandlerA(lateSelection, false);
        // The window's canvas flush after the switch saves only B's drafts.
        canvasMod.persistWindowCanvasAnnotations(
          composerMod.useComposerDraftStore.getState().drafts,
        );
      });

      // Account B's draft, selection, and canvas annotations at ADDRESS must stay untouched.
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("draft from B"),
      );
      expect(composerMod.readComposerDraftSnapshot(ADDRESS).selection).toEqual({
        from: 2,
        to: 2,
      });
      expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annB]);
      const rawDraftsB = readZustandMap(
        recordMapStorageKey(
          recordMapStorageKey(COMPOSER_KEY, ACCT_B),
          JSON.stringify(["drafts", stampedKey(ACCT_B, CHAT_KEY)]),
        ),
        "drafts",
      );
      expect(
        JSON.stringify(rawDraftsB[stampedKey(ACCT_B, CHAT_KEY)]),
      ).not.toContain("f".repeat(64));

      // Account A's persisted draft & annotation remain intact (uncorrupted by B or stale settle).
      act(() => {
        signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
      });
      const restoredA = composerMod.readStoredComposerDraftContent(ADDRESS);
      expect(restoredA).toEqual(typed("draft from A"));
      expect(JSON.stringify(restoredA)).not.toContain("f".repeat(64));
      expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([annA]);

      // Same-account control: while Account A stays bound, A's fresh callbacks apply cleanly.
      const controlHook = renderHook(() =>
        hookMod.useChatComposerDraft({
          address: ADDRESS,
          hostId: "host-1",
          followsStoredDraft: true,
          editorRef: fakeEditor.editorRef,
          editorReadyTick: 2,
          chatTitle: "Chat",
          epicTitle: "Epic",
        }),
      );
      capturedDocHandler = controlHook.result.current.handleDocumentChange;
      const selectionHandlerControl =
        controlHook.result.current.handleSelectionChange;
      fakeEditor.setContent(pendingContent, { from: 1, to: 1 });

      act(() => {
        const rewroteControl = handleWithSettle.rewriteImageAttachmentHashById(
          "img-a-1",
          {
            hash: "e".repeat(64),
            fileName: "capture.png",
            mimeType: "image/png",
            size: 16,
            byHashEligible: true,
          },
        );
        expect(rewroteControl).toBe(true);
        selectionHandlerControl(lateSelection, false);
        canvasMod.persistWindowCanvasAnnotations({
          [CHAT_KEY]: { browserAnnotations: [annA, annALate] },
        });
      });

      const updatedA = composerMod.readStoredComposerDraftContent(ADDRESS);
      expect(JSON.stringify(updatedA)).toContain("e".repeat(64));
      expect(composerMod.readComposerDraftSnapshot(ADDRESS).selection).toEqual(
        lateSelection,
      );
      expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        annA,
        annALate,
      ]);
    } finally {
      cleanup();
    }
  });

  it("serializes competing first claims before either document reads legacy text", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const grant = locks.holdGrants();
    const first = await loadPhoneModules();
    const second = await loadPhoneModules();
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: { [CHAT_KEY]: rawComposerRow("legacy", "legacy text") },
        },
      }),
    );
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    signInVerified(second.useAuthStore, ACCT_B, EMAIL_B);
    expect(readComposerOwnerlessClaim()).toBeUndefined();
    expect(
      first.composerMod.readStoredComposerDraftContent(ADDRESS),
    ).toBeNull();
    expect(
      second.composerMod.readStoredComposerDraftContent(ADDRESS),
    ).toBeNull();
    const claimed = navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    grant();
    await claimed;
    expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
    expect(first.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("legacy text"),
    );
    expect(
      second.composerMod.readStoredComposerDraftContent(ADDRESS),
    ).toBeNull();
  });

  it("preserves another chat's pending image and selection when the delayed first composer claim restores legacy text", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const grant = locks.holdGrants();
    const { useAuthStore, composerMod } = await loadPhoneModules();
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: { [CHAT_KEY]: rawComposerRow("legacy", "legacy text") },
        },
      }),
    );
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const editedAddress = { ...ADDRESS, chatId: "chat-2" };
    const pending = pendingImageDoc("pasted while claim waits", "img-pending");
    const selection = { from: 2, to: 2 };
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(editedAddress, pending, selection);

    const claimBarrier = navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    grant();
    await claimBarrier;

    expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("legacy text"),
    );
    expect(
      composerMod.readComposerDraftSnapshot(editedAddress).content,
    ).toEqual(pending);
    expect(
      composerMod.readComposerDraftSnapshot(editedAddress).selection,
    ).toEqual(selection);
  });

  it("preserves another new-conversation draft's pending image and selection when the delayed first claim restores legacy text", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const grant = locks.holdGrants();
    const { useAuthStore, newChatMod } = await loadPhoneModules();
    window.localStorage.setItem(
      NEW_CONVERSATION_KEY,
      JSON.stringify({
        version: 1,
        state: {
          draftPatchesByEpicId: {
            [EPIC_ID]: rawNewChatPatch("legacy-modal", "legacy modal"),
          },
        },
      }),
    );
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const editedEpicId = "epic-2";
    const pending = pendingImageDoc(
      "pasted while modal claim waits",
      "img-modal",
    );
    const selection = { from: 2, to: 2 };
    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(editedEpicId, pending);
    newChatMod.useNewConversationModalStore
      .getState()
      .setSelection(editedEpicId, selection);

    const claimBarrier = navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    grant();
    await claimBarrier;

    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("legacy modal"));
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        editedEpicId
      ],
    ).toMatchObject({ content: pending, selection });
  });

  function withoutWebLocks(): void {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    locks.remove();
  }

  it("keeps a window card live through an inline claim, typing and reload without Web Locks", async () => {
    withoutWebLocks();
    const tab = await loadPhoneModules();
    const card = makeAnnotation("cafe11", "Legacy session");
    localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          ownerlessClaim: ACCT_A,
          drafts: {
            [stampedKey(ACCT_A, CHAT_KEY)]: rawComposerRow(
              "claimed",
              "A claimed draft",
            ),
          },
        },
      }),
    );
    sessionStorage.setItem(
      composerCanvasAnnotationsKey("session"),
      JSON.stringify({ [CHAT_KEY]: [card] }),
    );
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const store = tab.composerMod.useComposerDraftStore;
    expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
    store.getState().setSnapshot(ADDRESS, typed("after the claim"), null);
    expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
    await store.persist.rehydrate();
    expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    const reloaded = next.composerMod.useComposerDraftStore.getState().drafts;
    expect(reloaded[CHAT_KEY]?.content).toEqual(typed("after the claim"));
    expect(cardIdsAt(reloaded)).toEqual([card.annotationId]);
    signInVerified(next.useAuthStore, ACCT_B, EMAIL_B);
    expect(
      cardIdsAt(next.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual([]);
  });

  async function refusedCardClaim(schedule: "first" | "until edit") {
    withoutWebLocks();
    const tab = await loadPhoneModules();
    const card = makeAnnotation("cafe12", "Only a legacy card");
    const slot = composerCanvasAnnotationsKey("session");
    sessionStorage.setItem(slot, JSON.stringify({ [CHAT_KEY]: [card] }));
    const local = localStorage.setItem.bind(localStorage);
    const session = sessionStorage.setItem.bind(sessionStorage);
    let refused = 0;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (
          this === sessionStorage &&
          key === slot &&
          (schedule === "until edit" ||
            (refused === 0 &&
              value.includes(stampedKey(ACCT_A, CHAT_KEY)) &&
              value.includes("unassigned")))
        ) {
          refused++;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === localStorage ? local : session)(key, value);
      });
    afterCase(() => {
      write.mockRestore();
    });
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const store = tab.composerMod.useComposerDraftStore;

    expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
    write.mockRestore();
    return { card, store, refused };
  }

  it("promotes the live card when the inline claim cannot write its session record without Web Locks", async () => {
    const { card, store, refused } = await refusedCardClaim("first");
    expect(refused).toBe(1);
    store.getState().setSnapshot(ADDRESS, typed("after recovery"), null);
    expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
    expect(readSessionCanvasRecord()[CHAT_KEY]).toBeUndefined();
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    const reloaded = next.composerMod.useComposerDraftStore.getState().drafts;
    expect(reloaded[CHAT_KEY]?.content).toEqual(typed("after recovery"));
    expect(cardIdsAt(reloaded)).toEqual([card.annotationId]);
    signInVerified(next.useAuthStore, ACCT_B, EMAIL_B);
    expect(
      cardIdsAt(next.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual([]);
  });

  it("does not resurrect the removed card after the first session migration write fails", async () => {
    const { card, store, refused } = await refusedCardClaim("first");
    expect(refused).toBe(1);
    store.getState().removeBrowserAnnotation(ADDRESS, card.annotationId);
    expect(cardIdsAt(store.getState().drafts)).toEqual([]);
    expect(readSessionCanvasRecord()[CHAT_KEY]).toBeUndefined();
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      cardIdsAt(next.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual([]);
  });

  it("retains the claimed card when every session write fails until the next edit", async () => {
    const { card, store, refused } = await refusedCardClaim("until edit");
    expect(refused).toBeGreaterThan(0);
    store.getState().setSnapshot(ADDRESS, typed("recovered"), null);
    expect(cardIdsAt(store.getState().drafts)).toEqual([card.annotationId]);
    expect(readSessionCanvasRecord()[CHAT_KEY]).toBeUndefined();
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      cardIdsAt(next.composerMod.useComposerDraftStore.getState().drafts),
    ).toEqual([card.annotationId]);
  });

  it("claims a legacy draft and saves a different chat across reload without Web Locks", async () => {
    withoutWebLocks();
    const tab = await loadPhoneModules();
    const { withAccountStorageLock } = await import("../account-storage-lock");
    localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: { drafts: { [CHAT_KEY]: rawComposerRow("held", "unclaimed") } },
      }),
    );
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const other = { ...ADDRESS, chatId: "other" };
    tab.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(other, typed("new text"), { from: 1, to: 1 });
    await withAccountStorageLock(() => undefined);
    expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    expect(next.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("unclaimed"),
    );
    expect(next.composerMod.readStoredComposerDraftContent(other)).toEqual(
      typed("new text"),
    );
    signInVerified(next.useAuthStore, ACCT_B, EMAIL_B);
    expect(next.composerMod.readStoredComposerDraftContent(other)).toBeNull();
  });

  it("claims an interview during its first store read after sign-in without Web Locks", async () => {
    withoutWebLocks();
    vi.resetModules();
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const key = interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID);
    localStorage.setItem(
      key,
      JSON.stringify({
        pageIndex: 0,
        answers: [{ selected: ["Alpha"], otherText: "", otherSelected: false }],
      }),
    );
    const interview = await import("@/stores/composer/interview-draft-store");
    const { withAccountStorageLock } = await import("../account-storage-lock");
    await withAccountStorageLock(() => undefined);
    expect(
      interview.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["Alpha"]);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("saves a plain edit before reload without Web Locks or an unsaved warning", async () => {
    withoutWebLocks();
    const tab = await loadPhoneModules();
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const report = vi.spyOn(
      await import("@/lib/reportable-error-toast"),
      "reportableErrorToast",
    );
    afterCase(() => {
      report.mockRestore();
    });
    tab.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("durable"), null);
    const { withAccountStorageLock } = await import("../account-storage-lock");
    await withAccountStorageLock(() => undefined);
    expect(tab.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("durable"),
    );
    expect(report.mock.calls.map(([title]) => title)).not.toContain(
      "Your draft hasn't been saved.",
    );
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    expect(next.composerMod.readComposerDraftSnapshot(ADDRESS).content).toEqual(
      typed("durable"),
    );
  });

  it("retries the writable modal even if the earlier composer journal still refuses without Web Locks", async () => {
    withoutWebLocks();
    const tab = await loadPhoneModules();
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const { phoneDraftRowKey } = await import("../phone-draft-journal");
    const composerKey = phoneDraftRowKey(
      COMPOSER_KEY,
      ACCT_A,
      "pending",
      "active",
    );
    const modalKey = phoneDraftRowKey(
      NEW_CONVERSATION_KEY,
      ACCT_A,
      "pending",
      "active",
    );
    const report = vi.spyOn(
      await import("@/lib/reportable-error-toast"),
      "reportableErrorToast",
    );
    afterCase(() => {
      report.mockRestore();
    });
    let refuseModal = true;
    const local = localStorage.setItem.bind(localStorage);
    const session = sessionStorage.setItem.bind(sessionStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (
          this === localStorage &&
          (key === composerKey || (refuseModal && key === modalKey))
        )
          throw new DOMException("quota", "QuotaExceededError");
        (this === localStorage ? local : session)(key, value);
      });
    afterCase(() => {
      spy.mockRestore();
    });
    expect(() =>
      tab.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("still full"), null),
    ).toThrow("quota");
    expect(() =>
      tab.newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("can save")),
    ).toThrow("quota");
    refuseModal = false;
    const action = report.mock.calls.find(
      ([title]) => title === "Your draft hasn't been saved.",
    )?.[1]?.action;
    clickSaveRetry(action);
    expect(tab.composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    const persisted = readZustandMap(
      recordMapStorageKey(
        recordMapStorageKey(NEW_CONVERSATION_KEY, ACCT_A),
        JSON.stringify(["draftPatchesByEpicId", stampedKey(ACCT_A, EPIC_ID)]),
      ),
      "draftPatchesByEpicId",
    );
    expect(persisted[stampedKey(ACCT_A, EPIC_ID)]).toMatchObject({
      content: typed("can save"),
    });
    spy.mockRestore();
    clickSaveRetry(action);
    expect(tab.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("still full"),
    );
  });

  it("leaves an undecided legacy draft intact when the exclusive claim is refused", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const allow = locks.refuseRequests();
    const { useAuthStore, composerMod } = await loadPhoneModules();
    const record = JSON.stringify({
      version: 1,
      state: { drafts: { [CHAT_KEY]: rawComposerRow("held", "unclaimed") } },
    });
    window.localStorage.setItem(COMPOSER_KEY, record);
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    const other = { ...ADDRESS, chatId: "edited-without-lock" };
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(other, typed("new text"), { from: 1, to: 1 });
    expect(window.localStorage.getItem(COMPOSER_KEY)).toBe(record);
    const id = composerMod.readComposerDraftSnapshot(other).draftId;
    if (id === null) throw new Error("Expected the edited draft");
    const { pendingPhoneDraftWrite } = await import("../phone-draft-commits");
    expect(await pendingPhoneDraftWrite(id)).toBe(false);
    allow();
    // The first edit was unsaved until the interrupted writer could retry.
    await composerMod.useComposerDraftStore.persist.rehydrate();
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    expect(next.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("unclaimed"),
    );
    expect(next.composerMod.readStoredComposerDraftContent(other)).toEqual(
      typed("new text"),
    );
    next.composerMod.useComposerDraftStore.persist.clearStorage();
    const last = await loadPhoneModules();
    signInVerified(last.useAuthStore, ACCT_A, EMAIL_A);
    expect(last.composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(last.composerMod.readStoredComposerDraftContent(other)).toBeNull();
  });

  it("claims unstamped composer, new-conversation, interview, and canvas drafts on first verified sign-in, no-ops on reload, and hides them from account B", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const legacyAnn = makeAnnotation("ann-legacy", "Legacy phone annotation");
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [CHAT_KEY]: rawComposerRow("legacy-c", "Legacy composer"),
          },
          pendingSubmittedDraftDeletes: {
            "legacy-del": { hostId: "host-1", retract: false },
          },
          draftSlotsByAddress: {
            "epic-1:chat-slot": { draftId: "legacy-slot", used: true },
          },
        },
      }),
    );
    window.localStorage.setItem(
      NEW_CONVERSATION_KEY,
      JSON.stringify({
        version: 1,
        state: {
          draftPatchesByEpicId: {
            [EPIC_ID]: rawNewChatPatch("legacy-nc", "Legacy modal"),
          },
        },
      }),
    );
    window.localStorage.setItem(
      interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
      JSON.stringify(rawInterviewDraft("legacy-iv", "Legacy answer")),
    );
    window.sessionStorage.setItem(
      composerCanvasAnnotationsKey("session"),
      JSON.stringify({ [CHAT_KEY]: [legacyAnn] }),
    );

    {
      const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
        await loadPhoneModules();

      signInVerified(useAuthStore, ACCT_A, EMAIL_A);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );

      expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("Legacy composer"),
      );
      expect(
        composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes["legacy-del"],
      ).toEqual({ hostId: "host-1", retract: false });
      expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
        legacyAnn,
      ]);
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ]?.content,
      ).toEqual(typed("Legacy modal"));
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
          ?.selected,
      ).toEqual(["Legacy answer"]);

      expect(readZustandMap(COMPOSER_KEY, "drafts")[CHAT_KEY]).toBeUndefined();
      expect(
        readZustandMap(NEW_CONVERSATION_KEY, "draftPatchesByEpicId")[EPIC_ID],
      ).toBeUndefined();
      expect(
        window.localStorage.getItem(
          interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
        ),
      ).toBeNull();
      expect(readSessionCanvasRecord()[CHAT_KEY]).toBeUndefined();

      signInVerified(useAuthStore, ACCT_B, EMAIL_B);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(
        composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes,
      ).toEqual({});
      expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toBeUndefined();
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ],
      ).toBeUndefined();
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
      ).toBeNull();
    }

    // Second load for A: idempotent no-op, drafts remain intact under A only.
    const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
      await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("Legacy composer"),
    );
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
      legacyAnn,
    ]);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("Legacy modal"));
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["Legacy answer"]);
  });

  it("claims unstamped phone drafts on first unverified session admission and keeps them isolated from account B", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const legacyAnn = makeAnnotation("ann-unverified", "Unverified annotation");
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [CHAT_KEY]: rawComposerRow("u-c", "Unverified composer"),
          },
        },
      }),
    );
    window.localStorage.setItem(
      NEW_CONVERSATION_KEY,
      JSON.stringify({
        version: 1,
        state: {
          draftPatchesByEpicId: {
            [EPIC_ID]: rawNewChatPatch("u-nc", "Unverified modal"),
          },
        },
      }),
    );
    window.localStorage.setItem(
      interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
      JSON.stringify(rawInterviewDraft("u-iv", "Unverified answer")),
    );
    window.sessionStorage.setItem(
      composerCanvasAnnotationsKey("session"),
      JSON.stringify({ [CHAT_KEY]: [legacyAnn] }),
    );

    const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
      await loadPhoneModules();
    signInUnverified(useAuthStore, ACCT_A, EMAIL_A);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );

    expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("Unverified composer"),
    );
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
      legacyAnn,
    ]);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("Unverified modal"));
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["Unverified answer"]);

    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toBeUndefined();
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ],
    ).toBeUndefined();
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toBeNull();
  });

  it("prefers the claiming account's existing stamped row over an unstamped row at the same key across all kinds", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const stampedAnn = makeAnnotation("ann-stamped-a", "A newer annotation");
    const unstampedAnn = makeAnnotation("ann-stale-u", "Stale annotation");

    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [CHAT_KEY]: rawComposerRow("old-c", "Unstamped composer"),
            [stampedKey(ACCT_A, CHAT_KEY)]: rawComposerRow(
              "new-c",
              "Stamped A composer",
            ),
          },
        },
      }),
    );
    window.localStorage.setItem(
      NEW_CONVERSATION_KEY,
      JSON.stringify({
        version: 1,
        state: {
          draftPatchesByEpicId: {
            [EPIC_ID]: rawNewChatPatch("old-nc", "Unstamped modal"),
            [stampedKey(ACCT_A, EPIC_ID)]: rawNewChatPatch(
              "new-nc",
              "Stamped A modal",
            ),
          },
        },
      }),
    );
    window.localStorage.setItem(
      interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
      JSON.stringify(rawInterviewDraft("old-iv", "Unstamped answer")),
    );
    window.localStorage.setItem(
      `${interviewDraftKeyPrefix()}${stampedKey(ACCT_A, `${encodeURIComponent(EPIC_ID)}:${encodeURIComponent(CHAT_ID)}:${encodeURIComponent(BLOCK_ID)}`)}`,
      JSON.stringify(rawInterviewDraft("new-iv", "Stamped A answer")),
    );
    window.sessionStorage.setItem(
      composerCanvasAnnotationsKey("session"),
      JSON.stringify({
        [CHAT_KEY]: [unstampedAnn],
        [stampedKey(ACCT_A, CHAT_KEY)]: [stampedAnn],
      }),
    );

    const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
      await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );

    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("Stamped A composer"),
    );
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("Stamped A modal"));
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["Stamped A answer"]);
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
      stampedAnn,
    ]);
  });

  it("recovers cleanly after a crash between composer ownerlessClaim and new-conversation/interview claim", async () => {
    const legacyAnn = makeAnnotation("ann-crash", "Crash legacy annotation");
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          ownerlessClaim: ACCT_A,
          drafts: {
            [stampedKey(ACCT_A, CHAT_KEY)]: rawComposerRow(
              "a-c",
              "A composer claimed before crash",
            ),
          },
        },
      }),
    );
    window.localStorage.setItem(
      NEW_CONVERSATION_KEY,
      JSON.stringify({
        version: 1,
        state: {
          draftPatchesByEpicId: {
            [EPIC_ID]: rawNewChatPatch("crash-nc", "Pending crash modal"),
          },
        },
      }),
    );
    window.localStorage.setItem(
      interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
      JSON.stringify(rawInterviewDraft("crash-iv", "Pending crash answer")),
    );
    window.sessionStorage.setItem(
      composerCanvasAnnotationsKey("session"),
      JSON.stringify({ [CHAT_KEY]: [legacyAnn] }),
    );

    const { useAuthStore, composerMod, canvasMod, newChatMod, interviewMod } =
      await loadPhoneModules();

    // B signs in first: claims nothing, sees none of them, unstamped rows stay unclaimed.
    signInVerified(useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ],
    ).toBeUndefined();
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toBeNull();
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toBeUndefined();

    expect(
      readZustandMap(NEW_CONVERSATION_KEY, "draftPatchesByEpicId")[EPIC_ID],
    ).toBeDefined();
    expect(
      window.localStorage.getItem(
        interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
      ),
    ).not.toBeNull();
    expect(readSessionCanvasRecord()[CHAT_KEY]).toBeDefined();

    // A signs in next and finishes claiming the remaining unstamped kinds.
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A composer claimed before crash"),
    );
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("Pending crash modal"));
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["Pending crash answer"]);
    expect(canvasMod.readWindowCanvasAnnotations()[CHAT_KEY]).toEqual([
      legacyAnn,
    ]);

    expect(
      readZustandMap(NEW_CONVERSATION_KEY, "draftPatchesByEpicId")[EPIC_ID],
    ).toBeUndefined();
    expect(
      window.localStorage.getItem(
        interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID),
      ),
    ).toBeNull();
    expect(readSessionCanvasRecord()[CHAT_KEY]).toBeUndefined();
  });

  it("handles unverified-to-verified arrival order for the same account vs a different account", async () => {
    {
      const { useAuthStore, composerMod, newChatMod, interviewMod } =
        await loadPhoneModules();
      signInUnverified(useAuthStore, ACCT_A, EMAIL_A);
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("A unverified"), { from: 1, to: 1 });
      newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("A unverified modal"));
      interviewMod.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, {
          pageIndex: 0,
          answers: [
            {
              selected: ["A unverified iv"],
              otherText: "",
              otherSelected: false,
            },
          ],
        });

      // Same id promotes from unverified to verified and keeps all drafts.
      signInVerified(useAuthStore, ACCT_A, EMAIL_A);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("A unverified"),
      );
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ]?.content,
      ).toEqual(typed("A unverified modal"));
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
          ?.selected,
      ).toEqual(["A unverified iv"]);

      // Different id switches cleanly without leaking A's drafts.
      signInVerified(useAuthStore, ACCT_B, EMAIL_B);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ],
      ).toBeUndefined();
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
      ).toBeNull();
    }
  });

  it("keeps a claim made in another tab when a stale tab edits and clears an unrelated draft", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const allow = locks.refuseRequests();
    const stale = await loadPhoneModules();
    const legacy = JSON.stringify({
      version: 1,
      state: {
        drafts: { [CHAT_KEY]: rawComposerRow("legacy", "legacy survives") },
      },
    });
    window.localStorage.setItem(COMPOSER_KEY, legacy);
    signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      stale.composerMod.readStoredComposerDraftContent(ADDRESS),
    ).toBeNull();

    await navigator.locks
      .request("traycer-account-retirement", () => undefined)
      .catch(() => undefined);
    allow();
    const fresh = await loadPhoneModules();
    signInVerified(fresh.useAuthStore, ACCT_A, EMAIL_A);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );

    expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
    const otherAddress = { ...ADDRESS, chatId: "stale-tab-only" };
    stale.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(otherAddress, typed("temporary stale edit"), {
        from: 1,
        to: 1,
      });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    expect(
      stale.composerMod.readStoredComposerDraftContent(otherAddress),
    ).toEqual(typed("temporary stale edit"));
    stale.composerMod.useComposerDraftStore.getState().clearDraft(otherAddress);
    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      reloaded.composerMod.readStoredComposerDraftContent(ADDRESS),
    ).toEqual(typed("legacy survives"));
    expect(
      JSON.stringify(
        reloaded.composerMod.readStoredComposerDraftContent(otherAddress),
      ),
    ).not.toContain("temporary stale edit");
  });

  it("keeps the submitted draft row after its delete fence write is refused", async () => {
    const { useAuthStore, composerMod } = await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const composer = composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("submitted row"), {
      from: 1,
      to: 1,
    });
    const submittedId = composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (submittedId === null)
      throw new Error("expected a submitted draft identity");
    const fenceKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "pendingSubmittedDraftDeletes",
        stampedKey(ACCT_A, submittedId),
      ]),
    );
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    const refuseFence = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (
          this === window.localStorage &&
          (key === fenceKey ||
            (key.startsWith(recordMapStorageKey(COMPOSER_KEY, ACCT_A)) &&
              value.includes("pendingSubmittedDraftDeletes")))
        )
          throw new DOMException("quota", "QuotaExceededError");
        (this === window.localStorage ? local : session)(key, value);
      });
    try {
      expect(() =>
        composer
          .getState()
          .fenceAndDetachSubmittedDraft(ADDRESS, submittedId, "host-1"),
      ).toThrow("quota");
    } finally {
      refuseFence.mockRestore();
    }

    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      reloaded.composerMod.readComposerDraftSnapshot(ADDRESS),
    ).toMatchObject({
      content: typed("submitted row"),
      draftId: submittedId,
    });
    expect(
      reloaded.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes[submittedId],
    ).toBeUndefined();
  });

  it.each(["held", "refused"] as const)(
    "keeps a pending paste safe while the first account claim is %s",
    async (schedule) => {
      const locks = installFakeWebLocks();
      try {
        const legacy = JSON.stringify({
          version: 1,
          state: {
            drafts: { [CHAT_KEY]: rawComposerRow("legacy", "legacy text") },
          },
        });
        window.localStorage.setItem(COMPOSER_KEY, legacy);
        const grant = schedule === "held" ? locks.holdGrants() : null;
        const stopRefusing =
          schedule === "refused" ? locks.refuseRequests() : null;
        const { useAuthStore, composerMod } = await loadPhoneModules();
        signInVerified(useAuthStore, ACCT_A, EMAIL_A);
        const editedAddress = { ...ADDRESS, chatId: "pending-image-chat" };
        const imageHash = "a".repeat(64);
        const pending = hashedImageDoc(
          "pasted while claim waits",
          "pending-claim-image",
          imageHash,
        );
        const selection = { from: 2, to: 2 };
        composerMod.useComposerDraftStore
          .getState()
          .setSnapshot(editedAddress, pending, selection);

        const canonicalRowKey = recordMapStorageKey(
          recordMapStorageKey(COMPOSER_KEY, ACCT_A),
          JSON.stringify([
            "drafts",
            stampedKey(ACCT_A, chatDraftKey(editedAddress)),
          ]),
        );
        expect(window.localStorage.getItem(canonicalRowKey)).toBeNull();
        expect(window.localStorage.getItem(COMPOSER_KEY)).toBe(legacy);

        if (schedule === "held") {
          const barrier = navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          if (grant === null) throw new Error("expected the held claim grant");
          grant();
          await barrier;
        } else {
          if (stopRefusing === null)
            throw new Error("expected the refused claim release");
          const refusedBarrier = navigator.locks
            .request("traycer-account-retirement", () => undefined)
            .catch(() => undefined);
          await refusedBarrier;
          stopRefusing();
          await composerMod.useComposerDraftStore.persist.rehydrate();
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
        }

        expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
        expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
          typed("legacy text"),
        );
        expect(
          composerMod.readComposerDraftSnapshot(editedAddress).content,
        ).toEqual(pending);
        expect(
          composerMod.readComposerDraftSnapshot(editedAddress).selection,
        ).toEqual(selection);
        const { landingLiveImageRootHashes } =
          await import("@/lib/composer/landing-image-budget");
        expect(landingLiveImageRootHashes().has(imageHash)).toBe(true);

        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        const { landingLiveImageRootHashes: reloadedImageRoots } =
          await import("@/lib/composer/landing-image-budget");
        expect(
          reloaded.composerMod.readStoredComposerDraftContent(ADDRESS),
        ).toEqual(typed("legacy text"));
        expect(
          JSON.stringify(
            reloaded.composerMod.readStoredComposerDraftContent(editedAddress),
          ),
        ).toContain(imageHash);
        expect(reloadedImageRoots().has(imageHash)).toBe(true);
      } finally {
        locks.restore();
      }
    },
  );

  it("keeps D's stale caret from replacing F and restores D's authored image only after F retires", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const tabD = await loadPhoneModules();
    signInVerified(tabD.useAuthStore, ACCT_A, EMAIL_A);
    const hashD = "d".repeat(64);
    const authoredD = hashedImageDoc("authored in D", "image-from-D", hashD);
    tabD.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, authoredD, { from: 1, to: 1 });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const draftD = tabD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftD === null) throw new Error("expected draft D");

    const staleD = await loadPhoneModules();
    signInVerified(staleD.useAuthStore, ACCT_A, EMAIL_A);
    expect(staleD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
      draftD,
    );
    tabD.composerMod.useComposerDraftStore
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, draftD, "host-1");
    tabD.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(draftD);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    tabD.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("current in F"), { from: 1, to: 1 });
    const draftF = tabD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftF === null) throw new Error("expected draft F");
    expect(draftF).not.toBe(draftD);

    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const staleF = await loadPhoneModules();
    signInVerified(staleF.useAuthStore, ACCT_A, EMAIL_A);
    expect(staleF.composerMod.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
      draftF,
    );
    staleD.composerMod.useComposerDraftStore
      .getState()
      .setSelection(ADDRESS, { from: 2, to: 2 }, "host-1");
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const staleAuthoredD = hashedImageDoc(
      "edited in stale D",
      "image-from-D",
      hashD,
    );
    const canonicalRowKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
    );
    const currentFBytes = window.localStorage.getItem(canonicalRowKey);
    expect(currentFBytes).not.toBeNull();
    expect(currentFBytes).toContain("current in F");
    staleD.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, staleAuthoredD, { from: 2, to: 2 });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    expect(window.localStorage.getItem(canonicalRowKey)).toBe(currentFBytes);
    const whileFIsLive = await loadPhoneModules();
    signInVerified(whileFIsLive.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      whileFIsLive.composerMod.readStoredComposerDraftContent(ADDRESS),
    ).toEqual(typed("current in F"));
    expect(
      whileFIsLive.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
    ).toBe(draftF);

    whileFIsLive.composerMod.useComposerDraftStore
      .getState()
      .clearDraft(ADDRESS);
    whileFIsLive.composerMod.useComposerDraftStore
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, draftF, "host-1");
    whileFIsLive.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(draftF);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const vacantReload = await loadPhoneModules();
    signInVerified(vacantReload.useAuthStore, ACCT_A, EMAIL_A);
    const recoveredD =
      vacantReload.composerMod.readComposerDraftSnapshot(ADDRESS);
    expect(recoveredD.content).toEqual(staleAuthoredD);
    expect(recoveredD.draftId).not.toBeNull();
    expect(recoveredD.draftId).not.toBe(draftD);
    expect(recoveredD.draftId).not.toBe(draftF);
    const { landingLiveImageRootHashes } =
      await import("@/lib/composer/landing-image-budget");
    expect(landingLiveImageRootHashes().has(hashD)).toBe(true);
  });

  it("keeps a durable delete receipt when its content-free retirement marker write is refused", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const modules = await loadPhoneModules();
    signInVerified(modules.useAuthStore, ACCT_A, EMAIL_A);
    const composer = modules.composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("marker refusal text"), {
      from: 1,
      to: 1,
    });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const submittedId =
      modules.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (submittedId === null) throw new Error("expected submitted draft D");
    const fenceKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "pendingSubmittedDraftDeletes",
        stampedKey(ACCT_A, submittedId),
      ]),
    );
    const markerPrefix = "traycer-gui-app:composer-retired:records:";
    const canonicalRowKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
    );
    composer
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, submittedId, "host-1");
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    let markerRefused = false;
    const refuseMarker = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === window.localStorage && key.startsWith(markerPrefix)) {
          markerRefused = true;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? local : session)(key, value);
      });
    try {
      composer.getState().completeSubmittedDraftDelete(submittedId);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
    } finally {
      refuseMarker.mockRestore();
    }
    expect(markerRefused).toBe(true);
    expect(
      composer.getState().pendingSubmittedDraftDeletes[submittedId],
    ).toEqual({
      hostId: "host-1",
      retract: false,
    });
    expect(window.localStorage.getItem(fenceKey)).not.toBeNull();
    expect(window.localStorage.getItem(canonicalRowKey)).not.toBeNull();
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );

    const retry = await loadPhoneModules();
    signInVerified(retry.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      retry.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes[submittedId],
    ).toEqual({ hostId: "host-1", retract: false });
    retry.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(submittedId);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const markerEntries = () =>
      Object.entries(snapshotStorage(window.localStorage)).filter(([key]) =>
        key.startsWith(markerPrefix),
      );
    expect(markerEntries().length).toBeGreaterThan(0);
    for (const [, value] of markerEntries())
      expect(value).not.toContain("marker refusal text");

    const finalReload = await loadPhoneModules();
    signInVerified(finalReload.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      finalReload.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});
    expect(markerEntries().length).toBeGreaterThan(0);
    for (const [, value] of markerEntries())
      expect(value).not.toContain("marker refusal text");
  });

  it("does not enumerate localStorage keys for warm edits or receipt settlement", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const modules = await loadPhoneModules();
    signInVerified(modules.useAuthStore, ACCT_A, EMAIL_A);
    const composer = modules.composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("submitted text"), {
      from: 1,
      to: 1,
    });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const submittedId =
      modules.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (submittedId === null) throw new Error("expected submitted draft D");
    const enumerate = vi.spyOn(Storage.prototype, "key");
    onTestFinished(() => {
      enumerate.mockRestore();
    });

    composer
      .getState()
      .setSnapshot(
        { ...ADDRESS, chatId: "ordinary-edit" },
        typed("ordinary edit"),
        { from: 1, to: 1 },
      );
    composer
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, submittedId, "host-1");
    composer.getState().completeSubmittedDraftDelete(submittedId);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );

    expect(enumerate).not.toHaveBeenCalled();
  });

  it("clears a successful first row write after a later row in the same batch is refused", async () => {
    const { useAuthStore, composerMod } = await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const composer = composerMod.useComposerDraftStore;
    const firstAddress = { ...ADDRESS, chatId: "batch-1" };
    const secondAddress = { ...ADDRESS, chatId: "batch-2" };
    const firstKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "drafts",
        stampedKey(ACCT_A, chatDraftKey(firstAddress)),
      ]),
    );
    const secondKey = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify([
        "drafts",
        stampedKey(ACCT_A, chatDraftKey(secondAddress)),
      ]),
    );
    const firstRow = {
      ...composerMod.readComposerDraftSnapshot(firstAddress),
      ...rawComposerRow("batch-first", "first row"),
    };
    const secondRow = {
      ...composerMod.readComposerDraftSnapshot(secondAddress),
      ...rawComposerRow("batch-second", "second row"),
    };
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    let firstWriteCompleted = false;
    let secondWriteRefused = false;
    const failSecond = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === window.localStorage && key === firstKey) {
          local(key, value);
          firstWriteCompleted = true;
          return;
        }
        if (this === window.localStorage && key === secondKey) {
          secondWriteRefused = true;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? local : session)(key, value);
      });
    try {
      expect(() =>
        composer.setState((state) => ({
          drafts: {
            ...state.drafts,
            [chatDraftKey(firstAddress)]: firstRow,
            [chatDraftKey(secondAddress)]: secondRow,
          },
        })),
      ).toThrow("quota");
    } finally {
      failSecond.mockRestore();
    }
    expect(firstWriteCompleted).toBe(true);
    expect(secondWriteRefused).toBe(true);
    expect(window.localStorage.getItem(firstKey)).not.toBeNull();

    composer.persist.clearStorage();
    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      reloaded.composerMod.readStoredComposerDraftContent(firstAddress),
    ).toBeNull();
    expect(
      reloaded.composerMod.readStoredComposerDraftContent(secondAddress),
    ).toBeNull();
  });

  it.each([
    "edit",
    "settlement",
    "sibling",
    "sibling-after-settlement",
    "sibling-during-remove",
  ])(
    "recovers a refused detach when %s happens first after restart",
    async (first) => {
      const initial = await loadPhoneModules();
      signInVerified(initial.useAuthStore, ACCT_A, EMAIL_A);
      const composer = initial.composerMod.useComposerDraftStore;
      composer.getState().setSnapshot(ADDRESS, typed("submitted text"), {
        from: 1,
        to: 1,
      });
      const submittedId =
        initial.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
      if (submittedId === null)
        throw new Error("expected the submitted draft identity");
      const sibling = first.startsWith("sibling")
        ? await loadPhoneModules()
        : null;
      if (sibling !== null)
        signInVerified(sibling.useAuthStore, ACCT_A, EMAIL_A);
      const rowKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
      );
      const fenceKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify([
          "pendingSubmittedDraftDeletes",
          stampedKey(ACCT_A, submittedId),
        ]),
      );
      const local = window.localStorage.setItem.bind(window.localStorage);
      const session = window.sessionStorage.setItem.bind(window.sessionStorage);
      let fenceWritten = false;
      let draftWriteRefused = false;
      const refuseDetach = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (this === window.localStorage && key === fenceKey) {
            local(key, value);
            fenceWritten = true;
            return;
          }
          if (this === window.localStorage && key === rowKey) {
            expect(fenceWritten).toBe(true);
            draftWriteRefused = true;
            throw new DOMException("quota", "QuotaExceededError");
          }
          (this === window.localStorage ? local : session)(key, value);
        });
      try {
        expect(() =>
          composer
            .getState()
            .fenceAndDetachSubmittedDraft(ADDRESS, submittedId, "host-1"),
        ).toThrow("quota");
      } finally {
        refuseDetach.mockRestore();
      }
      expect(fenceWritten).toBe(true);
      expect(draftWriteRefused).toBe(true);

      const afterRestart = await loadPhoneModules();
      signInVerified(afterRestart.useAuthStore, ACCT_A, EMAIL_A);
      expect(
        afterRestart.composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes[submittedId],
      ).toEqual({ hostId: "host-1", retract: false });
      expect(
        afterRestart.composerMod.readStoredComposerDraftContent(ADDRESS),
      ).toEqual(typed("submitted text"));
      if (first === "sibling") {
        if (sibling === null)
          throw new Error("expected the preloaded sibling tab");
        const originalBytes = window.localStorage.getItem(rowKey);
        expect(originalBytes).not.toBeNull();
        const selection = { from: 7, to: 7 };
        sibling.composerMod.useComposerDraftStore
          .getState()
          .setSelection(ADDRESS, selection, "host-1");
        const siblingBytes = window.localStorage.getItem(rowKey);
        expect(siblingBytes).not.toBeNull();
        expect(siblingBytes).not.toBe(originalBytes);
        expect(
          sibling.composerMod.readComposerDraftSnapshot(ADDRESS).selection,
        ).toEqual(selection);

        afterRestart.composerMod.useComposerDraftStore
          .getState()
          .completeSubmittedDraftDelete(submittedId);
        const settled = await loadPhoneModules();
        signInVerified(settled.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          settled.composerMod.readComposerDraftSnapshot(ADDRESS),
        ).toMatchObject({
          content: typed("submitted text"),
          selection,
        });
        settled.composerMod.useComposerDraftStore
          .getState()
          .setSnapshot(ADDRESS, typed("fresh edit after sibling settlement"), {
            from: 8,
            to: 8,
          });
        const fresh = settled.composerMod.readComposerDraftSnapshot(ADDRESS);
        expect(fresh.draftId).not.toBeNull();
        expect(fresh.draftId).not.toBe(submittedId);
        settled.composerMod.useComposerDraftStore
          .getState()
          .completeSubmittedDraftDelete(submittedId);
        const finalTab = await loadPhoneModules();
        signInVerified(finalTab.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          finalTab.composerMod.readComposerDraftSnapshot(ADDRESS),
        ).toMatchObject({
          draftId: fresh.draftId,
          content: typed("fresh edit after sibling settlement"),
        });
        expect(
          finalTab.composerMod.useComposerDraftStore.getState()
            .pendingSubmittedDraftDeletes,
        ).toEqual({});
        return;
      }
      if (
        first === "sibling-after-settlement" ||
        first === "sibling-during-remove"
      ) {
        if (sibling === null)
          throw new Error("expected the preloaded sibling tab");
        const originalBytes = window.localStorage.getItem(rowKey);
        expect(originalBytes).not.toBeNull();
        const selection = { from: 8, to: 8 };
        if (first === "sibling-after-settlement") {
          afterRestart.composerMod.useComposerDraftStore
            .getState()
            .completeSubmittedDraftDelete(submittedId);
          sibling.composerMod.useComposerDraftStore
            .getState()
            .setSelection(ADDRESS, selection, "host-1");
        } else {
          const local = window.localStorage.removeItem.bind(
            window.localStorage,
          );
          const session = window.sessionStorage.removeItem.bind(
            window.sessionStorage,
          );
          let movedBeforeReceiptRemoval = false;
          const removeItem = vi
            .spyOn(Storage.prototype, "removeItem")
            .mockImplementation(function (this: Storage, key) {
              if (
                this === window.localStorage &&
                key === fenceKey &&
                !movedBeforeReceiptRemoval
              ) {
                movedBeforeReceiptRemoval = true;
                const beforeSiblingWrite = window.localStorage.getItem(rowKey);
                sibling.composerMod.useComposerDraftStore
                  .getState()
                  .setSelection(ADDRESS, selection, "host-1");
                // A nested write is journaled, but cannot enter the held grant.
                expect(window.localStorage.getItem(rowKey)).toBe(
                  beforeSiblingWrite,
                );
              }
              (this === window.localStorage ? local : session)(key);
            });
          try {
            afterRestart.composerMod.useComposerDraftStore
              .getState()
              .completeSubmittedDraftDelete(submittedId);
          } finally {
            removeItem.mockRestore();
          }
          expect(movedBeforeReceiptRemoval).toBe(true);
        }
        const siblingBytes = window.localStorage.getItem(rowKey);
        expect(siblingBytes).not.toBeNull();
        expect(siblingBytes).not.toBe(originalBytes);
        expect(
          sibling.composerMod.readComposerDraftSnapshot(ADDRESS).selection,
        ).toEqual(selection);

        const settled = await loadPhoneModules();
        signInVerified(settled.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          settled.composerMod.readStoredComposerDraftContent(ADDRESS),
        ).toEqual(typed("submitted text"));
        expect(
          settled.composerMod.readComposerDraftSnapshot(ADDRESS).selection,
        ).toEqual(selection);
        settled.composerMod.useComposerDraftStore
          .getState()
          .setSnapshot(ADDRESS, typed("fresh edit after sibling settlement"), {
            from: 8,
            to: 8,
          });
        const fresh = settled.composerMod.readComposerDraftSnapshot(ADDRESS);
        if (fresh.draftId === null)
          throw new Error("expected the fresh edit to have a draft identity");
        expect(fresh.draftId).not.toBe(submittedId);

        const finalReload = await loadPhoneModules();
        signInVerified(finalReload.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          finalReload.composerMod.readComposerDraftSnapshot(ADDRESS),
        ).toMatchObject({
          content: typed("fresh edit after sibling settlement"),
          selection,
          draftId: fresh.draftId,
        });
        expect(
          finalReload.composerMod.useComposerDraftStore.getState()
            .pendingSubmittedDraftDeletes,
        ).toEqual({});
        return;
      }
      if (first === "settlement") {
        afterRestart.composerMod.useComposerDraftStore
          .getState()
          .completeSubmittedDraftDelete(submittedId);
        const recovered = await loadPhoneModules();
        signInVerified(recovered.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          recovered.composerMod.readComposerDraftSnapshot(ADDRESS),
        ).toMatchObject({
          content: typed("submitted text"),
          draftId: null,
        });
        expect(
          recovered.composerMod.useComposerDraftStore.getState()
            .pendingSubmittedDraftDeletes,
        ).toEqual({});
        return;
      }
      afterRestart.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("edit before completion"), {
          from: 2,
          to: 2,
        });
      const beforeCompletion =
        afterRestart.composerMod.readComposerDraftSnapshot(ADDRESS);
      if (beforeCompletion.draftId === null)
        throw new Error(
          "expected the recovered draft to have a fresh identity",
        );
      expect(beforeCompletion.draftId).not.toBe(submittedId);
      expect(beforeCompletion.content).toEqual(typed("edit before completion"));
      expect(
        afterRestart.composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes[submittedId],
      ).toEqual({ hostId: "host-1", retract: false });

      afterRestart.composerMod.useComposerDraftStore
        .getState()
        .completeSubmittedDraftDelete(submittedId);
      expect(
        afterRestart.composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes[submittedId],
      ).toBeUndefined();
      expect(
        afterRestart.composerMod.readComposerDraftSnapshot(ADDRESS),
      ).toMatchObject({
        content: typed("edit before completion"),
        draftId: beforeCompletion.draftId,
      });
      afterRestart.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("edit after completion"), {
          from: 3,
          to: 3,
        });

      const finalReload = await loadPhoneModules();
      signInVerified(finalReload.useAuthStore, ACCT_A, EMAIL_A);
      expect(
        finalReload.composerMod.readComposerDraftSnapshot(ADDRESS),
      ).toMatchObject({
        content: typed("edit after completion"),
        draftId: beforeCompletion.draftId,
      });
      expect(
        finalReload.composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes,
      ).toEqual({});
    },
  );

  it("does not restore a completed legacy-composer fence on a fresh reload", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const legacyId = "legacy-composer-7f1c1d2a-9b4e-4d8e-8f2a-3c5b6d7e8f90";
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [CHAT_KEY]: rawComposerRow(legacyId, "legacy submitted text"),
          },
          pendingSubmittedDraftDeletes: {
            [legacyId]: { hostId: "host-legacy", retract: false },
          },
        },
      }),
    );
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const pending =
      first.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes;
    expect(Object.keys(pending)).toHaveLength(1);
    const derivedId = "de1163cc-8dfa-5d11-9ad0-a350cc095612";
    expect(pending[derivedId]).toEqual({
      hostId: "host-legacy",
      retract: false,
    });
    first.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(derivedId);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    expect(
      first.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});

    const reloaded = await loadPhoneModules();
    signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      reloaded.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});
  });

  it("retires sequential submitted ids across stale writers and a paused storage setter", async () => {
    const initial = await loadPhoneModules();
    signInVerified(initial.useAuthStore, ACCT_A, EMAIL_A);
    initial.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("same submitted text"), {
        from: 1,
        to: 1,
      });
    const draftD =
      initial.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftD === null) throw new Error("expected submitted identity D");

    const staleD = await loadPhoneModules();
    signInVerified(staleD.useAuthStore, ACCT_A, EMAIL_A);
    expect(staleD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
      draftD,
    );
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    let settledBeforeStaleCommit = false;
    let staleCommitCompleted = false;
    const pauseSetter = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        const isStaleWrite =
          this === window.localStorage &&
          value.includes("paused stale D write") &&
          !settledBeforeStaleCommit;
        if (isStaleWrite) {
          initial.composerMod.useComposerDraftStore
            .getState()
            .fenceAndDetachSubmittedDraft(ADDRESS, draftD, "host-1");
          initial.composerMod.useComposerDraftStore
            .getState()
            .completeSubmittedDraftDelete(draftD);
          settledBeforeStaleCommit = true;
        }
        (this === window.localStorage ? local : session)(key, value);
        if (isStaleWrite) staleCommitCompleted = true;
      });
    try {
      staleD.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("paused stale D write"), {
          from: 2,
          to: 2,
        });
    } finally {
      pauseSetter.mockRestore();
    }
    expect(settledBeforeStaleCommit).toBe(true);
    expect(staleCommitCompleted).toBe(true);

    const afterD = await loadPhoneModules();
    signInVerified(afterD.useAuthStore, ACCT_A, EMAIL_A);
    expect(afterD.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("paused stale D write"),
    );
    expect(
      afterD.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});
    afterD.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("same submitted text"), {
        from: 1,
        to: 1,
      });
    const draftF =
      afterD.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftF === null) throw new Error("expected submitted identity F");
    expect(draftF).not.toBe(draftD);

    const staleF = await loadPhoneModules();
    signInVerified(staleF.useAuthStore, ACCT_A, EMAIL_A);
    expect(staleF.composerMod.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
      draftF,
    );
    afterD.composerMod.useComposerDraftStore
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, draftF, "host-1");
    afterD.composerMod.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(draftF);

    staleF.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("stale sibling after D and F settled"), {
        from: 8,
        to: 8,
      });
    const finalReload = await loadPhoneModules();
    signInVerified(finalReload.useAuthStore, ACCT_A, EMAIL_A);
    const retained = finalReload.composerMod.readComposerDraftSnapshot(ADDRESS);
    expect(retained.content).toEqual(
      typed("stale sibling after D and F settled"),
    );
    expect(retained.draftId).not.toBeNull();
    expect(retained.draftId).not.toBe(draftD);
    expect(retained.draftId).not.toBe(draftF);
    expect(retained.selection).toEqual({ from: 8, to: 8 });
    expect(
      finalReload.composerMod.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});
  });

  it.each(["newer sibling edit", "sibling settles D"] as const)(
    "does not replay an applied pending edit over %s after cleanup refusal",
    async (schedule) => {
      const locks = installFakeWebLocks();
      try {
        const first = await loadPhoneModules();
        signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
        first.composerMod.useComposerDraftStore
          .getState()
          .setSnapshot(ADDRESS, typed("submitted D"), {
            from: 1,
            to: 1,
          });
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        const draftD =
          first.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
        if (draftD === null) throw new Error("expected draft D");

        const sibling = await loadPhoneModules();
        signInVerified(sibling.useAuthStore, ACCT_A, EMAIL_A);
        expect(
          sibling.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
        ).toBe(draftD);
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );

        const canonicalKey = recordMapStorageKey(
          recordMapStorageKey(COMPOSER_KEY, ACCT_A),
          JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
        );
        const activePendingKey = recordMapStorageKey(
          recordMapStorageKey(COMPOSER_KEY, ACCT_A),
          JSON.stringify(["pending", "active"]),
        );
        const local = window.localStorage.removeItem.bind(window.localStorage);
        const session = window.sessionStorage.removeItem.bind(
          window.sessionStorage,
        );
        let cleanupRefused = false;
        const refusePendingCleanup = vi
          .spyOn(Storage.prototype, "removeItem")
          .mockImplementation(function (this: Storage, key) {
            if (this === window.localStorage && key === activePendingKey) {
              expect(window.localStorage.getItem(canonicalKey)).toContain(
                "older D edit",
              );
              expect(
                window.localStorage.getItem(activePendingKey),
              ).not.toBeNull();
              cleanupRefused = true;
              throw new DOMException("quota", "QuotaExceededError");
            }
            (this === window.localStorage ? local : session)(key);
          });
        const releaseGrant = locks.holdGrants();
        try {
          first.composerMod.useComposerDraftStore
            .getState()
            .setSnapshot(ADDRESS, typed("older D edit"), {
              from: 2,
              to: 2,
            });
          expect(window.localStorage.getItem(canonicalKey)).toContain(
            "submitted D",
          );
          expect(window.localStorage.getItem(activePendingKey)).toBeNull();
          const applied = navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          releaseGrant();
          await applied;
        } finally {
          refusePendingCleanup.mockRestore();
        }
        expect(cleanupRefused).toBe(true);
        expect(window.localStorage.getItem(canonicalKey)).toContain(
          "older D edit",
        );
        expect(window.localStorage.getItem(activePendingKey)).not.toBeNull();

        if (schedule === "newer sibling edit") {
          sibling.composerMod.useComposerDraftStore
            .getState()
            .setSnapshot(ADDRESS, typed("newer sibling D"), {
              from: 3,
              to: 3,
            });
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
        } else {
          sibling.composerMod.useComposerDraftStore
            .getState()
            .clearDraft(ADDRESS);
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          sibling.composerMod.useComposerDraftStore
            .getState()
            .fenceAndDetachSubmittedDraft(ADDRESS, draftD, "host-1");
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          sibling.composerMod.useComposerDraftStore
            .getState()
            .completeSubmittedDraftDelete(draftD);
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
        }

        const cold = await loadPhoneModules();
        signInVerified(cold.useAuthStore, ACCT_A, EMAIL_A);
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        expect(window.localStorage.getItem(activePendingKey)).toBeNull();
        if (schedule === "newer sibling edit") {
          expect(
            cold.composerMod.readStoredComposerDraftContent(ADDRESS),
          ).toEqual(typed("newer sibling D"));
          expect(
            cold.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
          ).toBe(draftD);
        } else {
          const coldRow = cold.composerMod.readComposerDraftSnapshot(ADDRESS);
          expect(JSON.stringify(coldRow.content)).not.toContain("older D edit");
          expect(coldRow.draftId).not.toBe(draftD);
          expect(
            cold.composerMod.useComposerDraftStore.getState()
              .pendingSubmittedDraftDeletes,
          ).toEqual({});
        }
      } finally {
        locks.restore();
      }
    },
  );

  it("drops an A edit held through sign-out and B return without writing before grant", async () => {
    const locks = installFakeWebLocks();
    try {
      const legacy = JSON.stringify({
        version: 1,
        state: {
          drafts: { [CHAT_KEY]: rawComposerRow("legacy", "legacy text") },
        },
      });
      window.localStorage.setItem(COMPOSER_KEY, legacy);
      const { useAuthStore, composerMod } = await loadPhoneModules();
      signInVerified(useAuthStore, ACCT_A, EMAIL_A);
      const editedAddress = { ...ADDRESS, chatId: "uncommitted-A" };
      const grant = locks.holdGrants();
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(editedAddress, typed("uncommitted A text"), {
          from: 1,
          to: 1,
        });
      const canonicalRowKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify([
          "drafts",
          stampedKey(ACCT_A, chatDraftKey(editedAddress)),
        ]),
      );
      const activePendingKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify(["pending", "active"]),
      );
      expect(window.localStorage.getItem(canonicalRowKey)).toBeNull();
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();
      expect(window.localStorage.getItem(COMPOSER_KEY)).toBe(legacy);
      expect(
        JSON.stringify(snapshotStorage(window.localStorage)),
      ).not.toContain(editedAddress.chatId);
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);

      useAuthStore.getState().setSignedOut();
      signInVerified(useAuthStore, ACCT_B, EMAIL_B);
      signInVerified(useAuthStore, ACCT_A, EMAIL_A);

      const barrier = navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      grant();
      await barrier;
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("legacy text"),
      );

      expect(window.localStorage.getItem(canonicalRowKey)).toBeNull();
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();
      expect(
        JSON.stringify(snapshotStorage(window.localStorage)),
      ).not.toContain("uncommitted A text");
      expect(readComposerOwnerlessClaim()).toBe(ACCT_A);

      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(editedAddress, typed("retry after return"), {
          from: 2,
          to: 2,
        });
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      expect(composerMod.readStoredComposerDraftContent(editedAddress)).toEqual(
        typed("retry after return"),
      );
      expect(window.localStorage.getItem(canonicalRowKey)).not.toBeNull();
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();
    } finally {
      locks.restore();
    }
  });

  it("keeps a denied edit unload-protected and retries it on the next edit without early writes", async () => {
    const locks = installFakeWebLocks();
    try {
      const legacy = JSON.stringify({
        version: 1,
        state: {
          drafts: { [CHAT_KEY]: rawComposerRow("legacy", "legacy text") },
        },
      });
      window.localStorage.setItem(COMPOSER_KEY, legacy);
      const stopRefusing = locks.refuseRequests();
      const { useAuthStore, composerMod } = await loadPhoneModules();
      signInVerified(useAuthStore, ACCT_A, EMAIL_A);
      const errors = await import("@/lib/reportable-error-toast");
      const report = vi.spyOn(errors, "reportableErrorToast");
      const editedAddress = { ...ADDRESS, chatId: "denied-edit" };
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(editedAddress, typed("held after denial"), {
          from: 1,
          to: 1,
        });
      const canonicalRowKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify([
          "drafts",
          stampedKey(ACCT_A, chatDraftKey(editedAddress)),
        ]),
      );
      const activePendingKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify(["pending", "active"]),
      );
      const refused = navigator.locks
        .request("traycer-account-retirement", () => undefined)
        .catch(() => undefined);
      await refused;
      expect(window.localStorage.getItem(canonicalRowKey)).toBeNull();
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();
      expect(window.localStorage.getItem(COMPOSER_KEY)).toBe(legacy);
      expect(
        JSON.stringify(snapshotStorage(window.localStorage)),
      ).not.toContain(editedAddress.chatId);
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);

      const notice = report.mock.calls.find(
        ([message]) => message === "Your draft hasn't been saved.",
      );
      expect(notice?.[1]?.action).toMatchObject({ label: "Retry" });
      expect(notice?.[2]).toMatchObject({ source: "Composer" });
      report.mockRestore();
      stopRefusing();
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(editedAddress, typed("retry on next edit"), {
          from: 2,
          to: 2,
        });
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      await composerMod.useComposerDraftStore.persist.rehydrate();
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      expect(readComposerOwnerlessClaim()).toBe(ACCT_A);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("legacy text"),
      );
      expect(composerMod.readStoredComposerDraftContent(editedAddress)).toEqual(
        typed("retry on next edit"),
      );
      expect(window.localStorage.getItem(canonicalRowKey)).not.toBeNull();
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();
      const fresh = await loadPhoneModules();
      signInVerified(fresh.useAuthStore, ACCT_A, EMAIL_A);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      expect(
        fresh.composerMod.readStoredComposerDraftContent(editedAddress),
      ).toEqual(typed("retry on next edit"));
    } finally {
      locks.restore();
    }
  });

  it.each(["vacant", "occupied", "occupied with Retry"])(
    "keeps only the last stale D prefix when its address is %s",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      first.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("original D"), { from: 1, to: 1 });
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      const draftD =
        first.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
      if (draftD === null) throw new Error("expected draft D");

      const staleSibling = await loadPhoneModules();
      signInVerified(staleSibling.useAuthStore, ACCT_A, EMAIL_A);
      expect(
        staleSibling.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
      ).toBe(draftD);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );

      const canonicalKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
      );
      const activePendingKey = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify(["pending", "active"]),
      );
      const grant = locks.holdGrants();
      first.composerMod.useComposerDraftStore
        .getState()
        .fenceAndDetachSubmittedDraft(ADDRESS, draftD, "host-1");
      first.composerMod.useComposerDraftStore
        .getState()
        .completeSubmittedDraftDelete(draftD);
      let draftF: string | null = null;
      if (mode !== "vacant") {
        first.composerMod.useComposerDraftStore
          .getState()
          .setSnapshot(ADDRESS, typed("current F"), { from: 1, to: 1 });
        draftF = first.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
        if (draftF === null) throw new Error("expected draft F");
        expect(draftF).not.toBe(draftD);
      }
      const stalePrefixOne = typed("prefix one incomplete");
      const staleFinalText = "complete stale text after prefix two";
      const hash = "c".repeat(64);
      const staleFinal = hashedImageDoc(
        staleFinalText,
        "stale-final-image",
        hash,
      );
      staleSibling.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, stalePrefixOne, { from: 2, to: 2 });
      staleSibling.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, staleFinal, { from: 9, to: 9 });
      expect(window.localStorage.getItem(canonicalKey)).toContain("original D");
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();

      const flushQueuedWrites = navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      grant();
      await flushQueuedWrites;
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();

      if (draftF !== null) {
        const { landingLiveImageRootHashes } =
          await import("@/lib/composer/landing-image-budget");
        expect(landingLiveImageRootHashes().has(hash)).toBe(true);
        const currentF = await loadPhoneModules();
        signInVerified(currentF.useAuthStore, ACCT_A, EMAIL_A);
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        expect(
          currentF.composerMod.readStoredComposerDraftContent(ADDRESS),
        ).toEqual(typed("current F"));
        expect(
          currentF.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
        ).toBe(draftF);

        currentF.composerMod.useComposerDraftStore
          .getState()
          .clearDraft(ADDRESS);
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        currentF.composerMod.useComposerDraftStore
          .getState()
          .fenceAndDetachSubmittedDraft(ADDRESS, draftF, "host-1");
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        const other = { epicId: EPIC_ID, chatId: "chat-b" };
        const editor = currentF.composerMod.useComposerDraftStore.getState();
        editor.setSnapshot(other, typed("existing B"), null);
        await saved();
        const release = locks.holdGrants();
        const denied =
          mode === "occupied with Retry" ? await refuseSecondAppend() : null;
        editor.completeSubmittedDraftDelete(draftF);
        editor.setSnapshot(other, typed("one two"), { from: 6, to: 6 });
        const finished = saved();
        release();
        await finished;
        const checkB = (
          mod: typeof currentF.composerMod,
          text: string,
          position: number,
        ) => {
          const b = mod.readComposerDraftSnapshot(other);
          expect(b).toMatchObject({
            content: typed(text),
            selection: { from: position, to: position },
          });
          expect(b.generation).toBeGreaterThan(b.syncedGeneration);
        };
        checkB(currentF.composerMod, "one two", 6);
        if (denied !== null) {
          expect(
            currentF.composerMod.readStoredComposerDraftContent(other),
          ).toEqual(typed("existing B"));
          denied(1)();
          await saved();
          checkB(currentF.composerMod, "one two", 6);
        }
        expect(
          currentF.composerMod.readComposerDraftSnapshot(ADDRESS).content,
        ).toEqual(staleFinal);
        expect(
          currentF.composerMod.readStoredComposerDraftContent(other),
        ).toEqual(typed("one two"));
        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        checkB(reloaded.composerMod, "one two", 6);
        editor.setSnapshot(other, typed("one two!"), { from: 8, to: 8 });
        await saved();
        checkB(currentF.composerMod, "one two!", 8);
        const finalB = await loadPhoneModules();
        signInVerified(finalB.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        checkB(finalB.composerMod, "one two!", 8);
      }
      const recovered = await loadPhoneModules();
      signInVerified(recovered.useAuthStore, ACCT_A, EMAIL_A);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      const recoveredRow =
        recovered.composerMod.readComposerDraftSnapshot(ADDRESS);
      expect(recoveredRow.content).toEqual(staleFinal);
      expect(recoveredRow.content).not.toEqual(stalePrefixOne);
      expect(recoveredRow.draftId).not.toBeNull();
      expect(recoveredRow.draftId).not.toBe(draftD);
      expect(recoveredRow.draftId).not.toBe(draftF);
      expect(recoveredRow.selection).toEqual({ from: 9, to: 9 });
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();

      const recoveredId = recoveredRow.draftId;
      if (recoveredId === null)
        throw new Error("expected the recovered stale draft identity");
      recovered.composerMod.useComposerDraftStore
        .getState()
        .clearDraft(ADDRESS);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      recovered.composerMod.useComposerDraftStore
        .getState()
        .fenceAndDetachSubmittedDraft(ADDRESS, recoveredId, "host-1");
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      recovered.composerMod.useComposerDraftStore
        .getState()
        .completeSubmittedDraftDelete(recoveredId);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );

      const finalReload = await loadPhoneModules();
      signInVerified(finalReload.useAuthStore, ACCT_A, EMAIL_A);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      const finalRow =
        finalReload.composerMod.readComposerDraftSnapshot(ADDRESS);
      expect(finalRow.draftId).toBeNull();
      expect(JSON.stringify(finalRow.content)).not.toContain(
        "prefix one incomplete",
      );
      expect(JSON.stringify(finalRow.content)).not.toContain(staleFinalText);
      expect(
        finalReload.composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes,
      ).toEqual({});
      expect(window.localStorage.getItem(activePendingKey)).toBeNull();
    },
  );

  it("keeps an unsaved edit visible through a read and lets Retry save it without another keystroke", async ({
    onTestFinished,
  }) => {
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    const composer = first.composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("old content"), null);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const report = vi.spyOn(
      await import("@/lib/reportable-error-toast"),
      "reportableErrorToast",
    );
    onTestFinished(() => {
      report.mockRestore();
    });
    const allow = locks.refuseRequests();
    composer
      .getState()
      .setSnapshot(ADDRESS, typed("unsaved change"), { from: 4, to: 4 });
    await navigator.locks
      .request("traycer-account-retirement", () => undefined)
      .catch(() => undefined);
    const notice = report.mock.calls.find(
      ([message]) => message === "Your draft hasn't been saved.",
    );
    const action = notice?.[1]?.action;
    if (
      typeof action !== "object" ||
      action === null ||
      !("onClick" in action) ||
      typeof action.onClick !== "function"
    )
      throw new Error("Missing save retry");
    const retryClick = new MouseEvent("click", { cancelable: true });
    Reflect.apply(action.onClick, action, [retryClick]);
    await navigator.locks
      .request("traycer-account-retirement", () => undefined)
      .catch(() => undefined);
    expect(retryClick.defaultPrevented).toBe(true);
    expect(first.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("old content"),
    );
    await composer.persist.rehydrate();
    expect(first.composerMod.readComposerDraftSnapshot(ADDRESS)).toMatchObject({
      content: typed("unsaved change"),
      selection: { from: 4, to: 4 },
    });
    allow();
    Reflect.apply(action.onClick, action, [
      new MouseEvent("click", { cancelable: true }),
    ]);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    expect(next.composerMod.readComposerDraftSnapshot(ADDRESS)).toMatchObject({
      content: typed("unsaved change"),
      selection: { from: 4, to: 4 },
    });
  });
  async function refuseSecondAppend() {
    const report = vi.spyOn(
      await import("@/lib/reportable-error-toast"),
      "reportableErrorToast",
    );
    afterCase(() => {
      report.mockRestore();
    });
    const pointer = recordMapStorageKey(
      recordMapStorageKey(COMPOSER_KEY, ACCT_A),
      JSON.stringify(["pending", "active"]),
    );
    const local = window.localStorage.setItem.bind(window.localStorage);
    const session = window.sessionStorage.setItem.bind(window.sessionStorage);
    let denials = 0;
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (
          this === window.localStorage &&
          key === pointer &&
          value.includes("one two")
        ) {
          denials++;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? local : session)(key, value);
      });
    afterCase(() => {
      spy.mockRestore();
    });
    return (count: number) => {
      spy.mockRestore();
      expect(denials).toBe(count);
      const action = report.mock.calls.find(
        ([message]) => message === "Your draft hasn't been saved.",
      )?.[1]?.action;
      if (
        typeof action !== "object" ||
        action === null ||
        !("onClick" in action) ||
        typeof action.onClick !== "function"
      )
        throw new Error("Missing retry action");
      const click = action.onClick;
      return () => {
        Reflect.apply(click, action, [
          new MouseEvent("click", { cancelable: true }),
        ]);
      };
    };
  }
  it.each([
    "typing",
    "queued caret",
    "later caret",
    "retry",
    "edit after refusal",
  ] as const)("advances the same stale writer through %s", async (mode) => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    const composer = first.composerMod.useComposerDraftStore;
    composer.getState().setSnapshot(ADDRESS, typed("submitted text"), null);
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const original =
      first.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    if (original === null) throw new Error("Missing original D");
    const sibling = await loadPhoneModules();
    signInVerified(sibling.useAuthStore, ACCT_A, EMAIL_A);
    const release = locks.holdGrants();
    composer
      .getState()
      .fenceAndDetachSubmittedDraft(ADDRESS, original, "host-1");
    composer.getState().completeSubmittedDraftDelete(original);
    const writer = sibling.composerMod.useComposerDraftStore;
    writer.getState().setSnapshot(ADDRESS, typed("one"), { from: 1, to: 1 });
    const moveCaret = () =>
      writer.getState().setSelection(ADDRESS, { from: 2, to: 2 }, "host-1");
    if (mode === "queued caret") moveCaret();
    const refused =
      mode === "retry" || mode === "edit after refusal"
        ? await refuseSecondAppend()
        : null;
    if (refused !== null) {
      writer
        .getState()
        .setSnapshot(ADDRESS, typed("one two"), { from: 5, to: 5 });
      if (mode === "retry")
        writer
          .getState()
          .setSnapshot(ADDRESS, typed("one two three"), { from: 8, to: 8 });
    }
    const done = navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    release();
    await done;
    const halfway = await loadPhoneModules();
    signInVerified(halfway.useAuthStore, ACCT_A, EMAIL_A);
    const saved = halfway.composerMod.readComposerDraftSnapshot(ADDRESS);
    expect(saved.content).toEqual(typed("one"));
    expect(saved.draftId).not.toBeNull();
    expect(saved.draftId).not.toBe(original);
    if (saved.draftId === null)
      throw new Error("Missing the replacement identity");
    if (mode === "later caret") moveCaret();
    if (refused !== null) {
      const live = halfway.composerMod.useComposerDraftStore;
      const replacement = saved.draftId;
      if (mode === "edit after refusal") {
        writer
          .getState()
          .setSnapshot(ADDRESS, typed("one two three"), { from: 8, to: 8 });
        expect(
          sibling.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
        ).toBe(replacement);
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
      }
      const retry = refused(mode === "edit after refusal" ? 2 : 1);
      live
        .getState()
        .fenceAndDetachSubmittedDraft(ADDRESS, replacement, "host-1");
      live.getState().completeSubmittedDraftDelete(replacement);
      live.getState().setSnapshot(ADDRESS, typed("another draft"), null);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      const other =
        halfway.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
      if (other === null) throw new Error("Missing live draft");
      retry();
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      expect(
        halfway.composerMod.readStoredComposerDraftContent(ADDRESS),
      ).toEqual(typed("another draft"));
      live.getState().clearDraft(ADDRESS);
      live.getState().fenceAndDetachSubmittedDraft(ADDRESS, other, "host-1");
      live.getState().completeSubmittedDraftDelete(other);
      await navigator.locks.request(
        "traycer-account-retirement",
        () => undefined,
      );
      const restored = await loadPhoneModules();
      signInVerified(restored.useAuthStore, ACCT_A, EMAIL_A);
      const recovered = restored.composerMod.readComposerDraftSnapshot(ADDRESS);
      expect(recovered.content).toEqual(typed("one two three"));
      expect(recovered.selection).toEqual({ from: 8, to: 8 });
      expect([original, replacement, other, null]).not.toContain(
        recovered.draftId,
      );
      expect(recovered.generation).toBeGreaterThan(recovered.syncedGeneration);
      return;
    }
    if (mode === "typing")
      writer
        .getState()
        .setSnapshot(ADDRESS, typed("one two"), { from: 5, to: 5 });
    await navigator.locks.request(
      "traycer-account-retirement",
      () => undefined,
    );
    const finalTab = await loadPhoneModules();
    signInVerified(finalTab.useAuthStore, ACCT_A, EMAIL_A);
    const finalRow = finalTab.composerMod.readComposerDraftSnapshot(ADDRESS);
    const position = mode === "typing" ? 5 : 2;
    expect(finalRow).toMatchObject({
      draftId: saved.draftId,
      content: typed(mode === "typing" ? "one two" : "one"),
      selection: { from: position, to: position },
    });
    expect(finalRow.generation).toBeGreaterThan(finalRow.syncedGeneration);
  });

  function clickSaveRetry(action: unknown): void {
    if (!isRecord(action) || typeof action.onClick !== "function")
      throw new Error("Missing recovery retry");
    Reflect.apply(action.onClick, action, [
      new MouseEvent("click", { cancelable: true }),
    ]);
  }

  function interceptRecoveryRead(
    mode: string,
    canonical: string,
    pointer: string,
  ) {
    let blockRead = mode === "refresh unreadable";
    if (blockRead) {
      const local = localStorage.getItem.bind(localStorage);
      const session = sessionStorage.getItem.bind(sessionStorage);
      const read = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(function (this: Storage, key) {
          if (
            blockRead &&
            this === localStorage &&
            key === canonical &&
            local(pointer) === null
          )
            throw new Error("unreadable projection");
          return (this === localStorage ? local : session)(key);
        });
      afterCase(() => {
        read.mockRestore();
      });
    }
    return () => {
      blockRead = false;
    };
  }
  const saved = () =>
    navigator.locks.request("traycer-account-retirement", () => undefined);

  it.each([
    "caret",
    "other chat",
    "dispatch",
    "refused follower",
    "refresh throws",
    "refresh then type",
    "refresh unreadable",
  ])(
    "preserves an interrupted journal on cold replay with %s",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const old = await loadPhoneModules();
      signInVerified(old.useAuthStore, ACCT_A, EMAIL_A);
      const editor = old.composerMod.useComposerDraftStore.getState();
      const other = { ...ADDRESS, chatId: "second-chat" };
      editor.setSnapshot(ADDRESS, typed("old text"), null);
      editor.setSnapshot(other, typed("other old"), null);
      await saved();
      const id = old.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
      if (id === null) throw new Error("Missing interrupted draft");
      const prefix = recordMapStorageKey(COMPOSER_KEY, ACCT_A);
      const canonical = recordMapStorageKey(
        prefix,
        JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
      );
      const pointer = recordMapStorageKey(
        prefix,
        JSON.stringify(["pending", "active"]),
      );
      const writeLocal = localStorage.setItem.bind(localStorage);
      const writeSession = sessionStorage.setItem.bind(sessionStorage);
      const stop = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (this === localStorage && key === canonical)
            throw new DOMException("quota", "QuotaExceededError");
          (this === localStorage ? writeLocal : writeSession)(key, value);
        });
      afterCase(() => {
        stop.mockRestore();
      });
      editor.setSnapshot(ADDRESS, typed("journaled text"), { from: 6, to: 6 });
      await saved();
      stop.mockRestore();
      expect(localStorage.getItem(pointer)).toContain("journaled text");
      expect(localStorage.getItem(canonical)).toContain("old text");
      const release = locks.holdGrants();
      const fresh = await loadPhoneModules();
      signInVerified(fresh.useAuthStore, ACCT_A, EMAIL_A);
      const store = fresh.composerMod.useComposerDraftStore;
      const { pendingPhoneDraftWrite } = await import("../phone-draft-commits");
      const held = pendingPhoneDraftWrite(id);
      const denied =
        mode === "refused follower" ? await refuseSecondAppend() : null;
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      afterCase(() => {
        report.mockRestore();
      });
      if (denied !== null)
        store
          .getState()
          .setSnapshot(other, typed("one two"), { from: 4, to: 4 });
      const writes = vi.spyOn(Storage.prototype, "setItem");
      afterCase(() => {
        writes.mockRestore();
      });
      if (["refresh throws", "refresh then type"].includes(mode)) {
        const refresh = vi
          .spyOn(store.persist, "rehydrate")
          .mockImplementationOnce(() => {
            throw new Error("interrupted refresh");
          });
        afterCase(() => {
          refresh.mockRestore();
        });
      }
      const allowRead = interceptRecoveryRead(mode, canonical, pointer);
      if (mode === "caret")
        store.getState().setSelection(ADDRESS, { from: 2, to: 2 }, "host-1");
      if (mode === "other chat")
        store
          .getState()
          .setSnapshot(other, typed("other edit"), { from: 7, to: 7 });
      const settled = saved();
      release();
      await settled;
      if (mode === "dispatch") expect(held).not.toBeNull();
      if (denied !== null || mode.startsWith("refresh ")) {
        allowRead();
        expect(localStorage.getItem(canonical)).toContain("journaled text");
        expect(localStorage.getItem(pointer)).toBeNull();
        expect(pendingPhoneDraftWrite(id)).not.toBeNull();
        expect(await pendingPhoneDraftWrite(id)).toBe(false);
        if (mode === "refresh then type") {
          expect(
            fresh.composerMod.readComposerDraftSnapshot(ADDRESS).content,
          ).toEqual(typed("old text"));
          store
            .getState()
            .setSnapshot(ADDRESS, typed("old text!"), { from: 8, to: 8 });
          await saved();
          expect(localStorage.getItem(canonical)).toContain("journaled text");
        }
        if (denied !== null) {
          expect(
            fresh.composerMod.readComposerDraftSnapshot(other).content,
          ).toEqual(typed("one two"));
          denied(1)();
        } else {
          const action = report.mock.calls.find(
            ([message]) => message === "Your draft hasn't been saved.",
          )?.[1]?.action;
          clickSaveRetry(action);
        }
        await saved();
        expect(pendingPhoneDraftWrite(id)).toBeNull();
        if (denied === null)
          expect(
            writes.mock.calls.filter(([key]) => key === canonical),
          ).toHaveLength(1);
      }
      const check = (mod: typeof fresh.composerMod) => {
        expect(mod.readComposerDraftSnapshot(ADDRESS)).toMatchObject({
          content: typed("journaled text"),
          selection: { from: 6, to: 6 },
          draftId: id,
        });
        expect(mod.composerDraftIsDirty(id)).toBe(true);
        if (denied !== null) {
          expect(mod.readComposerDraftSnapshot(other)).toMatchObject({
            content: typed("one two"),
            selection: { from: 4, to: 4 },
          });
        }
        if (mode === "other chat") {
          const edit = mod.readComposerDraftSnapshot(other);
          expect(edit).toMatchObject({
            content: typed("other edit"),
            selection: { from: 7, to: 7 },
          });
          expect(edit.generation).toBeGreaterThan(edit.syncedGeneration);
        }
      };
      check(fresh.composerMod);
      expect(localStorage.getItem(pointer)).toBeNull();
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      check(next.composerMod);
      if (mode === "refresh then type") {
        const live = next.composerMod.useComposerDraftStore.getState();
        live.clearDraft(ADDRESS);
        await saved();
        live.fenceAndDetachSubmittedDraft(ADDRESS, id, "host-1");
        await saved();
        live.completeSubmittedDraftDelete(id);
        await saved();
        const recovered = next.composerMod.readComposerDraftSnapshot(ADDRESS);
        expect(recovered.content).toEqual(typed("old text!"));
        expect(recovered.draftId).not.toBeNull();
        expect(recovered.draftId).not.toBe(id);
        expect(recovered.generation).toBeGreaterThan(
          recovered.syncedGeneration,
        );
      }
    },
  );

  it.each([
    "before / sign-out",
    "before / switch",
    "interrupted / sign-out",
    "interrupted / switch",
    "unreadable / switch",
    "complete / switch",
    "complete / sign-out",
  ])("invalidates old owner writes across Clear %s", async (mode) => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const tab = await loadPhoneModules();
    const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
    const { readDraftOwnerLifetimeSnapshot, draftOwnerLifetimeCurrent } =
      await import("../draft-owner");
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const composer = tab.composerMod.useComposerDraftStore;
    const modal = tab.newChatMod.useNewConversationModalStore;
    composer.getState().setSnapshot(ADDRESS, typed("saved by A"), null);
    modal.getState().setContent(EPIC_ID, typed("modal A"));
    await saved();
    const original = readDraftOwnerLifetimeSnapshot();
    expect(original?.owner).toBe(ACCT_A);
    const release = locks.holdGrants();
    composer.getState().setSnapshot(ADDRESS, typed("stale A"), null);
    modal.getState().setContent(EPIC_ID, typed("stale modal"));
    const stopped = mode.startsWith("interrupted");
    let denied = mode.startsWith("unreadable");
    if (stopped) localStorage.setItem(phoneDraftLifetimeKey, "clearing:reset");
    if (mode.startsWith("complete")) {
      localStorage.clear();
      localStorage.setItem(phoneDraftLifetimeKey, "reset");
    }
    if (denied) {
      const get = localStorage.getItem.bind(localStorage);
      const session = sessionStorage.getItem.bind(sessionStorage);
      const spy = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(function (this: Storage, key) {
          if (denied && this === localStorage && key === phoneDraftLifetimeKey)
            throw new DOMException("denied", "SecurityError");
          return (this === localStorage ? get : session)(key);
        });
      afterCase(() => {
        spy.mockRestore();
      });
    }
    if (mode.endsWith("switch"))
      signInVerified(tab.useAuthStore, ACCT_B, EMAIL_B);
    else tab.useAuthStore.getState().setSignedOut();
    expect(draftOwnerLifetimeCurrent(original)).toBe(false);
    expect(composer.getState().drafts).toEqual({});
    expect(modal.getState().draftPatchesByEpicId).toEqual({});
    if (stopped || denied) expect(readDraftOwnerLifetimeSnapshot()).toBeNull();
    const done = saved();
    release();
    await done;
    expect(JSON.stringify(localStorage)).not.toContain("stale");
    if (mode.startsWith("before"))
      expect(JSON.stringify(localStorage)).toContain("saved by A");
    denied = false;
    localStorage.clear();
    localStorage.setItem(phoneDraftLifetimeKey, "completed");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: phoneDraftLifetimeKey,
        newValue: "completed",
        storageArea: localStorage,
      }),
    );
    signInVerified(tab.useAuthStore, ACCT_B, EMAIL_B);
    composer
      .getState()
      .setSnapshot(ADDRESS, typed("new B"), { from: 3, to: 3 });
    await saved();
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_B, EMAIL_B);
    await saved();
    expect(next.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("new B"),
    );
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    expect(next.composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      next.newChatMod.useNewConversationModalStore.getState()
        .draftPatchesByEpicId,
    ).toEqual({});
  });

  it("does not serialize cleared modal patches from a caret move before the storage event", async () => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const tab = await loadPhoneModules();
    const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const modal = tab.newChatMod.useNewConversationModalStore;
    modal.getState().setContent(EPIC_ID, typed("before clear"));
    modal.getState().setContent("other", typed("also cleared"));
    await saved();
    localStorage.clear();
    localStorage.setItem(phoneDraftLifetimeKey, "new lifetime");
    modal.getState().setSelection(EPIC_ID, { from: 3, to: 3 });
    await saved();
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    expect(
      next.newChatMod.useNewConversationModalStore.getState()
        .draftPatchesByEpicId,
    ).toEqual({});
  });

  it.each(["caret", "settings", "workspace", "attachment", "pending paste"])(
    "keeps interrupted modal text through a cold %s change",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const modal = first.newChatMod.useNewConversationModalStore;
      modal.getState().setContent(EPIC_ID, typed("before edit"));
      modal.getState().setSelection(EPIC_ID, { from: 7, to: 7 });
      await saved();
      const prefix = recordMapStorageKey(NEW_CONVERSATION_KEY, ACCT_A);
      const row = recordMapStorageKey(
        prefix,
        JSON.stringify(["draftPatchesByEpicId", stampedKey(ACCT_A, EPIC_ID)]),
      );
      const pointer = recordMapStorageKey(
        prefix,
        JSON.stringify(["pending", "active"]),
      );
      const local = localStorage.setItem.bind(localStorage);
      const session = sessionStorage.setItem.bind(sessionStorage);
      const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (this === localStorage && key === row)
            throw new DOMException("quota", "QuotaExceededError");
          (this === localStorage ? local : session)(key, value);
        });
      afterCase(() => {
        spy.mockRestore();
      });
      const committed = hashedImageDoc(
        "committed text",
        "recovered-image",
        "e".repeat(64),
      );
      modal.getState().setContent(EPIC_ID, committed);
      const expected = modal.getState().draftPatchesByEpicId[EPIC_ID];
      if (!expected?.draftId) throw new Error("No modal edit");
      await saved();
      spy.mockRestore();
      expect(localStorage.getItem(pointer)).toContain("committed text");
      expect(localStorage.getItem(row)).toContain("before edit");
      const release = locks.holdGrants();
      const second = await loadPhoneModules();
      signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
      const visible = second.newChatMod.useNewConversationModalStore;
      const { pendingPhoneDraftWrite } = await import("../phone-draft-commits");
      const heldId = expected.draftId;
      const installed: boolean[] = [];
      afterCase(
        visible.subscribe((state) => {
          const row = state.draftPatchesByEpicId[EPIC_ID];
          if (JSON.stringify(row?.content) === JSON.stringify(committed))
            installed.push(pendingPhoneDraftWrite(heldId) !== null);
        }),
      );
      const settings = {
        ultracode: false,
        harnessId: "codex",
        model: "gpt-6-astra",
        permissionMode: "supervised",
        reasoningEffort: "low",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      } as const;
      const { emptyLandingDraftWorkspaceSnapshot } =
        await import("@/stores/home/landing-draft-store");
      const alternative = hashedImageDoc(
        mode === "pending paste" ? "before edit!" : "before edit",
        "local-image",
        "b".repeat(64),
      );
      if (mode === "caret")
        visible.getState().setSelection(EPIC_ID, { from: 3, to: 3 });
      if (mode === "settings")
        visible.getState().setSettings(EPIC_ID, settings);
      if (mode === "workspace")
        visible
          .getState()
          .addResolvedFolders(
            EPIC_ID,
            emptyLandingDraftWorkspaceSnapshot(),
            [],
          );
      if (mode === "attachment")
        visible.getState().setContent(EPIC_ID, alternative);
      const paste = pendingImageDoc("before edit", "local-image");
      if (mode === "pending paste") {
        visible.getState().setContent(EPIC_ID, paste);
        visible.getState().setSelection(EPIC_ID, { from: 4, to: 4 });
      }
      const done = saved();
      release();
      await done;
      if (mode === "pending paste") {
        expect(visible.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject({
          content: paste,
          selection: { from: 4, to: 4 },
        });
        expect(localStorage.getItem(row)).toContain("committed text");
        expect(localStorage.getItem(row)).not.toContain("base64");
        expect(second.newChatMod.collectNewChatDirtyWrites()).toEqual([]);
        const duringPaste = pendingImageDoc("before edit!", "local-image");
        visible.getState().setContent(EPIC_ID, duringPaste);
        await saved();
        expect(
          visible.getState().draftPatchesByEpicId[EPIC_ID]?.content,
        ).toEqual(duringPaste);
        visible.getState().setContent(EPIC_ID, alternative);
        await saved();
      }
      expect(installed).toContain(true);
      expect(pendingPhoneDraftWrite(heldId)).toBeNull();
      const retained = {
        content: committed,
        draftId: expected.draftId,
        selection: expected.selection,
        generation:
          expected.generation +
          Number(["settings", "workspace"].includes(mode)),
        settings: mode === "settings" ? settings : expected.settings,
        workspace:
          mode === "workspace"
            ? emptyLandingDraftWorkspaceSnapshot()
            : expected.workspace,
      };
      expect(visible.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject(
        retained,
      );
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      expect(
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID],
      ).toMatchObject(retained);
      expect(next.newChatMod.newChatDraftIsDirty(expected.draftId)).toBe(true);
      if (["attachment", "pending paste"].includes(mode)) {
        const { landingLiveImageRootHashes } =
          await import("@/lib/composer/landing-image-budget");
        expect(landingLiveImageRootHashes().has("e".repeat(64))).toBe(true);
        expect(landingLiveImageRootHashes().has("b".repeat(64))).toBe(true);
        const current = next.newChatMod.useNewConversationModalStore;
        current.getState().clearDraft(EPIC_ID, null);
        await saved();
        const restored = current.getState().draftPatchesByEpicId[EPIC_ID];
        if (!restored?.draftId) throw new Error("Missing recovered modal");
        expect(restored.content).toEqual(alternative);
        expect(restored.draftId).not.toBe(expected.draftId);
        const last = await loadPhoneModules();
        signInVerified(last.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(
          last.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID],
        ).toMatchObject({ draftId: restored.draftId, content: alternative });
        expect(last.newChatMod.newChatDraftIsDirty(restored.draftId)).toBe(
          true,
        );
        last.newChatMod.useNewConversationModalStore
          .getState()
          .clearDraft(EPIC_ID, null);
        await saved();
        const final = await loadPhoneModules();
        signInVerified(final.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(
          final.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID],
        ).toBeUndefined();
      }
    },
  );

  it.each(["retry", "sign-out/return", "clear"])(
    "preserves denied modal fields through %s",
    async (schedule) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const baseSettings = {
        ultracode: false,
        harnessId: "codex",
        model: "before-stale-edit",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      } as const;
      const intendedSettings = {
        ...baseSettings,
        model: "stale-tab-choice",
      };
      const initialContent = typed("initial modal content");
      const latestContent = hashedImageDoc(
        "newer text from another document",
        "newer-modal-image",
        "f".repeat(64),
      );
      const baseSelection = { from: 2, to: 2 };
      const staleSelection = { from: 6, to: 6 };
      const capture = makeAnnotation("e".repeat(64), "Capture");
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const firstModal = first.newChatMod.useNewConversationModalStore;
      firstModal.getState().setContent(EPIC_ID, initialContent);
      firstModal.getState().setSelection(EPIC_ID, baseSelection);
      firstModal.getState().setSettings(EPIC_ID, baseSettings);
      firstModal
        .getState()
        .setNewChatEpicTitle(EPIC_ID, "Unchanged epic title");
      await saved();
      const stale = await loadPhoneModules();
      signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const writer = first;
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      afterCase(() => {
        report.mockRestore();
      });
      const allowRequests = locks.refuseRequests();
      const staleModal = stale.newChatMod.useNewConversationModalStore;
      staleModal.getState().setSettings(EPIC_ID, intendedSettings);
      staleModal.getState().setSelection(EPIC_ID, staleSelection);
      stale.newChatMod.setNewConversationAnnotations(EPIC_ID, ACCT_A, [
        capture,
      ]);
      await saved().catch(() => undefined);
      const refusedPatch = staleModal.getState().draftPatchesByEpicId[EPIC_ID];
      expect(refusedPatch).toMatchObject({
        settings: intendedSettings,
        selection: staleSelection,
        captures: { userId: ACCT_A, records: [capture] },
      });
      if (!refusedPatch?.draftId)
        throw new Error("Missing refused modal draft identity");
      expect(refusedPatch.generation).toBeGreaterThan(
        refusedPatch.syncedGeneration,
      );

      if (schedule === "clear") {
        const { phoneDraftLifetimeKey } =
          await import("../phone-draft-journal");
        localStorage.clear();
        localStorage.setItem(phoneDraftLifetimeKey, "clear-refused-modal-work");
        window.dispatchEvent(
          new StorageEvent("storage", {
            storageArea: localStorage,
            key: phoneDraftLifetimeKey,
            newValue: "clear-refused-modal-work",
          }),
        );
        allowRequests();
        await saved();
        const afterClear = await loadPhoneModules();
        signInVerified(afterClear.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(
          afterClear.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID],
        ).toBeUndefined();
        expect(
          afterClear.newChatMod.readNewConversationAnnotations(EPIC_ID),
        ).toEqual([]);
        return;
      }

      allowRequests();
      writer.newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, latestContent);
      await saved();
      expect(
        writer.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID]?.content,
      ).toEqual(latestContent);

      if (schedule === "retry") {
        const notice = report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        );
        clickSaveRetry(notice?.[1]?.action);
        await saved();
        expect(
          staleModal.getState().draftPatchesByEpicId[EPIC_ID],
        ).toMatchObject({
          content: latestContent,
          selection: baseSelection,
          settings: intendedSettings,
        });
        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        const patch =
          reloaded.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID];
        expect(patch).toMatchObject({
          content: latestContent,
          settings: intendedSettings,
          selection: baseSelection,
          epicTitle: "Unchanged epic title",
          captures: { userId: ACCT_A, records: [capture] },
        });
        if (!patch?.draftId)
          throw new Error("Missing retried modal draft identity");
        expect(patch.generation).toBeGreaterThan(patch.syncedGeneration);
        expect(reloaded.newChatMod.newChatDraftIsDirty(patch.draftId)).toBe(
          true,
        );
        expect(
          reloaded.newChatMod.readNewConversationAnnotations(EPIC_ID),
        ).toEqual([capture]);
      } else {
        stale.useAuthStore.getState().setSignedOut();
        signInVerified(stale.useAuthStore, ACCT_B, EMAIL_B);
        await saved();
        signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        const patch =
          reloaded.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID];
        expect(patch).toMatchObject({
          content: latestContent,
          settings: baseSettings,
          selection: baseSelection,
          epicTitle: "Unchanged epic title",
        });
        expect(patch?.captures).toBeUndefined();
        expect(
          reloaded.newChatMod.readNewConversationAnnotations(EPIC_ID),
        ).toEqual([]);
        if (!patch?.draftId)
          throw new Error("Missing returned modal draft identity");
        expect(patch.generation).toBeGreaterThan(patch.syncedGeneration);
        expect(reloaded.newChatMod.newChatDraftIsDirty(patch.draftId)).toBe(
          true,
        );
      }
    },
  );

  it("rebinds an open tab after another tab clears drafts and rejects its old queue", async () => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const tab = await loadPhoneModules();
    const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    const store = tab.composerMod.useComposerDraftStore;
    store.getState().setSnapshot(ADDRESS, typed("before clear"), null);
    await saved();
    const release = locks.holdGrants();
    store.getState().setSnapshot(ADDRESS, typed("paused edit"), null);
    localStorage.clear();
    localStorage.setItem(phoneDraftLifetimeKey, "new-clear");
    window.dispatchEvent(
      new StorageEvent("storage", {
        storageArea: localStorage,
        key: phoneDraftLifetimeKey,
        newValue: "new-clear",
      }),
    );
    const done = saved();
    release();
    await done;
    const after = { ...ADDRESS, chatId: "after-clear" };
    store
      .getState()
      .setSnapshot(after, typed("after clear"), { from: 3, to: 3 });
    await saved();
    expect(store.getState().drafts[CHAT_KEY]).toBeUndefined();
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    expect(next.composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(next.composerMod.readComposerDraftSnapshot(after)).toMatchObject({
      content: typed("after clear"),
      selection: { from: 3, to: 3 },
    });
  });

  it.each(["denied", "held", "cleared"])(
    "serializes partial legacy claims when the grant is %s",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const composerBefore = JSON.stringify({
        version: 1,
        state: { ownerlessClaim: ACCT_A, drafts: {} },
      });
      localStorage.setItem(COMPOSER_KEY, composerBefore);
      const original = JSON.stringify({
        version: 1,
        state: {
          draftPatchesByEpicId: {
            [EPIC_ID]: rawNewChatPatch("unclaimed", "old modal"),
          },
        },
      });
      localStorage.setItem(NEW_CONVERSATION_KEY, original);
      const interview = interviewDraftKey(EPIC_ID, CHAT_ID, BLOCK_ID);
      const answer = JSON.stringify(
        rawInterviewDraft("pending", "pending answer"),
      );
      localStorage.setItem(interview, answer);
      const retiredChatId = "legacy-retired-chat";
      const retiredBlockId = "legacy-retired-block";
      const retiredInterview = `${retiredInterviewDraftKeyPrefix()}${encodeURIComponent(retiredChatId)}:${encodeURIComponent(retiredBlockId)}`;
      const retiredAnswer = JSON.stringify({
        ...rawInterviewDraft("retired-pending", "retired answer"),
        targetEpicId: EPIC_ID,
      });
      localStorage.setItem(retiredInterview, retiredAnswer);
      const retiredTaskInterview = interviewDraftKey(
        EPIC_ID,
        retiredChatId,
        retiredBlockId,
      );
      const interviewPrefix = interviewDraftKeyPrefix();
      const claimedRetiredTaskInterview = `${interviewPrefix}${stampedKey(
        ACCT_A,
        retiredTaskInterview.slice(interviewPrefix.length),
      )}`;
      const release =
        mode === "denied" ? locks.refuseRequests() : locks.holdGrants();
      const tab = await loadPhoneModules();
      const { phoneDraftLifetimeKey } = await import("../phone-draft-journal");
      signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
      expect(localStorage.getItem(NEW_CONVERSATION_KEY)).toBe(original);
      expect(localStorage.getItem(interview)).toBe(answer);
      expect(localStorage.getItem(retiredInterview)).toBe(retiredAnswer);
      expect(localStorage.getItem(retiredTaskInterview)).toBeNull();
      expect(localStorage.getItem(claimedRetiredTaskInterview)).toBeNull();
      expect(localStorage.getItem(COMPOSER_KEY)).toBe(composerBefore);
      expect(interviewStorageKeysForOwner(ACCT_A)).not.toContain(
        claimedRetiredTaskInterview,
      );
      const signInBarrier = saved();
      if (mode === "cleared") {
        localStorage.clear();
        localStorage.setItem(phoneDraftLifetimeKey, "after-claim-clear");
      } else if (mode === "denied") {
        await signInBarrier.catch(() => undefined);
      }
      release();
      await signInBarrier.catch(() => undefined);
      await saved();
      if (mode === "cleared") {
        const afterClear = await loadPhoneModules();
        signInVerified(afterClear.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(localStorage.getItem(NEW_CONVERSATION_KEY)).toBeNull();
        expect(localStorage.getItem(interview)).toBeNull();
        expect(localStorage.getItem(retiredInterview)).toBeNull();
        expect(localStorage.getItem(retiredTaskInterview)).toBeNull();
        expect(localStorage.getItem(claimedRetiredTaskInterview)).toBeNull();
        expect(
          afterClear.interviewMod.readInterviewDraftSnapshot(
            { epicId: EPIC_ID, chatId: retiredChatId },
            retiredBlockId,
          ),
        ).toBeNull();
      } else {
        const next = await loadPhoneModules();
        signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(
          readZustandMap(NEW_CONVERSATION_KEY, "draftPatchesByEpicId")[
            stampedKey(ACCT_A, EPIC_ID)
          ],
        ).toBeDefined();
        expect(localStorage.getItem(retiredInterview)).toBeNull();
        expect(localStorage.getItem(retiredTaskInterview)).toBeNull();
        expect(interviewStorageKeysForOwner(ACCT_A)).toContain(
          claimedRetiredTaskInterview,
        );
        expect(
          next.interviewMod.readInterviewDraftSnapshot(
            { epicId: EPIC_ID, chatId: retiredChatId },
            retiredBlockId,
          )?.answers[0]?.selected,
        ).toEqual(["retired answer"]);
      }
    },
  );

  it("dismisses the shared save warning when a healthy modal follows composer Retry", async () => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const tab = await loadPhoneModules();
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    const { toast } = await import("sonner");
    const dismiss = vi.spyOn(toast, "dismiss");
    const report = vi.spyOn(
      await import("@/lib/reportable-error-toast"),
      "reportableErrorToast",
    );
    afterCase(() => {
      report.mockRestore();
      dismiss.mockRestore();
    });
    const allow = locks.refuseRequests();
    tab.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("unsaved"), null);
    await saved().catch(() => undefined);
    allow();
    const action = report.mock.calls.find(
      ([message]) => message === "Your draft hasn't been saved.",
    )?.[1]?.action;
    if (
      typeof action !== "object" ||
      action === null ||
      !("onClick" in action) ||
      typeof action.onClick !== "function"
    )
      throw new Error("Missing Retry");
    const release = locks.holdGrants();
    Reflect.apply(action.onClick, action, [
      new MouseEvent("click", { cancelable: true }),
    ]);
    tab.newChatMod.useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("modal edit"));
    const done = saved();
    release();
    await done;
    expect(tab.composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("unsaved"),
    );
    expect(dismiss).toHaveBeenCalledWith("phone-draft-save-failed");
  });
  it("applies only added and removed browser annotations to a newer saved document", async () => {
    const { createStubBrowserAnnotationPayloadFor } =
      await import("@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures");
    function annotation(id: string) {
      const { payload } = createStubBrowserAnnotationPayloadFor({
        annotationId: id,
        tabId: "browser",
        sessionId: "view",
        comment: id,
      });
      return {
        kind: "browser-annotation",
        ...payload,
        source: {
          kind: "browser",
          tabId: payload.tabId,
          sessionId: payload.sessionId,
          origin: payload.origin,
          pageUrl: payload.pageUrl,
          pageTitle: payload.pageTitle,
        },
        imageFileName: "capture.png",
        imageHash: id.repeat(64),
      } as const;
    }
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    const live = first.composerMod.useComposerDraftStore.getState();
    live.setSnapshot(ADDRESS, typed("before"), null);
    live.addBrowserAnnotation(ADDRESS, annotation("a"));
    await saved();
    const other = await loadPhoneModules();
    signInVerified(other.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    const newer = hashedImageDoc("saved text", "save", "c".repeat(64));
    live.setSnapshot(ADDRESS, newer, { from: 5, to: 5 });
    live.addBrowserAnnotation(ADDRESS, annotation("b"));
    await saved();
    const current = first.composerMod.readComposerDraftSnapshot(ADDRESS);
    const stale = other.composerMod.useComposerDraftStore.getState();
    const release = locks.holdGrants();
    stale.addBrowserAnnotation(ADDRESS, annotation("d"));
    stale.removeBrowserAnnotation(ADDRESS, "a");
    const done = saved();
    release();
    await done;
    const check = (mod: typeof first.composerMod) => {
      const row = mod.readComposerDraftSnapshot(ADDRESS);
      expect(row).toMatchObject({
        content: newer,
        selection: { from: 5, to: 5 },
        draftId: current.draftId,
      });
      expect(row.generation).toBeGreaterThan(row.syncedGeneration);
      const key = recordMapStorageKey(
        recordMapStorageKey(COMPOSER_KEY, ACCT_A),
        JSON.stringify(["drafts", stampedKey(ACCT_A, CHAT_KEY)]),
      );
      expect(
        readZustandMap(key, "drafts")[stampedKey(ACCT_A, CHAT_KEY)],
      ).toMatchObject({ generation: current.generation });
      expect(row.browserAnnotations.map((item) => item.annotationId)).toEqual([
        "b",
        "d",
      ]);
    };
    check(other.composerMod);
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    check(next.composerMod);
  });

  it("retains an occupied replacement modal while a stale attachment waits for its location", async () => {
    const locks = installFakeWebLocks();
    afterCase(locks.restore);
    const first = await loadPhoneModules();
    signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
    const current = first.newChatMod.useNewConversationModalStore;
    current.getState().setContent(EPIC_ID, typed("first version"));
    await saved();
    const stale = await loadPhoneModules();
    signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    const prior = stale.newChatMod.useNewConversationModalStore;
    const oldId = prior.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
    if (!oldId) throw new Error("No initial modal");
    current.getState().clearDraft(EPIC_ID, null);
    await saved();
    const live = hashedImageDoc("replacement", "photo", "c".repeat(64));
    current.getState().setContent(EPIC_ID, live);
    await saved();
    const liveId = current.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
    if (!liveId) throw new Error("Missing replacement");
    expect(liveId).not.toBe(oldId);
    const alternative = hashedImageDoc(
      "first version",
      "extra",
      "b".repeat(64),
    );
    const release = locks.holdGrants();
    prior.getState().setContent(EPIC_ID, alternative);
    prior.getState().setSelection(EPIC_ID, { from: 4, to: 4 });
    const done = saved();
    release();
    await done;
    const next = await loadPhoneModules();
    signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
    await saved();
    const loaded = next.newChatMod.useNewConversationModalStore;
    expect(loaded.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject({
      content: live,
      draftId: liveId,
    });
    loaded.getState().clearDraft(EPIC_ID, null);
    await saved();
    const restored = loaded.getState().draftPatchesByEpicId[EPIC_ID];
    if (!restored?.draftId) throw new Error("Missing recovered attachment");
    expect(restored).toMatchObject({
      content: alternative,
      selection: { from: 4, to: 4 },
    });
    expect([oldId, liveId]).not.toContain(restored.draftId);
    expect(next.newChatMod.newChatDraftIsDirty(restored.draftId)).toBe(true);
  });

  it.each(["settings", "authored"])(
    "does not reinstall a deleted modal during %s Retry",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const live = first.newChatMod.useNewConversationModalStore;
      live.getState().setContent(EPIC_ID, typed("old modal"));
      await saved();
      const stale = await loadPhoneModules();
      signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const modal = stale.newChatMod.useNewConversationModalStore;
      const id = modal.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
      if (!id) throw new Error("No stale modal");
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      afterCase(() => {
        report.mockRestore();
      });
      const allow = locks.refuseRequests();
      if (mode === "settings")
        modal.getState().setSettings(EPIC_ID, {
          ultracode: false,
          harnessId: "codex",
          model: "gpt-6-astra",
          permissionMode: "supervised",
          reasoningEffort: "low",
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        });
      else modal.getState().setContent(EPIC_ID, typed("unsent edit"));
      await saved().catch(() => undefined);
      allow();
      live.getState().clearDraft(EPIC_ID, null);
      await saved();
      clickSaveRetry(
        report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        )?.[1]?.action,
      );
      await saved();
      expect(
        stale.newChatMod
          .collectNewChatDirtyWrites()
          .map((item) => item.patch.draftId),
      ).not.toContain(id);
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const row =
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID];
      if (mode === "settings") expect(row).toBeUndefined();
      else {
        if (!row?.draftId) throw new Error("Missing new content");
        expect(row.draftId).not.toBe(id);
        expect(row.content).toEqual(typed("unsent edit"));
        expect(next.newChatMod.newChatDraftIsDirty(row.draftId)).toBe(true);
      }
    },
  );

  it.each(["add and remove", "clear"])(
    "applies workspace %s to the newest modal document",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const current = first.newChatMod.useNewConversationModalStore;
      const { emptyLandingDraftWorkspaceSnapshot } =
        await import("@/stores/home/landing-draft-store");
      const seed = emptyLandingDraftWorkspaceSnapshot();
      const folder = (name: string) => ({
        name,
        path: "/" + name,
        hostId: "host-1",
        repoIdentifier: null,
      });
      current.getState().setContent(EPIC_ID, typed("first version"));
      current
        .getState()
        .addResolvedFolders(EPIC_ID, seed, [folder("base"), folder("shared")]);
      await saved();
      const second = await loadPhoneModules();
      signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const stale = second.newChatMod.useNewConversationModalStore;
      const latest = hashedImageDoc("live text", "local", "a".repeat(64));
      current.getState().setContent(EPIC_ID, latest);
      if (mode !== "clear")
        current.getState().addResolvedFolders(EPIC_ID, seed, [folder("newer")]);
      await saved();
      const before = current.getState().draftPatchesByEpicId[EPIC_ID];
      if (!before?.draftId) throw new Error("No current draft");
      const release = locks.holdGrants();
      stale.getState().setAccountFollowsDefault(EPIC_ID, true);
      if (mode === "clear") stale.getState().clearWorkspace(EPIC_ID);
      else {
        stale.getState().addResolvedFolders(EPIC_ID, seed, [folder("local")]);
        stale.getState().setPrimaryFolder(EPIC_ID, seed, "/local");
        stale.getState().removeFolder(EPIC_ID, seed, "/base");
      }
      const done = saved();
      release();
      await done;
      const expected = {
        content: latest,
        draftId: before.draftId,
        accountFollowsDefault: true,
        generation: before.generation + (mode === "clear" ? 1 : 3),
        workspace:
          mode === "clear"
            ? null
            : {
                folders: ["/shared", "/newer", "/local"],
                primaryPath: "/local",
                folderInfoByPath: {
                  "/shared": folder("shared"),
                  "/newer": folder("newer"),
                  "/local": folder("local"),
                },
              },
      };
      expect(stale.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject(
        expected,
      );
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const patch =
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID];
      expect(patch).toMatchObject(expected);
      expect(patch?.workspace?.folderInfoByPath).toEqual(
        expected.workspace?.folderInfoByPath,
      );
      expect(next.newChatMod.newChatDraftIsDirty(before.draftId)).toBe(true);
    },
  );

  it("refuses drafts-claim-ownerless via applyDevicePreferenceOperation with CLAIM_TAKEN when another owner holds the claim", () => {
    const parsedClaimed: unknown = structuredClone({
      version: 1,
      state: {
        ownerlessClaim: ACCT_A,
        drafts: {
          [stampedKey(ACCT_A, CHAT_KEY)]: rawComposerRow("a-1", "A claimed"),
        },
      },
    });
    if (!isFieldRecord(parsedClaimed)) {
      throw new Error("expected PreferenceFieldRecord");
    }
    const claimAsB: DevicePreferenceOperation = {
      kind: "drafts-claim-ownerless",
      record: COMPOSER_KEY,
      owner: ACCT_B,
    } as never;

    expect(applyDevicePreferenceOperation(parsedClaimed, 1, claimAsB)).toEqual({
      kind: "refused",
      reason: CLAIM_TAKEN,
    });
  });
});
