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
  SURFACE,
  TYPED,
  WORK_PROFILE,
  mountComposer,
  payloadAt,
  payloadProfileId,
  recordedProfiles,
  sharedComposerMocks,
  submitShownProfile,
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
      expect(useSurfaceHostSelectionStore.getState().selections[SURFACE]).toBe(
        "team-host",
      ),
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
