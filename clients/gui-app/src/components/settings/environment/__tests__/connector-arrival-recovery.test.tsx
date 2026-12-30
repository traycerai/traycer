import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { rereadMountedQueries } from "@/lib/host/reread-mounted-queries";
import { responseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { settled } from "./environment-connectors-plain-row-support";
import {
  capturePolls,
  pollTools,
  openColdCommand,
  remoteTimeout,
  watchTimedOutCommand,
  codexSnapshot,
} from "./connector-arrival-test-support";

const localTimeout = responseTimeoutMessage(30_000);

it.each([
  ["arrival", localTimeout, 0],
  ["Retry", localTimeout, 0],
  ["arrival", remoteTimeout, 0],
  ["Retry", remoteTimeout, 0],
  ["arrival", localTimeout, 1],
  ["Retry", remoteTimeout, 1],
] as const)(
  "observes cold completion after %s (%s, %i failed snapshots) without another force",
  async (step, timeout, failures) => {
    const ticks = capturePolls();
    const {
      cold,
      ready,
      pending,
      hostServers,
      discoverServer,
      harness,
      recovery,
    } = await openColdCommand(step === "Retry" ? "failed" : "cold");
    if (step === "Retry") {
      await settled(harness);
      await setupConnectorUser().click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() => expect(discoverServer).toHaveBeenCalledTimes(2));
    }
    hostServers[0] = { ...cold, discoveryPending: true };
    recovery.failures = failures;
    act(() => pending.reject(new Error(timeout)));
    await settled(harness);
    if (failures) await pollTools(ticks, harness);
    hostServers[0] = ready;
    await pollTools(ticks, harness);
    expect(await screen.findByText("Fetch")).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledTimes(step === "Retry" ? 2 : 1);
  },
);

it("observes a queued 35 s discovery after the older command takes 40 s", async () => {
  const { hostServers, cold, ready, pollAt, ticks, discoverServer } =
    await watchTimedOutCommand("running");
  // The older attempt has failed and the host is running the queued force.
  hostServers[0] = {
    ...cold,
    status: "error",
    statusDetail: "Timed out",
    discoveryPending: true,
  };
  await pollAt(40);
  await pollAt(61);
  expect(screen.getByText("Connecting…")).toBeTruthy();
  hostServers[0] = ready;
  await pollAt(75);
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(discoverServer).toHaveBeenCalledOnce();
  expect(ticks.size).toBe(0);
});

it.each(["third tick", "Try again", "provider event", "show"])(
  "resumes the same pending listing after two failed reads and %s",
  async (via) => {
    const {
      hostServers,
      ready,
      recovery,
      harness,
      ticks,
      pollAt,
      clock,
      arrival,
      discoverServer,
    } = await watchTimedOutCommand("cold");
    recovery.failures = 2;
    await pollAt(31);
    await screen.findByRole("button", { name: "Try again" });
    await pollAt(32);
    expect(recovery.reads).toBe(2);
    if (via === "third tick") {
      hostServers[0] = ready;
      await pollAt(33);
      expect(recovery.reads).toBe(3);
      expect(await screen.findByText("Fetch")).toBeTruthy();
      expect(discoverServer).toHaveBeenCalledOnce();
      expect(ticks.size).toBe(0);
      return;
    }
    clock.mockReturnValue(arrival + 35_000);
    if (via === "show") {
      setDesktopWindowOnScreen(false);
      setDesktopWindowOnScreen(true);
    } else if (via === "Try again")
      await setupConnectorUser().click(
        await screen.findByRole("button", { name: "Try again" }),
      );
    else
      await act(() => rereadMountedQueries(harness.queryClient, codexSnapshot));
    await settled(harness);
    expect(await screen.findByText("Connecting…")).toBeTruthy();
    await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
    hostServers[0] = ready;
    await pollAt(45);
    expect(await screen.findByText("Fetch")).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledOnce();
    expect(ticks.size).toBe(0);
  },
);

it("stops and enables Retry when the host finishes with a failure", async () => {
  const { hostServers, cold, ticks, pollAt } =
    await watchTimedOutCommand("cold");
  await pollAt(31);
  hostServers[0] = { ...cold, status: "error", statusDetail: "Timed out" };
  await pollAt(60);
  await waitFor(() => expect(ticks.size).toBe(0));
  expect(
    (await screen.findByRole("button", { name: "Retry" })).hasAttribute(
      "disabled",
    ),
  ).toBe(false);
});

it("keeps the failed list warning and invalidation when discovery times out", async () => {
  const ticks = capturePolls();
  const { harness, recovery, pending, ready, hostServers } =
    await openColdCommand("cold");
  const { queryClient } = harness;
  recovery.failures = 1;
  await act(() => rereadMountedQueries(queryClient, codexSnapshot));
  const warning = "Couldn't read the tools";
  expect(await screen.findByText(warning)).toBeTruthy();
  const error = queryClient.getQueryState(codexSnapshot)?.error;
  expect(error).toBeInstanceOf(Error);

  act(() => pending.reject(new Error(remoteTimeout)));
  await settled(harness);
  await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
  expect.soft(screen.queryByText(warning)).toBeTruthy();
  expect.soft(queryClient.getQueryState(codexSnapshot)).toMatchObject({
    isInvalidated: true,
    data: { refreshError: error },
  });
  expect(recovery.reads).toBe(1);

  hostServers[0] = ready;
  await pollTools(ticks, harness);
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(screen.queryByText(warning)).toBeNull();
});
