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

    // Still expanded on the surface that took over.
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

  /**
   * The disclosure toggle NAMES the region it expands, in both states.
   *
   * `aria-expanded` alone tells assistive tech that something expanded without
   * saying what, so the toggle also carries `aria-controls`. What that buys
   * depends entirely on the id RESOLVING: a dangling `aria-controls` is worse
   * than none, because it announces a control that operates nothing. The region
   * therefore stays in the DOM under `hidden` rather than unmounting, and the
   * closed state is the half of this that can silently rot - which is why it is
   * asserted first and by the same lookup the browser does.
   */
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
    // CLOSED. The state where an unmounted region would leave the id dangling.
    expect(document.getElementById(String(regionId))).not.toBeNull();

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // The SAME id, still resolving: a region that remounts under a fresh id
    // each time would satisfy a per-state lookup while breaking the reference
    // the toggle already published.
    expect(toggle.getAttribute("aria-controls")).toBe(regionId);
    const region = document.getElementById(String(regionId));
    expect(region).not.toBeNull();
    // And it is the region that actually holds the disclosed content, not an
    // empty node that happens to carry the id. Anchored on the "Configure
    // shell…" action rather than the log tail: the tail arrives with the status
    // query, so asserting through it would make this pass or fail on fetch
    // timing instead of on the reference under test.
    expect(
      region?.contains(screen.getByTestId("local-host-open-shell-settings")),
    ).toBe(true);
  });
});
