import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it } from "vitest";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { useAuthStore as AuthStoreHook } from "@/stores/auth/auth-store";
import {
  CLAIM_TAKEN,
  applyDevicePreferenceOperation,
} from "@/lib/persist/apply-device-preference-operation";
import {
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
  authProfile,
  authContext,
  typed,
  pendingImageDoc,
  stampedKey,
  readZustandMap,
  readComposerOwnerlessClaim,
  readSessionCanvasRecord,
  rawComposerRow,
  rawNewChatPatch,
  rawInterviewDraft,
  makeAnnotation,
  loadPhoneModules,
  signInVerified,
} from "./per-account-task-drafts-phone.fixture";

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
  installPhoneDraftFixture();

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
