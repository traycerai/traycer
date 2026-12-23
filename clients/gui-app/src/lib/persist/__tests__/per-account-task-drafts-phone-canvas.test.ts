import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import {
  composerCanvasAnnotationsKey,
  composerCanvasAnnotationsKeyPrefix,
} from "@/lib/persist/keys";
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
  clickSaveRetry,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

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
});
