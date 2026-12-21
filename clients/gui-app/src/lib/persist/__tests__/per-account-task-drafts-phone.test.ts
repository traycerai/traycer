import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { ImageAttachmentRewrite } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import { recordMapStorageKey, interviewDraftKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  COMPOSER_KEY,
  NEW_CONVERSATION_KEY,
  ACCT_A,
  ACCT_B,
  EMAIL_A,
  EMAIL_B,
  EPIC_ID,
  CHAT_ID,
  BLOCK_ID,
  ADDRESS,
  CHAT_KEY,
  typed,
  pendingImageDoc,
  stampedKey,
  readZustandMap,
  readSessionCanvasRecord,
  snapshotStorage,
  interviewStorageKeysForOwner,
  makeAnnotation,
  loadPhoneModules,
  signInVerified,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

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
});
