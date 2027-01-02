import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-shapes";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  createArtifactPageSession,
  type ArtifactPageAttachment,
  type ArtifactPageSource,
} from "@/stores/epics/artifact-index/artifact-page-session";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useSidebarArtifactIndexTree } from "../artifact-index-selection-context";
import { ArtifactIndexSelectionProvider } from "../artifact-index-selection-provider";
import { ArtifactIndexTreePanelBody } from "../artifact-index-tree-panel";

const rowRenders = vi.hoisted(() => new Map<string, number>());

vi.mock("@/stores/epics/canvas/canvas-selectors", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/epics/canvas/canvas-selectors")
    >();
  return {
    ...actual,
    useIsActiveEpicArtifact: (tabId: string | undefined, nodeId: string) => {
      rowRenders.set(nodeId, (rowRenders.get(nodeId) ?? 0) + 1);
      return actual.useIsActiveEpicArtifact(tabId, nodeId);
    },
  };
});

const EPIC_ID = "paged-artifact-row-renders";
const TAB_ID = "paged-sidebar";
const HOST_ID = "paging-host";
const EPOCH = "paging-epoch";
const IDS = ["row-a", "row-b", "row-c"];

let handle: OpenedStoreForTest | null = null;
let stream: ArtifactIndexSession | null = null;
let attachment: ArtifactPageAttachment | null = null;

afterEach(() => {
  cleanup();
  attachment?.close();
  attachment = null;
  stream?.dispose();
  stream = null;
  handle?.dispose();
  handle = null;
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  rowRenders.clear();
  useSidebarNodeRevealStore.setState(
    useSidebarNodeRevealStore.getInitialState(),
    true,
  );
});

function ViewportControl() {
  const sidebar = useSidebarArtifactIndexTree();
  if (sidebar === null) throw new Error("Missing sidebar viewport");
  return (
    <button
      type="button"
      onClick={() => sidebar.tree.setWindow({ start: 1, end: 3 })}
    >
      Change viewport demand
    </button>
  );
}

interface HeldReveal {
  readonly entered: PromiseWithResolvers<AbortSignal>;
  readonly release: PromiseWithResolvers<void>;
}

async function openSidebar(held: HeldReveal | null) {
  const opened = openStoreForTest({
    epicId: EPIC_ID,
    userId: "owner",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle = opened;
  const mode = {
    pair: "state2Read1" as const,
    authorityEpoch: EPOCH,
    replicaGeneration: 1,
    cycle: 1,
  };
  opened.store.setState({
    snapshotLoaded: true,
    permissionRole: "editor",
    artifactRecordMode: mode,
    artifactRecordDisplayMode: mode,
  });
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
  const index = createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: queueMicrotask,
    now: () => 0,
  });
  stream = index;
  let rows: readonly EpicIndexLevelRow[] = IDS.map((id) => ({
    row: "artifact",
    artifact: entryOf(id, { title: id, kind: "spec" }).artifact,
    childCount: 0,
  }));
  let published = 1;
  const read = vi.fn<ArtifactPageSource["read"]>(async (request, signal) => {
    if (request.reveal !== undefined && held !== null) {
      held.entered.resolve(signal);
      await held.release.promise;
    }
    return {
      authorityEpoch: EPOCH,
      revision: { published, edits: 0 },
      windows: request.windows.map(({ offset, limit, points }) => ({
        total: rows.length,
        folderCount: 0,
        rows: rows.slice(offset, offset + limit),
        points: (points ?? []).map(() => null),
      })),
      ids: request.ids.map((artifactId) => {
        const row = rows.find(
          (item) => item.row === "artifact" && item.artifact.id === artifactId,
        );
        return row?.row === "artifact"
          ? {
              artifactId,
              result: "live",
              row: {
                artifact: row.artifact,
                childCount: row.childCount,
                parent: null,
                refs: null,
              },
            }
          : { artifactId, result: "unknown" };
      }),
      ancestors: [],
      reveal:
        request.reveal === undefined
          ? null
          : {
              artifactId: request.reveal.artifactId,
              result: "found",
              steps: [{ position: { kind: "root" }, offset: 2, total: 3 }],
            },
    };
  });
  const pages = createArtifactPageSession(EPIC_ID, undefined);
  const binding = pages.attach({
    hostId: POOL_HOST_ID,
    authorityEpoch: EPOCH,
    current: () => true,
    read,
  });
  attachment = binding;
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider
          value={{ ...opened, hostId: HOST_ID, artifactPages: pages }}
        >
          <ArtifactIndexSelectionProvider
            session={{ ...index, pages }}
            tabId={TAB_ID}
          >
            <ArtifactIndexTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
            <ViewportControl />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await screen.findByText(IDS[1]);
  expect([...rowRenders.keys()].sort()).toEqual(IDS);
  rowRenders.clear();
  return {
    read,
    rename() {
      published += 1;
      rows = rows.map((row) =>
        row.row === "artifact" && row.artifact.id === IDS[1]
          ? { ...row, artifact: { ...row.artifact, title: "Renamed row" } }
          : row,
      );
      const applied = Promise.withResolvers<void>();
      const unsubscribe = pages.store.subscribe((state) => {
        if (
          state.cache.revision?.published !== published ||
          state.status !== "ready"
        )
          return;
        unsubscribe();
        applied.resolve();
      });
      binding.notice({
        kind: "artifactsChanged",
        hasBinaryPayload: false,
        authorityEpoch: EPOCH,
        revision: { published, edits: 0 },
        deletedIds: [],
        deletionsOverflowed: false,
      });
      return applied.promise;
    },
  };
}

describe("compiled paged sidebar row rendering", () => {
  it("updates a warm viewport demand without rendering its rows again", async () => {
    const sidebar = await openSidebar(null);
    const reads = sidebar.read.mock.calls.length;

    await act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Change viewport demand" }),
      );
      return new Promise<void>((resolve) => queueMicrotask(resolve));
    });

    expect(sidebar.read).toHaveBeenCalledTimes(reads);
    expect([...rowRenders]).toEqual([]);
  });

  it("shows the existing read error and retries without discarding drawn rows", async () => {
    const sidebar = await openSidebar(null);
    const answer = sidebar.read.getMockImplementation();
    if (answer === undefined) throw new Error("Missing mock read");
    sidebar.read.mockRejectedValue(
      new HostRpcError({
        code: "MESSAGE_TOO_LARGE",
        method: "epic.index.read",
        message: "Index answer exceeds its size limit",
        requestId: "size-limit",
        fatalDetails: null,
      }),
    );
    const renamed = sidebar.rename();
    await screen.findByText("Couldn’t load artifacts.");
    expect(screen.queryByText(IDS[1])).not.toBeNull();

    sidebar.read.mockImplementation(answer);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await renamed;
    await screen.findByText("Renamed row");
    expect(screen.queryByText("Couldn’t load artifacts.")).toBeNull();
  });

  it("reveals and highlights a row while Artifacts shares the sidebar with the selected Bots panel", async () => {
    const sidebar = await openSidebar(null);
    expect(
      useLeftPanelStore.getState().activePanelIdByTabId[TAB_ID] ?? "bots",
    ).toBe("bots");

    act(() => requestSidebarNodeReveal(TAB_ID, IDS[2]));

    await waitFor(() =>
      expect(
        screen.getByTestId(`epic-sidebar-item-${IDS[2]}`).dataset
          .sidebarRevealHighlighted,
      ).toBe("true"),
    );
    expect(
      sidebar.read.mock.calls.some(
        ([read]) => read.reveal?.artifactId === IDS[2],
      ),
    ).toBe(true);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID],
    ).toBeUndefined();
  });

  it("cancels a cold-open reveal on scroll after the first viewport has drawn", async () => {
    const held = {
      entered: Promise.withResolvers<AbortSignal>(),
      release: Promise.withResolvers<void>(),
    };
    requestSidebarNodeReveal(TAB_ID, IDS[2]);
    try {
      await openSidebar(held);
      const signal = await held.entered.promise;
      expect(screen.getByText(IDS[1])).toBeTruthy();
      expect(signal.aborted).toBe(false);
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID]
          ?.nodeId,
      ).toBe(IDS[2]);
      const area = screen.getByTestId("epic-artifact-tree-region");
      act(() => {
        area.scrollTop = 180;
        fireEvent.wheel(area, { deltaY: 180 });
      });
      expect(signal.aborted).toBe(true);
      await act(async () => {
        held.release.resolve();
        await held.release.promise;
      });
      expect(area.scrollTop).toBe(180);
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID],
      ).toBeUndefined();
    } finally {
      held.release.resolve();
    }
  });

  it("renders only the row whose title changed in the reply", async () => {
    const sidebar = await openSidebar(null);

    await act(() => sidebar.rename());

    expect(screen.getByText("Renamed row")).toBeTruthy();
    expect([...rowRenders]).toEqual([["row-b", 1]]);
  });
});
