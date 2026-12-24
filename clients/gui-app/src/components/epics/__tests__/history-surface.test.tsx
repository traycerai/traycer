import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

interface HistoryRouteMatch {
  readonly search: Readonly<Record<string, string>>;
  readonly loaderData: { readonly historyNowMs: number };
}

interface RouterLocation {
  readonly state: Readonly<Record<string, unknown>>;
}

const testState = vi.hoisted<{
  match: HistoryRouteMatch | null;
  selectedMatch: HistoryRouteMatch | null;
  selectedMatchResult: unknown;
  locationState: Readonly<Record<string, unknown>>;
}>(() => ({
  match: {
    search: { historyQuery: "api" },
    loaderData: { historyNowMs: 123 },
  },
  selectedMatch: null,
  selectedMatchResult: undefined,
  locationState: {},
}));

vi.mock("@tanstack/react-router", () => ({
  useMatch: ({
    select,
    structuralSharing,
  }: {
    select: (match: HistoryRouteMatch) => unknown;
    structuralSharing?: boolean;
  }) => {
    if (testState.match === null) return undefined;
    if (structuralSharing && testState.selectedMatch === testState.match) {
      return testState.selectedMatchResult;
    }
    const selected = select(testState.match);
    testState.selectedMatch = testState.match;
    testState.selectedMatchResult = selected;
    return selected;
  },
  useRouterState: ({
    select,
  }: {
    select: (state: { readonly location: RouterLocation }) => unknown;
  }) => select({ location: { state: testState.locationState } }),
}));

vi.mock("@/components/epics/epics-list-panel", () => ({
  EpicsListPanel: (props: {
    readonly historyNowMs: number | null;
    readonly routeSearch: { readonly query: string } | null;
  }) => (
    <div
      data-history-now={String(props.historyNowMs)}
      data-history-query={props.routeSearch?.query ?? ""}
      data-testid="history-list-probe"
    >
      {props.routeSearch?.query ?? ""}
    </div>
  ),
}));

import { HistorySurface } from "@/components/epics/history-surface";

describe("<HistorySurface />", () => {
  afterEach(() => {
    cleanup();
    testState.match = {
      search: { historyQuery: "api" },
      loaderData: { historyNowMs: 123 },
    };
    testState.selectedMatch = null;
    testState.selectedMatchResult = undefined;
    testState.locationState = {};
  });

  it("preserves the canonical History route filters and loader clock", () => {
    const view = render(<HistorySurface />);

    const probe = screen.getByTestId("history-list-probe");
    expect(probe.dataset.historyQuery).toBe("api");
    expect(probe.dataset.historyNow).toBe("123");

    testState.match = null;
    view.rerender(<HistorySurface />);

    expect(probe.dataset.historyQuery).toBe("api");
    expect(probe.dataset.historyNow).toBe("123");
  });

  it("does not render the outgoing query once the active History location is stale", () => {
    testState.match = {
      search: { historyQuery: "outgoing search" },
      loaderData: { historyNowMs: 123 },
    };
    testState.locationState = {};

    const view = render(<HistorySurface />);
    expect(view.getByTestId("history-surface")).not.toBeNull();
    expect(view.getByTestId("history-list-probe").textContent).toContain(
      "outgoing search",
    );
    expect(view.getByText("outgoing search")).not.toBeNull();

    testState.locationState = { historySearchScope: "previous-scope" };
    view.rerender(<HistorySurface />);

    expect(view.queryByTestId("history-surface")).toBeNull();
    expect(view.queryByTestId("history-list-probe")).toBeNull();
    expect(view.queryByText("outgoing search")).toBeNull();
  });
});
