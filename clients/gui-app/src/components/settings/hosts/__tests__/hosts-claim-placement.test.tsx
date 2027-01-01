import { useDeregisterHostFromAccount } from "@/hooks/auth/use-deregister-host-mutation";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { TEST_TEAM_A_ID } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { it, expect, vi } from "vitest";
import {
  useTeamComputerClaim,
  useClaimPlacement,
  useClaimPlacementRead,
} from "@/hooks/auth/use-team-computers";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  reload,
  machine,
  members,
  MAC_NAME,
  saveTeamPick,
  showsMac,
  mountShell,
  savePersonalChoice,
  findSettingsElement,
} from "./hosts-moved-computer-fixture";
import {
  WINDOW_HOST_ID,
  OTHER_HOST_ID,
  deferred,
  PERSONAL_ENV,
  TEAM_ID,
  watchPage,
  OTHER_HOST_NAME,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => WINDOW_HOST_ID,
}));
it("offers only a real cancellation on the claiming computer with another host registered", async () => {
  machine.place = { kind: "local" };
  const { tree, harness } = mountShell(undefined);
  savePersonalChoice(null, [OTHER_HOST_ID], false);
  const cloud = harness.auth.environmentCloud();
  const cancelled: unknown[] = [];
  harness.auth.environmentCloud = () => ({
    ...cloud,
    transport: async (req) => {
      if (req.url.endsWith("/team-release/join"))
        return {
          status: 200,
          text: JSON.stringify({
            state: cancelled.length ? "local" : "wanted",
            generation: 8,
          }),
        };
      if (req.url.endsWith("/team-release/keep-local")) {
        cancelled.push(req.body);
        return {
          status: 200,
          text: JSON.stringify({ state: "local", generation: 8 }),
        };
      }
      return cloud.transport(req);
    },
  });
  render(tree());
  fireEvent.click(
    await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
  );
  const keep = await screen.findByRole("button", { name: "Keep it local" });
  expect(screen.queryByTestId("local-upgrade-card")).toBeNull();
  fireEvent.click(keep);
  await screen.findByTestId("local-upgrade-card");
  expect(cancelled).toEqual([{ generation: 8 }]);
});

async function claimBeforePlacement() {
  machine.place = { kind: "local" };
  const { tree, harness } = mountShell(undefined);
  savePersonalChoice(null, [OTHER_HOST_ID], false);
  const cloud = harness.auth.environmentCloud();
  let next = { status: 404, text: "" };
  const read = vi.fn(() => next);
  harness.auth.environmentCloud = () => ({
    ...cloud,
    transport: async (req) => {
      if (req.url.endsWith("/team-release/join")) return read();
      if (req.method === "POST" && req.url.endsWith("/team-release"))
        return { status: 204, text: "" };
      return cloud.transport(req);
    },
  });
  const claim = renderHook(() => useTeamComputerClaim("env-a", undefined), {
    wrapper: harness.Wrapper,
  });
  await waitFor(() => expect(claim.result.current).toBeTruthy());
  await act(async () => {
    await claim.result.current.mutateAsync({
      hostId: WINDOW_HOST_ID,
      personalAt: 7,
    });
  });
  return {
    claim,
    harness,
    tree,
    read,
    placement: () =>
      renderHook(() => useClaimPlacement(WINDOW_HOST_ID), {
        wrapper: harness.Wrapper,
      }),
    answer: (status: number, body: object | null) => {
      next = { status, text: JSON.stringify(body) };
    },
    refresh: async () => {
      await act(async () => {
        await harness.queryClient.refetchQueries({
          queryKey: ["auth", "claim-placement"],
        });
      });
    },
  };
}

const wanted = { state: "wanted", generation: 8 };

it("remembers Local while the first placement read is still in flight", async () => {
  const { harness } = mountShell(undefined);
  const cloud = harness.auth.environmentCloud();
  const started = deferred();
  const release = deferred();
  let response: "held" | "unknown" | "current" = "held";
  harness.auth.environmentCloud = () => ({
    ...cloud,
    transport: async (req) => {
      if (!req.url.endsWith("/team-release/join")) return cloud.transport(req);
      if (response === "held") {
        started.resolve();
        await release.promise;
        return {
          status: 200,
          text: JSON.stringify({ state: "personal", generation: 25 }),
        };
      }
      if (response === "unknown") return { status: 404, text: "" };
      return {
        status: 200,
        text: JSON.stringify({ state: "wanted", generation: 26 }),
      };
    },
  });
  const open = () =>
    renderHook(() => useClaimPlacementRead(WINDOW_HOST_ID, true), {
      wrapper: harness.Wrapper,
    });
  const first = open();
  await started.promise;
  act(() =>
    followMovedComputer({
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
      destination: { kind: "local" },
      targetEnvironmentId: null,
      act: useSettingsEnvironmentPickStore.getState().startMove(WINDOW_HOST_ID),
      commitGeneration: 26,
    }),
  );
  release.resolve();
  await waitFor(() => expect(first.result.current.isFetching).toBe(false));
  first.unmount();
  act(() => {
    useSettingsEnvironmentPickStore.getState().startFollow();
  });
  response = "unknown";
  const reopened = open();
  await waitFor(() =>
    expect(reopened.result.current.isFetchedAfterMount).toBe(true),
  );
  expect(reopened.result.current.data).toBeNull();
  response = "current";
  await act(async () => {
    await reopened.result.current.refetch();
  });
  await waitFor(() =>
    expect(reopened.result.current.data).toEqual({
      state: "wanted",
      generation: 26,
    }),
  );
});

it("retires the claim after a confirmed team move even if a stale answer arrives on reopen", async () => {
  const { placement, answer, refresh } = await claimBeforePlacement();
  const page = placement();
  await waitFor(() => expect(page.result.current.placement).toEqual(wanted));
  act(() =>
    followMovedComputer({
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
      destination: { kind: "team" },
      targetEnvironmentId: TEAM_ID,
      act: useSettingsEnvironmentPickStore.getState().startMove(WINDOW_HOST_ID),
      commitGeneration: 9,
    }),
  );
  await waitFor(() => expect(page.result.current.placement).toBeNull());
  page.unmount();
  act(() => {
    useSettingsEnvironmentPickStore.getState().startFollow();
  });
  answer(200, wanted);
  const reopened = placement();
  await waitFor(() => expect(reopened.result.current).toBeTruthy());
  await refresh();
  expect(reopened.result.current.placement).toBeNull();
});

it("replaces an earlier pending claim on a new Personal claim and ends it on a Local claim", async () => {
  const { placement, claim, harness, refresh } = await claimBeforePlacement();
  const page = placement();
  await waitFor(() => expect(page.result.current.placement).toEqual(wanted));
  await act(async () => {
    await claim.result.current.mutateAsync({
      hostId: WINDOW_HOST_ID,
      personalAt: 10,
    });
  });
  await waitFor(() =>
    expect(page.result.current.placement).toEqual({
      state: "wanted",
      generation: 11,
    }),
  );
  harness.auth.releaseTeamComputer = () => Promise.resolve({ kind: "ok" });
  await act(async () => {
    await claim.result.current.mutateAsync(WINDOW_HOST_ID);
  });
  await refresh();
  await waitFor(() => expect(page.result.current.placement).toBeNull());
});

it("drops the old claim on removal even if the same computer registers again", async () => {
  const { placement, harness, refresh } = await claimBeforePlacement();
  const page = placement();
  await waitFor(() => expect(page.result.current.placement).toEqual(wanted));
  page.unmount();
  harness.auth.deregisterHostFromAccount = () =>
    Promise.resolve({ kind: "ok" });
  const remove = renderHook(
    () => useDeregisterHostFromAccount(WINDOW_HOST_ID),
    { wrapper: harness.Wrapper },
  );
  await waitFor(() => expect(remove.result.current).toBeTruthy());
  await act(async () => {
    await remove.result.current.mutateAsync();
  });
  const reopened = placement();
  await waitFor(() => expect(reopened.result.current).toBeTruthy());
  await refresh();
  await waitFor(() => expect(reopened.result.current.placement).toBeNull());
});

it("restores the saved computer after a reload without restoring an unverified claim", async () => {
  const { tree, harness, read, placement, refresh } =
    await claimBeforePlacement();
  render(tree());
  fireEvent.click(
    await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
  );
  await screen.findByRole("button", { name: "Keep it local" });
  read.mockClear();
  reload(tree, () => harness.queryClient.clear());
  await waitFor(() => expect(read).toHaveBeenCalled());
  const reopened = placement();
  await waitFor(() => expect(reopened.result.current).toBeTruthy());
  await refresh();
  await waitFor(() => expect(reopened.result.current.placement).toBeNull());
  expect(screen.queryByRole("button", { name: "Keep it local" })).toBeNull();
});

it("shows Keep it local after the claim even when the first placement read hits an older server and polls again", async () => {
  const { tree, read } = await claimBeforePlacement();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    render(tree());
    fireEvent.click(
      await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
    );
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(
      screen.getByText("Joins Personal when it's back online"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep it local" })).toBeTruthy();
    expect(screen.queryByTestId("local-upgrade-card")).toBeNull();
    read.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(read).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("retains the claim across a failed placement read and reopening Settings", async () => {
  const { placement, answer, refresh } = await claimBeforePlacement();
  answer(503, null);
  const first = placement();
  await waitFor(() => expect(first.result.current).toBeTruthy());
  await refresh();
  first.unmount();
  const reopened = placement();
  await waitFor(() => expect(reopened.result.current).toBeTruthy());
  await refresh();
  expect(reopened.result.current.placement).toEqual(wanted);
});

it("ignores an old Local answer until the claimed computer is bound to Personal", async () => {
  const { placement, answer, refresh } = await claimBeforePlacement();
  answer(200, { state: "local", generation: 7 });
  const page = placement();
  await waitFor(() => expect(page.result.current).toBeTruthy());
  await refresh();
  expect(page.result.current.placement).toEqual(wanted);
  const joined = { state: "personal", generation: 9 };
  answer(200, joined);
  await refresh();
  await waitFor(() => expect(page.result.current.placement).toEqual(joined));
});

it("does not show the claimant's pending join under a different account", async () => {
  const { placement, refresh } = await claimBeforePlacement();
  const page = placement();
  await waitFor(() => expect(page.result.current).toBeTruthy());
  await refresh();
  expect(page.result.current.placement).toEqual(wanted);
  act(() =>
    useAuthStore.setState({
      contextMetadata: { userId: "other", username: "other" },
    }),
  );
  await refresh();
  await waitFor(() => expect(page.result.current.placement).toBeNull());
});

vi.mock("@/components/settings/team/claim-running-chats", () => ({
  useClaimRunningChats: () => ({ kind: "counted", chats: 0 }),
}));

it.each(["personal", "refused"] as const)(
  "shows the confirmed claim through a missing list row, Local and %s",
  async (outcome) => {
    let generation = 23;
    const { tree, harness, refresh, readPlacement } = mountShell(
      () => generation,
    );
    saveTeamPick();
    const cloud = harness.auth.environmentCloud();
    harness.auth.currentAuthEra = () => ({
      identity: "user-me",
      credentialGeneration: 1,
    });
    harness.auth.readHostOwnership = (hostId) =>
      Promise.resolve({
        kind: "ok",
        host: {
          hostId,
          kind: "personal",
          sharingGeneration: generation,
          environmentId: generation === 23 ? TEAM_ID : null,
          owner:
            generation === 23
              ? { kind: "team", id: TEST_TEAM_A_ID, name: "Team T" }
              : { kind: "user", id: "user-me" },
        },
      });
    const join = deferred();
    const restart = deferred();
    harness.auth.environmentCloud = () => ({
      ...cloud,
      transport: async (req) => {
        if (req.url.includes("/team-release?"))
          return { status: 200, text: JSON.stringify({ personalAt: 23 }) };
        if (req.url.endsWith("/team-release/join")) {
          await join.promise;
          if (generation === 26) return { status: 404, text: "" };
          return {
            status: 200,
            text: JSON.stringify({ state: outcome, generation }),
          };
        }
        if (req.method === "POST" && req.url.endsWith("/team-release")) {
          machine.restart = restart;
          members.set(TEAM_ID, []);
          generation = 24;
          return { status: 204, text: "" };
        }
        return cloud.transport(req);
      },
    });
    render(tree());
    await showsMac("team");
    fireEvent.click(
      await screen.findByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog", { name: /^Claim /u });
    await within(dialog).findByRole("radio", {
      name: "Personal",
      checked: true,
    });
    const frames = watchPage();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("radio", { name: "Personal" })).toBeNull(),
    );
    await refresh();
    expect(frames.notices()).toEqual([]);
    expect(await screen.findByText("Moving to Personal")).toBeTruthy();
    expect(
      screen.getByText("Getting your accounts, connectors and variables."),
    ).toBeTruthy();

    machine.place = { kind: "local" };
    restart.resolve();
    await readPlacement();
    expect(screen.getByText("Moving to Personal")).toBeTruthy();
    if (outcome === "personal") {
      generation = 25;
      members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID]);
      machine.place = { kind: "personal" };
    }
    join.resolve();
    await readPlacement();
    if (outcome === "personal") {
      await showsMac("in Personal");
      await screen.findAllByText("From Personal");
      generation = 26;
      machine.place = { kind: "local" };
      members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
      act(() =>
        followMovedComputer({
          hostId: WINDOW_HOST_ID,
          hostName: MAC_NAME,
          destination: { kind: "local" },
          targetEnvironmentId: null,
          act: useSettingsEnvironmentPickStore
            .getState()
            .startMove(WINDOW_HOST_ID),
          commitGeneration: generation,
        }),
      );
      await readPlacement();
      await showsMac("back in Local");
      expect(useSettingsEnvironmentPickStore.getState().pick?.kind).toBe(
        "local",
      );
      expect(
        within(screen.getByTestId("host-settings-source")).getByText("Local"),
      ).toBeTruthy();
    } else {
      await screen.findByText(/couldn't join Personal/);
      await screen.findByRole("button", { name: "Move to Personal…" });
    }
    expect(screen.queryByText("Moving to Personal")).toBeNull();
    expect(frames.notices()).toEqual([]);
    expect(frames.hostNames()).not.toContain(OTHER_HOST_NAME);
  },
);
