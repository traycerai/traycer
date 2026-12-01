import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { landingComposerSettingsSeedForDraft } from "@/components/home/composer/landing-composer-settings-seed";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  useLandingDraftShell,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const HOST = "landing-host";
const ALICE = "alice";
const BOB = "bob";
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "alice-model",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const TERRA: ChatRunSettings = {
  ...SETTINGS,
  model: "terra",
  reasoningEffort: "low",
};

const ALICE_DRAFT: ChatRunSettings = {
  ...SETTINGS,
  model: "alice-draft-model",
};

function selectAccount(main: DesktopStateTestMain, userId: string): void {
  const email = `${userId}@example.com`;
  main.setSignedIn(userId, email);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email },
    contextMetadata: { userId, username: userId },
  });
}

function LandingRunSelection({ draftId }: { readonly draftId: string }) {
  const draft = useLandingDraftShell(draftId);
  const lastRun = useComposerRunSettingsStore((state) =>
    state.getGlobalRunSettings(HOST),
  );
  const seed = landingComposerSettingsSeedForDraft(
    draftId,
    draft.settings,
    lastRun,
  );
  return (
    <div>
      {seed?.model ?? "default"} {seed?.reasoningEffort}
    </div>
  );
}

afterEach(() => {
  cleanup();
  bindAccountPreferences(null);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
  useComposerRunSettingsStore.getState().resetForTests();
  localStorage.clear();
});

describe("landing draft settings", () => {
  it("shows the signed-in account's pick when the same saved draft crosses accounts", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const draft = useLandingDraftStore.getState();
      const draftId = draft.createDraft(null);
      const text = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "keep these words" }],
          },
        ],
      };
      draft.setDraftContent(draftId, text, null);

      selectAccount(main, ALICE);
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draftId} />
        </AccountPreferencesGate>,
      );
      await waitFor(() => expect(installedAccountPreferences()).toBe(ALICE));
      act(() =>
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, SETTINGS, 1),
      );
      expect(screen.getByText("alice-model medium")).toBeTruthy();

      act(() => selectAccount(main, BOB));
      await waitFor(() => expect(installedAccountPreferences()).toBe(BOB));
      act(() => draft.setDraftSettings(draftId, TERRA));
      expect(screen.getByText("terra low")).toBeTruthy();
      await main.service.flush();

      act(() => selectAccount(main, ALICE));
      await waitFor(() => expect(installedAccountPreferences()).toBe(ALICE));
      expect(screen.getByText("alice-model medium")).toBeTruthy();
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
          ?.content,
      ).toEqual(text);
      act(() => draft.setDraftSettings(draftId, ALICE_DRAFT));
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();

      act(() => selectAccount(main, BOB));
      await waitFor(() => expect(installedAccountPreferences()).toBe(BOB));
      expect(screen.getByText("terra low")).toBeTruthy();

      act(() => selectAccount(main, ALICE));
      await waitFor(() => expect(installedAccountPreferences()).toBe(ALICE));
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
    } finally {
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });
});
