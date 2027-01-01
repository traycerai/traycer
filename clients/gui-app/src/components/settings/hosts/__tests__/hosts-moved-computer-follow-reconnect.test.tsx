import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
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
  deferred,
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  TEAM_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  useSettingsEnvironmentPickStore,
  reconcileHostPlacement,
} from "@/stores/settings/settings-environment-pick-store";

describe("Settings after the window's computer moved out of a team", () => {
  it.each([
    {
      source: "personal",
      target: "local",
      route: "personal_to_local",
      cached: false,
    },
    { source: "team", target: "local", route: "team_to_local", cached: false },
    {
      source: "personal",
      target: "team",
      route: "personal_to_team",
      cached: false,
    },
    {
      source: "personal",
      target: "team",
      route: "personal_to_team",
      cached: true,
    },
  ] as const)(
    "keeps the confirmed $source → $target placement across stale and current reconnect reads (cached $cached)",
    async ({ source, target, route, cached }) => {
      let generation = 2;
      const { tree, readPlacement, freshCache, reviewMove, harness } =
        mountShell(() => generation);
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
      if (cached) {
        machine.delaySource = true;
        harness.queryClient.setQueryData(
          environmentCloudQuery(
            "environment.host.list",
            { environmentId: OTHER_TEAM_ID },
            "user-me",
            [],
          ).queryKey,
          { hosts: [] },
        );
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
      await expectRestarting();
      expect(picks).toEqual([]);
      if (cached) {
        // Dismissing at commit exposes the source while its new read waits.
        const { queryKey } = environmentCloudQuery(
          "environment.host.list",
          { environmentId: PERSONAL_ENV },
          "user-me",
          [],
        );
        await waitFor(() =>
          expect(harness.queryClient.isFetching({ queryKey })).toBeGreaterThan(
            0,
          ),
        );
        expect(harness.queryClient.getQueryData(queryKey)).toMatchObject({
          hosts: [expect.objectContaining({ hostId: WINDOW_HOST_ID })],
        });
        expect(document.body.textContent).not.toContain("Loading hosts…");
        expect(
          screen.getByTestId("host-identity-name-row").textContent,
        ).toContain(MAC_NAME);
      }
      // The old source still answers during the first restart.
      await finishRestart();
      await readPlacement();
      expect(picks).toEqual([]);
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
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
          expect(picks).toEqual([]);
          await act(async () => {
            await vi.advanceTimersByTimeAsync(DONE_CLOSE_DELAY_MS);
          });
          expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
        } finally {
          vi.useRealTimers();
        }
      } else {
        await readPlacement();
        const done = await screen.findByTestId("move-progress-dialog-done");
        const list = { started: deferred(), answer: deferred() };
        machine.arrivalList = list;
        // Done closes before the destination list and the account directory
        // have populated the first render of the team page.
        const { directory, registry } = world;
        if (!cached) {
          world.options = null;
          world.directory = [];
          world.registry = [];
        }
        fireEvent.click(done);
        await act(() => list.started.promise);
        if (cached) {
          // The binding can retire the selection before the refetch answers.
          act(() => {
            expect(
              reconcileHostPlacement(
                { hostId: WINDOW_HOST_ID, act: store.getState().acts },
                expected,
                environmentStatusFixture({
                  sharingGeneration: generation,
                  principal: { kind: "team", teamName: "Team U" },
                }),
                () => true,
              ),
            ).toBe(true);
          });
          expect(store.getState().confirmedMove).toBeNull();
          expect(
            screen.getByTestId("settings-hosts-sidebar-count").textContent,
          ).toBe("1");
        }
        expect(document.body.textContent).not.toMatch(
          /no hosts yet|Loading hosts…/iu,
        );
        expect(
          screen.getByTestId("host-identity-name-row").textContent,
        ).toContain(MAC_NAME);
        world.options = null;
        world.directory = directory;
        world.registry = registry;
        list.answer.resolve();
        await waitFor(() => expect(store.getState().confirmedMove).toBeNull());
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
