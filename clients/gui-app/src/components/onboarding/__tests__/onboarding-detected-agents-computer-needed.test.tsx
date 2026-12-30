/**
 * The tour's "Choose your agents" with no computer to read providers from:
 * on Traycer cloud it offers a sandbox and a computer; with no host bound and
 * nothing serving, it keeps its plain line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { OnboardingDetectedAgents } from "@/components/onboarding/onboarding-detected-agents";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  mountPoolServingRuntimeWorld,
  type PoolServingRuntimeWorld,
} from "@/lib/host/test-support/pool-serving-runtime-world";
import { setWebApp } from "@/lib/mobile-app";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

let world: PoolServingRuntimeWorld | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  world?.dispose();
  world = null;
  vi.useRealTimers();
  setWebApp(false);
  useAddHostDialogStore.getState().closeDialog();
  useOnboardingTourOpenStore.setState({ open: false });
});

async function renderAgentsAct(): Promise<void> {
  if (world === null) throw new Error("the runtime world is not mounted");
  const { Wrapper } = world;
  const rootRoute = createRootRoute();
  const route = createRoute({
    path: "/",
    getParentRoute: () => rootRoute,
    component: OnboardingDetectedAgents,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <Wrapper>
        <RouterProvider router={router} />
      </Wrapper>
    </RunnerHostProvider>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
}

describe("tour Choose your agents with no computer", () => {
  it("on Traycer cloud offers a sandbox and a computer, not the connect-a-device line", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    world = await mountPoolServingRuntimeWorld({});
    await renderAgentsAct();

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("Connect a device to check your accounts"),
    ).toBeNull();
  });

  it("off Traycer cloud with no host bound keeps the connect-a-device line", async () => {
    world = await mountPoolServingRuntimeWorld({});
    await renderAgentsAct();

    expect(
      screen.getByText("Connect a device to check your accounts"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
  });
});

describe("tour Choose your agents for a person with no computer at all", () => {
  it("sends them to the message box for a sandbox and offers only a computer", async () => {
    setWebApp(true);
    mountTestSelectionAuthority({ hosts: [] });
    world = await mountPoolServingRuntimeWorld({});
    await renderAgentsAct();

    expect(
      screen.getByText(
        "Start a sandbox from the message box. You see its price first.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();

    useOnboardingTourOpenStore.setState({ open: true });
    fireEvent.click(screen.getByRole("button", { name: "Connect a computer" }));

    expect(useAddHostDialogStore.getState().open).toBe(true);
  });
});
