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
} from "./hosts-moved-computer-fixture";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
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
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

describe("Settings after the window's computer moved out of a team", () => {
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
});
