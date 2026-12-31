import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, vi } from "vitest";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  COMPOSER_KEY,
  ACCT_A,
  EMAIL_A,
  ADDRESS,
  CHAT_KEY,
  typed,
  stampedKey,
  rawComposerRow,
  loadPhoneModules,
  signInVerified,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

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
      const issuedReceipt =
        composer.getState().pendingSubmittedDraftDeletes[submittedId];
      expect(issuedReceipt).toBeDefined();
      if (issuedReceipt === undefined)
        throw new Error("expected issued delete receipt");
      expect(issuedReceipt.receiptId).toMatch(/\S/);
      expect(issuedReceipt).toEqual({
        hostId: "host-1",
        retract: false,
        receiptId: issuedReceipt.receiptId,
      });

      const afterRestart = await loadPhoneModules();
      signInVerified(afterRestart.useAuthStore, ACCT_A, EMAIL_A);
      expect(
        afterRestart.composerMod.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes[submittedId],
      ).toEqual(issuedReceipt);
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
      ).toEqual(issuedReceipt);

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
});
