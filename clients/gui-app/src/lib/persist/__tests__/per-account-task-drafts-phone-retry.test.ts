import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  COMPOSER_KEY,
  ACCT_A,
  ACCT_B,
  EMAIL_A,
  EMAIL_B,
  EPIC_ID,
  ADDRESS,
  CHAT_KEY,
  typed,
  hashedImageDoc,
  stampedKey,
  readComposerOwnerlessClaim,
  snapshotStorage,
  rawComposerRow,
  loadPhoneModules,
  signInVerified,
  refuseSecondAppend,
  saved,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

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
});
