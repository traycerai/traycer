import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import {
  installPhoneDraftFixture,
  ACCT_A,
  ACCT_B,
  EMAIL_A,
  EMAIL_B,
  ADDRESS,
  CHAT_KEY,
  typed,
  snapshotStorage,
  makeAnnotation,
  loadPhoneModules,
  signInVerified,
  enterSession,
  cardIdsAt,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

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
    const outcome = await deleteComposerDraftRow(
      { ...ADDRESS, draftId: minted, ownerHostId: null, foreign: false },
      null,
    );
    expect(outcome.deleted).toBe(true);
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
    const outcome = await deleteComposerDraftRow(
      { ...ADDRESS, draftId: returned, ownerHostId: null, foreign: false },
      null,
    );
    expect(outcome.deleted).toBe(true);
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
          ? vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
              this: Storage,
              key,
              value,
            ) {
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
      const outcome = await deleteComposerDraftRow(
        { ...ADDRESS, draftId: minted, ownerHostId: null, foreign: false },
        null,
      );
      expect(outcome.deleted).toBe(true);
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
});
