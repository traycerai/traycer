import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LandingTerminalTabRef } from "@/stores/home/landing-panel-store";
import { LandingTerminalLegacyBootstrap } from "../landing-terminal-tile";

interface TestReachability {
  readonly status: string;
  readonly hostLabel: string;
  readonly basis: string;
  readonly unavailability: string | null;
}

const testState = vi.hoisted<{ reachability: TestReachability }>(() => ({
  reachability: {
    status: "reachable",
    hostLabel: "Host A",
    basis: "directory",
    unavailability: null,
  },
}));

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => testState.reachability,
  resolvedHostLabel: (r: { status: string; hostLabel: string | null }) =>
    r.status === "checking" ? null : r.hostLabel,
}));

vi.mock("@/hooks/agent/use-terminal-tile-bootstrap", () => ({
  TerminalXtermHost: () => null,
  useTerminalTileBootstrap: () => ({
    handle: null,
    createIsError: false,
    createError: null,
    retry: () => undefined,
    hostHasSession: false,
    hostSessionExited: false,
    reportMeasuredGrid: () => undefined,
  }),
}));

vi.mock(
  "@/components/epic-canvas/renderers/terminal-grid-measure-probe",
  () => ({ TerminalGridMeasureProbe: () => null }),
);

const TAB: LandingTerminalTabRef = {
  kind: "terminal",
  instanceId: "inst-landing-term-1",
  sessionId: "landing-term-1",
  hostId: "host-a",
  cwd: "/work/repo",
  name: "shell",
  titleSource: "manual",
};

beforeEach(() => {
  testState.reachability = {
    status: "reachable",
    hostLabel: "Host A",
    basis: "directory",
    unavailability: null,
  };
});

afterEach(cleanup);

/**
 * Assert the rendered sentence. A blank skeleton can lack a spinner too.
 */
describe("<LandingTerminalTile /> S5 bounded pre-bootstrap wait", () => {
  it("keeps the terminal bound while its computer cannot be reached from this network", () => {
    testState.reachability = {
      ...testState.reachability,
      status: "unreachable",
      unavailability: "network",
    };
    render(
      <LandingTerminalLegacyBootstrap
        landingPageId="landing-1"
        tab={TAB}
        active
        panelOpen
        createEnabled={false}
        authorityEntry={null}
        onScreen
      />,
    );
    expect(
      screen.getByText(
        "Host A can't be reached from this network. This terminal stays bound to that host.",
      ),
    ).toBeTruthy();
  });
  it.each([
    ["checking", "the host"],
    ["host-starting", "Host A"],
  ] as const)(
    "names the host it is waiting on for reachability %s",
    (status, expectedNaming) => {
      testState.reachability = {
        status,
        hostLabel: "Host A",
        basis: "directory",
        unavailability: null,
      };

      // Renders the legacy bootstrap directly rather than the `<LandingTerminalTile>`
      // wrapper: the wrapper's capability switch treats a `null` authorityEntry
      // as neither "legacy" nor "capable" and falls through to the wordless
      // `<LandingTerminalWaiting />`, never reaching this suite's subject.
      // Same pattern as landing-terminal-error-retry.test.tsx.
      render(
        <LandingTerminalLegacyBootstrap
          landingPageId="landing-1"
          tab={TAB}
          active
          panelOpen
          createEnabled={false}
          authorityEntry={null}
          onScreen
        />,
      );

      const load = screen.getByTestId("landing-terminal-load");
      expect(load.textContent).toContain(expectedNaming);
    },
  );
});
