import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { describe, expect, it, onTestFinished as afterCase, vi } from "vitest";
import {
  installPhoneDraftFixture,
  ACCT_A,
  EMAIL_A,
  EPIC_ID,
  typed,
  hashedImageDoc,
  loadPhoneModules,
  signInVerified,
  clickSaveRetry,
  saved,
} from "./per-account-task-drafts-phone.fixture";

describe("per-account task drafts (phone / localStorage path)", () => {
  installPhoneDraftFixture();

  it.each(["settings", "authored"])(
    "does not reinstall a deleted modal during %s Retry",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const live = first.newChatMod.useNewConversationModalStore;
      live.getState().setContent(EPIC_ID, typed("old modal"));
      await saved();
      const stale = await loadPhoneModules();
      signInVerified(stale.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const modal = stale.newChatMod.useNewConversationModalStore;
      const id = modal.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
      if (!id) throw new Error("No stale modal");
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      afterCase(() => {
        report.mockRestore();
      });
      const allow = locks.refuseRequests();
      if (mode === "settings")
        modal.getState().setSettings(EPIC_ID, {
          ultracode: false,
          harnessId: "codex",
          model: "gpt-6-astra",
          permissionMode: "supervised",
          reasoningEffort: "low",
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        });
      else modal.getState().setContent(EPIC_ID, typed("unsent edit"));
      await saved().catch(() => undefined);
      allow();
      live.getState().clearDraft(EPIC_ID, null);
      await saved();
      clickSaveRetry(
        report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        )?.[1]?.action,
      );
      await saved();
      expect(
        stale.newChatMod
          .collectNewChatDirtyWrites()
          .map((item) => item.patch.draftId),
      ).not.toContain(id);
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const row =
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID];
      if (mode === "settings") expect(row).toBeUndefined();
      else {
        if (!row?.draftId) throw new Error("Missing new content");
        expect(row.draftId).not.toBe(id);
        expect(row.content).toEqual(typed("unsent edit"));
        expect(next.newChatMod.newChatDraftIsDirty(row.draftId)).toBe(true);
      }
    },
  );

  it.each(["add and remove", "clear"])(
    "applies workspace %s to the newest modal document",
    async (mode) => {
      const locks = installFakeWebLocks();
      afterCase(locks.restore);
      const first = await loadPhoneModules();
      signInVerified(first.useAuthStore, ACCT_A, EMAIL_A);
      const current = first.newChatMod.useNewConversationModalStore;
      const { emptyLandingDraftWorkspaceSnapshot } =
        await import("@/stores/home/landing-draft-store");
      const seed = emptyLandingDraftWorkspaceSnapshot();
      const folder = (name: string) => ({
        name,
        path: "/" + name,
        hostId: "host-1",
        repoIdentifier: null,
      });
      current.getState().setContent(EPIC_ID, typed("first version"));
      current
        .getState()
        .addResolvedFolders(EPIC_ID, seed, [folder("base"), folder("shared")]);
      await saved();
      const second = await loadPhoneModules();
      signInVerified(second.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const stale = second.newChatMod.useNewConversationModalStore;
      const latest = hashedImageDoc("live text", "local", "a".repeat(64));
      current.getState().setContent(EPIC_ID, latest);
      if (mode !== "clear")
        current.getState().addResolvedFolders(EPIC_ID, seed, [folder("newer")]);
      await saved();
      const before = current.getState().draftPatchesByEpicId[EPIC_ID];
      if (!before?.draftId) throw new Error("No current draft");
      const release = locks.holdGrants();
      stale.getState().setAccountFollowsDefault(EPIC_ID, true);
      if (mode === "clear") stale.getState().setWorkspace(EPIC_ID, null);
      else {
        stale.getState().addResolvedFolders(EPIC_ID, seed, [folder("local")]);
        stale.getState().setPrimaryFolder(EPIC_ID, seed, "/local");
        stale.getState().removeFolder(EPIC_ID, seed, "/base");
      }
      const done = saved();
      release();
      await done;
      const expected = {
        content: latest,
        draftId: before.draftId,
        accountFollowsDefault: true,
        generation: before.generation + (mode === "clear" ? 1 : 3),
        workspace:
          mode === "clear"
            ? null
            : {
                folders: ["/shared", "/newer", "/local"],
                primaryPath: "/local",
                folderInfoByPath: {
                  "/shared": folder("shared"),
                  "/newer": folder("newer"),
                  "/local": folder("local"),
                },
              },
      };
      expect(stale.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject(
        expected,
      );
      const next = await loadPhoneModules();
      signInVerified(next.useAuthStore, ACCT_A, EMAIL_A);
      await saved();
      const patch =
        next.newChatMod.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[EPIC_ID];
      expect(patch).toMatchObject(expected);
      expect(patch?.workspace?.folderInfoByPath).toEqual(
        expected.workspace?.folderInfoByPath,
      );
      expect(next.newChatMod.newChatDraftIsDirty(before.draftId)).toBe(true);
    },
  );
});
