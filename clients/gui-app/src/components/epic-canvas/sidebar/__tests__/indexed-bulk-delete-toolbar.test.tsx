import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
/**
 * The Artifacts header's Delete on a task read through the index lane: it
 * opens the confirmation over the selection the reducer held when it was
 * pressed, reads that selection from the serving computer, and sends one
 * checked delete per root. Mounted as the real left-panel section against the
 * fake index lane; the summary and delete replies are checked against the
 * protocol's schemas.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EpicIndexSummarizeSubtreesRequest,
  EpicIndexSummarizeSubtreesResponse,
} from "@traycer/protocol/host/epic/index-questions";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";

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

const EPIC_ID = "epic-bulk-toolbar";
const TAB_ID = "tab-bulk-toolbar";
const OTHER_TAB_ID = "tab-bulk-toolbar-other";
const SNAPSHOT_LOADED = { snapshotLoaded: true, snapshotFetchError: null };

const NONE: ArtifactDescendantCounts = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};

let rig: IndexLaneRig;

const TOP_LEVEL_IDS = ["a-1", "a-2", "a-3"];

/** The page a computer would give for the roots a selection reaches. */
function pageFor(
  request: EpicIndexSummarizeSubtreesRequest,
): EpicIndexSummarizeSubtreesResponse {
  const reached = new Set(request.selection.include);
  if (
    request.selection.positions.some((position) => position.kind === "root")
  ) {
    for (const id of TOP_LEVEL_IDS) {
      if (!request.selection.exclude.includes(id)) reached.add(id);
    }
  }
  const ids = [...reached].sort();
  return {
    kind: "answer",
    subtrees: ids.map((id) => ({
      artifactId: id,
      subtreeToken: `token-${id}`,
      selected: 1,
    })),
    notLive: [],
    selectedByKind: { ...NONE, spec: ids.length },
    descendantsByKind: NONE,
    nextCursor: null,
  };
}

/** The real header section, with the person in selection mode. */
async function openSelection(tabId: string): Promise<void> {
  renderArtifactSection(tabId);
  await screen.findByTestId("epic-sidebar-more-artifacts");
  act(() => {
    usePanelHeaderMenuStore
      .getState()
      .setMenuOpen(tabId, "artifacts", "more", true);
  });
  fireEvent.click(await screen.findByText("Select artifacts"));
}

function renderArtifactSection(tabId: string): void {
  render(
    <SnapshotLoadingProvider value={SNAPSHOT_LOADED}>
      <section data-testid="artifact-view-a">
        <EpicLeftPanelLoneSection
          epicId={EPIC_ID}
          tabId={tabId}
          panelId="artifacts"
        />
      </section>
    </SnapshotLoadingProvider>,
    { wrapper: rig.Wrapper },
  );
}

function renderArtifactSections(): void {
  render(
    <SnapshotLoadingProvider value={SNAPSHOT_LOADED}>
      <section data-testid="artifact-view-a">
        <EpicLeftPanelLoneSection
          epicId={EPIC_ID}
          tabId={TAB_ID}
          panelId="artifacts"
        />
      </section>
      <section data-testid="artifact-view-b">
        <EpicLeftPanelLoneSection
          epicId={EPIC_ID}
          tabId={OTHER_TAB_ID}
          panelId="artifacts"
        />
      </section>
    </SnapshotLoadingProvider>,
    { wrapper: rig.Wrapper },
  );
}

function openMoreMenuIn(view: HTMLElement): void {
  fireEvent.pointerDown(
    within(view).getByRole("button", { name: "More artifact actions" }),
    { button: 0, ctrlKey: false },
  );
}

async function chooseSelectArtifactsInView(view: HTMLElement): Promise<void> {
  openMoreMenuIn(view);
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Select artifacts" }),
  );
}

async function openSearchAndSelectArtifactsInView(
  view: HTMLElement,
): Promise<HTMLElement> {
  await within(view).findByText("Spec one");
  openMoreMenuIn(view);
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Search artifacts" }),
  );
  const search = within(view).getByLabelText("Search artifacts");
  await chooseSelectArtifactsInView(view);
  return search;
}

async function pressDelete(): Promise<HTMLElement> {
  fireEvent.click(
    await screen.findByTestId("epic-sidebar-delete-selected-artifacts"),
  );
  return screen.findByRole("dialog");
}

function isDisabled(element: HTMLElement): boolean {
  return (
    (element as HTMLButtonElement).disabled ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

function artifactCheckboxInView(view: HTMLElement): HTMLInputElement {
  const checkbox = within(view).getByTestId("epic-sidebar-select-a-1");
  if (!(checkbox instanceof HTMLInputElement)) {
    throw new Error("the artifact row checkbox is not an input");
  }
  return checkbox;
}

function expectOnlyViewBSelected(viewA: HTMLElement, viewB: HTMLElement): void {
  expect(
    within(viewB).getByTestId("epic-sidebar-artifact-selection-count")
      .textContent,
  ).toBe("1 selected");
  expect(artifactCheckboxInView(viewB).checked).toBe(true);
  expect(
    within(viewA).getByTestId("epic-sidebar-artifact-selection-count")
      .textContent,
  ).toBe("0 selected");
  expect(artifactCheckboxInView(viewA).checked).toBe(false);
  expect(
    isDisabled(
      within(viewA).getByTestId("epic-sidebar-delete-selected-artifacts"),
    ),
  ).toBe(true);
}

/** What a computer that serves the checked delete negotiated. */
const CHECKED_COMPUTER = ["epic.index.deleteSubtree", "epic.deleteArtifact"];

beforeEach(() => {
  window.innerWidth = 1024;
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  usePanelHeaderMenuStore.setState(
    usePanelHeaderMenuStore.getInitialState(),
    true,
  );
  usePanelHeaderSearchStore.setState(
    usePanelHeaderSearchStore.getInitialState(),
    true,
  );
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
  useLeftPanelStore.getState().setActivePanelId(OTHER_TAB_ID, "artifacts");
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, CHECKED_COMPUTER);
  rig.lane.upsert([
    entryOf("a-1", { kind: "spec", title: "Spec one" }),
    entryOf("a-2", { kind: "spec", title: "Spec two" }),
    entryOf("a-3", { kind: "spec", title: "Spec three" }),
  ]);
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  disposeIndexLaneRig();
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "bots");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("the Artifacts header's Delete on the index lane", () => {
  it("keeps a row-label click scoped when both artifact trees are visible", async () => {
    const user = userEvent.setup();
    renderArtifactSections();
    const viewA = screen.getByTestId("artifact-view-a");
    const viewB = screen.getByTestId("artifact-view-b");

    await within(viewA).findByText("Spec one");
    await within(viewB).findByText("Spec one");
    await chooseSelectArtifactsInView(viewA);
    await chooseSelectArtifactsInView(viewB);
    expect(artifactCheckboxInView(viewA).checked).toBe(false);
    expect(artifactCheckboxInView(viewB).checked).toBe(false);

    await user.click(within(viewB).getByText("Spec one", { exact: true }));

    expectOnlyViewBSelected(viewA, viewB);
  });

  it("keeps a row-label click scoped to its artifact view", async () => {
    const user = userEvent.setup();
    renderArtifactSections();
    const viewA = screen.getByTestId("artifact-view-a");
    const viewB = screen.getByTestId("artifact-view-b");

    const search = await openSearchAndSelectArtifactsInView(viewA);
    await user.type(search, "no-matching-artifact-title");
    await chooseSelectArtifactsInView(viewB);

    expect(artifactCheckboxInView(viewA).checked).toBe(false);
    await user.click(within(viewB).getByText("Spec one", { exact: true }));

    expectOnlyViewBSelected(viewA, viewB);
  });

  it("keeps Select all disabled when another tab filters the task's tree", async () => {
    const user = userEvent.setup();
    renderArtifactSections();
    const viewA = within(screen.getByTestId("artifact-view-a"));
    const viewB = within(screen.getByTestId("artifact-view-b"));

    const search = await openSearchAndSelectArtifactsInView(
      screen.getByTestId("artifact-view-a"),
    );

    await user.type(search, "no-matching-artifact-title");
    expect(
      viewA
        .getByRole("button", { name: "Select all" })
        .hasAttribute("disabled"),
    ).toBe(true);

    window.innerWidth = 400;
    fireEvent.pointerDown(
      viewB.getByRole("button", { name: "Filter artifacts" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Type/u }));
    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "File" }),
    );
    await user.keyboard("{Escape}");
    window.innerWidth = 1024;

    await user.click(search);
    await user.clear(search);
    expect(
      viewA
        .getByRole("button", { name: "Select all" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      viewA.getByTestId("epic-sidebar-artifact-selection-count").textContent,
    ).toBe("0 selected");

    fireEvent.pointerDown(
      viewB.getByRole("button", { name: "Filter artifacts, 1 filter active" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Type/u }));
    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "File" }),
    );
    await user.keyboard("{Escape}");
    expect(
      viewA
        .getByRole("button", { name: "Select all" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("disables selection of hidden rows while artifact search has text", async () => {
    const user = userEvent.setup();
    renderArtifactSection(TAB_ID);
    await screen.findByText("Spec one");
    openMoreMenuIn(screen.getByTestId("artifact-view-a"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Search artifacts" }),
    );
    const search = screen.getByLabelText("Search artifacts");
    await user.type(search, "no-matching-artifact-title");

    openMoreMenuIn(screen.getByTestId("artifact-view-a"));
    expect(
      screen
        .getByRole("menuitem", { name: "Select artifacts" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", { name: "Collapse all" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.keyboard("{Escape}");
    await user.clear(search);

    openMoreMenuIn(screen.getByTestId("artifact-view-a"));
    expect(
      screen
        .getByRole("menuitem", { name: "Select artifacts" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    expect(
      screen
        .getByRole("menuitem", { name: "Collapse all" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    await user.click(
      screen.getByRole("menuitem", { name: "Select artifacts" }),
    );

    await user.type(search, "no-matching-artifact-title");
    expect(
      screen
        .getByRole("button", { name: "Select all" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
    ).toBe("0 selected");

    await user.clear(search);
    const selectAll = screen.getByRole("button", { name: "Select all" });
    expect(selectAll.hasAttribute("disabled")).toBe(false);
    const rowCount = screen.getAllByRole("treeitem").length;
    expect(rowCount).toBe(TOP_LEVEL_IDS.length);
    await user.click(selectAll);
    expect(
      screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
    ).toBe(`${rowCount} selected`);
  });

  it("keeps bulk Delete fenced in the toolbar and in its open dialog", async () => {
    const { lane, questions } = rig;
    questions.answer("summarizeSubtrees", pageFor);
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-3"));
    const button = screen.getByTestId("epic-sidebar-delete-selected-artifacts");
    const dialog = await pressDelete();
    const confirm = within(dialog).getByTestId("confirm-action");
    await waitFor(() => expect(isDisabled(confirm)).toBe(false));

    act(() => lane.setIndexConfirmed(false));

    expect(isDisabled(button)).toBe(true);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(isDisabled(confirm)).toBe(true);
    fireEvent.click(confirm);
    expect(questions.requests("deleteSubtree")).toEqual([]);

    const next = questions.holdNext("summarizeSubtrees");
    act(() => lane.setIndexConfirmed(true));
    const request = await next.requested;
    expect([...request.selection.include].sort()).toEqual(["a-1", "a-3"]);
    expect(isDisabled(confirm)).toBe(true);
    act(() => next.release(pageFor(request)));
    await waitFor(() => expect(isDisabled(confirm)).toBe(false));
  });

  it("keeps a paged artifact that has been restored before batch settlement", async () => {
    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTab(EPIC_ID, "Task");
    const tile = {
      id: "a-1",
      instanceId: "restored-a-1",
      type: "spec" as const,
      name: "Spec one",
      hostId: mockLocalHostEntry.hostId,
    };
    canvas.openTileInTab(tabId, tile);
    useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
    rig.questions.answer("summarizeSubtrees", pageFor);
    const first = rig.questions.holdNext("deleteSubtree");
    const last = rig.questions.holdNext("deleteSubtree");
    await openSelection(tabId);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-3"));
    const dialog = await pressDelete();
    const confirm = within(dialog).getByTestId("confirm-action");
    await waitFor(() => expect(isDisabled(confirm)).toBe(false));

    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("Expected an active index session");
    const releasePin = session.acquirePin(tile.id, "row");
    try {
      fireEvent.click(confirm);
      expect((await first.requested).artifactId).toBe(tile.id);
      expect((await last.requested).artifactId).toBe("a-3");
      const deleted = { outcome: "deleted", descendantsByKind: NONE } as const;
      act(() => {
        rig.lane.remove([markerOf(tile.id)]);
        first.release(deleted);
      });
      act(() => {
        rig.lane.upsert([entryOf(tile.id, { kind: "spec", title: tile.name })]);
      });
      await waitFor(() => {
        expect(session.pinAnswerConfirmed(tile.id)).toBe(true);
        expect(readArtifactPin(session, tile.id, "row").state).toBe("live");
      });

      act(() => last.release(deleted));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          tile.instanceId
        ],
      ).toEqual(tile);
    } finally {
      releasePin();
    }
  });

  it("confirms the selection the reducer held when Delete was pressed, and sends one checked delete per root", async () => {
    rig.questions.answer("summarizeSubtrees", pageFor);
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NONE,
    });
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-3"));
    const dialog = await pressDelete();
    await within(dialog).findByText("Delete 2 selected artifacts?");
    expect(
      rig.questions
        .requests("summarizeSubtrees")
        .map((request) => [...request.selection.include].sort()),
    ).toEqual([["a-1", "a-3"]]);

    // The selection changes under the open dialog: the confirmation keeps the
    // rows it was opened over.
    act(() => {
      fireEvent.click(screen.getByTestId("epic-sidebar-select-a-2"));
    });
    await waitFor(() =>
      expect(isDisabled(within(dialog).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    await waitFor(() =>
      expect(rig.questions.requests("deleteSubtree")).toHaveLength(2),
    );
    expect(
      rig.questions
        .requests("deleteSubtree")
        .map((request) => [request.artifactId, request.subtreeToken]),
    ).toEqual([
      ["a-1", "token-a-1"],
      ["a-3", "token-a-3"],
    ]);
    expect(
      rig.questions
        .requests("summarizeSubtrees")
        .every((request) => request.cursor === null),
    ).toBe(true);
  });

  it("keeps the opening selection when a third row's checkbox changes while the summary is still being read", async () => {
    const held = rig.questions.holdNext("summarizeSubtrees");
    rig.questions.answer("summarizeSubtrees", pageFor);
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NONE,
    });
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-3"));
    const dialog = await pressDelete();
    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1),
    );

    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-2"));
    act(() =>
      held.release(pageFor(rig.questions.requests("summarizeSubtrees")[0])),
    );
    await waitFor(() =>
      expect(isDisabled(within(dialog).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    await waitFor(() =>
      expect(rig.questions.requests("deleteSubtree")).toHaveLength(2),
    );
    expect(
      rig.questions.requests("deleteSubtree").map((r) => r.artifactId),
    ).toEqual(["a-1", "a-3"]);
    expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1);
  });

  it("sends the level as a position, with the row unchecked after Select all as an exclusion", async () => {
    rig.questions.answer("summarizeSubtrees", pageFor);
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NONE,
    });
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByText("Select all"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-2"));

    const dialog = await pressDelete();
    await within(dialog).findByText("Delete 2 selected artifacts?");

    expect(rig.questions.requests("summarizeSubtrees")[0].selection).toEqual({
      positions: [{ kind: "root" }],
      include: [],
      exclude: ["a-2"],
    });
    await waitFor(() =>
      expect(isDisabled(within(dialog).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );
    fireEvent.click(within(dialog).getByTestId("confirm-action"));
    await waitFor(() =>
      expect(rig.questions.requests("deleteSubtree")).toHaveLength(2),
    );
    expect(
      rig.questions.requests("deleteSubtree").map((r) => r.artifactId),
    ).toEqual(["a-1", "a-3"]);
  });

  it("names an explicitly checked child as an include, with no position, when its parent is not selected", async () => {
    rig.lane.upsert([
      entryOf("c-1", { kind: "spec", title: "Child", parentId: "a-1" }),
    ]);
    rig.questions.answer("summarizeSubtrees", pageFor);
    rig.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NONE,
    });
    await openSelection(TAB_ID);
    const parentRow = await screen.findByTestId("epic-sidebar-item-a-1");
    const chevron = parentRow.querySelector<HTMLElement>("span.cursor-pointer");
    if (chevron === null) throw new Error("parent has no expansion control");
    fireEvent.click(chevron);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-c-1"));

    await pressDelete();

    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1),
    );
    expect(rig.questions.requests("summarizeSubtrees")[0].selection).toEqual({
      positions: [],
      include: ["c-1"],
      exclude: [],
    });
  });
});
