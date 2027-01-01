// Settings follows a computer whose move committed: the Environment pick and
// the Hosts page name it at its destination, for a team → team, team →
// Personal and team → Local move, at the move and on a fresh load. A window
// still on the team the computer left (a pick saved before the follow) shows
// that team's own page: nothing on it reads the computer as removed from the
// account or leads back to it.
import {
  expectRestarting,
  finishRestart,
  MAC_NAME,
  expectNoDeadEnd,
  findSettingsElement,
  machine,
  members,
  mountShell,
  reload,
  saveTeamPick,
  showsMac,
  showsTeamEmpty,
  type MacPlace,
} from "./hosts-moved-computer-fixture";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  getSystemTabModalApi,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import { TEST_TEAM_B_ID } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import {
  deferred,
  OTHER_HOST_ID,
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  TEAM_ID,
  TEAM_PICK,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useOnePlanMoveStore,
  type MoveDestination,
} from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

describe("Settings after the window's computer moved out of a team", () => {
  it("keeps Settings closed when the move finishes after both dismissals", async () => {
    let generation = 2;
    const { tree, reviewMove, readPlacement } = mountShell(() => generation);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    saveTeamPick();
    reviewMove("team_to_personal", true);
    render(tree());
    await showsMac("source Overview");
    act(() =>
      useOnePlanMoveStore.getState().open({
        hostId: WINDOW_HOST_ID,
        from: "team",
        to: { kind: "personal" },
      }),
    );
    fireEvent.click(await findSettingsElement("one-plan-move-confirm"));
    await expectRestarting();
    fireEvent.click(
      within(screen.getByTestId("move-progress-dialog")).getByRole("button", {
        name: "Close",
      }),
    );
    const api = getSystemTabModalApi();
    if (!api) throw new Error("Missing modal controller");
    const openSettings = vi.fn();
    setSystemTabModalApi({
      ...api,
      isOverlayActive: () => false,
      openSettings,
    });
    machine.place = { kind: "personal" };
    members.set(TEAM_ID, []);
    generation = 3;
    await finishRestart();
    await readPlacement();
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "personal",
      }),
    );
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("shows the committed Personal host override in Variables & shells without reopening Overview", async () => {
    let generation = 2;
    const { tree, reviewMove, harness, readPlacement } = mountShell(
      () => generation,
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    saveTeamPick();
    reviewMove("team_to_personal", true);
    const key = hostOverrideQueryKeys.summary(PERSONAL_ENV, "user-me");
    harness.queryClient.setQueryDefaults(key, { staleTime: Infinity });
    harness.queryClient.setQueryData(key, []);
    render(tree());
    await showsMac("source Overview");
    const variables = await findSettingsElement("host-settings-link-variables");
    expect(variables.textContent).not.toContain("Own settings");

    act(() =>
      useOnePlanMoveStore.getState().open({
        hostId: WINDOW_HOST_ID,
        from: "team",
        to: { kind: "personal" },
      }),
    );
    fireEvent.click(
      await screen.findByRole("radio", { name: /Keep this Mac's/u }),
    );
    fireEvent.click(await findSettingsElement("one-plan-move-confirm"));
    await expectRestarting();
    expect(variables.isConnected).toBe(true);
    machine.place = { kind: "personal" };
    members.set(TEAM_ID, []);
    generation = 3;
    await finishRestart();
    await readPlacement();
    fireEvent.click(await screen.findByTestId("move-progress-dialog-done"));
    await waitFor(() =>
      expect(
        screen.queryByTestId("host-settings-link-variables")?.textContent,
      ).toContain("Own settings"),
    );
    expect(variables.isConnected).toBe(false);
  });

  it.each<{
    readonly name: string;
    readonly destination: MoveDestination;
    readonly targetEnvironmentId: string | null;
    /** The configuration that lists the Mac once the move committed. */
    readonly listedIn: string | null;
    readonly place: MacPlace;
    readonly pick: EnvironmentPick;
  }>([
    {
      name: "team → team",
      destination: { kind: "team", teamId: TEST_TEAM_B_ID },
      targetEnvironmentId: OTHER_TEAM_ID,
      listedIn: OTHER_TEAM_ID,
      place: { kind: "team", environmentId: OTHER_TEAM_ID, label: "Team U" },
      pick: { kind: "team", environmentId: OTHER_TEAM_ID },
    },
    {
      name: "team → Personal",
      destination: { kind: "personal" },
      targetEnvironmentId: PERSONAL_ENV,
      listedIn: PERSONAL_ENV,
      place: { kind: "personal" },
      pick: { kind: "personal" },
    },
    {
      name: "team → Local",
      destination: { kind: "local" },
      targetEnvironmentId: null,
      listedIn: null,
      place: { kind: "local" },
      pick: { kind: "local", hostId: WINDOW_HOST_ID, hostName: MAC_NAME },
    },
  ])(
    "$name: the pick and the Hosts page follow the computer, at the move and on a fresh load",
    async (spec) => {
      const { refresh, freshCache, tree } = mountShell(undefined);
      // The window's stored pick is Team T, which runs the Mac.
      saveTeamPick();
      render(tree());
      await showsMac("on Team T");
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );

      // The move has a known commit, and the Mac restarts.
      // Team T no longer runs it, the destination does, and the confirm's
      // refresh reads the lists before the Mac's own reads can answer: Team
      // T's page drops the Mac's Overview, whose rail would have followed it.
      machine.restart = deferred();
      members.set(TEAM_ID, []);
      if (spec.listedIn !== null) {
        members.set(spec.listedIn, [
          ...(members.get(spec.listedIn) ?? []),
          WINDOW_HOST_ID,
        ]);
      }
      machine.place = spec.place;
      await refresh();
      // Before Settings follows, Team T is still picked and lists nothing.
      await showsTeamEmpty("before the follow");
      // A stale status must not send the person to Personal, even briefly.
      const picks: (EnvironmentPick | null)[] = [];
      onTestFinished(
        useSettingsEnvironmentPickStore.subscribe((next, previous) => {
          if (next.pick !== previous.pick) picks.push(next.pick);
        }),
      );
      // See “%s follows a commit the cloud made” in one-plan-move-dialog-e2e-and-errors.test.tsx for the review calling this helper.
      act(() => {
        followMovedComputer({
          commitGeneration: 2,
          act: useSettingsEnvironmentPickStore
            .getState()
            .startMove(WINDOW_HOST_ID),
          hostId: WINDOW_HOST_ID,
          hostName: MAC_NAME,
          destination: spec.destination,
          targetEnvironmentId: spec.targetEnvironmentId,
        });
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        spec.pick,
      );
      // The Mac is back.
      await act(async () => {
        machine.restart?.resolve();
        await machine.restart?.promise;
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        spec.pick,
      );
      await showsMac("after the move");
      if (spec.destination.kind === "local")
        expect(picks).not.toContainEqual({ kind: "personal" });
      expectNoDeadEnd();

      reload(tree, freshCache);
      await waitFor(() => {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          spec.pick,
        );
      });
      await showsMac("after the fresh load");
      expectNoDeadEnd();
    },
  );

  it("a window still on the team the computer left shows that team's empty page, with nothing leading back to it", async () => {
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(OTHER_TEAM_ID, [OTHER_HOST_ID, WINDOW_HOST_ID]);
    machine.place = {
      kind: "team",
      environmentId: OTHER_TEAM_ID,
      label: "Team U",
    };
    // Saved before Settings followed the computer: the old team, no computer.
    saveTeamPick();
    render(tree());

    await showsTeamEmpty("on the old team after a reload");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
  });
});
