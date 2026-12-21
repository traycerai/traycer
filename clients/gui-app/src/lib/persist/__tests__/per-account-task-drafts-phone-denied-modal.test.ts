import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import {
  installPhoneDraftFixture,
  ACCT_A,
  ACCT_B,
  EMAIL_A,
  EMAIL_B,
  EPIC_ID,
  typed,
  hashedImageDoc,
  makeAnnotation,
  loadPhoneModules,
  signInVerified,
  clickSaveRetry,
  saved,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

  it.each(["retry", "sign-out/return", "clear"])(
    "preserves denied modal fields through %s",
    async (schedule) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const baseSettings = {
        ultracode: false,
        harnessId: "codex",
        model: "before-stale-edit",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      } as const;
      const intendedSettings = {
        ...baseSettings,
        model: "stale-tab-choice",
      };
      const initialContent = typed("initial modal content");
      const latestContent = hashedImageDoc(
        "newer text from another document",
        "newer-modal-image",
        "f".repeat(64),
      );
      const baseSelection = { from: 2, to: 2 };
      const staleSelection = { from: 6, to: 6 };
      const capture = makeAnnotation("e".repeat(64), "Capture");
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const firstModal = first.newChatMod.useNewConversationModalStore;
      firstModal.getState().setContent(EPIC_ID, initialContent);
      firstModal.getState().setSelection(EPIC_ID, baseSelection);
      firstModal.getState().setSettings(EPIC_ID, baseSettings);
      firstModal
        .getState()
        .setNewChatEpicTitle(EPIC_ID, "Unchanged epic title");
      await saved();
      const stale = await loadPhoneModules();
      signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const writer = first;
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      afterCase(() => {
        report.mockRestore();
      });
      const allowRequests = locks.refuseRequests();
      const staleModal = stale.newChatMod.useNewConversationModalStore;
      staleModal.getState().setSettings(EPIC_ID, intendedSettings);
      staleModal.getState().setSelection(EPIC_ID, staleSelection);
      stale.newChatMod.setNewConversationAnnotations(EPIC_ID, ACCT_A, [
        capture,
      ]);
      await saved().catch(() => undefined);
      const refusedPatch = staleModal.getState().draftPatchesByEpicId[EPIC_ID];
      expect(refusedPatch).toMatchObject({
        settings: intendedSettings,
        selection: staleSelection,
        captures: { userId: ACCT_A, records: [capture] },
      });
      if (!refusedPatch?.draftId)
        throw new Error("Missing refused modal draft identity");
      expect(refusedPatch.generation).toBeGreaterThan(
        refusedPatch.syncedGeneration,
      );

      if (schedule === "clear") {
        const { phoneDraftLifetimeKey } =
          await import("../phone-draft-journal");
        localStorage.clear();
        localStorage.setItem(phoneDraftLifetimeKey, "clear-refused-modal-work");
        window.dispatchEvent(
          new StorageEvent("storage", {
            storageArea: localStorage,
            key: phoneDraftLifetimeKey,
            newValue: "clear-refused-modal-work",
          }),
        );
        allowRequests();
        await saved();
        const afterClear = await loadPhoneModules();
        signInVerified(afterClear.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(
          afterClear.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID],
        ).toBeUndefined();
        expect(
          afterClear.newChatMod.readNewConversationAnnotations(EPIC_ID),
        ).toEqual([]);
        return;
      }

      allowRequests();
      writer.newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, latestContent);
      await saved();
      expect(
        writer.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID]?.content,
      ).toEqual(latestContent);

      if (schedule === "retry") {
        const notice = report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        );
        clickSaveRetry(notice?.[1]?.action);
        await saved();
        expect(
          staleModal.getState().draftPatchesByEpicId[EPIC_ID],
        ).toMatchObject({
          content: latestContent,
          selection: baseSelection,
          settings: intendedSettings,
        });
        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        const patch =
          reloaded.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID];
        expect(patch).toMatchObject({
          content: latestContent,
          settings: intendedSettings,
          selection: baseSelection,
          epicTitle: "Unchanged epic title",
          captures: { userId: ACCT_A, records: [capture] },
        });
        if (!patch?.draftId)
          throw new Error("Missing retried modal draft identity");
        expect(patch.generation).toBeGreaterThan(patch.syncedGeneration);
        expect(reloaded.newChatMod.newChatDraftIsDirty(patch.draftId)).toBe(
          true,
        );
        expect(
          reloaded.newChatMod.readNewConversationAnnotations(EPIC_ID),
        ).toEqual([capture]);
      } else {
        stale.useAuthStore.getState().setSignedOut();
        signInVerified(stale.useAuthStore, ACCT_B, EMAIL_B);
        await saved();
        signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        const reloaded = await loadPhoneModules();
        signInVerified(reloaded.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        const patch =
          reloaded.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID];
        expect(patch).toMatchObject({
          content: latestContent,
          settings: baseSettings,
          selection: baseSelection,
          epicTitle: "Unchanged epic title",
        });
        expect(patch?.captures).toBeUndefined();
        expect(
          reloaded.newChatMod.readNewConversationAnnotations(EPIC_ID),
        ).toEqual([]);
        if (!patch?.draftId)
          throw new Error("Missing returned modal draft identity");
        expect(patch.generation).toBeGreaterThan(patch.syncedGeneration);
        expect(reloaded.newChatMod.newChatDraftIsDirty(patch.draftId)).toBe(
          true,
        );
      }
    },
  );
});
