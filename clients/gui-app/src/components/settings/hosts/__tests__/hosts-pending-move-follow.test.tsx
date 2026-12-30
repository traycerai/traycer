// A lost reply keeps the source pick until the host confirms the
// destination, even after the dialog closes or the window reloads.
import {
  ACCEPTANCE,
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
} from "./hosts-moved-computer-fixture";
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  deferred,
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  TEAM_ID,
  TEAM_PICK,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

function teamReceipt() {
  return {
    state: "consumed",
    acceptanceId: ACCEPTANCE,
    result: {
      targetKind: "one_plan",
      commit: {
        acceptanceId: ACCEPTANCE,
        direction: "team_to_team",
        sharingGeneration: 6,
        targetEnvironmentId: OTHER_TEAM_ID,
        environmentId: OTHER_TEAM_ID,
      },
    },
  };
}

describe("Settings after the window's computer moved out of a team", () => {
  it.each([
    {
      name: "an open dialog, refused",
      close: false,
      reloadWindow: false,
      committed: false,
    },
    {
      name: "a closed dialog, refused",
      close: true,
      reloadWindow: false,
      committed: false,
    },
    {
      name: "a reload, refused",
      close: true,
      reloadWindow: true,
      committed: false,
    },
    {
      name: "a closed dialog, committed",
      close: true,
      reloadWindow: false,
      committed: true,
    },
    {
      name: "a reload, committed",
      close: true,
      reloadWindow: true,
      committed: true,
    },
  ])("an unanswered move from Team T to Team U with $name", async (spec) => {
    let generation = 5;
    const { tree, freshCache, refresh, installVerdict, harness } = mountShell(
      () => generation,
    );
    installVerdict(() =>
      spec.committed
        ? teamReceipt()
        : { state: "closed", acceptanceId: ACCEPTANCE },
    );
    const userId = "user-me";
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
    members.set(OTHER_TEAM_ID, []);
    saveTeamPick();
    render(tree());
    await showsMac("on Team T");
    machine.restart = deferred();
    await refresh();

    const move = {
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
      acceptanceId: ACCEPTANCE,
      direction: "team_to_team" as const,
      sourceEnvironmentId: TEAM_ID,
      commitGeneration: 6,
      destinationKind: "team" as const,
    };
    const overrides = [TEAM_ID, OTHER_TEAM_ID, PERSONAL_ENV].map(
      (environmentId) =>
        hostOverrideQueryKeys.host(environmentId, WINDOW_HOST_ID, userId),
    );
    for (const key of overrides) {
      harness.queryClient.setQueryDefaults(key, { gcTime: Infinity });
      harness.queryClient.setQueryData(key, []);
    }
    // Same handoff as the review in one-plan-move-dialog-e2e-and-errors.
    act(() => {
      const picks = useSettingsEnvironmentPickStore.getState();
      picks.waitForMove({
        userId,
        act: picks.startMove(WINDOW_HOST_ID),
        move: { ...move, targetEnvironmentId: OTHER_TEAM_ID },
      });
      useMoveProgressDialogStore.getState().openDialog({
        ...move,
        planId: "plan-lost",
        commitKnown: false,
        destinationLabel: "Team U",
        movedCount: 1,
      });
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
    expect(useMoveProgressDialogStore.getState().target).not.toBeNull();
    if (spec.close)
      act(() => useMoveProgressDialogStore.getState().closeDialog());
    if (spec.reloadWindow) reload(tree, freshCache);
    await waitFor(() => {
      const state = useSettingsEnvironmentPickStore.getState();
      expect(state.pick).toEqual(TEAM_PICK);
      expect(state.pendingMoves[0]?.move.targetEnvironmentId).toBe(
        OTHER_TEAM_ID,
      );
    });
    if (spec.committed) {
      generation = 6;
      machine.place = {
        kind: "team",
        environmentId: OTHER_TEAM_ID,
        label: "Team U",
      };
      members.set(TEAM_ID, []);
      members.set(OTHER_TEAM_ID, [WINDOW_HOST_ID]);
      await refresh();
      await showsTeamEmpty("the old team has answered without the Mac");
    }
    await act(async () => {
      machine.restart?.resolve();
      await machine.restart?.promise;
    });
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0),
    );
    if (!spec.reloadWindow)
      expect(
        overrides.map(
          (key) => harness.queryClient.getQueryState(key)?.isInvalidated,
        ),
      ).toEqual([spec.committed, spec.committed, false]);
    const expected = spec.committed
      ? { kind: "team", environmentId: OTHER_TEAM_ID }
      : TEAM_PICK;
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(useOnePlanMoveStore.getState().request).toBeNull();
    await showsMac("after the verdict");
    expectNoDeadEnd();
    reload(tree, freshCache);
    await showsMac("after another reload");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(0);
  });

  it.each([
    { name: "the accepted destination", displaced: false, reloadAt: null },
    {
      name: "another team at the same generation",
      displaced: true,
      reloadAt: null,
    },
    { name: "another team after reload", displaced: true, reloadAt: "pending" },
    {
      name: "the accepted destination after a later choice and reload",
      displaced: false,
      reloadAt: "after choice",
    },
  ])(
    "resolves the exact press against a fresh binding for $name",
    async ({ displaced, reloadAt }) => {
      let generation = 5;
      const { tree, freshCache, refresh, installVerdict, holdBinding } =
        mountShell(() => generation);
      const userId = "user-me";
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId, username: userId },
      });
      installVerdict(() =>
        displaced
          ? { state: "pending", acceptanceId: ACCEPTANCE }
          : teamReceipt(),
      );
      members.set(OTHER_TEAM_ID, []);
      saveTeamPick();
      render(tree());
      await showsMac("source");
      machine.restart = deferred();
      members.set(TEAM_ID, []);
      await refresh();
      await showsTeamEmpty("left the source");
      const move = {
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        acceptanceId: ACCEPTANCE,
        commitGeneration: 6,
        direction: "team_to_team" as const,
        sourceEnvironmentId: TEAM_ID,
        targetEnvironmentId: OTHER_TEAM_ID,
        destinationKind: "team" as const,
      };
      const verified = vi.fn();
      onTestFinished(
        useMoveProgressDialogStore.subscribe(({ target }) => {
          if (target?.verified === true) verified();
        }),
      );
      act(() => {
        const picks = useSettingsEnvironmentPickStore.getState();
        picks.waitForMove({
          userId,
          act: picks.startMove(WINDOW_HOST_ID),
          move,
        });
        useMoveProgressDialogStore.getState().openDialog({
          ...move,
          planId: "same-plan",
          commitKnown: false,
          destinationLabel: "Team U",
        });
      });
      if (reloadAt !== null) {
        act(() => {
          useMoveProgressDialogStore.getState().closeDialog();
          if (reloadAt === "after choice")
            useSettingsEnvironmentPickStore.getState().setPick(TEAM_PICK);
        });
        reload(tree, freshCache);
        await showsTeamEmpty("reloaded on the source");
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.move,
        ).toEqual(move);
      }
      if (displaced)
        machine.place = {
          kind: "team",
          environmentId: OTHER_TEAM_ID,
          label: "Team U",
        };
      const old = holdBinding();
      generation = 6;
      machine.place = {
        kind: "team",
        environmentId: displaced ? "env-team-c" : OTHER_TEAM_ID,
        label: "Team U",
      };
      if (!displaced) members.set(OTHER_TEAM_ID, [WINDOW_HOST_ID]);
      await act(async () => {
        machine.restart?.resolve();
        await machine.restart?.promise;
      });
      try {
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(0),
        );
      } finally {
        old.resolve();
      }
      if (displaced || reloadAt === "after choice") {
        expect(verified).not.toHaveBeenCalled();
        expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
        expect(useMoveProgressDialogStore.getState().target).toBeNull();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          TEAM_PICK,
        );
      } else {
        expect(
          await findSettingsElement("move-progress-dialog-done"),
        ).toBeTruthy();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
          kind: "team",
          environmentId: OTHER_TEAM_ID,
        });
      }
    },
  );

  it("holds at the source through pending, missing and legacy answers until an explicit closure", async () => {
    const { tree, installVerdict, retryVerdict } = mountShell(() => 5);
    const userId = "user-me";
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
    let reply: string | null = "pending";
    const reads: URL[] = [];
    installVerdict((url) => {
      reads.push(url);
      return reply === null ? null : { state: reply, acceptanceId: ACCEPTANCE };
    });
    saveTeamPick();
    render(tree());
    await showsMac("source");
    const move = {
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
      acceptanceId: ACCEPTANCE,
      commitGeneration: 6,
      direction: "team_to_team" as const,
      sourceEnvironmentId: TEAM_ID,
      targetEnvironmentId: OTHER_TEAM_ID,
      destinationKind: "team" as const,
    };
    act(() => {
      const picks = useSettingsEnvironmentPickStore.getState();
      picks.waitForMove({ move, act: picks.startMove(WINDOW_HOST_ID), userId });
      useMoveProgressDialogStore.getState().openDialog({
        ...move,
        planId: "reuse",
        commitKnown: false,
        destinationLabel: "Team U",
      });
    });
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    expect(Object.fromEntries(reads[0]?.searchParams ?? [])).toEqual({
      expectedSharingGeneration: "5",
      sourceEnvironmentId: TEAM_ID,
      direction: "team_to_team",
    });
    for (const state of [null, "ended", "pending"]) {
      reply = state;
      await act(retryVerdict);
      const { pick, pendingMoves } = useSettingsEnvironmentPickStore.getState();
      expect(pick).toEqual(TEAM_PICK);
      expect(pendingMoves).toMatchObject([{ move, userId }]);
      expect(useMoveProgressDialogStore.getState().target).not.toBeNull();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    }
    reply = "closed";
    await act(retryVerdict);
    await waitFor(() =>
      expect(useMoveProgressDialogStore.getState().target).toBeNull(),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(0);
  });

  it.each([true, false])(
    "a newer choice survives reload and Personal to Local reconciliation (committed %s)",
    async (committed) => {
      const { tree, freshCache, installVerdict } = mountShell(() => 6);
      const userId = "user-me";
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId, username: userId },
      });
      installVerdict(() => ({
        state: "consumed",
        acceptanceId: ACCEPTANCE,
        result: {
          targetKind: "one_plan",
          commit: {
            acceptanceId: ACCEPTANCE,
            direction: "personal_to_local",
            targetEnvironmentId: null,
            environmentId: null,
            sharingGeneration: 6,
          },
        },
      }));
      machine.restart = deferred();
      members.set(TEAM_ID, []);
      render(tree());
      const move = {
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        acceptanceId: ACCEPTANCE,
        commitGeneration: 6,
        direction: "personal_to_local" as const,
        sourceEnvironmentId: PERSONAL_ENV,
        targetEnvironmentId: null,
        destinationKind: "local" as const,
      };
      act(() => {
        const picks = useSettingsEnvironmentPickStore.getState();
        picks.setPick({ kind: "personal" });
        picks.waitForMove({
          move,
          act: picks.startMove(WINDOW_HOST_ID),
          userId,
          executing: true,
        });
        picks.setPick(TEAM_PICK);
      });
      reload(tree, freshCache);
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(1),
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(WINDOW_HOST_ID),
      ).toBe(false);
      machine.place = committed
        ? { kind: "local" }
        : { kind: "team", environmentId: OTHER_TEAM_ID, label: "Team U" };
      await act(async () => {
        machine.restart?.resolve();
        await machine.restart?.promise;
      });
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0),
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(WINDOW_HOST_ID),
      ).toBe(committed);
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
    },
  );
});

it("keeps a confirmed return to Local through a restart while Personal still lists the Mac", async () => {
  const { tree, refresh, harness } = mountShell(() => 6);
  // As in the live app, the last membership can outlive the old Overview.
  harness.queryClient.setDefaultOptions({
    ...harness.queryClient.getDefaultOptions(),
    queries: {
      ...harness.queryClient.getDefaultOptions().queries,
      gcTime: 60_000,
    },
  });
  const userId = "user-me";
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
  machine.place = { kind: "personal" };
  members.set(TEAM_ID, []);
  members.set(PERSONAL_ENV, [WINDOW_HOST_ID]);
  render(tree());
  await showsMac("before Local");
  await findSettingsElement("host-settings-source");
  const store = useSettingsEnvironmentPickStore;
  machine.restart = deferred();
  machine.place = { kind: "local" };
  await refresh();
  act(() => {
    followMovedComputer({
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
      destination: { kind: "local" },
      targetEnvironmentId: null,
      commitGeneration: 6,
      act: store.getState().startMove(WINDOW_HOST_ID),
    });
  });
  expect(store.getState().pick?.kind).toBe("local");
  members.set(PERSONAL_ENV, []);
  await refresh();
  await act(async () => {
    machine.restart?.resolve();
    await machine.restart?.promise;
  });
  await waitFor(() => expect(store.getState().pick?.kind).toBe("local"));
  await showsMac("after Local");
  expectNoDeadEnd();
});
