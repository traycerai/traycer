import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installPhoneDraftFixture,
  NEW_CONVERSATION_KEY,
  ACCT_A,
  EMAIL_A,
  EPIC_ID,
  typed,
  hashedImageDoc,
  pendingImageDoc,
  stampedKey,
  loadPhoneModules,
  signInVerified,
  saved,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

  it.each(["caret", "settings", "workspace", "attachment", "pending paste"])(
    "keeps interrupted modal text through a cold %s change",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const modal = first.newChatMod.useNewConversationModalStore;
      modal.getState().setContent(EPIC_ID, typed("before edit"));
      modal.getState().setSelection(EPIC_ID, { from: 7, to: 7 });
      await saved();
      const prefix = recordMapStorageKey(NEW_CONVERSATION_KEY, ACCT_A);
      const row = recordMapStorageKey(
        prefix,
        JSON.stringify(["draftPatchesByEpicId", stampedKey(ACCT_A, EPIC_ID)]),
      );
      const pointer = recordMapStorageKey(
        prefix,
        JSON.stringify(["pending", "active"]),
      );
      const local = localStorage.setItem.bind(localStorage);
      const session = sessionStorage.setItem.bind(sessionStorage);
      const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (this === localStorage && key === row)
            throw new DOMException("quota", "QuotaExceededError");
          (this === localStorage ? local : session)(key, value);
        });
      afterCase(() => {
        spy.mockRestore();
      });
      const committed = hashedImageDoc(
        "committed text",
        "recovered-image",
        "e".repeat(64),
      );
      modal.getState().setContent(EPIC_ID, committed);
      const expected = modal.getState().draftPatchesByEpicId[EPIC_ID];
      if (!expected?.draftId) throw new Error("No modal edit");
      await saved();
      spy.mockRestore();
      expect(localStorage.getItem(pointer)).toContain("committed text");
      expect(localStorage.getItem(row)).toContain("before edit");
      const release = locks.holdGrants();
      const second = await loadPhoneModules();
      signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
      const visible = second.newChatMod.useNewConversationModalStore;
      const { pendingPhoneDraftWrite } = await import("../phone-draft-commits");
      const heldId = expected.draftId;
      const installed: boolean[] = [];
      afterCase(
        visible.subscribe((state) => {
          const row = state.draftPatchesByEpicId[EPIC_ID];
          if (JSON.stringify(row?.content) === JSON.stringify(committed))
            installed.push(pendingPhoneDraftWrite(heldId) !== null);
        }),
      );
      const settings = {
        ultracode: false,
        harnessId: "codex",
        model: "gpt-6-astra",
        permissionMode: "supervised",
        reasoningEffort: "low",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      } as const;
      const { emptyLandingDraftWorkspaceSnapshot } =
        await import("@/stores/home/landing-draft-store");
      const alternative = hashedImageDoc(
        mode === "pending paste" ? "before edit!" : "before edit",
        "local-image",
        "b".repeat(64),
      );
      if (mode === "caret")
        visible.getState().setSelection(EPIC_ID, { from: 3, to: 3 });
      if (mode === "settings")
        visible.getState().setSettings(EPIC_ID, settings);
      if (mode === "workspace")
        visible
          .getState()
          .addResolvedFolders(
            EPIC_ID,
            emptyLandingDraftWorkspaceSnapshot(),
            [],
          );
      if (mode === "attachment")
        visible.getState().setContent(EPIC_ID, alternative);
      const paste = pendingImageDoc("before edit", "local-image");
      if (mode === "pending paste") {
        visible.getState().setContent(EPIC_ID, paste);
        visible.getState().setSelection(EPIC_ID, { from: 4, to: 4 });
      }
      const done = saved();
      release();
      await done;
      if (mode === "pending paste") {
        expect(visible.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject({
          content: paste,
          selection: { from: 4, to: 4 },
        });
        expect(localStorage.getItem(row)).toContain("committed text");
        expect(localStorage.getItem(row)).not.toContain("base64");
        expect(second.newChatMod.collectNewChatDirtyWrites()).toEqual([]);
        const duringPaste = pendingImageDoc("before edit!", "local-image");
        visible.getState().setContent(EPIC_ID, duringPaste);
        await saved();
        expect(
          visible.getState().draftPatchesByEpicId[EPIC_ID]?.content,
        ).toEqual(duringPaste);
        visible.getState().setContent(EPIC_ID, alternative);
        await saved();
      }
      expect(installed).toContain(true);
      expect(pendingPhoneDraftWrite(heldId)).toBeNull();
      const retained = {
        content: committed,
        draftId: expected.draftId,
        selection: expected.selection,
        generation:
          expected.generation +
          Number(["settings", "workspace"].includes(mode)),
        settings: mode === "settings" ? settings : expected.settings,
        workspace:
          mode === "workspace"
            ? emptyLandingDraftWorkspaceSnapshot()
            : expected.workspace,
      };
      expect(visible.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject(
        retained,
      );
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      expect(
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID],
      ).toMatchObject(retained);
      expect(next.newChatMod.newChatDraftIsDirty(expected.draftId)).toBe(true);
      if (["attachment", "pending paste"].includes(mode)) {
        const { landingLiveImageRootHashes } =
          await import("@/lib/composer/landing-image-budget");
        expect(landingLiveImageRootHashes().has("e".repeat(64))).toBe(true);
        expect(landingLiveImageRootHashes().has("b".repeat(64))).toBe(true);
        const current = next.newChatMod.useNewConversationModalStore;
        current.getState().clearDraft(EPIC_ID, null);
        await saved();
        const restored = current.getState().draftPatchesByEpicId[EPIC_ID];
        if (!restored?.draftId) throw new Error("Missing recovered modal");
        expect(restored.content).toEqual(alternative);
        expect(restored.draftId).not.toBe(expected.draftId);
        const last = await loadPhoneModules();
        signInVerified(last.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(
          last.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID],
        ).toMatchObject({ draftId: restored.draftId, content: alternative });
        expect(last.newChatMod.newChatDraftIsDirty(restored.draftId)).toBe(
          true,
        );
        last.newChatMod.useNewConversationModalStore
          .getState()
          .clearDraft(EPIC_ID, null);
        await saved();
        const final = await loadPhoneModules();
        signInVerified(final.useAuthStore, ACCT_A, EMAIL_A);
        await saved();
        expect(
          final.newChatMod.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[EPIC_ID],
        ).toBeUndefined();
      }
    },
  );
});
