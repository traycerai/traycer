/** The artifact panel's open search across a hold of the task's index. */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useCallback, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { useArtifactSearchAvailable } from "../artifact-search-availability";
import { ArtifactPanelSearchShell } from "../epic-sidebar-artifact-search";

// One response object for every render, as the query cache answers.
const searchAnswer = vi.hoisted(() => ({
  outcome: "ready" as const,
  results: [],
  truncated: false,
}));
vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: () => ({
    computerNeeded: false,
    isSuccess: true,
    isError: false,
    isFetching: false,
    data: searchAnswer,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-held-search";
const TAB_ID = "tab-held-search";

let rig: IndexLaneRig;

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function HeaderSlot(): ReactNode {
  const register = usePanelHeaderSearchStore((s) => s.registerSearchSlot);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (element !== null) register(TAB_ID, "artifacts", element);
    },
    [register],
  );
  return <div ref={setRef} />;
}

function Availability(): ReactNode {
  return (
    <span data-testid="search-available">
      {useArtifactSearchAvailable() ? "yes" : "no"}
    </span>
  );
}

function resetSearchStore(): void {
  usePanelHeaderSearchStore.setState({
    openBySurfaceKey: {},
    queryBySurfaceKey: {},
    slotBySurfaceKey: {},
  });
}

/** Opens the panel's search and types `needle` into it. */
async function openSearchWithQuery(): Promise<HTMLInputElement> {
  render(
    <WhenTaskOpen>
      <HeaderSlot />
      <Availability />
      <ArtifactPanelSearchShell epicId={EPIC_ID} tabId={TAB_ID}>
        {null}
      </ArtifactPanelSearchShell>
    </WhenTaskOpen>,
    { wrapper: rig.Wrapper },
  );
  await waitFor(() =>
    expect(screen.getByTestId("search-available").textContent).toBe("yes"),
  );
  act(() => {
    usePanelHeaderSearchStore.getState().openSearch(TAB_ID, "artifacts", "");
  });
  const input =
    await screen.findByLabelText<HTMLInputElement>("Search artifacts");
  fireEvent.change(input, { target: { value: "needle" } });
  return input;
}

beforeEach(() => {
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  rig.lane.upsert([entryOf("spec-a", { title: "A" })]);
  resetSearchStore();
});

afterEach(() => {
  cleanup();
  resetSearchStore();
  disposeIndexLaneRig();
});

describe("the artifact panel's search across a hold of the task's index", () => {
  it("keeps the same input with its text through the hold and after it", async () => {
    const input = await openSearchWithQuery();
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("needle");

    act(() => rig.lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();

    expect(screen.queryByLabelText("Search artifacts")).toBe(input);
    expect(input.value).toBe("needle");

    act(() => rig.lane.setIndexConfirmed(true));

    expect(screen.queryByLabelText("Search artifacts")).toBe(input);
    expect(input.value).toBe("needle");
  });
});
