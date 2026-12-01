import {
  type DraftRowDeleteOutcome,
  deleteLandingDraftRow,
} from "@/lib/drafts/draft-inventory-actions";
import { forkLandingDraftInPlace } from "@/lib/drafts/landing-draft-fork";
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
  type LandingDraftTab,
  useLandingDraftRunSelection,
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
  const choice = useLandingDraftRunSelection(draftId);
  const lastRun = useComposerRunSettingsStore((state) =>
    state.getGlobalRunSettings(HOST),
  );
  const seed = landingComposerSettingsSeedForDraft(
    draftId,
    draft.settings,
    lastRun,
  );
  return (
    <div data-follows-default={choice?.followsDefault ?? true}>
      {seed?.model ?? "default"} {seed?.reasoningEffort}
    </div>
  );
}

async function switchAccount(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<void> {
  act(() => selectAccount(main, accountId));
  await waitFor(() => expect(installedAccountPreferences()).toBe(accountId));
}

function savedDraft(draftId: string): LandingDraftTab {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (draft === undefined) throw new Error(`Missing draft ${draftId}`);
  return draft;
}

function withText(): string {
  const store = useLandingDraftStore.getState();
  const draftId = store.createDraft(null);
  store.setDraftContent(
    draftId,
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Keep this draft" }],
        },
      ],
    },
    null,
  );
  return draftId;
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
  it.each([ALICE, BOB])(
    "restores the undoing account's own draft pick for %s",
    async (undoAccount) => {
      const main = await DesktopStateTestMain.create();
      try {
        await openDesktopPreferences(main.bridge);
        const draftId = withText();
        const tree = (id: string) => (
          <AccountPreferencesGate>
            <LandingRunSelection draftId={id} />
          </AccountPreferencesGate>
        );
        const view = render(tree(draftId));
        const store = useLandingDraftStore.getState();
        await switchAccount(main, BOB);
        act(() => store.setDraftSettings(draftId, TERRA));
        expect(screen.getByText("terra low")).toBeTruthy();
        await switchAccount(main, ALICE);
        act(() => {
          store.setDraftSettings(draftId, ALICE_DRAFT);
          store.setDraftAccountFollowsDefault(draftId, false);
        });
        expect(screen.getByText("alice-draft-model medium")).toBeTruthy();

        const draft = savedDraft(draftId);
        const deletion: { outcome: DraftRowDeleteOutcome } = {
          outcome: { deleted: false },
        };
        act(() => {
          deletion.outcome = deleteLandingDraftRow(draft, null, null);
        });
        const deleted = deletion.outcome;
        if (!deleted.deleted || deleted.undo === null)
          throw new Error("Undo unavailable");
        await switchAccount(main, undoAccount);
        const undo = deleted.undo;
        act(() => {
          expect(undo()).toBe(true);
        });
        const restored = useLandingDraftStore.getState().drafts[0];
        expect(restored.id).not.toBe(draftId);
        expect(restored.content).toEqual(draft.content);
        view.rerender(tree(restored.id));
        const picker = screen.getByText(
          undoAccount === ALICE ? "alice-draft-model medium" : "terra low",
        );
        expect(picker.dataset.followsDefault).toBe(String(undoAccount === BOB));
      } finally {
        cleanup();
        bindAccountPreferences(null);
        await main.close();
      }
    },
  );

  it("retains both accounts' picks after a transparent in-place fork", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const draftId = withText();
      const tree = (id: string) => (
        <AccountPreferencesGate>
          <LandingRunSelection draftId={id} />
        </AccountPreferencesGate>
      );
      const view = render(tree(draftId));
      const store = useLandingDraftStore.getState();
      await switchAccount(main, ALICE);
      act(() => store.setDraftSettings(draftId, ALICE_DRAFT));
      await switchAccount(main, BOB);
      act(() => store.setDraftSettings(draftId, TERRA));

      const replacement: { id: string | null } = { id: null };
      act(() => {
        useLandingDraftStore.setState((state) => ({
          drafts: state.drafts.map((draft) => ({
            ...draft,
            origin: "replica",
          })),
        }));
        replacement.id = forkLandingDraftInPlace(draftId);
      });
      const forked = replacement.id;
      if (forked === null)
        throw new Error("Fork did not install a replacement");
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual([forked]);
      view.rerender(tree(forked));
      expect(screen.getByText("terra low")).toBeTruthy();
      await switchAccount(main, ALICE);
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
    } finally {
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it("drops picks from closed empty drafts and from permanently deleted drafts", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const liveId = withText();
      const deletedUnderBob = withText();
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={liveId} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      const store = useLandingDraftStore.getState();
      act(() => {
        store.setDraftSettings(liveId, ALICE_DRAFT);
        store.setDraftSettings(deletedUnderBob, SETTINGS);
        for (let index = 0; index < 4; index += 1) {
          store.closeDraft(store.createDraft(TERRA));
        }
        const deleted = withText();
        store.setDraftSettings(deleted, SETTINGS);
        store.deleteDraft(deleted);
      });
      await main.service.flush();
      await switchAccount(main, BOB);
      act(() => {
        const deleted = deleteLandingDraftRow(
          savedDraft(deletedUnderBob),
          null,
          null,
        );
        if (!deleted.deleted || deleted.expireUndo === undefined)
          throw new Error("Undo expiration unavailable");
        deleted.expireUndo();
      });
      await switchAccount(main, ALICE);
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
      expect(
        Object.keys(
          useComposerRunSettingsStore.getState().landingRunSettingsByDraftId,
        ),
      ).toEqual([liveId]);
    } finally {
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });
});
