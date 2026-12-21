import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import {
  recordMapStorageKey,
  composerCanvasAnnotationsKey,
  interviewDraftKey,
  interviewDraftKeyPrefix,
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
  readComposerOwnerlessClaim,
  readSessionCanvasRecord,
  rawComposerRow,
  makeAnnotation,
  loadPhoneModules,
  signInVerified,
  cardIdsAt,
  clickSaveRetry,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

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

  it("reads a registered store's phase answers and composer from their committed keys without Web Locks", async () => {
    withoutWebLocks();
    const { useAuthStore, interviewMod, composerMod } =
      await loadPhoneModules();
    signInVerified(useAuthStore, ACCT_A, EMAIL_A);
    const { withAccountStorageLock } = await import("../account-storage-lock");
    await withAccountStorageLock(() => undefined);
    const { chatDraftKey } = await import("@/lib/drafts/chat-draft-address");
    const { phoneDraftRowKey } = await import("../phone-draft-journal");
    const old = {
      ...ADDRESS,
      chatId: "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
    };
    const current = {
      ...ADDRESS,
      chatId: "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
    };
    const prefix = interviewDraftKeyPrefix();
    const answerKey = (chatId: string) =>
      prefix +
      stampedKey(
        ACCT_A,
        interviewDraftKey(EPIC_ID, chatId, BLOCK_ID).slice(prefix.length),
      );
    const answer = JSON.stringify({
      pageIndex: 0,
      draftId: "answer",
      answers: [{ selected: ["Alpha"], otherText: "", otherSelected: false }],
    });
    localStorage.setItem(answerKey(old.chatId), answer);
    interviewMod.rehydrateInterviewDraftsFromStorage();
    expect(localStorage.getItem(answerKey(current.chatId))).toBe(answer);
    expect(localStorage.getItem(answerKey(old.chatId))).toBeNull();
    expect(
      interviewMod.readInterviewDraftSnapshot(current, BLOCK_ID)?.draftId,
    ).toBe("answer");
    await withAccountStorageLock(() => undefined);
    const key = (a: typeof old) => stampedKey(ACCT_A, chatDraftKey(a));
    const id = (a: typeof old) =>
      phoneDraftRowKey(COMPOSER_KEY, ACCT_A, "drafts", key(a));
    localStorage.setItem(
      id(old),
      JSON.stringify({
        state: { drafts: { [key(old)]: rawComposerRow("phase", "saved") } },
      }),
    );
    await composerMod.useComposerDraftStore.persist.rehydrate();
    expect(localStorage.getItem(id(old))).toBeNull();
    expect(
      composerMod.useComposerDraftStore.getState().drafts[chatDraftKey(current)]
        ?.content,
    ).toEqual(typed("saved"));
    expect(localStorage.getItem(id(current))).toContain("saved");
    expect(composerMod.readStoredComposerDraftContent(current)).toEqual(
      typed("saved"),
    );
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
});
