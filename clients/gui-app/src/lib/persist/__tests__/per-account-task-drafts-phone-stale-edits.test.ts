import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { fileNodeAttrs } from "@/lib/composer/__tests__/file-attachment-fixtures";
import { promptWithFileContent } from "@/lib/composer/file-attachments";
import { describe, expect, it, onTestFinished as afterCase } from "vitest";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  COMPOSER_KEY,
  ACCT_A,
  EMAIL_A,
  EPIC_ID,
  ADDRESS,
  CHAT_KEY,
  typed,
  hashedImageDoc,
  stampedKey,
  readZustandMap,
  loadPhoneModules,
  signInVerified,
  refuseSecondAppend,
  saved,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

  it.each(["file", "literal text"])(
    "saves stale typing alongside a concurrent edit containing %s",
    async (kind) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const composer = first.composerMod.useComposerDraftStore;
      composer.getState().setSnapshot(ADDRESS, typed("base"), null);
      await saved();
      const original =
        first.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
      if (original === null) throw new Error("Missing original draft");
      const sibling = await loadPhoneModules();
      signInVerified(sibling.useAuthStore, ACCT_A, EMAIL_A);
      expect(
        sibling.composerMod.readComposerDraftSnapshot(ADDRESS).draftId,
      ).toBe(original);
      const latest =
        kind === "file"
          ? promptWithFileContent("base", fileNodeAttrs({}))
          : typed("fileAttachment");
      composer.getState().setSnapshot(ADDRESS, latest, null);
      await saved();
      const edit = typed("stale typing");
      sibling.composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, edit, null);
      await saved();
      const reopened = await loadPhoneModules();
      signInVerified(reopened.useAuthStore, ACCT_A, EMAIL_A);
      expect(
        reopened.composerMod.readComposerDraftSnapshot(ADDRESS),
      ).toMatchObject({
        draftId: original,
        content: kind === "file" ? latest : edit,
      });
      const store = reopened.composerMod.useComposerDraftStore;
      store.getState().clearDraft(ADDRESS);
      store
        .getState()
        .fenceAndDetachSubmittedDraft(ADDRESS, original, "host-1");
      store.getState().completeSubmittedDraftDelete(original);
      await saved();
      const restored = await loadPhoneModules();
      signInVerified(restored.useAuthStore, ACCT_A, EMAIL_A);
      const recovered = restored.composerMod.readComposerDraftSnapshot(ADDRESS);
      if (kind === "file") {
        expect(recovered.content).toEqual(edit);
        expect([null, original]).not.toContain(recovered.draftId);
      } else {
        expect(recovered.draftId).toBeNull();
      }
    },
  );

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
});
