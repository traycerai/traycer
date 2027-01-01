import {
  host,
  HOST_ID,
  SURFACE,
  resources,
  START_MODELS,
  providerReads,
  PICK,
  NEW_STAGE,
  TYPED,
  TRAYCER_PICK,
  signInUserA,
  signInAndReturnSandbox,
  composer,
  mount,
  draftById,
  draftSettings,
  toolbar,
  lastRunSettings,
  PROVIDERS_LIST_KEY,
  POOL_CATALOGUE,
  claudeListing,
  publishProviders,
  handOffDraft,
} from "./landing-composer-stage-fixture";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  act,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useLayoutEffect, type ReactElement } from "react";
import type {
  ProviderCliState,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { LandingStagedSandboxTaskArgs } from "@/components/home/hooks/use-landing-composer-actions";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import { setMobileApp } from "@/lib/mobile-app";
import { openBoundLandingWindow } from "@/components/home/__tests__/bound-landing-window.fixture";
import { flushLandingDraftProjection } from "@/stores/home/landing-draft-store";
import { selectLandingDraftRunSelection } from "@/stores/composer/composer-run-settings-store";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import { LandingComposer } from "../landing-composer";
import { queryClient } from "@/lib/query-client";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pickedRunSettings } from "@/lib/sandboxes/pending-sandbox-send";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import { CHECKING_SANDBOX_MODELS } from "@/lib/sandboxes/sandbox-strings";
import { chipModelName } from "@/stores/composer/composer-toolbar-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  landingRowIsForeign,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { DraftWrite, WorktreeIntent } from "@traycer/protocol/host";
import { sandboxSetupSetupEpicId } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import {
  installSetupOriginDraft,
  SETUP_ORIGIN as ORIGIN,
  setupOriginBinding,
  setupOriginClient,
} from "@/hooks/sandbox-setup/__tests__/sandbox-setup-origin-fixture";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useLandingDraftSandboxSurfaceKey } from "@/hooks/sandboxes/use-landing-draft-sandbox-surface-key";
import {
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  acquireDraftMirrorSession,
  adoptUnadoptedLandingDraftsForHost,
  bindLandingAdoptionHost,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { flattenLayoutRefs, tabRefKey } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { ClaudeSignInOnReturn } from "@/components/chat/composer/claude-sign-in-on-return";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { providersListQueryKey } from "@/lib/query-keys";

// The start pick runs for real. These are the reads it makes from the account
// and the computer, none of which holds anything here.
vi.mock("@/hooks/sandboxes/use-on-team-sandbox", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSandboxHostPayer: () => undefined,
}));
vi.mock(
  "@/hooks/environment/use-addressed-environment",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    usePersonalEnvironment: () => ({ environmentId: null, resolved: false }),
  }),
);
vi.mock(
  "@/hooks/environment/use-provider-environment-items",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useEnvironmentItemsByIdQuery: () => ({
      data: undefined,
      isFetching: false,
    }),
  }),
);

async function keepsAccountPick(
  shell: "phone" | "desktop",
  signal: AbortSignal,
): Promise<void> {
  setMobileApp(shell === "phone");
  onTestFinished(() => {
    setMobileApp(false);
    useAccountLastPickStore.setState({ pick: null });
  });
  signInUserA();
  if (shell === "desktop") {
    resources.signIn = await createRealSignInBinding();
    await openBoundLandingWindow(signal, {
      accountId: "user-a",
      windowId: "account-pick",
      directory: null,
      bindSends: true,
    });
  }
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerRunSettingsStore.setState({ legacyGlobalLastRunSettings: PICK });
  useAccountLastPickStore.setState({
    pick: {
      harnessId: "claude",
      model: "sonnet-5.5",
      reasoningEffort: null,
      serviceTier: null,
    },
  });
  host.harnesses = {
    harnesses: [
      { id: "claude", available: true },
      { id: "codex", available: true },
    ],
  };
  const first = mount(null, null);
  await waitFor(() =>
    expect(pickedRunSettings(toolbar().getState())).toMatchObject({
      harnessId: "claude",
      model: "sonnet-5.5",
    }),
  );

  typeFirstKeystroke();
  await flushLandingDraftProjection();

  const id = useLandingDraftStore.getState().activeDraftId;
  if (id === null) throw new Error("the keystroke did not create a draft");
  const savedSettings = () =>
    shell === "phone"
      ? draftSettings(id)
      : (selectLandingDraftRunSelection(
          useComposerRunSettingsStore.getState(),
          id,
        )?.settings ?? null);
  if (shell === "phone")
    expect(savedSettings()).toMatchObject({
      harnessId: "claude",
      model: "sonnet-5.5",
    });
  first.unmount();
  if (shell === "phone") await useLandingDraftStore.persist.rehydrate();
  mount(id, savedSettings());
  await waitFor(() =>
    expect(pickedRunSettings(toolbar().getState())).toMatchObject({
      harnessId: "claude",
      model: "sonnet-5.5",
    }),
  );
}

describe("a landing composer whose computer remembers no agent", () => {
  it("keeps the account pick through the first phone keystroke and reopening with legacy settings", async ({
    signal,
  }) => {
    await keepsAccountPick("phone", signal);
  });

  it("starts on the account's last pick", async () => {
    useComposerRunSettingsStore.getState().resetForTests();
    onTestFinished(() => useAccountLastPickStore.setState({ pick: null }));
    useAccountLastPickStore.setState({
      pick: {
        harnessId: "claude",
        model: "sonnet-5.5",
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
  });
});

describe("a landing composer with a sandbox staged", () => {
  it("writes the kept pick to its draft and not to the host's last-run settings, and shows it after a reload", async () => {
    signInUserA();
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    const lastRun = lastRunSettings();
    const first = mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });

    await waitFor(() =>
      expect(draftSettings(draftId)?.harnessId).toBe("claude"),
    );
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});

    // The reload: a composer's stage is in memory only, so the store starts
    // empty and the draft's give-back record restores it.
    first.unmount();
    useStagedSandboxStore.setState({ bySurface: {} });
    signInAndReturnSandbox(draftId);
    mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(toolbar().getState().selection.harnessId).toBe("claude");
    expect(pickedRunSettings(toolbar().getState()).harnessId).toBe("claude");
  });

  it("mints a draft that holds the kept pick, not the host's last-run pick", async () => {
    const lastRun = lastRunSettings();
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().values.selection.harnessId).toBe("claude"),
    );

    // The first real edit mints the draft.
    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });

    const minted = useLandingDraftStore.getState().drafts;
    expect(minted).toHaveLength(1);
    expect(minted[0]?.settings?.harnessId).toBe("claude");
    expect(minted[0]?.settings?.model).toBe("sonnet-5.5");
    expect(lastRunSettings()).toBe(lastRun);
  });

  it("mints a draft from the host's last run when no sandbox is staged", async () => {
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );

    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });

    const minted = useLandingDraftStore.getState().drafts;
    expect(minted).toHaveLength(1);
    expect(minted[0]?.settings?.harnessId).toBe("codex");
  });

  it("leaves a restored stage's draft on its own pick", async () => {
    host.renderPicker = true;
    signInUserA();
    const draftId = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    signInAndReturnSandbox(draftId);
    const before = draftSettings(draftId);

    // A reload: no stage in memory, Traycer unavailable here, so the first
    // catalog shows a local reroute; then the draft's give-back is restored.
    mount(draftId, before);
    await waitFor(() =>
      expect(useStagedSandboxStore.getState().bySurface[SURFACE]).toBeDefined(),
    );
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );

    expect(draftSettings(draftId)).toBe(before);
    expect(draftSettings(draftId)?.harnessId).toBe("traycer");
    expect(pickedRunSettings(toolbar().getState()).harnessId).toBe("traycer");
    // The chip says the model Send carries.
    expect(pickedRunSettings(toolbar().getState()).model).toBe("traycer-saved");
    expect(
      await screen.findByRole("button", { name: /^traycer-saved/ }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /Select model/ })).toBeNull();
  });

  it("takes a deferred edit to the draft with the kept pick, and emits nothing", async () => {
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    const lastRun = lastRunSettings();
    mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    // On a rerouted pick the edit defers until the catalog confirms it.
    act(() => {
      toolbar().getState().setPermission("full_access");
    });
    expect(toolbar().getState().pendingSettingsEmit).toBe(true);

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });

    await waitFor(() =>
      expect(draftSettings(draftId)?.harnessId).toBe("claude"),
    );
    expect(draftSettings(draftId)?.permissionMode).toBe("full_access");
    expect(toolbar().getState().pendingSettingsEmit).toBe(false);
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});

    // A later catalog push that changes nothing about the pick emits nothing.
    act(() => {
      const state = toolbar().getState();
      state.setCatalog({
        ...state.catalog,
        ultracodeCarried: !state.catalog.ultracodeCarried,
      });
    });
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});
  });

  it("writes the kept pick to the draft once its model has resolved, never an empty one", async () => {
    host.claudeModelsLoaded = false;
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    const written: Array<string | undefined> = [draftSettings(draftId)?.model];
    const stop = useLandingDraftStore.subscribe((state) => {
      const model = state.drafts.find((d) => d.id === draftId)?.settings?.model;
      if (written[written.length - 1] !== model) written.push(model);
    });
    const view = mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.modelSlug).toBe("");

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(draftSettings(draftId)?.harnessId).toBe("codex");

    // The host answers Claude's models.
    host.claudeModelsLoaded = true;
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={draftSettings(draftId)}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(draftSettings(draftId)?.model).toBe("sonnet-5.5"),
    );
    stop();

    expect(draftSettings(draftId)?.harnessId).toBe("claude");
    expect(written).toEqual(["gpt-6-astra", "sonnet-5.5"]);
  });

  it("mints under a stage whose model is unresolved without throwing, and the pick follows once it resolves", async () => {
    host.claudeModelsLoaded = false;
    const lastRun = lastRunSettings();
    const view = mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().values.selection.harnessId).toBe("claude"),
    );

    // The first edit mints a draft while the shown pick has no model yet.
    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });
    const minted = useLandingDraftStore.getState().drafts;
    expect(minted).toHaveLength(1);
    const draftId = minted[0]?.id ?? "";
    expect(draftSettings(draftId)?.harnessId).toBe("codex");
    expect(draftSettings(draftId)?.model).toBe("gpt-6-astra");

    // The page binds the new draft, and the host answers Claude's models.
    host.claudeModelsLoaded = true;
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={draftSettings(draftId)}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(draftSettings(draftId)?.model).toBe("sonnet-5.5"),
    );
    expect(draftSettings(draftId)?.harnessId).toBe("claude");
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});
  });

  it("drops an owed write once the stage is gone, and leaves the draft on its own pick", async () => {
    host.claudeModelsLoaded = false;
    const draftId = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    const before = draftSettings(draftId);
    const view = mount(draftId, before);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    // Adopted, but owed: Claude has no model to write yet.
    expect(toolbar().getState().values.selection.harnessId).toBe("claude");
    expect(draftSettings(draftId)).toBe(before);

    act(() => {
      useStagedSandboxStore.getState().clear(SURFACE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(false),
    );

    // The host now runs Codex instead, and Codex's models are there.
    host.harnesses = {
      harnesses: [
        { id: "claude", available: false },
        { id: "codex", available: true },
        { id: "traycer", available: false },
      ],
    };
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={before}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(toolbar().getState().selection.modelSlug).toBe("gpt-6-astra"),
    );

    expect(draftSettings(draftId)).toBe(before);
  });

  it("drops an owed write once the stage is gone, though its harness is still presented", async () => {
    host.claudeModelsLoaded = false;
    const draftId = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    const before = draftSettings(draftId);
    const view = mount(draftId, before);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    // Adopted, but owed: Claude has no model to write yet.
    expect(toolbar().getState().values.selection.harnessId).toBe("claude");
    expect(draftSettings(draftId)).toBe(before);

    act(() => {
      useStagedSandboxStore.getState().clear(SURFACE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(false),
    );

    // Claude is still the harness shown, and now its models arrive.
    host.claudeModelsLoaded = true;
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={before}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(toolbar().getState().selection.modelSlug).toBe("sonnet-5.5"),
    );

    expect(toolbar().getState().selection.harnessId).toBe("claude");
    expect(draftSettings(draftId)).toBe(before);
  });

  describe("with a Traycer model the sandbox's own list leaves out", () => {
    const PICK_A: ChatRunSettings = {
      ...PICK,
      harnessId: "traycer",
      model: "trc-a",
      reasoningEffort: null,
    };

    /** Traycer runs on this host and lists model A; the sandbox's list is `cloud`. */
    async function stageAndPressSend(
      cloud: ReadonlyArray<string> | undefined,
      fetching: boolean,
    ) {
      host.harnesses = {
        harnesses: [
          { id: "claude", available: true },
          { id: "codex", available: false },
          { id: "traycer", available: true },
        ],
      };
      host.traycerHostModels = [{ slug: "trc-a", label: "Traycer A" }];
      host.cloudModels = cloud;
      host.cloudFetching = fetching;
      const draftId = useLandingDraftStore.getState().createDraft(PICK_A);
      const before = draftSettings(draftId);
      const view = mount(draftId, before);
      await waitFor(() =>
        expect(chipModelName(toolbar().getState())).toBe("Traycer A"),
      );
      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
      });
      await waitFor(() =>
        expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
      );
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      view.rerender(composer(draftId, before));
      return { draftId, before, view };
    }

    function send() {
      return userEvent.click(
        screen.getByRole("button", { name: "Submit landing" }),
      );
    }

    it("refuses it at Send with the sandbox's line and three remedies, creating nothing and keeping the chip and draft", async () => {
      const { draftId, before } = await stageAndPressSend(["trc-s"], false);
      // The stage never moves the chip off the model on screen.
      expect(chipModelName(toolbar().getState())).toBe("Traycer A");

      await send();

      const notice = within(await screen.findByRole("alert"));
      expect(
        notice.getByText(
          "Traycer A doesn't run on this sandbox. Choose another Traycer model to run agents here.",
        ),
      ).toBeDefined();
      // The notice's icon-only dismiss button has no label; the actions do.
      expect(
        notice
          .getAllByRole("button")
          .map((b) => b.textContent)
          .filter((label) => label !== ""),
      ).toEqual([
        "Choose a model",
        "Open terminal instead",
        "Use Hardiks-MacBook-Pro---Traycer.local",
      ]);
      expect(host.startTask).not.toHaveBeenCalled();
      expect(host.submit).not.toHaveBeenCalled();
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(draftSettings(draftId)).toBe(before);
      expect(chipModelName(toolbar().getState())).toBe("Traycer A");
      expect(pickedRunSettings(toolbar().getState()).model).toBe("trc-a");
    });

    it("takes the stage off with the action named for the composer's host", async () => {
      const { draftId, before } = await stageAndPressSend(["trc-s"], false);
      await send();
      const notice = within(await screen.findByRole("alert"));

      await userEvent.click(
        notice.getByRole("button", {
          name: "Use Hardiks-MacBook-Pro---Traycer.local",
        }),
      );

      expect(
        useStagedSandboxStore.getState().bySurface[SURFACE],
      ).toBeUndefined();
      expect(host.startTask).not.toHaveBeenCalled();
      expect(draftSettings(draftId)).toBe(before);
    });

    it("says Use another host when the directory has no row for the composer's host", async () => {
      host.directoryNamesHost = false;
      await stageAndPressSend(["trc-s"], false);
      await send();
      const notice = within(await screen.findByRole("alert"));

      expect(
        notice.getByRole("button", { name: "Use another host" }),
      ).toBeDefined();
      expect(notice.queryByRole("button", { name: /^Use This/ })).toBeNull();
    });

    it("lets a model the sandbox's list holds go through", async () => {
      await stageAndPressSend(["trc-a", "trc-s"], false);

      await send();

      await waitFor(() => expect(host.startTask).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each(["personal", "team", "former team"])(
      "checks the %s offer on a hand-picked New sandbox with a computer available",
      async (payer) => {
        signInUserA();
        host.offersShapes = true;
        host.member = userWith(
          userSubscription({
            totalPlanCredits: 100,
            consumedFromPlan: 0,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 100,
          }),
          [teamSubscription(100)],
        );
        await stageAndPressSend(["trc-a"], false);
        if (payer !== "personal") {
          act(() => {
            useStagedSandboxStore.getState().stage(SURFACE, {
              ...NEW_STAGE,
              configuration: {
                kind: "team",
                teamId: payer === "team" ? "team-1" : "other",
                teamName: "acme",
              },
            });
          });
        }
        expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
        act(() => host.authored());
        if (payer === "former team") {
          expect(
            screen.queryByRole("button", { name: "Always start when I type" }),
          ).toBeNull();
          expect(
            screen.queryByRole("button", { name: "Start once" }),
          ).toBeNull();
          return;
        }
        expect(
          await screen.findByRole("button", { name: "Start once" }),
        ).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Always start when I type" }),
        ).toBeTruthy();
        if (payer === "team")
          expect(screen.getByText(/start .*acme's credits/i)).toBeTruthy();
        expect(readStagedSandbox(SURFACE)?.clientRequestId).toBeNull();
      },
    );

    it.each(["progresses", "is replaced"])(
      "keeps the press bound to the draft start while it %s during the balance check",
      async (change) => {
        const { draftId } = await stageAndPressSend(["trc-a"], false);
        act(() => {
          useLandingDraftStore
            .getState()
            .setDraftContent(draftId, TYPED, { from: 1, to: 1 });
        });
        expect(draftById(draftId)?.content).toEqual(TYPED);
        const stages = useStagedSandboxStore.getState();
        act(() => {
          stages.report(SURFACE, {
            ownerId: draftId,
            draftStart: true,
            phase: "creating",
            clientRequestId: "early",
          });
        });
        const balance = Promise.withResolvers<{
          data: null;
          isError: boolean;
        }>();
        host.readBalance.mockReturnValueOnce(balance.promise);
        await send();
        await waitFor(() => expect(host.readBalance).toHaveBeenCalledTimes(1));
        await act(async () => {
          if (change === "progresses")
            stages.report(SURFACE, {
              createdHostId: "sandbox-host",
              createdSandboxId: "sandbox",
              step: "booting",
            });
          else stages.stage(SURFACE, NEW_STAGE);
          balance.resolve({ data: null, isError: false });
          await balance.promise;
        });
        if (change === "progresses") {
          await waitFor(() => expect(host.startTask).toHaveBeenCalledTimes(1));
          expect(readStagedSandbox(SURFACE)).toBeNull();
        } else {
          expect(
            await screen.findByText("Message not sent. Try again."),
          ).toBeTruthy();
          expect(host.startTask).not.toHaveBeenCalled();
          expect(draftById(draftId)?.content).toEqual(TYPED);
        }
      },
    );

    it("holds Send behind the checking notice while the sandbox's list loads, and refuses nothing", async () => {
      await stageAndPressSend(undefined, true);

      expect(screen.getByText(CHECKING_SANDBOX_MODELS)).toBeDefined();
      expect(
        screen.getByRole("button", { name: "Submit landing" }),
      ).toHaveProperty("disabled", true);
      expect(host.startTask).not.toHaveBeenCalled();
      expect(screen.queryByText(/doesn't run on this sandbox/)).toBeNull();
    });
  });

  async function prepareCloudLanding() {
    const authority = mountTestSelectionAuthority({
      hosts: [],
      accountId: "user-a",
    });
    authority.publishRegistry([]);
    host.poolOnly = true;
    host.placementAdmits = false;
    const signIn = await createRealSignInBinding();
    resources.signIn = signIn;
    host.writePressBinding = signIn.binding;
    bindAccountPreferences({ accountId: "user-a", legacyEmail: null });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
    });
    const auth = signIn.binding.auth;
    vi.spyOn(auth, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: POOL_CATALOGUE,
    });
    host.cloudModels = ["traycer-saved"];
    return { authority, auth };
  }

  it.each(["sends on", "picks"] as const)(
    "leaves A's suggested sandbox alone when draft B %s this computer, and moves A here once it opens",
    async (action) => {
      const { authority, auth } = await prepareCloudLanding();
      const create = vi
        .spyOn(auth, "createSandbox")
        .mockResolvedValue({ kind: "network-error", detail: "offline" });
      const a = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
      const first = mount(a, TRAYCER_PICK);
      await waitFor(() =>
        expect(readStagedSandbox(SURFACE)?.target.kind).toBe("new"),
      );
      const original = readStagedSandbox(SURFACE)?.target;
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      first.unmount();
      const b = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
      const second = mount(b, TRAYCER_PICK);
      act(() => {
        host.poolOnly = false;
        host.placementAdmits = true;
        authority.publishFleet(
          [
            {
              hostId: HOST_ID,
              kind: "local",
              teamOwned: false,
              route: "relay",
            },
          ],
          HOST_ID,
        );
        authority.connectComputer(HOST_ID);
        authority.succeedDial(HOST_ID);
        authority.finishReturnDamping();
      });
      second.rerender(composer(b, TRAYCER_PICK));
      expect(authority.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: HOST_ID,
      });
      if (action === "picks") {
        const picker = renderHook(() =>
          useLandingDraftSandboxSurfaceKey(b, null),
        );
        await act(async () => {
          await useStagedSandboxStore
            .getState()
            .pick(picker.result.current, null, HOST_ID);
          useSurfaceHostSelectionStore
            .getState()
            .setSelection(SURFACE, HOST_ID);
        });
        onTestFinished(() =>
          useSurfaceHostSelectionStore.getState().setSelection(SURFACE, null),
        );
        picker.unmount();
        expect(
          useSurfaceHostSelectionStore.getState().selections[SURFACE],
        ).toBe(HOST_ID);
      } else {
        act(() => {
          host.installEditor?.();
          host.snapshot?.();
        });
        second.rerender(composer(b, TRAYCER_PICK));
        const send = screen.getByRole("button", { name: "Submit landing" });
        expect(send).toHaveProperty("disabled", false);
        await userEvent.click(send);
        expect(host.startTask).not.toHaveBeenCalled();
        expect(host.submit.mock.calls.map(([args]) => args.draftId)).toEqual([
          b,
        ]);
        expect(host.submittedHost).toHaveBeenCalledWith(HOST_ID);
        expect(
          Object.keys(usePendingSandboxSendStore.getState().sends),
        ).toHaveLength(0);
      }
      second.unmount();
      expect(draftById(a)?.closedOnThisDevice).not.toBe(true);
      const ownKey = landingDraftOwnSurfaceKey(a);
      expect(readStagedSandbox(ownKey)?.target).toBe(original);
      useLandingDraftStore.getState().openDraft(a);
      mount(a, draftSettings(a));
      expect(readStagedSandbox(ownKey)).toBeNull();
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("stages an already typed landing suggestion on its own draft", async () => {
    const { authority } = await prepareCloudLanding();
    authority.publishRegistry(null);
    const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    mount(id, TRAYCER_PICK);
    act(() => {
      host.installEditor?.();
      host.snapshot?.();
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
    act(() => {
      authority.publishRegistry([]);
    });
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(id))?.target.kind).toBe(
      "new",
    );
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it.each([
    { listing: "the registry", remoteComputer: "team" },
    { listing: "the directory alone", remoteComputer: "teamDirectoryOnly" },
  ] as const)(
    "suggests a new sandbox while only a team's remote computer, listed by $listing, holds a ready lease",
    async ({ remoteComputer }) => {
      const { authority } = await prepareCloudLanding();
      host.remoteComputer = remoteComputer;
      act(() => {
        authority.publishFleet(
          [
            {
              hostId: "host-remote",
              kind: "remote",
              teamOwned: true,
              route: "relay",
            },
          ],
          null,
        );
        authority.publishRegistry(["host-remote"]);
        authority.connectComputer("host-remote");
      });
      expect(authority.snapshot().servingPeer?.kind).toBe("pool");
      expect(authority.snapshot().leases).toContainEqual(
        expect.objectContaining({ hostId: "host-remote", status: "ready" }),
      );
      const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
      mount(id, TRAYCER_PICK);
      await waitFor(() =>
        expect(readStagedSandbox(SURFACE)?.target.kind).toBe("new"),
      );
    },
  );

  it("offers Start once and Always start at the first authored edit, once the stage has moved to the draft", async () => {
    const { authority } = await prepareCloudLanding();
    authority.publishRegistry([]);
    const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    mount(id, TRAYCER_PICK);
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)?.target.kind).toBe("new"),
    );
    // Mounting and focus launch nothing and offer nothing.
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();

    act(() => {
      host.installEditor?.();
      host.editContent?.(TYPED, { from: 1, to: 1 });
      host.authored();
    });

    const own = landingDraftOwnSurfaceKey(id);
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(readStagedSandbox(own)).toMatchObject({
      clientRequestId: null,
      sendTaken: false,
      openTerminal: false,
    });
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Always start when I type" }),
    ).toBeTruthy();
    expect(host.submit).not.toHaveBeenCalled();
    expect(host.startTask).not.toHaveBeenCalled();
  });

  it("suggests no sandbox while a returning personal computer holds a ready lease under damping", async () => {
    const { authority } = await prepareCloudLanding();
    host.remoteComputer = "personal";
    const previous = {
      hostId: "previous",
      kind: "remote",
      teamOwned: false,
      route: "relay",
    } as const;
    const returning = { ...previous, hostId: "host-remote" };
    act(() => {
      authority.publishFleet([previous], null);
      authority.connectComputer(previous.hostId);
      authority.succeedDial(previous.hostId);
      authority.goCold(previous.hostId);
      authority.publishFleet([returning, previous], null);
      authority.publishRegistry([returning.hostId, previous.hostId]);
      authority.connectComputer(returning.hostId);
    });
    expect(authority.snapshot().servingPeer?.kind).toBe("pool");
    expect(authority.snapshot().leases).toContainEqual(
      expect.objectContaining({ hostId: "host-remote", status: "ready" }),
    );
    const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    mount(id, TRAYCER_PICK);
    act(() => {
      host.installEditor?.();
      host.snapshot?.();
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(id))).toBeNull();
    act(() => {
      authority.goCold(returning.hostId);
    });
    await waitFor(() =>
      expect(
        readStagedSandbox(landingDraftOwnSurfaceKey(id))?.target.kind,
      ).toBe("new"),
    );
  });

  it.each([
    { choice: "an account model", settings: TRAYCER_PICK },
    { choice: "the sandbox's own default", settings: null },
  ])(
    "sends on a keyed personal sandbox with $choice before a host catalog answers",
    async ({ settings }) => {
      const { authority, auth } = await prepareCloudLanding();
      const creating = Promise.withResolvers<void>();
      const create = vi
        .spyOn(auth, "createSandbox")
        .mockImplementation(async () => {
          await creating.promise;
          return { kind: "network-error", detail: "offline" };
        });
      const draftId = useLandingDraftStore.getState().createDraft(settings);
      const view = mount(draftId, settings);
      await waitFor(() =>
        expect(readStagedSandbox(SURFACE)).toMatchObject({
          clientRequestId: null,
          phase: "staged",
          target: { kind: "new", configuration: { kind: "personal" } },
        }),
      );
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      view.rerender(composer(draftId, settings));
      const send = screen.getByRole("button", { name: "Submit landing" });
      expect(authority.snapshot().servingPeer?.kind).toBe("pool");
      expect(toolbar().getState().catalog.harnesses).toBeUndefined();
      expect(create).not.toHaveBeenCalled();
      expect(send).toHaveProperty("disabled", false);
      await userEvent.click(send);
      await waitFor(() => expect(create).toHaveBeenCalledOnce());
      const ownKey = landingDraftOwnSurfaceKey(draftId);
      const stage = readStagedSandbox(ownKey);
      expect(stage?.clientRequestId).toEqual(expect.any(String));
      expect(create.mock.calls[0][0]).toMatchObject({
        clientRequestId: stage?.clientRequestId,
        environmentId: null,
      });
      // An empty model asks the ready sandbox to resolve its own default.
      expect(stage?.chatLaunch?.settings.model).toBe(settings?.model ?? "");
      expect(host.submit).not.toHaveBeenCalled();
      try {
        if (settings !== null) {
          view.unmount();
          const secondId = useLandingDraftStore
            .getState()
            .createDraft(settings);
          const second = mount(secondId, settings);
          act(() => {
            host.installEditor?.();
            host.snapshot?.();
          });
          second.rerender(composer(secondId, settings));
          expect(readStagedSandbox(SURFACE)).toBeNull();
          expect(
            readStagedSandbox(landingDraftOwnSurfaceKey(secondId)),
          ).toBeNull();
          await userEvent.click(
            screen.getByRole("button", { name: "Submit landing" }),
          );
          expect(readStagedSandbox(ownKey)).toMatchObject({
            phase: "creating",
            sendTaken: true,
            ownerId: draftId,
            clientRequestId: stage?.clientRequestId,
          });
          expect(
            Object.keys(usePendingSandboxSendStore.getState().sends),
          ).toHaveLength(0);
        }
      } finally {
        creating.resolve();
      }
      await waitFor(() =>
        expect(readStagedSandbox(ownKey)?.failure).toMatchObject({
          kind: "unverified",
        }),
      );
      expect(create).toHaveBeenCalledOnce();
    },
  );

  it("keeps a staged resubmit after its initial handoff settles as refused", async () => {
    const signIn = await createRealSignInBinding();
    resources.signIn = signIn;
    host.writePressBinding = signIn.binding;
    bindAccountPreferences({ accountId: "user-a", legacyEmail: null });
    host.harnesses = {
      harnesses: host.harnesses.harnesses.map((harness) => ({
        ...harness,
        enabled: harness.id === "claude",
      })),
    };
    const capturedSettings: ChatRunSettings = {
      ...PICK,
      harnessId: "claude",
      model: "sonnet-5.5",
    };
    const draftId = useLandingDraftStore
      .getState()
      .createDraft(capturedSettings);
    const stagingKey = {
      surface: "landing" as const,
      hostId: HOST_ID,
      draftId,
    };
    const worktreePick: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    let settleResubmit: ((dispatched: boolean) => void) | undefined;
    host.submit.mockImplementation(
      (args: { readonly settled?: ((dispatched: boolean) => void) | null }) => {
        settleResubmit = args.settled ?? undefined;
        return null;
      },
    );
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, TYPED, { from: 1, to: 1 });
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(stagingKey, worktreePick);
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: HOST_ID,
      sandboxId: "sandbox-awake",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    // The sandbox is already coming up, so the Send rides on that boot.
    useStagedSandboxStore.getState().report(SURFACE, { phase: "creating" });
    publishProviders([
      claudeListing({
        terminalSignedIn: false,
        signedInProfileIds: ["claude-profile"],
      }),
    ]);

    const view = mount(draftId, draftSettings(draftId));
    act(() => {
      host.installEditor?.();
      host.snapshot?.();
    });
    view.rerender(composer(draftId, draftSettings(draftId)));

    act(() => {
      commitProfileSelection(toolbar(), "claude-profile");
    });
    // No host here can take the task: the Send captures its launch for the
    // sandbox the stage brings up, and the draft is resubmitted there.
    host.placementAdmits = false;
    await userEvent.click(
      screen.getByRole("button", { name: "Submit landing" }),
    );
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        ownerId: draftId,
        sendTaken: true,
      }),
    );
    const launch = readStagedSandbox(SURFACE)?.chatLaunch ?? null;
    if (launch === null) throw new Error("the Send captured no launch");
    expect(launch).toMatchObject({
      settings: {
        harnessId: "claude",
        model: "sonnet-5.5",
        profileId: "claude-profile",
      },
      accountChosen: true,
    });
    expect(host.submit).not.toHaveBeenCalled();

    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        phase: "handoff",
        createdHostId: HOST_ID,
        createdSandboxId: "sandbox-awake",
        handedOffSandboxId: "sandbox-awake",
      });
    });

    await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
    expect(host.submit.mock.calls[0]?.[0]).toMatchObject({
      draftId,
      toolbar: {
        selection: {
          harnessId: "claude",
          modelSlug: "sonnet-5.5",
          profileId: "claude-profile",
        },
        accountChosen: true,
      },
    });
    expect(settleResubmit).toBeTypeOf("function");
    expect(host.startTask).not.toHaveBeenCalled();

    act(() => settleResubmit?.(false));

    const refusal = await screen.findByTestId("sandbox-refusal-line");
    expect(refusal.getAttribute("data-refusal")).toBe("not-sent");
    expect(
      within(refusal).getByRole("button", { name: "Retry" }),
    ).toBeDefined();
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      failure: { kind: "not-sent" },
    });
    expect(readStagedSandbox(SURFACE)?.chatLaunch).toBe(launch);
    expect(draftById(draftId)?.content).toEqual(TYPED);
    expect(readStagedWorktreeIntent(stagingKey)).toEqual(worktreePick);
    expect(host.startTask).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
  });
});

const EMPTY_TERMINAL: ChatRunSettings = {
  ...PICK,
  harnessId: "claude",
  model: "sonnet-5.5",
  profileId: null,
};

const WORK_PROFILE = "work-profile";
const HOME_PROFILE = "home-profile";

function publishSignedOutTerminal(
  signedInProfileIds: readonly string[],
  terminalSignedIn: boolean,
): void {
  publishProviders([claudeListing({ terminalSignedIn, signedInProfileIds })]);
}

function seedSignedOutTerminal(): ChatRunSettings | null {
  useComposerRunSettingsStore
    .getState()
    .setGlobalRunSettings(HOST_ID, EMPTY_TERMINAL, 2);
  return lastRunSettings();
}

function setupReturnDraft(followsDefault: boolean) {
  const account = createAccountHost({});
  resources.accountHost = account;
  host.placementHostId = account.hostId;
  host.placementClient = account.client;
  const draftId = followsDefault ? "return-default" : "return-picked";
  useLandingDraftStore.getState().createDraftWithId(draftId, EMPTY_TERMINAL);
  useLandingDraftStore
    .getState()
    .setDraftAccountFollowsDefault(draftId, followsDefault);

  let workAvailable = false;
  const list = (): ProvidersListResponse => ({
    providers: [
      claudeListing({
        terminalSignedIn: false,
        signedInProfileIds: workAvailable ? [WORK_PROFILE] : [],
      }),
    ],
    native: null,
  });
  const initialData = list();
  const read = vi.fn(() => Promise.resolve(list()));
  let getReturnQueryState: () => unknown = () => undefined;
  const original = providerReads.useList.getMockImplementation();
  if (!original) throw new Error("Missing provider list fixture");
  onTestFinished(() => {
    providerReads.useList.mockImplementation(original);
    host.returnBanner = null;
    resources.accountHost = null;
    account.spine.dispose();
  });
  providerReads.useList.mockImplementation(
    function useReturnProviderList(_client, activity) {
      return useQuery(
        queryOptions({
          queryKey: providersListQueryKey(account.hostId),
          queryFn: read,
          initialData,
          enabled: activity.enabled,
          subscribed: activity.subscribed,
          retry: false,
          staleTime: Infinity,
        }),
      );
    },
  );
  function ReturnCheck(): ReactElement {
    const hostId = useTabHostId();
    const returnQueries = useQueryClient();
    useLayoutEffect(() => {
      getReturnQueryState = () =>
        returnQueries.getQueryState(providersListQueryKey(hostId));
    }, [hostId, returnQueries]);
    return <ClaudeSignInOnReturn client={account.client} hostId={hostId} />;
  }
  host.returnBanner = ReturnCheck;
  return {
    draftId,
    read,
    getReturnQueryState: () => getReturnQueryState(),
    makeWorkAvailable: () => {
      workAvailable = true;
    },
  };
}

describe("landing Claude return picks", () => {
  it.each([true, false])(
    "only moves a default-following draft to Work after a new return (followsDefault=%s)",
    async (followsDefault) => {
      const { draftId, read, makeWorkAvailable, getReturnQueryState } =
        setupReturnDraft(followsDefault);
      mount(draftId, EMPTY_TERMINAL);

      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(getReturnQueryState()).toMatchObject({ fetchStatus: "idle" }),
      );
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(read).toHaveBeenCalledTimes(1);

      makeWorkAvailable();
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(getReturnQueryState()).toMatchObject({
          fetchStatus: "idle",
          data: {
            providers: [
              {
                profiles: [
                  { profileId: "terminal-login" },
                  { profileId: WORK_PROFILE },
                ],
              },
            ],
          },
        }),
      );
      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe(
          followsDefault ? WORK_PROFILE : null,
        ),
      );
      expect(host.submit).not.toHaveBeenCalled();
    },
  );
});

function typeFirstKeystroke(): void {
  const editContent = host.editContent;
  if (editContent === null) throw new Error("the composer did not mount");
  act(() => {
    editContent(TYPED, { from: 1, to: 1 });
  });
}

function mintedDraft() {
  const minted = useLandingDraftStore.getState().drafts;
  expect(minted).toHaveLength(1);
  return minted[0];
}

async function showDefaultOnDraft(): Promise<string> {
  publishSignedOutTerminal([WORK_PROFILE], false);
  seedSignedOutTerminal();
  const draftId = "follows-default";
  useLandingDraftStore.getState().createDraftWithId(draftId, EMPTY_TERMINAL);
  useLandingDraftStore.getState().setDraftAccountFollowsDefault(draftId, true);
  mount(draftId, EMPTY_TERMINAL);
  await waitFor(() => {
    const state = toolbar().getState();
    expect(state.selection.profileId).toBe(WORK_PROFILE);
    expect(state.accountChosen).toBe(false);
    expect(state.catalog.modelsLoaded).toBe(true);
    expect(state.catalog.modelsProfileId).toBe(WORK_PROFILE);
  });
  return draftId;
}

describe("a landing composer with a named last run", () => {
  const saved: ChatRunSettings = {
    ...EMPTY_TERMINAL,
    profileId: HOME_PROFILE,
    model: "opus-4.8",
    reasoningEffort: "high",
  };
  beforeEach(() => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, saved, 2);
  });

  it("keeps the saved profile and model when Terminal signs in", async () => {
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    const view = mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(HOME_PROFILE),
    );
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], true);
    view.rerender(composer(null, null));
    const state = toolbar().getState();
    expect(state.selection).toMatchObject({
      profileId: HOME_PROFILE,
      modelSlug: saved.model,
    });
    expect(state.reasoning).toBe("high");
    expect(state.catalog.modelsProfileId).toBe(HOME_PROFILE);
    typeFirstKeystroke();
    expect(mintedDraft().settings).toMatchObject(saved);
  });

  it("uses the saved account before the first row if another computer's pick is unavailable", async () => {
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("claude", "unavailable-profile");
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(HOME_PROFILE),
    );
  });

  it("keeps an explicit local default signed out on a new composer", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, EMPTY_TERMINAL, 3);
    const memory = useComposerHarnessMemoryStore.getState();
    memory.recordProfileSelection(HOST_ID, "claude", null);
    memory.recordExplicitProfilePick("claude", null);
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBeNull(),
    );
    typeFirstKeystroke();
    expect(mintedDraft().settings?.profileId).toBeNull();
  });

  it("uses a usable named account when the inherited seed is null", async () => {
    seedSignedOutTerminal();
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
  });

  it.each([
    { pick: null, local: null, label: "Terminal" },
    {
      pick: WORK_PROFILE,
      local: HOME_PROFILE,
      label: "Work after an unrelated edit on Home",
    },
  ])(
    "keeps an explicit $label pick over a named last run while typing",
    async ({ pick, local }) => {
      publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], true);
      const memory = useComposerHarnessMemoryStore.getState();
      memory.recordProfileSelection(HOST_ID, "claude", pick);
      memory.recordExplicitProfilePick("claude", pick);
      if (local !== pick)
        memory.recordProfileSelection(HOST_ID, "claude", local);
      mount(null, null);

      await waitFor(() =>
        expect(toolbar().getState().selection).toMatchObject({
          profileId: pick,
          modelSlug: saved.model,
        }),
      );
      typeFirstKeystroke();
      // This draft still follows the default. An explicit pick made elsewhere
      // changes the live choice without replacing its underlying seed.
      expect(mintedDraft().accountFollowsDefault).toBe(true);
      expect(mintedDraft().settings?.profileId).toBe(HOME_PROFILE);
      expect(toolbar().getState().selection.profileId).toBe(pick);
    },
  );

  it("keeps saved Work while provider status is non-definitive", async () => {
    const work = { ...saved, profileId: WORK_PROFILE };
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, work, 3);
    useComposerHarnessMemoryStore
      .getState()
      .recordProfileSelection(HOST_ID, "claude", HOME_PROFILE);
    const listing = claudeListing({
      terminalSignedIn: false,
      signedInProfileIds: [WORK_PROFILE, HOME_PROFILE],
    });
    publishProviders([
      {
        ...listing,
        auth: { ...listing.auth, status: "unknown" },
        profiles: listing.profiles.map((profile) =>
          profile.profileId === HOME_PROFILE
            ? profile
            : { ...profile, auth: { ...profile.auth, status: "unknown" } },
        ),
      },
    ]);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    expect(lastRunSettings()).toMatchObject(work);
  });
});

describe("a signed-out Terminal login on the landing composer", () => {
  it.each([
    {
      name: "uses the sole signed-in profile with a newer catalog",
      profiles: [WORK_PROFILE],
      explicitLocal: false,
      catalogTimeOffset: 1,
      expectedProfileId: WORK_PROFILE,
    },
    {
      name: "uses the first signed-in profile with a newer catalog",
      profiles: [WORK_PROFILE, HOME_PROFILE],
      explicitLocal: false,
      catalogTimeOffset: 1,
      expectedProfileId: WORK_PROFILE,
    },
    {
      name: "leaves the default empty with no usable profile",
      profiles: [],
      explicitLocal: false,
      catalogTimeOffset: 1,
      expectedProfileId: undefined,
    },
    {
      name: "keeps an explicitly saved Local sign-in",
      profiles: [WORK_PROFILE],
      explicitLocal: true,
      catalogTimeOffset: 1,
      expectedProfileId: null,
    },
    {
      name: "keeps Local after a newer successful sign-in",
      profiles: [WORK_PROFILE, HOME_PROFILE],
      explicitLocal: false,
      catalogTimeOffset: -1,
      expectedProfileId: null,
    },
  ] as const)(
    "$name when the catalog and provider list disagree",
    async ({
      profiles,
      explicitLocal,
      catalogTimeOffset,
      expectedProfileId,
    }) => {
      publishSignedOutTerminal(profiles, true);
      const reportUpdatedAt =
        queryClient.getQueryState(PROVIDERS_LIST_KEY)?.dataUpdatedAt ?? 0;
      host.harnessesUpdatedAt = reportUpdatedAt + catalogTimeOffset;
      host.harnesses = {
        harnesses: host.harnesses.harnesses.map((harness) =>
          harness.id === "claude"
            ? { ...harness, enabled: true, authStatus: "unauthenticated" }
            : harness,
        ),
      };
      if (explicitLocal)
        useComposerHarnessMemoryStore
          .getState()
          .recordExplicitProfilePick("claude", null);
      seedSignedOutTerminal();
      mount(null, null);

      await waitFor(() => {
        expect(toolbar().getState().selectedModel).not.toBeNull();
        expect(toolbar().getState().defaultAccount).toEqual(
          expectedProfileId === undefined
            ? null
            : {
                hostId: HOST_ID,
                harnessId: "claude",
                profileId: expectedProfileId,
              },
        );
      });
      expect(toolbar().getState().selection.profileId).toBe(
        expectedProfileId ?? null,
      );
      expect(toolbar().getState().accountChosen).toBe(false);
      expect(toolbar().getState().values.selection.profileId).toBeNull();
    },
  );

  it("shows the one signed-in profile, and the first keystroke mints Terminal with the default bit", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    const stored = seedSignedOutTerminal();
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    expect(toolbar().getState().values.selection.profileId).toBeNull();

    typeFirstKeystroke();

    const draft = mintedDraft();
    expect(draft.settings?.profileId).toBeNull();
    expect(draft.accountFollowsDefault).toBe(true);
    expect(lastRunSettings()).toBe(stored);
  });

  it("keeps a Terminal pick made before the first keystroke", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    seedSignedOutTerminal();
    const view = mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );

    act(() => {
      commitProfileSelection(toolbar(), null);
    });
    expect(toolbar().getState().selection.profileId).toBeNull();

    typeFirstKeystroke();

    const draft = mintedDraft();
    expect(draft.settings?.profileId).toBeNull();
    expect(draft.accountFollowsDefault).toBe(false);
    view.rerender(composer(null, null));
    expect(toolbar().getState().selection.profileId).toBeNull();
  });

  it("shows the signed-in profile again when a local draft follows the default account", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    const draftId = "reopened-default";
    useLandingDraftStore.getState().createDraftWithId(draftId, EMPTY_TERMINAL);
    useLandingDraftStore
      .getState()
      .setDraftAccountFollowsDefault(draftId, true);
    mount(draftId, EMPTY_TERMINAL);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
  });

  it("stays on Terminal when a local draft does not follow the default account", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    const draftId = "reopened-terminal";
    useLandingDraftStore.getState().createDraftWithId(draftId, EMPTY_TERMINAL);
    mount(draftId, EMPTY_TERMINAL);

    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.profileId).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(toolbar().getState().selection.profileId).toBeNull();
  });

  it.each([
    ["fetching", { status: "success", stale: false, fetchStatus: "fetching" }],
    ["stale", { status: "success", stale: true, fetchStatus: "idle" }],
    [
      "error with cached data",
      { status: "error", stale: false, fetchStatus: "idle" },
    ],
  ] as const)(
    "keeps the cached signed-in profile as the default while provider data is %s",
    async (_state, options) => {
      host.providersStatus = options.status;
      host.providersStale = options.stale;
      host.providersFetchStatus = options.fetchStatus;
      publishSignedOutTerminal([WORK_PROFILE], false);
      seedSignedOutTerminal();
      mount(null, null);

      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
      );
      expect(toolbar().getState().values.selection.profileId).toBeNull();
      expect(toolbar().getState().accountChosen).toBe(false);
    },
  );

  it("shows the remembered one of two signed-in profiles, and mints Terminal with the default bit", async () => {
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    const stored = seedSignedOutTerminal();
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("claude", HOME_PROFILE);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(HOME_PROFILE),
    );
    expect(toolbar().getState().values.selection.profileId).toBeNull();

    typeFirstKeystroke();

    const draft = mintedDraft();
    expect(draft.settings?.profileId).toBeNull();
    expect(draft.accountFollowsDefault).toBe(true);
    expect(lastRunSettings()).toBe(stored);
  });

  it("keeps the default account across a palette provider switch", async () => {
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    const claude = claudeListing({
      terminalSignedIn: false,
      signedInProfileIds: [WORK_PROFILE, HOME_PROFILE],
    });
    publishProviders([claude, { ...claude, providerId: "codex" }]);
    seedSignedOutTerminal();
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    const controls = host.controls;
    if (controls === null) throw new Error("no composer controls registered");

    act(() => controls.switchHarness("codex"));

    await waitFor(() =>
      expect(toolbar().getState().selection).toMatchObject({
        harnessId: "codex",
        profileId: WORK_PROFILE,
      }),
    );
    expect(toolbar().getState().accountChosen).toBe(false);
  });

  it("mints Terminal when the Terminal login is signed in", async () => {
    publishSignedOutTerminal([WORK_PROFILE], true);
    const stored = seedSignedOutTerminal();
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.profileId).toBeNull();

    typeFirstKeystroke();

    expect(mintedDraft().settings?.profileId).toBeNull();
    expect(lastRunSettings()).toBe(stored);
    expect(toolbar().getState().selection.profileId).toBeNull();
  });

  it("keeps an explicit signed-in Terminal pick when a model edit records Work on the host", async () => {
    publishSignedOutTerminal([WORK_PROFILE], true);
    seedSignedOutTerminal();
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("claude", null);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBeNull(),
    );
    act(() => {
      commitSelection(toolbar(), "claude", "opus-4.8", null);
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection(HOST_ID, "claude", WORK_PROFILE);
    });
    expect(toolbar().getState().selection).toMatchObject({
      profileId: null,
      modelSlug: "opus-4.8",
    });
    typeFirstKeystroke();
    expect(mintedDraft().settings?.profileId).toBeNull();
  });

  it("stores the Terminal login when an edit lands while the default account is shown", async () => {
    const draftId = await showDefaultOnDraft();

    act(() => {
      toolbar().getState().setReasoning("high");
    });

    const draft = draftById(draftId);
    if (draft === undefined) throw new Error("the draft is gone");
    const settings = draft.settings;
    if (settings === null) throw new Error("the edit stored no settings");
    expect(settings.profileId).toBeNull();
    expect(settings.reasoningEffort).toBe("high");
    expect(draft.accountFollowsDefault).toBe(true);
    const stored = lastRunSettings();
    if (stored === null) throw new Error("the edit cleared last-run");
    expect(stored.profileId).toBeNull();
    expect(stored.reasoningEffort).toBe("high");
    expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE);
  });

  it("chooses no account when a model is picked on the account already shown", async () => {
    const draftId = await showDefaultOnDraft();

    act(() => {
      commitSelection(toolbar(), "claude", "opus-4.8", WORK_PROFILE);
    });

    expect(toolbar().getState().accountChosen).toBe(false);
    const draft = draftById(draftId);
    if (draft === undefined) throw new Error("the draft is gone");
    expect(draft.accountFollowsDefault).toBe(true);
    expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE);
  });
});

describe("a setup draft holding its own sandbox stays on this device", () => {
  const OTHER_HOST_ID = "host-other";
  const upserts: string[] = [];
  const requestedHostIds: string[] = [];
  const recordRequest =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();

  function clearTabStrip(): void {
    useTabsStore.setState({
      version: 2,
      items: [],
      activeItemId: null,
      systemTabs: { history: null, settings: null },
      activationHistory: [],
      stripOrder: [],
    });
  }

  beforeEach(() => {
    clearTabStrip();
    upserts.length = 0;
    requestedHostIds.length = 0;
    recordRequest.mockReset();
    recordRequest.mockResolvedValue({ recorded: true });
    resetDraftMirrorCoordinatorForTests();
    resetLandingDraftRetirementsForTests();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
    });
    // A Send is issued for the account this window's stores are bound to, as
    // sign-in binds them.
    bindAccountPreferences({ accountId: "user-a", legacyEmail: null });
    recordNegotiatedHostManifest(ORIGIN.hostId, {
      "sandboxSetup.recordTaskStarted": { major: 1, minor: 0 },
    });
    host.environments = [
      {
        environmentId: ORIGIN.environmentId,
        ownerKind: "user",
        ownerId: "user-a",
      },
    ];
    const binding = setupOriginBinding(() => true);
    host.binding = {
      ...binding,
      directory: {
        ...binding.directory,
        awaitsFirstListing: () => false,
        getLocalHostId: () => null,
        onChange: () => ({ dispose: () => undefined }),
      },
      hostClient: { createRequesterForHostId: () => null },
    };
    host.recordClient = setupOriginClient(
      "user-a",
      recordRequest,
      requestedHostIds,
    );
    host.startTask.mockImplementation(
      (args: LandingStagedSandboxTaskArgs): null => {
        args.hand("epic-new", host.placementHostId ?? HOST_ID);
        args.onCreated?.(sandboxSetupSetupEpicId);
        return null;
      },
    );
  });

  afterEach(() => {
    clearTabStrip();
    host.binding = null;
    host.recordClient = null;
    host.environments = null;
    bindAccountPreferences(null);
    setLandingPlacementHostReader(null);
    resetDraftMirrorCoordinatorForTests();
    resetLandingDraftRetirementsForTests();
    resetNegotiatedManifests();
  });

  function openTabKeys(): ReadonlyArray<string> {
    const tabs = useTabsStore.getState();
    return flattenLayoutRefs({
      version: 2,
      items: tabs.items,
      activeItemId: tabs.activeItemId,
      systemTabs: tabs.systemTabs,
    }).map(tabRefKey);
  }

  /**
   * A setup draft as its opener writes it: a sandbox staged under its own
   * key, and, from the offer, the task that offered setup.
   */
  function installSetupDraft(
    draftId: string,
    origin: typeof ORIGIN | null,
  ): void {
    installSetupOriginDraft(draftId, origin);
    useStagedSandboxStore
      .getState()
      .stage(landingDraftOwnSurfaceKey(draftId), NEW_STAGE);
  }

  /** The landing placement's host, with its draft mirror session bound. */
  function bindPlacementHost(hostId: string) {
    setLandingPlacementHostReader(() => hostId);
    bindLandingAdoptionHost(hostId);
    return acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string, params: unknown) => {
          if (method === "drafts.list") {
            return Promise.resolve({
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
            });
          }
          if (method === "drafts.upsert") {
            const write = (params as { readonly draft: DraftWrite }).draft;
            upserts.push(write.draftId);
            return Promise.reject(new Error("a setup draft was published"));
          }
          return Promise.reject(new Error(`unexpected ${method}`));
        },
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
  }

  it.each([
    { opener: "the offer's Set up", draftId: "offer-draft", origin: ORIGIN },
    {
      opener: "Settings' Set up with an agent",
      draftId: "settings-draft",
      origin: null,
    },
  ])(
    "keeps a draft from $opener unadopted through a placement move and an edit, and sends it on its own sandbox",
    async ({ draftId, origin }) => {
      installSetupDraft(draftId, origin);
      tabCommandCoordinator.activateTab({
        kind: "draft",
        draftId,
        settings: null,
        create: false,
      });
      const session = bindPlacementHost(HOST_ID);
      await adoptUnadoptedLandingDraftsForHost(HOST_ID, null);
      await session.flush([draftId]);
      expect(draftById(draftId)?.adoption).toEqual({ state: "unadopted" });
      expect(upserts).toEqual([]);

      // The placement moves off the first host and the person types.
      const movedSession = bindPlacementHost(OTHER_HOST_ID);
      mount(draftId, null);
      await waitFor(() => expect(host.editContent).not.toBeNull());
      act(() => {
        host.editContent?.(TYPED, { from: 1, to: 1 });
      });
      await movedSession.flush([draftId]);
      expect(upserts).toEqual([]);
      const row = draftById(draftId);
      if (row === undefined) throw new Error("expected the setup draft");
      expect(landingRowIsForeign(row)).toBe(false);
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.id),
      ).toEqual([draftId]);
      expect(openTabKeys()).toEqual([
        tabRefKey({ kind: "draft", id: draftId }),
      ]);

      await waitFor(() => expect(host.toolbar).not.toBeNull());
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      const recorded = new Promise<void>((resolve) => {
        recordRequest.mockImplementation(() => {
          resolve();
          return Promise.resolve({ recorded: true });
        });
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Submit landing" }),
      );

      await waitFor(() => expect(host.startTask).toHaveBeenCalledTimes(1));
      expect(host.submit).not.toHaveBeenCalled();
      expect(host.startTask.mock.calls[0]?.[0]).toMatchObject({ draftId });
      const sends = Object.values(usePendingSandboxSendStore.getState().sends);
      expect(sends).toHaveLength(1);
      expect(
        readStagedSandbox(pendingSendSurfaceKey(sends[0]?.id ?? "")),
      ).toMatchObject({ target: NEW_STAGE });
      if (origin === null) {
        // Without an origin the record hook hands Send no callback.
        expect(host.startTask.mock.calls[0]?.[0].onCreated).toBeUndefined();
      } else {
        await recorded;
        expect(recordRequest).toHaveBeenCalledExactlyOnceWith(
          "sandboxSetup.recordTaskStarted",
          {
            epicId: origin.epicId,
            repository: origin.repository,
            setupEpicId: sandboxSetupSetupEpicId,
          },
          undefined,
          {
            method: "sandboxSetup.recordTaskStarted",
            version: { major: 1, minor: 0 },
          },
        );
        expect(requestedHostIds).toEqual([origin.hostId]);
      }
    },
  );
});

describe("Start once hands an unsent draft to the awake sandbox", () => {
  it("drops the label when the guest returns an empty list", async ({
    signal,
  }) => {
    const { redraw, pending, read } = await handOffDraft(signal, "codex");
    expect(pending.label).toBe("GPT-6-Luna, Thinking Low");
    host.localModels = "empty";
    redraw();
    expect(read().label).toBe("GPT-6-Luna, Thinking Low");
    host.providers = [];
    redraw();
    expect(read().label).toBe("Select model");
  });

  it("does not carry the label to a different computer", async ({ signal }) => {
    const { redraw, pending, read, signIn } = await handOffDraft(
      signal,
      "codex",
    );
    expect(pending.label).toBe("GPT-6-Luna, Thinking Low");
    host.placementHostId = HOST_ID;
    host.placementClient =
      signIn.binding.hostClient.createRequesterForHostId(HOST_ID);
    redraw();
    expect(read().label).toBe("Select model");
  });

  it.for(["providers first", "models first", "together"] as const)(
    "keeps the label until the default account’s own models arrive (%s)",
    async (order, { signal }) => {
      const {
        before,
        pending,
        read,
        answerProviders,
        redraw,
        saved,
        readSaved,
      } = await handOffDraft(signal, "codex");
      const luna = "GPT-6-Luna, Thinking Low";
      const slug = saved.settings.model;
      expect(before).toEqual({ label: luna, disabled: false, slug });
      expect(pending).toEqual({ label: luna, disabled: false, slug });
      if (order !== "providers first") {
        host.localModels = "luna";
        if (order === "models first") {
          redraw();
          expect(read()).toEqual({ label: luna, disabled: false, slug });
        }
      }
      answerProviders("company");
      expect(toolbar().getState().selection.profileId).toBe("company");
      const company = { label: luna + ", Company", disabled: false, slug };
      expect(read()).toEqual(company);
      host.companyModels = "luna";
      redraw();
      expect(read()).toEqual({
        ...company,
        label: "Guest Luna, Thinking Low, Company",
      });
      expect(readSaved()).toMatchObject(saved);
    },
  );

  // Named default, Terminal-only login, managed pack and cloud-backed staging.
  describe.for(["codex", "claude", "copilot", "traycer"] as const)(
    "%s guest",
    (harness) => {
      it.for(["luna", "missing", "empty", "failed", "late"] as const)(
        "replaces the staged label on the guest’s own answer (%s)",
        async (result, { signal }) => {
          const { before, pending, read, answerProviders, redraw } =
            await handOffDraft(signal, harness);
          const name = START_MODELS[harness].label;
          expect(before.label).toContain(name);
          expect(pending.label).toBe(before.label);
          if (harness === "codex") answerProviders("company");
          else {
            const providers: ProviderCliState[] = [];
            if (harness !== "traycer") {
              const row =
                harness === "copilot"
                  ? providerRow("copilot", { status: "installed" })
                  : providerRow("claude-code", null);
              providers.push({
                ...row,
                auth: { ...row.auth, status: "authenticated" },
              });
            }
            host.providers = providers;
            redraw();
          }
          expect(read().label).toContain(name + ", Thinking Low");
          const list = harness === "codex" ? "companyModels" : "localModels";
          if (result === "late") {
            host[list] = "placeholder";
            redraw();
            expect(read().label).toContain(name + ", Thinking Low");
          }
          const answer = result === "late" ? "luna" : result;
          host[list] = answer;
          redraw();
          const state = toolbar().getState();
          if (harness === "copilot" && answer !== "luna")
            expect(state.catalog.waitingForPack).toBe(true);
          expect(state.handoffLabel).toBeNull();
          if (answer === "luna") expect(read().label).toContain("Guest Luna");
          else expect(read().label).not.toContain(name);
        },
      );
    },
  );

  it("releases the label when all accounts are signed out", async ({
    signal,
  }) => {
    const { answerProviders, redraw, read } = await handOffDraft(
      signal,
      "codex",
    );
    host.localModels = "luna";
    answerProviders("signed-out");
    expect(read().label).toContain("GPT-6-Luna");
    host.localModels = "pending";
    redraw();
    expect(read().label).toBe("Select model");
  });

  it("releases a finished model answer when the provider list fails", async ({
    signal,
  }) => {
    const { redraw, read } = await handOffDraft(signal, "codex");
    host.providersStatus = "error";
    host.localModels = "empty";
    redraw();
    expect(read().label).toBe("Select model");
  });

  it("drops the label on an explicit account change for the same model", async ({
    signal,
  }) => {
    const { answerProviders, read } = await handOffDraft(signal, "codex");
    answerProviders("company");
    act(() => {
      commitSelection(toolbar(), "codex", "gpt-6-luna", null);
    });
    expect(read().label).toMatch(/^Select model/);
  });

  it.for([
    { minor: 9, outcome: "error" },
    { minor: 10, outcome: "error" },
    { minor: 9, outcome: "success" },
    { minor: 10, outcome: "success" },
  ] as const)(
    "review async list 10.$minor $outcome",
    async ({ minor, outcome }, { signal }) => {
      recordNegotiatedHostManifest("guest-awake", {
        "providers.list": { major: 10, minor },
      });
      const answer = Promise.withResolvers<{ providers: ProviderCliState[] }>();
      const original = providerReads.useList.getMockImplementation();
      if (!original) throw new Error("Missing provider fixture");
      onTestFinished(() => {
        providerReads.useList.mockImplementation(original);
      });
      providerReads.useList.mockImplementation(
        function useAsyncList(_client, activity) {
          const guest = host.placementHostId === "guest-awake";
          return useQuery(
            queryOptions({
              queryKey: ["providers.list", guest],
              enabled: activity.enabled,
              subscribed: activity.subscribed,
              queryFn: () => (guest ? answer.promise : { providers: [] }),
              retry: false,
              staleTime: Infinity,
            }),
          );
        },
      );
      const { read, redraw } = await handOffDraft(signal, "codex");
      host.localModels = "empty";
      redraw();
      expect(read().label).toContain("GPT-6-Luna");
      // Only the query notification can now change the displayed name.
      if (outcome === "error") answer.reject(new Error("offline"));
      else answer.resolve({ providers: [] });
      await waitFor(() => expect(read().label).toBe("Select model"));
    },
  );
});

it("keeps the desktop account pick through the first keystroke and reopening with legacy settings", async ({
  signal,
}) => {
  await keepsAccountPick("desktop", signal);
});
