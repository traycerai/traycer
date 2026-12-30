// Settings follows a computer whose move committed: the Environment pick and
// the Hosts page name it at its destination, for a team → team, team →
// Personal and team → Local move, at the move and on a fresh load. A window
// still on the team the computer left (a pick saved before the follow) shows
// that team's own page: nothing on it reads the computer as removed from the
// account or leads back to it.
import {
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
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DONE_CLOSE_DELAY_MS } from "@/components/settings/move/done-close-delay";
import { TEST_TEAM_B_ID } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import {
  deferred,
  OTHER_HOST_ID,
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  savedHost,
  TEAM_ID,
  TEAM_PICK,
  watchPage,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import {
  useOnePlanMoveStore,
  type MoveDestination,
} from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

describe("Settings after the window's computer moved out of a team", () => {
  it("shows the committed Personal host override in Variables & shells without reopening Overview", async () => {
    const { tree, reviewMove, harness } = mountShell(() => 2);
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
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );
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

  it.each([
    { source: "personal", target: "local", route: "personal_to_local" },
    { source: "team", target: "local", route: "team_to_local" },
    { source: "personal", target: "team", route: "personal_to_team" },
  ] as const)(
    "keeps the confirmed $source → $target placement across stale and current reconnect reads",
    async ({ source, target, route }) => {
      let generation = 2;
      const { tree, readPlacement, freshCache, reviewMove } = mountShell(
        () => generation,
      );
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-me", username: "user-me" },
      });
      reviewMove(route, false);
      const store = useSettingsEnvironmentPickStore;
      if (source === "team") saveTeamPick();
      else {
        machine.place = { kind: "personal" };
        members.set(TEAM_ID, []);
        members.set(PERSONAL_ENV, [WINDOW_HOST_ID]);
        store.setState({ pick: { kind: "personal" } });
      }
      render(tree());
      await showsMac("before Confirm");
      await findSettingsElement("host-settings-source");
      const destination =
        target === "local"
          ? ({ kind: "local" } as const)
          : ({ kind: "team", teamId: TEST_TEAM_B_ID } as const);
      const expected: EnvironmentPick =
        target === "local"
          ? { kind: "local", hostId: WINDOW_HOST_ID, hostName: MAC_NAME }
          : { kind: "team", environmentId: OTHER_TEAM_ID };
      const sourcePlace = machine.place;
      const picks: (EnvironmentPick | null)[] = [];
      const unsubscribe = store.subscribe((next, previous) => {
        if (next.pick !== previous.pick) picks.push(next.pick);
      });
      onTestFinished(unsubscribe);
      act(() =>
        useOnePlanMoveStore.getState().open({
          hostId: WINDOW_HOST_ID,
          from: source,
          to: destination,
        }),
      );
      fireEvent.click(await findSettingsElement("one-plan-move-confirm"));
      if (target === "team") {
        await findSettingsElement("one-plan-move-stale-banner");
        fireEvent.click(await findSettingsElement("one-plan-move-confirm"));
      }
      await waitFor(() =>
        expect(useOnePlanMoveStore.getState().request).toBeNull(),
      );
      expect(machine.restart).not.toBeNull();
      if (target === "local")
        expect(useMoveProgressDialogStore.getState().target).toMatchObject({
          commitKnown: true,
          commitGeneration: 3,
          destinationKind: "local",
        });
      expect(store.getState().pick).toEqual(expected);
      // Reconnecting can return the previous status and binding before the new ones.
      await act(async () => {
        machine.restart?.resolve();
        await machine.restart?.promise;
      });
      await readPlacement();
      expect(store.getState().pick).toEqual(expected);
      expectNoDeadEnd();
      generation = 3;
      members.set(source === "team" ? TEAM_ID : PERSONAL_ENV, []);
      if (target === "team") members.set(OTHER_TEAM_ID, [WINDOW_HOST_ID]);
      machine.place =
        target === "local"
          ? { kind: "local" }
          : { kind: "team", environmentId: OTHER_TEAM_ID, label: "Team U" };
      if (target === "local") {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          await readPlacement();
          // Deliver the query notifications before starting the Done countdown.
          await act(async () => {
            await vi.advanceTimersByTimeAsync(0);
          });
          expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(DONE_CLOSE_DELAY_MS);
          });
          expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
        } finally {
          vi.useRealTimers();
        }
      } else {
        await readPlacement();
      }
      await showsMac("at the committed generation");
      expectNoDeadEnd();
      if (target === "local") {
        // A late source answer after automatic dismissal still predates the commit.
        machine.place = sourcePlace;
        generation = 2;
        await readPlacement();
        expect(store.getState().pick).toEqual(expected);
        machine.place = { kind: "local" };
        generation = 3;
        await readPlacement();
      }
      expect(picks).toEqual([expected]);
      unsubscribe();
      reload(tree, freshCache);
      await showsMac("after reopening");
      expect(store.getState().pick).toEqual(expected);
      expectNoDeadEnd();
    },
  );

  it.each([
    { route: "personal_to_team", recovery: "reload" },
    { route: "team_to_team", recovery: "ordinary catch-up" },
    { route: "team_to_team", recovery: "later move" },
    { route: "team_to_personal", recovery: "reload" },
  ] as const)(
    "follows a confirmed move from $route while the source list and binding still name the Mac ($recovery)",
    async ({ route, recovery }) => {
      const from = route === "personal_to_team" ? "personal" : "team";
      const toPersonal = route === "team_to_personal";
      let generation = 2;
      const { tree, refresh, freshCache, reviewMove, holdReturningBinding } =
        mountShell(() => generation);
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-me", username: "user-me" },
      });
      const sourceId = from === "personal" ? PERSONAL_ENV : TEAM_ID;
      members.set(OTHER_TEAM_ID, []);
      if (from === "personal") {
        machine.place = { kind: "personal" };
        members.set(TEAM_ID, []);
        members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID]);
      } else saveTeamPick();
      reviewMove(route, false);
      render(tree());
      await showsMac("source Overview");
      if (from === "personal") {
        // The earlier Local → Personal accepted move picked this Mac.
        act(() =>
          followMovedComputer({
            commitGeneration: 2,
            act: useSettingsEnvironmentPickStore
              .getState()
              .startMove(WINDOW_HOST_ID),
            hostId: WINDOW_HOST_ID,
            hostName: MAC_NAME,
            destination: { kind: "personal" },
            targetEnvironmentId: PERSONAL_ENV,
          }),
        );
        await showsMac("automatically selected in Personal");
      }
      const originalCard = await findSettingsElement("host-settings-source");
      const picks: (EnvironmentPick | null)[] = [];
      const unsubscribe = useSettingsEnvironmentPickStore.subscribe(
        (next, previous) => {
          if (next.pick !== previous.pick) picks.push(next.pick);
        },
      );
      onTestFinished(unsubscribe);
      act(() =>
        useOnePlanMoveStore.getState().open({
          hostId: WINDOW_HOST_ID,
          from,
          to: toPersonal
            ? { kind: "personal" }
            : { kind: "team", teamId: TEST_TEAM_B_ID },
        }),
      );
      fireEvent.click(await findSettingsElement("one-plan-move-confirm"));
      if (from === "personal") {
        await findSettingsElement("one-plan-move-stale-banner");
        expect(picks).toEqual([]);
        const confirm = await waitFor(() => {
          const button = screen.queryByTestId("one-plan-move-confirm");
          if (button === null) throw new Error("Waiting for the new review");
          expect(button.hasAttribute("disabled")).toBe(false);
          return button;
        });
        fireEvent.click(confirm);
      }
      await waitFor(() =>
        expect(useOnePlanMoveStore.getState().request).toBeNull(),
      );
      if (toPersonal) {
        expect(useMoveProgressDialogStore.getState().target).toMatchObject({
          commitKnown: true,
          commitGeneration: 3,
          destinationKind: "personal",
        });
        act(() => useMoveProgressDialogStore.getState().closeDialog());
      }
      // Confirm is no longer pending. The keyed configuration frame has
      // replaced the original Overview, but its binding still names the source.
      await waitFor(() => {
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0);
        expect(originalCard.isConnected).toBe(false);
        const card = screen.queryByTestId("host-settings-source");
        if (card === null) throw new Error("Waiting for the new Overview");
        if (!toPersonal) expect(card.textContent).toContain("Team U");
      });
      expect(
        screen.getByTestId("environment-picker-trigger").textContent,
      ).toContain(toPersonal ? "Personal" : "Team U");
      const press = useSettingsEnvironmentPickStore.getState();
      expect(press.acts).toBe(press.moveActs.get(WINDOW_HOST_ID));
      // Only now does the source list catch up with the commit. The host
      // is still clearing when the person reloads this tab.
      members.set(sourceId, from === "personal" ? [OTHER_HOST_ID] : []);
      machine.place = toPersonal
        ? { kind: "personal" }
        : {
            kind: "team",
            environmentId: OTHER_TEAM_ID,
            label: "Team U",
          };
      generation = 3;
      await refresh();
      const expected = toPersonal
        ? { kind: "personal" }
        : { kind: "team", environmentId: OTHER_TEAM_ID };
      expect(picks).toEqual([expected]);
      expect(savedHost()).toMatchObject({
        environment: toPersonal ? "personal" : `team:${OTHER_TEAM_ID}`,
        hostId: WINDOW_HOST_ID,
      });
      if (recovery === "ordinary catch-up") {
        const binding = holdReturningBinding();
        await act(async () => {
          machine.restart?.resolve();
          await machine.restart?.promise;
        });
        await waitFor(() => expect(binding.requested()).toBe(true));
        // The generation alone cannot distinguish the two teams.
        expect(
          useSettingsEnvironmentPickStore.getState().confirmedMove,
        ).toMatchObject({
          act: press.acts,
          commitGeneration: 3,
          configuration: expected,
        });
        expect(picks).toEqual([expected]);
        act(() => binding.release());
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().confirmedMove,
          ).toBeNull(),
        );
        expect(picks).toEqual([expected]);
        expect(useSettingsEnvironmentPickStore.getState().acts).toBe(
          press.acts,
        );
        unsubscribe();
        reload(tree, freshCache);
        await showsMac("after ordinary catch-up and reload");
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          expected,
        );
        return;
      }
      if (recovery === "later move") {
        // The Mac has already moved again. Generation 4 arrives before its
        // binding, while the cached Team T and the intended Team U disagree.
        members.set("env-team-v", [WINDOW_HOST_ID]);
        machine.place = {
          kind: "team",
          environmentId: "env-team-v",
          label: "Team V",
        };
        generation = 4;
        const later = holdReturningBinding();
        await act(async () => {
          machine.restart?.resolve();
          await machine.restart?.promise;
        });
        await waitFor(() => expect(later.requested()).toBe(true));
        expect(picks).toEqual([expected]);
        act(() => later.release());
        const next = { kind: "team", environmentId: "env-team-v" };
        await waitFor(() =>
          expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(next),
        );
        expect(picks).toEqual([expected, next]);
        unsubscribe();
        reload(tree, freshCache);
        await showsMac("after the later move and reload");
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(next);
        return;
      }
      unsubscribe();
      const frames = watchPage();
      reload(tree, freshCache);
      if (toPersonal)
        await findSettingsElement("personal-list-before-mac-status");
      else await refresh();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
      expectNoDeadEnd();
      await act(async () => {
        machine.restart?.resolve();
        await machine.restart?.promise;
      });
      await showsMac("back in the destination");
      expect(frames.notices()).toEqual([]);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
      expectNoDeadEnd();
      reload(tree, freshCache);
      await showsMac("another reload");
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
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
