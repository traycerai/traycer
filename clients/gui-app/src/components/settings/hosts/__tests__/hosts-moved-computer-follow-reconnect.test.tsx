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
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DONE_CLOSE_DELAY_MS } from "@/components/settings/move/done-close-delay";
import { TEST_TEAM_B_ID } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import {
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  TEAM_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

describe("Settings after the window's computer moved out of a team", () => {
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
});
