import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  userSubscription,
  teamSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  LANDING_SURFACE,
  TYPED,
  WORK_PROFILE,
  clickComposerSend,
  mountComposer,
  payloadAt,
  payloadProfileId,
  recordedProfiles,
  sharedComposerMocks,
  submitShownProfile,
  selectCodexHarness,
  setComposerPlacementHostless,
  setSandboxOfferedAgents,
  setCodexProviderQuery,
  typeComposerContent,
  updateProvidersQuery,
  toolbar,
} from "./landing-composer-real-actions-harness";

const { host, createEpic } = sharedComposerMocks();

describe("a signed-out Terminal login submitted from the landing composer", () => {
  it("runs the first message on the signed-in profile and stores Terminal as last-run", async () => {
    mountComposer(null, null);
    const request = await submitShownProfile(WORK_PROFILE);

    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe(WORK_PROFILE);
    const epicId = payloadAt(request, ["epic", "id"]);
    if (typeof epicId !== "string") {
      throw new Error("epic.create did not name an epic");
    }
    expect(recordedProfiles(epicId)).toEqual({
      globalProfileId: null,
      epicProfileId: null,
    });
  });

  it("records the profile in last-run when the person picked it", async () => {
    mountComposer(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    act(() => {
      commitProfileSelection(toolbar(), WORK_PROFILE);
    });

    const request = await submitShownProfile(WORK_PROFILE);
    const epicId = payloadAt(request, ["epic", "id"]);
    if (typeof epicId !== "string") {
      throw new Error("epic.create did not name an epic");
    }
    expect(recordedProfiles(epicId)).toEqual({
      globalProfileId: WORK_PROFILE,
      epicProfileId: WORK_PROFILE,
    });
  });

  it("opens from cached Codex rows during refetch with the same account at Send", async () => {
    setCodexProviderQuery("success", true);
    mountComposer(null, null);
    selectCodexHarness();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );

    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("keeps the named Codex account when the list arrives during refetch after first input", async () => {
    setCodexProviderQuery("pending", false);
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();

    act(() => setCodexProviderQuery("success", true));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("keeps Send blocked after an uncached provider-list error until retry returns the named account", async () => {
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    expect(send.disabled).toBe(true);

    act(() => setCodexProviderQuery("success", false));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    await waitFor(() => expect(send.disabled).toBe(false));

    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("holds a staged send on an uncached source error until the named account is available", async () => {
    setSandboxOfferedAgents(["codex"]);
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(LANDING_SURFACE, STAGED_NEW_TARGET);
    });

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    expect(send.disabled).toBe(true);
    expect(readStagedSandbox(LANDING_SURFACE)?.chatLaunch).toBeUndefined();

    act(() => setCodexProviderQuery("success", false));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    await waitFor(() => expect(send.disabled).toBe(false));
    await clickComposerSend();

    await waitFor(() => {
      const send = Object.values(
        usePendingSandboxSendStore.getState().sends,
      ).at(0);
      expect(send?.settings.profileId).toBe("codex-one");
    });
  });

  it("allows a staged send without a source host while its provider list is unread", async () => {
    setComposerPlacementHostless(true);
    setSandboxOfferedAgents(["codex"]);
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(LANDING_SURFACE, STAGED_NEW_TARGET);
    });

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    await clickComposerSend();

    await waitFor(() =>
      expect(readStagedSandbox(LANDING_SURFACE)?.chatLaunch).toMatchObject({
        settings: { harnessId: "codex" },
      }),
    );
  });
});

describe("landing task placement from the pool", () => {
  it("pins the Team chooser sandbox and sends the real landing task to its ready host", async () => {
    host.useRealSend = true;
    host.poolControlsEnabled = true;
    host.poolUser = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 100,
      }),
      [teamSubscription(100)],
    );
    host.poolCatalogue = readinessCatalogue({
      warm: 0,
      coldCreateMeasuredMs: 60_000,
    });
    host.poolGetTeamEnvironment.mockResolvedValue({
      kind: "ok",
      environmentId: "team-env",
    });
    const authority = mountTestSelectionAuthority({ hosts: [] });
    host.poolCreateSandbox.mockImplementation(() => {
      host.poolDirectoryEntry = sandboxHostEntry("team-host", {
        id: "team-sandbox",
        name: "Acme",
      });
      authority.publishFleet(
        [
          {
            hostId: "team-host",
            kind: "sandbox",
            teamOwned: true,
            route: "relay" as const,
          },
        ],
        null,
      );
      authority.connectComputer("team-host");
      for (const listener of host.poolDirectoryListeners) listener();
      return Promise.resolve({
        kind: "ok",
        accepted: {
          sandboxId: "team-sandbox",
          hostId: "team-host",
          sandbox: sandboxSummaryFixture({
            id: "team-sandbox",
            hostId: "team-host",
            state: "creating",
            wakeBudgetMs: 60_000,
            environmentId: "team-env",
          }),
        },
      });
    });
    mountComposer(null, null);
    const trigger = await screen.findByRole("button", {
      name: "Host: none selected",
    });
    fireEvent.pointerDown(trigger, { button: 0 });
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /New acme sandbox/i }),
    );

    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[LANDING_SURFACE],
      ).toBe("team-host"),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy(),
    );
    expect(host.poolCreateSandbox).toHaveBeenCalledOnce();
    expect(host.poolCreateSandbox.mock.calls[0]?.[0].environmentId).toBe(
      "team-env",
    );
    expect(host.activate).not.toHaveBeenCalled();
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));

    const installEditor = host.installEditor;
    const editContent = host.editContent;
    if (installEditor === null || editContent === null) {
      throw new Error("the ready landing composer did not mount");
    }
    act(() => installEditor());
    act(() => editContent(TYPED, { from: 1, to: 1 }));
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Send" })
          .disabled,
      ).toBe(false),
    );
    expect(host.sendDisabledHint).toBeNull();
    createEpic.mockResolvedValue({});
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(createEpic).toHaveBeenCalledOnce());
    expect(host.createDispatchHostIds).toEqual(["team-host"]);
  });
});
