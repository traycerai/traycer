/**
 * The website: another tab ends the sign-in while a draft typed in this one
 * still waits for its turn to be saved.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebTokenStore } from "@traycer-clients/shared/auth/web-session/web-token-store";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  ACCT_A,
  ACCT_B,
  ADDRESS,
  EMAIL_A,
  EMAIL_B,
  EPIC_ID,
  installPhoneDraftFixture,
  loadPhoneModules,
  saved,
  signInVerified,
  typed,
} from "./per-account-task-drafts-phone.fixture";

installPhoneDraftFixture();

let locks: FakeWebLocks;
beforeEach(() => {
  locks = installFakeWebLocks();
});
afterEach(() => {
  locks.releaseAll();
  locks.restore();
  vi.restoreAllMocks();
});

interface Tab {
  readonly newChatMod: typeof import("@/stores/epics/new-conversation-modal-store");
  readonly composerMod: typeof import("@/stores/composer/composer-draft-store");
  readonly useAuthStore: typeof import("@/stores/auth/auth-store").useAuthStore;
}

async function openTab(userId: string, email: string): Promise<Tab> {
  const modules = await loadPhoneModules();
  (await import("@/lib/mobile-app")).setWebApp(true);
  signInVerified(modules.useAuthStore, userId, email);
  await saved();
  return modules;
}

const dialogText = (tab: Tab): unknown =>
  tab.newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
    EPIC_ID
  ]?.content;
const boxText = (tab: Tab): unknown =>
  tab.composerMod.readComposerDraftSnapshot(ADDRESS).content;

function typeInBoth(tab: Tab): void {
  tab.newChatMod.useNewConversationModalStore
    .getState()
    .setContent(EPIC_ID, typed("words for a new bot"));
  tab.composerMod.useComposerDraftStore
    .getState()
    .setSnapshot(ADDRESS, typed("words for a chat"), null);
}

const unloadIsStopped = (): boolean =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

describe("a draft that waits for its save as the sign-in ends", () => {
  it.each(["sign-out", "switch"])(
    "is saved for its own account only after a %s",
    async (how) => {
      const tab = await openTab(ACCT_A, EMAIL_A);
      const grant = locks.holdGrants();
      typeInBoth(tab);

      if (how === "switch") signInVerified(tab.useAuthStore, ACCT_B, EMAIL_B);
      else tab.useAuthStore.getState().setSignedOut();
      expect(dialogText(tab)).toBeUndefined();
      expect(unloadIsStopped()).toBe(true);
      const done = saved();
      grant();
      await done;

      expect(unloadIsStopped()).toBe(false);
      expect(dialogText(tab)).toBeUndefined();
      const other = await openTab(ACCT_B, EMAIL_B);
      expect(dialogText(other)).toBeUndefined();
      const back = await openTab(ACCT_A, EMAIL_A);
      expect(dialogText(back)).toEqual(typed("words for a new bot"));
      expect(boxText(back)).toEqual(typed("words for a chat"));
    },
  );

  it("is shown again when the person signs in before it is saved", async () => {
    const tab = await openTab(ACCT_A, EMAIL_A);
    const grant = locks.holdGrants();
    typeInBoth(tab);
    tab.useAuthStore.getState().setSignedOut();
    signInVerified(tab.useAuthStore, ACCT_A, EMAIL_A);

    const done = saved();
    grant();
    await done;
    await saved();

    expect(dialogText(tab)).toEqual(typed("words for a new bot"));
    expect(boxText(tab)).toEqual(typed("words for a chat"));
  });

  it("is dropped by a Clear that comes first", async () => {
    const tab = await openTab(ACCT_A, EMAIL_A);
    const { phoneDraftLifetimeKey } =
      await import("@/lib/persist/phone-draft-journal");
    const grant = locks.holdGrants();
    typeInBoth(tab);
    tab.useAuthStore.getState().setSignedOut();
    window.localStorage.clear();
    window.localStorage.setItem(phoneDraftLifetimeKey, "cleared");

    const done = saved();
    grant();
    await done;

    expect(JSON.stringify({ ...window.localStorage })).not.toContain("words");
    expect(unloadIsStopped()).toBe(false);
  });

  it.each(["waits", "is refused"])(
    "keeps the page from leaving for the sign-in page while it %s",
    async (how) => {
      const tab = await openTab(ACCT_A, EMAIL_A);
      const unload = await import("@/lib/windows/browser-unload-protection");
      const leave = vi
        .spyOn(unload, "leavePageOnPurpose")
        .mockImplementation(() => undefined);
      vi.doMock("@/lib/auth/web-sign-out-cleanup", () => ({
        cleanUpAfterSignOut: () => Promise.resolve(),
      }));
      const { goToSignIn } = await import("@/lib/auth/hosted-sign-in");
      const go = how === "waits" ? locks.holdGrants() : locks.refuseRequests();
      typeInBoth(tab);
      tab.useAuthStore.getState().setSignedOut();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const left = goToSignIn(new WebTokenStore("https://authn.test"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(leave).not.toHaveBeenCalled();

      go();
      if (how === "is refused") {
        const { unsavedPhoneDraftsFinished } =
          await import("@/lib/persist/phone-draft-commits");
        await unsavedPhoneDraftsFinished();
      }
      await left;
      expect(leave).toHaveBeenCalledOnce();
      const back = await openTab(ACCT_A, EMAIL_A);
      expect(dialogText(back)).toEqual(typed("words for a new bot"));
    },
  );
});
