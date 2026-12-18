import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  composerCanvasAnnotationsKey,
  interviewDraftKey,
  interviewDraftKeyPrefix,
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

    const rawDrafts = readZustandMap(COMPOSER_KEY, "drafts");
    expect(Object.keys(rawDrafts).sort()).toEqual([
      stampedKey(ACCT_A, CHAT_KEY),
      stampedKey(ACCT_B, CHAT_KEY),
    ]);
    expect(rawDrafts[CHAT_KEY]).toBeUndefined();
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

    const rawPatches = readZustandMap(
      NEW_CONVERSATION_KEY,
      "draftPatchesByEpicId",
    );
    expect(Object.keys(rawPatches).sort()).toEqual([
      stampedKey(ACCT_A, EPIC_ID),
      stampedKey(ACCT_B, EPIC_ID),
    ]);
    expect(rawPatches[EPIC_ID]).toBeUndefined();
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

    const captureCanvasFlush = (
      drafts: Partial<
        Record<
          string,
          { readonly browserAnnotations: ReadonlyArray<CanvasAnnotationRecord> }
        >
      >,
    ): (() => void) => {
      const optionalMod: {
        readonly captureWindowCanvasAnnotationsFlush?: (
          input: typeof drafts,
        ) => () => void;
      } = canvasMod;
      return optionalMod.captureWindowCanvasAnnotationsFlush !== undefined
        ? optionalMod.captureWindowCanvasAnnotationsFlush(drafts)
        : () => {
            canvasMod.persistWindowCanvasAnnotations(drafts);
          };
    };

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
      const capturedCanvasFlushA = captureCanvasFlush({
        [CHAT_KEY]: { browserAnnotations: [annA] },
      });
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
        capturedCanvasFlushA();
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
      const rawDraftsB = readZustandMap(COMPOSER_KEY, "drafts");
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
      const controlFlush = captureCanvasFlush({
        [CHAT_KEY]: { browserAnnotations: [annA, annALate] },
      });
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
        controlFlush();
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

  it("claims unstamped composer, new-conversation, interview, and canvas drafts on first verified sign-in, no-ops on reload, and hides them from account B", async () => {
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

  it("claims unstamped phone drafts on first unverified session admission and keeps them isolated from account B", async () => {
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

  it("prefers the claiming account's existing stamped row over an unstamped row at the same key across all kinds", async () => {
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
