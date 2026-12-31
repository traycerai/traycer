import {
  ACCEPTANCE,
  expectRestarting,
  finishRestart,
  MAC_NAME,
  expectNoDeadEnd,
  findSettingsElement,
  machine,
  members,
  mountShell,
  reload,
  SAVED_MAC,
  savePersonalChoice,
  saveTeamPick,
  showsMac,
} from "./hosts-moved-computer-fixture";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { TEST_TEAM_B_ID } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import {
  OTHER_HOST_ID,
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  savedHost,
  TEAM_ID,
  watchPage,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

describe("Settings after the window's computer moved out of a team", () => {
  it("follows the computer to its team when another computer remains in Personal", async () => {
    let generation = 2;
    const { tree, readPlacement, reviewMove, refresh } = mountShell(
      () => generation,
    );
    savePersonalChoice(SAVED_MAC, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
    machine.place = { kind: "personal" };
    members.set(OTHER_TEAM_ID, []);
    reviewMove("personal_to_team", false);
    render(tree());
    await showsMac("in Personal");
    act(() =>
      useOnePlanMoveStore.getState().open({
        hostId: WINDOW_HOST_ID,
        from: "personal",
        to: { kind: "team", teamId: TEST_TEAM_B_ID },
      }),
    );
    fireEvent.click(await findSettingsElement("one-plan-move-confirm"));
    await findSettingsElement("one-plan-move-stale-banner");
    fireEvent.click(await findSettingsElement("one-plan-move-confirm"));
    await expectRestarting();

    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    await refresh();
    machine.place = {
      kind: "team",
      environmentId: OTHER_TEAM_ID,
      label: "Team U",
    };
    generation = 3;
    await finishRestart();
    await readPlacement();
    const done = await findSettingsElement("move-progress-dialog-done");
    const store = useSettingsEnvironmentPickStore;
    expect(store.getState().pick).toEqual({ kind: "personal" });
    fireEvent.click(done);
    expect(store.getState().pick).toEqual({
      kind: "team",
      environmentId: OTHER_TEAM_ID,
    });
    await showsMac("on the team");
  });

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
      const {
        tree,
        readPlacement,
        freshCache,
        reviewMove,
        holdReturningBinding,
        installVerdict,
      } = mountShell(() => generation);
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
      await expectRestarting();
      expect(picks).toEqual([]);
      expect(originalCard.isConnected).toBe(true);
      const expected = toPersonal
        ? { kind: "personal" }
        : { kind: "team", environmentId: OTHER_TEAM_ID };
      const press = useSettingsEnvironmentPickStore.getState();
      expect(press.acts).toBe(press.moveActs.get(WINDOW_HOST_ID));
      if (recovery === "reload") {
        fireEvent.click(
          within(screen.getByTestId("move-progress-dialog")).getByRole(
            "button",
            { name: "Close" },
          ),
        );
        expect(picks).toEqual([]);
        unsubscribe();
        const environmentId = toPersonal ? PERSONAL_ENV : OTHER_TEAM_ID;
        installVerdict(() => ({
          state: "consumed",
          acceptanceId: ACCEPTANCE,
          result: {
            targetKind: "one_plan",
            commit: {
              acceptanceId: ACCEPTANCE,
              direction: route,
              sharingGeneration: 3,
              targetEnvironmentId: environmentId,
              environmentId,
            },
          },
        }));
        reload(tree, freshCache);
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(1),
        );
        expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
      }
      const binding = holdReturningBinding();
      machine.place = toPersonal
        ? { kind: "personal" }
        : { kind: "team", environmentId: OTHER_TEAM_ID, label: "Team U" };
      generation = 3;
      await finishRestart();
      await waitFor(() => expect(binding.requested()).toBe(true));
      // Generation alone cannot distinguish two teams. Reload replaced the listener.
      if (recovery === "reload")
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          press.pick,
        );
      else expect(picks).toEqual([]);
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      const frames = watchPage();
      act(() => binding.release());
      await readPlacement();
      if (recovery !== "reload") {
        const done = await screen.findByTestId("move-progress-dialog-done");
        expect(picks).toEqual([]);
        fireEvent.click(done);
        expect(picks).toEqual([expected]);
        expect(originalCard.isConnected).toBe(false);
      }
      const store = useSettingsEnvironmentPickStore;
      await waitFor(() => expect(store.getState().pick).toEqual(expected));
      expect(store.getState().pendingMoves).toHaveLength(0);
      await showsMac("back in the destination");
      expect(frames.notices()).toEqual([]);
      expectNoDeadEnd();
      expect(savedHost()).toMatchObject({
        environment: toPersonal ? "personal" : `team:${OTHER_TEAM_ID}`,
        hostId: WINDOW_HOST_ID,
      });
      members.set(sourceId, from === "personal" ? [OTHER_HOST_ID] : []);
      if (recovery === "ordinary catch-up") {
        await waitFor(() => expect(store.getState().confirmedMove).toBeNull());
        expect(store.getState().acts).toBe(press.acts);
        expect(picks).toEqual([expected]);
      }
      if (recovery === "later move") {
        members.set("env-team-v", [WINDOW_HOST_ID]);
        machine.place = {
          kind: "team",
          environmentId: "env-team-v",
          label: "Team V",
        };
        generation = 4;
        const later = holdReturningBinding();
        const reading = readPlacement();
        await waitFor(() => expect(later.requested()).toBe(true));
        expect(picks).toEqual([expected]);
        act(() => later.release());
        await reading;
        const next = { kind: "team", environmentId: "env-team-v" };
        await waitFor(() => expect(store.getState().pick).toEqual(next));
        expect(picks).toEqual([expected, next]);
        unsubscribe();
        reload(tree, freshCache);
        await showsMac("after the later move and reload");
        expect(store.getState().pick).toEqual(next);
        return;
      }
      unsubscribe();
      reload(tree, freshCache);
      await showsMac("another reload");
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
    },
  );
});
