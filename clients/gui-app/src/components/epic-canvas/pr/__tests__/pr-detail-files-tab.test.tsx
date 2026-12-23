import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  PrDetailCore,
  PrFilesSection,
} from "@traycer/protocol/host/pr-schemas";
import { PrDetailFilesTab } from "@/components/epic-canvas/pr/pr-detail-files-tab";
import { prDiffTileId } from "@/lib/pr/pr-diff-tile";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  DIFF_TILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const openLink = vi.hoisted(() => vi.fn());
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLink,
  useOpenLinkWithPending: () => ({ isPending: false, openLink }),
}));

/**
 * The Files tab keeps the GitHub-sourced file list; the DIFF is a tile the
 * list opens.
 *
 * The list is what is always available (it comes off the `pr.subscribeDetail`
 * sweep), while the diff needs a local checkout - so the tab must render fully
 * without one, and the button must open the tile regardless, because "is there
 * a checkout?" costs a host round-trip and a silently-disabled button reads as
 * a broken one.
 *
 * Drives the REAL canvas store (a real tab, opened via `openEpicTab`) rather
 * than mocking it, so these assertions exercise the same content-id dedupe
 * `openTile` uses for every other tile kind - only the nested-focus-navigation
 * hook is faked, since its own async scroll/focus behavior is unrelated to
 * whether the diff tile actually landed in the canvas.
 */

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, run: () => unknown) => {
      run();
    },
}));

const FILES: PrFilesSection = {
  observedAt: 1_000,
  files: [
    { path: "src/a.ts", additions: 3, deletions: 1, changeType: "modified" },
    { path: "src/b.ts", additions: 0, deletions: 9, changeType: "deleted" },
  ],
  totalCount: 2,
  isTruncated: false,
};

function core(overrides: Partial<PrDetailCore>): PrDetailCore {
  return {
    observedAt: 1_000,
    githubHost: "github.com",
    base: { owner: "acme", repo: "widgets", prNumber: 7 },
    prUrl: "https://github.com/acme/widgets/pull/7",
    state: "open",
    isDraft: false,
    title: "Add feature X",
    body: null,
    author: null,
    baseRefName: "main",
    headRefName: "feature/x",
    headRefOid: "a".repeat(40),
    additions: 3,
    deletions: 10,
    checksRollup: null,
    reviewDecision: null,
    reviewRequests: [],
    commentCount: null,
    updatedAt: 2_000,
    mergedAt: null,
    repoIdentifier: { owner: "acme", repo: "widgets" },
    repoRole: "superproject",
    linkGroupKey: "/tmp/worktrees/widgets",
    owners: [],
    ...overrides,
  };
}

/** Opens a real tab in the real canvas store and returns its id. */
function openRealTab(): string {
  return useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
}

let epicSessionHandle: OpenedStoreForTest;

interface TabArgs {
  readonly core: PrDetailCore;
  readonly hostId: string;
  readonly viewTabId: string;
}

/** The tab inside its task's session, where the app always draws it. */
function tabTree(args: TabArgs) {
  return (
    <EpicSessionContext.Provider value={epicSessionHandle}>
      <QueryClientProvider client={newQueryClient()}>
        <RunnerHostContext.Provider value={null}>
          <PrDetailFilesTab
            core={args.core}
            files={FILES}
            viewTabId={args.viewTabId}
            hostId={args.hostId}
            quoteFile={null}
          />
        </RunnerHostContext.Provider>
      </QueryClientProvider>
    </EpicSessionContext.Provider>
  );
}

function renderTab(args: TabArgs): void {
  render(tabTree(args));
}

/** The tab in the root DndContext, on a new canvas tab. */
function renderDraggableTab() {
  const viewTabId = openRealTab();
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  render(
    <DragSurface onDrag={onDrag}>
      {tabTree({ core: core({}), hostId: "host-1", viewTabId })}
    </DragSurface>,
  );
  return {
    viewTabId,
    onDrag,
    button: screen.getByTestId("pr-detail-open-diff"),
  };
}

/** Every tile currently open on `tabId`, regardless of pane position. */
function openTilesOnTab(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return [];
  return Object.values(canvas.tilesByInstanceId).filter(
    (tile) => tile !== undefined,
  );
}

function openTileIdsOnTab(tabId: string): readonly string[] {
  return openTilesOnTab(tabId).map((tile) => tile.id);
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  epicSessionHandle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
});

afterEach(() => {
  cleanup();
  openLink.mockReset();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  epicSessionHandle.dispose();
});

describe("PrDetailFilesTab", () => {
  it("renders the changed-file list", () => {
    const viewTabId = openRealTab();
    renderTab({ core: core({}), hostId: "host-1", viewTabId });

    expect(screen.getAllByTestId("pr-detail-file-row")).toHaveLength(2);
    expect(screen.getByText("src/a.ts")).toBeTruthy();
    expect(screen.getByText("src/b.ts")).toBeTruthy();
  });

  it("opens the PR's diff tile on the tab it was clicked from", () => {
    const viewTabId = openRealTab();
    renderTab({ core: core({}), hostId: "host-1", viewTabId });

    fireEvent.click(screen.getByTestId("pr-detail-open-diff"));

    const expectedTileId = prDiffTileId({
      hostId: "host-1",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
    });
    expect(openTileIdsOnTab(viewTabId)).toEqual([expectedTileId]);
  });

  it("opens the SAME tile id twice, so a second click refocuses (no duplicate tile)", () => {
    const viewTabId = openRealTab();
    renderTab({ core: core({}), hostId: "host-1", viewTabId });
    const button = screen.getByTestId("pr-detail-open-diff");

    fireEvent.click(button);
    fireEvent.click(button);

    // Content-id dedupe (`findPaneTabByContentId`) means a second open of the
    // same PR's diff refocuses the existing tile rather than adding another.
    expect(openTileIdsOnTab(viewTabId)).toHaveLength(1);
  });

  it("opens the diff even for a PR with no local checkout", () => {
    // Whether a checkout exists costs a host round-trip; the TILE reports it.
    // Disabling here would make "no checkout" indistinguishable from a bug.
    const viewTabId = openRealTab();
    renderTab({
      core: core({ linkGroupKey: null }),
      hostId: "host-1",
      viewTabId,
    });

    // By ROLE, and asserting the native `disabled` property: that is the fact
    // a user meets, and jest-dom matchers are not wired in here.
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: /Open diff/u,
    });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(openTileIdsOnTab(viewTabId)).toHaveLength(1);
  });

  it("drags the diff tile a click on Open diff opens, without opening it", () => {
    const { viewTabId, onDrag, button } = renderDraggableTab();
    expect(button.classList).toContain("cursor-grab");

    dragWithMouse(button, button);
    expect(openTilesOnTab(viewTabId)).toEqual([]);
    fireEvent.click(button);

    const [opened] = openTilesOnTab(viewTabId);
    // Opening mints the tab's own instance id, so only that may differ.
    const anyInstanceId: unknown = expect.any(String);
    expect(onDrag.mock.calls).toEqual([
      [
        {
          kind: DIFF_TILE_DND_TYPE,
          epicId: "epic-1",
          viewTabId,
          tile: { ...opened, instanceId: anyInstanceId },
        },
      ],
    ]);
  });

  it.each(["[Enter]", "[Space]"])(
    "opens the diff on %s instead of starting a drag",
    async (key) => {
      const { viewTabId, onDrag, button } = renderDraggableTab();
      act(() => button.focus());

      await userEvent.setup().keyboard(key);

      expect(onDrag).not.toHaveBeenCalled();
      expect(openTilesOnTab(viewTabId)).toHaveLength(1);
    },
  );

  it("says where the diff comes from, and offers GitHub as the alternative", () => {
    const viewTabId = openRealTab();
    renderTab({ core: core({}), hostId: "host-1", viewTabId });

    expect(screen.getByText(/read from your local checkout/u)).toBeTruthy();
    const link = screen.getByText("View it on GitHub instead");
    expect(link.getAttribute("href")).toBe(
      "https://github.com/acme/widgets/pull/7/files",
    );
    // `href` for anchor semantics, but the click never navigates natively -
    // there is no `target`/`rel` new-tab path left to bypass the setting (A6).
    expect(link.getAttribute("target")).toBeNull();
  });

  it("routes the GitHub footer link through the link seam as a `github` open", () => {
    // One egress seam, no shell-dependent fork: there is no longer a
    // "bridge bound → intercept, else native new tab" pair to keep in sync,
    // so the footer link honours the `github` setting everywhere (A1, A6).
    const viewTabId = openRealTab();
    renderTab({ core: core({}), hostId: "host-1", viewTabId });

    fireEvent.click(screen.getByTestId("pr-detail-files-github-footer-link"));

    expect(openLink).toHaveBeenCalledTimes(1);
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/acme/widgets/pull/7/files",
      "github",
      expect.anything(),
    );
  });

  it("renders the empty state without an opener when nothing changed", () => {
    const viewTabId = openRealTab();
    render(
      <QueryClientProvider client={newQueryClient()}>
        <RunnerHostContext.Provider value={null}>
          <PrDetailFilesTab
            core={core({})}
            files={{
              observedAt: 1_000,
              files: [],
              totalCount: 0,
              isTruncated: false,
            }}
            viewTabId={viewTabId}
            hostId="host-1"
            quoteFile={null}
          />
        </RunnerHostContext.Provider>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("pr-detail-files-empty")).toBeTruthy();
    expect(screen.queryByTestId("pr-detail-open-diff")).toBeNull();
  });
});
