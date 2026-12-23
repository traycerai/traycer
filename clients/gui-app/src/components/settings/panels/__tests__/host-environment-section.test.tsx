import {
  mocks,
  noteHostMembershipChanged,
  NO_SECTION_OPTIONS,
  renderSection,
  teamBinding,
  rotateOwnershipBearer,
} from "@/components/settings/panels/__tests__/host-environment-section-harness";
import {
  type BoundFunctions,
  queries,
  act,
  fireEvent,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import { authQueryKeys } from "@/lib/query-keys";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import {
  PERSON_OWNER,
  TEAM,
  TEAM_OWNER,
  ownershipResult,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";

function sourceRow(): BoundFunctions<typeof queries> {
  return within(screen.getByTestId("host-settings-source"));
}

/** The Overview's settings source row, including the legacy team state. */
describe("HostEnvironmentSection", () => {
  it("shows the current personal source on the Overview card", () => {
    renderSection("personal", NO_SECTION_OPTIONS);

    const row = screen.getByTestId("host-settings-source");
    expect(within(row).getByText("Personal")).toBeTruthy();
    expect(within(row).getByText("Details")).toBeTruthy();
    expect(screen.queryByText(/team's bots run/)).toBeNull();
    expect(screen.queryByText(/Machines in/)).toBeNull();
  });

  it("shows a legacy team source with its Move offer", () => {
    mocks.state.binding = teamBinding(false);

    renderSection("personal", NO_SECTION_OPTIONS);

    const row = screen.getByTestId("host-settings-source");
    expect(within(row).getByText("Acme")).toBeTruthy();
    expect(screen.getByTestId("host-environment-move-to")).toBeTruthy();
  });

  it("shows nothing on a sandbox when no settings status or binding is available", () => {
    mocks.state.status = null;
    mocks.state.binding = null;
    renderSection("sandbox", NO_SECTION_OPTIONS);

    expect(screen.queryByTestId("host-settings-source")).toBeNull();
  });

  it("reads no owner for this computer while it is shown from its account row", () => {
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
      shownFromRow: true,
    });

    expect(mocks.auth.readHostOwnership).not.toHaveBeenCalled();
  });

  it("keeps a team-owned computer fixed to its actual registry owner", async () => {
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });

    expect(await sourceRow().findByText("Acme")).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Claim this computer" }),
    ).toBeTruthy();
    expect(mocks.auth.readHostOwnership).toHaveBeenCalledWith("host-a", {
      identity: "user-me",
      credentialGeneration: 1,
    });
    expect(screen.queryByText("Use this computer for the team")).toBeNull();
  });

  it("re-reads a refused ownership answer after the same person's bearer rotates", async () => {
    mocks.state.binding = teamBinding(true);
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      return Promise.resolve(
        era.credentialGeneration === 1
          ? { kind: "unauthorized" }
          : ownershipResult(TEAM_OWNER),
      );
    });
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
    });
    const queryKey = authQueryKeys.hostOwnership(
      mocks.auth,
      "user-me",
      "host-a",
    );

    await waitFor(() => {
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error");
    });
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();

    rotateOwnershipBearer(2);

    expect(
      await screen.findByRole("button", { name: "Claim this computer" }),
    ).toBeTruthy();
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("re-reads an ownership refusal that arrives after a same-person bearer rotation", async () => {
    mocks.state.binding = teamBinding(true);
    const firstRead = Promise.withResolvers<void>();
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      return era.credentialGeneration === 1
        ? firstRead.promise.then(() => ({ kind: "unauthorized" }))
        : Promise.resolve(ownershipResult(TEAM_OWNER));
    });
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
    });
    await waitFor(() => {
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(1);
    });

    rotateOwnershipBearer(2);
    await act(async () => {
      firstRead.resolve();
      await firstRead.promise;
    });

    expect(
      await screen.findByRole("button", { name: "Claim this computer" }),
    ).toBeTruthy();
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("claims a local team-owned computer through auth without an environment move", async () => {
    const runnerHost = dashboardRunnerHost();
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(TEAM_OWNER))
      .mockResolvedValue(ownershipResult(PERSON_OWNER));
    const claim = Promise.withResolvers<TeamComputerReleaseResult>();
    mocks.auth.releaseTeamComputer.mockReturnValue(claim.promise);
    const stopRequests: unknown[] = [];
    let stopPreviewCalls = 0;
    const countRequests: unknown[] = [];
    const queryClient = renderSection("personal", {
      owner: TEAM_OWNER,
      isLocalMachine: true,
      runnerHost,
      handlers: {
        "environment.move.stop": (request) => {
          stopRequests.push(request);
          return { outcome: "stopped" };
        },
        "environment.move.stopPreview": () => {
          stopPreviewCalls += 1;
          throw new Error("returning a team computer does not need a preview");
        },
        "environment.previewLocalFacts": (request) => {
          countRequests.push(request);
          return { activeTurns: 2, terminals: 0 };
        },
      },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "This computer will become yours. The team will lose access to it.",
      ),
    ).toBeTruthy();
    expect(
      await within(dialog).findByText("2 agents are running and will stop."),
    ).toBeTruthy();
    expect(countRequests).toEqual([
      { environmentId: TEAM.environmentId, subject: { kind: "computer" } },
    ]);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );

    const confirm = screen.getByRole("button", {
      name: "Claim this computer",
    });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(true));
    expect(
      within(confirm).getByTestId("team-computer-claim-progress"),
    ).toBeTruthy();
    await act(async () => {
      claim.resolve({ kind: "ok" });
      await claim.promise;
    });
    await waitFor(() => {
      expect(noteHostMembershipChanged).toHaveBeenCalledWith("host-a");
    });
    expect(
      await screen.findByText(
        "This computer is now yours. The team can no longer run work on it.",
      ),
    ).toBeTruthy();

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Claim this computer" }),
      ).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
    expect(mocks.auth.releaseTeamComputer).toHaveBeenCalledWith(
      "host-a",
      "env-team",
    );
    expect(stopRequests).toEqual([]);
    expect(stopPreviewCalls).toBe(0);
  });

  it("does not offer a Viewer Claim this computer on the local team computer", async () => {
    mocks.state.teamRole = "viewer";
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });

    expect(await sourceRow().findByText("Acme")).toBeTruthy();
    await waitFor(() =>
      expect(
        queryClient.getQueryState(["environment-list-fixture", "viewer"])
          ?.status,
      ).toBe("success"),
    );
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });

  it("hides Claim after the cached Admin role read fails", async () => {
    mocks.state.teamRole = "admin";
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });
    const queryKey = ["environment-list-fixture", "admin"];

    expect(
      await screen.findByRole("button", { name: "Claim this computer" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("success"),
    );

    mocks.state.environmentListFails = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey });
    });

    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error"),
    );
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });

  it("does not offer Claim this computer on a remote team-owned host", () => {
    mocks.state.binding = teamBinding(true);
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: false,
    });

    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });
});
