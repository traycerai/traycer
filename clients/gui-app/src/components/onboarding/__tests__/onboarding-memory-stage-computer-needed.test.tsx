/**
 * The tour's Common memory act on Traycer cloud with no computer serving and
 * no host picked: it offers a computer instead of "Can't reach No host".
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
import type { ReactNode } from "react";
import { OnboardingMemoryStage } from "@/components/onboarding/onboarding-memory-stage";
import {
  onboardingHostIsUsable,
  type OnboardingHostPicker,
} from "@/components/onboarding/onboarding-host-picker-model";
import { useOnboardingAgentMemories } from "@/components/onboarding/use-onboarding-agent-memories";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  mountPoolServingRuntimeWorld,
  type PoolServingRuntimeWorld,
} from "@/lib/host/test-support/pool-serving-runtime-world";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const NO_PICK: OnboardingHostPicker = {
  scope: hostScopeFixture({ host: null }),
  onSelectHost: () => undefined,
  hasExplicitPick: false,
  streamOnPickedHost: false,
};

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

function MemoryAct(): ReactNode {
  const memory = useOnboardingAgentMemories({
    active: true,
    hostUsable: onboardingHostIsUsable(NO_PICK),
    pickedHostId: NO_PICK.scope.hostId,
  });
  return (
    <OnboardingMemoryStage
      memory={memory}
      hostPicker={NO_PICK}
      onNotNow={() => undefined}
    />
  );
}

describe("tour Common memory on Traycer cloud with no computer", () => {
  it("shows one Connect a computer and not Can't reach No host", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    world = await mountPoolServingRuntimeWorld({});
    const { Wrapper } = world;
    const rootRoute = createRootRoute();
    const route = createRoute({
      path: "/",
      getParentRoute: () => rootRoute,
      component: MemoryAct,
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

    expect(
      screen.getAllByTestId("onboarding-memory-computer-needed"),
    ).toHaveLength(1);
    expect(screen.getAllByText("Connect a computer")).toHaveLength(1);
    expect(screen.queryByText(/Can't reach/)).toBeNull();
  });
});
