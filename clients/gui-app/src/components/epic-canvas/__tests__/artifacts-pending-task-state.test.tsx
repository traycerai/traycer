/**
 * The artifact lists of a task whose worker has selected `state2Index1` but
 * whose index lane has no standing session yet, with the app's task-selected
 * state mode on: that projection carries no artifact rows, so neither the
 * desktop panel nor the phone list may read it as an empty task.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { EpicLeftPanelSlots } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import type { ArtifactSearchResults } from "@/components/epic-canvas/sidebar/use-artifact-search-results";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

vi.mock(
  "@traycer-clients/shared/host-transport/served-stream-majors",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/served-stream-majors")
    >()),
    TASK_STATE_SELECTION_SUPPORTED: true,
  }),
);

const INACTIVE_SEARCH: ArtifactSearchResults = {
  searchActive: false,
  scopeNotice: null,
  results: [],
  response: null,
  computerNeeded: false,
  isUnsupported: false,
  isError: false,
  isFetching: false,
  refetch: () => {},
};
vi.mock(
  "@/components/epic-canvas/sidebar/use-artifact-search-results",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useArtifactSearchResults: (): ArtifactSearchResults => INACTIVE_SEARCH,
  }),
);
vi.mock("@/components/epic-canvas/mobile/use-switcher-activate", () => ({
  useSwitcherActivate: () => (): void => undefined,
}));
vi.mock(
  "@/components/epic-canvas/mobile/switcher-create-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/mobile/switcher-create-actions")
    >()),
    SwitcherNewArtifactMenu: () => (
      <button type="button" data-testid="new-artifact-action" />
    ),
  }),
);
vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-node-mutations")
    >();
  return {
    ...actual,
    useEpicDeleteArtifact: () => ({ mutate: vi.fn(), isPending: false }),
    useEpicRenameArtifact: () => ({ mutate: vi.fn(), isPending: false }),
  };
});
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

const EPIC_ID = "epic-pending-task-state";
const TAB_ID = "tab-pending-task-state";
const EMPTY_COPY = "No artifacts yet.";

let handle: OpenedStoreForTest | null = null;

function select(pair: "state1" | "state2Index1"): void {
  if (handle === null) throw new Error("no store");
  act(() =>
    handle?.store.setState({
      snapshotLoaded: true,
      installedArm: "lanes",
      artifactRecordMode: {
        pair,
        authorityEpoch: "epoch-1",
        replicaGeneration: 1,
        cycle: 1,
      },
    }),
  );
}

function withProviders(children: ReactNode): ReactNode {
  if (handle === null) throw new Error("no store");
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <SidebarProvider>
          <EpicSessionContext.Provider value={handle}>
            {children}
          </EpicSessionContext.Provider>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function mountDesktop(): void {
  render(
    withProviders(
      <EpicLeftPanelSlots epicId={EPIC_ID} panelId="artifacts">
        {(panel) => <panel.Body epicId={EPIC_ID} tabId={TAB_ID} />}
      </EpicLeftPanelSlots>,
    ),
  );
}

function mountPhone(): void {
  render(
    withProviders(
      <SwitcherArtifactsList
        epicId={EPIC_ID}
        tabId={TAB_ID}
        onClose={() => undefined}
      />,
    ),
  );
}

beforeEach(() => {
  handle = openSeededArtifactStore(EPIC_ID, [], null);
});

afterEach(() => {
  cleanup();
  handle?.dispose();
  handle = null;
});

describe("the desktop Artifacts panel while the indexed task has no index session", () => {
  it("shows its artifacts skeleton and not the empty task's copy", () => {
    select("state2Index1");
    mountDesktop();

    expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    expect(screen.queryByText(EMPTY_COPY)).toBeNull();
  });

  it("shows the projected tree once the worker selects the pair that carries the rows", () => {
    select("state2Index1");
    render(
      withProviders(
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <EpicLeftPanelSlots epicId={EPIC_ID} panelId="artifacts">
            {(panel) => <panel.Body epicId={EPIC_ID} tabId={TAB_ID} />}
          </EpicLeftPanelSlots>
        </SnapshotLoadingProvider>,
      ),
    );
    expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();

    select("state1");

    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(screen.getByText(EMPTY_COPY)).toBeTruthy();
  });
});

describe("the phone Artifacts list while the indexed task has no index session", () => {
  it("shows Loading artifacts… and not the empty task's copy", () => {
    select("state2Index1");
    mountPhone();

    expect(screen.getByTestId("switcher-artifact-index-loading")).toBeTruthy();
    expect(screen.getByText("Loading artifacts…")).toBeTruthy();
    expect(screen.queryByText(EMPTY_COPY)).toBeNull();
  });

  it("shows the projected list once the worker selects the pair that carries the rows", () => {
    select("state2Index1");
    mountPhone();
    expect(screen.getByTestId("switcher-artifact-index-loading")).toBeTruthy();

    select("state1");

    expect(screen.queryByTestId("switcher-artifact-index-loading")).toBeNull();
    expect(screen.getByText(EMPTY_COPY)).toBeTruthy();
  });
});
