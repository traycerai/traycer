import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { it, expect, vi } from "vitest";
import {
  useTeamComputerClaim,
  useClaimPlacement,
} from "@/hooks/auth/use-team-computers";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  machine,
  mountShell,
  savePersonalChoice,
  findSettingsElement,
} from "./hosts-moved-computer-fixture";
import {
  WINDOW_HOST_ID,
  OTHER_HOST_ID,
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
  claim.unmount();
  return {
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
