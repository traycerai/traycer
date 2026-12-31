import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  MockRunnerHost,
  MockTraycerCli,
} from "@traycer-clients/shared/host-client/mock/mock-runner-host";

import { BootstrapLogDisclosure } from "@/components/local-host-loading";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useHostBootDetailsStore } from "@/stores/host/host-boot-details-store";

function buildHost(traycerCli: MockTraycerCli | undefined): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli,
  });
}

function buildQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function mountDisclosure(host: MockRunnerHost): void {
  render(
    <QueryClientProvider client={buildQueryClient()}>
      <RunnerHostProvider runnerHost={host}>
        <BootstrapLogDisclosure onConfigureShell={() => undefined} />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

describe("<BootstrapLogDisclosure />", () => {
  afterEach(() => {
    cleanup();
    useHostBootDetailsStore.getState().reset();
  });

  it("keeps an OPEN details disclosure across a surface hand-off", () => {
    // The gate's failure card and the narrator's are different React trees.
    // Unmounted entirely between the two: a re-render would pass on component
    // state too.
    const host = buildHost(new MockTraycerCli());

    mountDisclosure(host);
    fireEvent.click(screen.getByTestId("local-host-loading-toggle-details"));
    expect(
      screen.getByTestId("local-host-loading-toggle-details").textContent,
    ).toContain("Hide details");

    cleanup();
    mountDisclosure(host);

    expect(
      screen.getByTestId("local-host-loading-toggle-details").textContent,
    ).toContain("Hide details");
    expect(
      screen
        .getByTestId("local-host-loading-toggle-details")
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("does NOT carry an open disclosure into a fresh launch", () => {
    // The other side of the same decision: the flag is session state, not a
    // preference. Nothing persists it, so a store that started life expanded
    // would be greeting every cold start with a log tail nobody opened.
    expect(useHostBootDetailsStore.getState().open).toBe(false);
  });

  it("offers the bootstrap log only on a shell that has the CLI", () => {
    mountDisclosure(buildHost(undefined));
    expect(
      screen.queryByTestId("local-host-loading-toggle-details"),
    ).toBeNull();

    cleanup();
    mountDisclosure(buildHost(new MockTraycerCli()));
    expect(
      screen.queryByTestId("local-host-loading-toggle-details"),
    ).not.toBeNull();
  });

  // Keep the closed region mounted under `hidden` so `aria-controls` resolves
  // before the first click. `aria-expanded` alone cannot identify the region.
  it("names its region with an aria-controls that resolves both closed and open", () => {
    mountDisclosure(buildHost(new MockTraycerCli()));

    const toggle = screen.getByTestId("local-host-loading-toggle-details");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const regionId = toggle.getAttribute("aria-controls");
    // Non-empty before it is resolved: `getElementById("")` returns null, so a
    // missing attribute and a blank one would both fail the lookup below for
    // the wrong reason and read as the same defect.
    expect(regionId).not.toBeNull();
    expect(regionId).not.toBe("");
    expect(document.getElementById(String(regionId))).not.toBeNull();

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // A new id on remount would break the reference already published.
    expect(toggle.getAttribute("aria-controls")).toBe(regionId);
    const region = document.getElementById(String(regionId));
    // Check the static settings action inside the region. The log tail
    // depends on the timing of the status query.
    expect(
      region?.contains(screen.getByTestId("local-host-open-shell-settings")),
    ).toBe(true);
  });
});
