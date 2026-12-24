/**
 * The team sign-in dialog opened with no target computer while Traycer cloud
 * serves and no computer does: it offers a computer instead of "This computer
 * can't sign in", and nothing is sent to sign in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { TeamProfileLoginDialog } from "@/components/settings/environment/team-profile-login-dialog";
import {
  mountPoolServingRuntimeWorld,
  type PoolServingRuntimeWorld,
} from "@/lib/host/test-support/pool-serving-runtime-world";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

// The team's name comes from the account's environment directory, read through
// the shell rather than a computer; only its answer matters here.
vi.mock("@/components/settings/environment/team-pick-label", () => ({
  usePickedTeamLabel: (): string => "Acme",
}));

let world: PoolServingRuntimeWorld | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  world?.dispose();
  world = null;
  vi.useRealTimers();
});

describe("team sign-in dialog on Traycer cloud with no computer", () => {
  it("shows one Connect a computer and not the can't-sign-in sentence", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    world = await mountPoolServingRuntimeWorld({});
    const { Wrapper, messenger } = world;
    const rootRoute = createRootRoute();
    const route = createRoute({
      path: "/",
      getParentRoute: () => rootRoute,
      component: () => (
        <TeamProfileLoginDialog
          providerId="claude-code"
          profile={null}
          switchSourceProfileId={null}
          environmentId="env-a"
          targetHostId={null}
          onClose={() => undefined}
          onSelect={() => undefined}
          onAddAsNew={() => undefined}
          eligibility={null}
        />
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([route]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(
      <Wrapper>
        <RouterProvider router={router} />
      </Wrapper>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(screen.getAllByTestId("team-sign-in-computer-needed")).toHaveLength(
      1,
    );
    expect(screen.getAllByText("Connect a computer")).toHaveLength(1);
    expect(screen.queryByText(/can't sign in/)).toBeNull();
    expect(messenger.calls.map((call) => call.method)).not.toContain(
      "providers.startLogin",
    );
  });
});
