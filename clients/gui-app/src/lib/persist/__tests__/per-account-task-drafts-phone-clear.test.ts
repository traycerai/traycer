import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import {
  interviewDraftKey,
  interviewDraftKeyPrefix,
  retiredInterviewDraftKeyPrefix,
} from "@/lib/persist/keys";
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
  stampedKey,
  readZustandMap,
  interviewStorageKeysForOwner,
  rawNewChatPatch,
  rawInterviewDraft,
  loadPhoneModules,
  signInVerified,
  saved,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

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
});
