import type { HistoryItem } from "@/components/home/data/home-page.data";

const chooserHistoryItem = vi.hoisted<HistoryItem>(() => ({
  listedByPeerId: "host-1",
  id: "history-epic",
  epicId: "history-epic",
  taskType: "epic",
  title: "History Epic",
  initialUserPrompt: "",
  createdAtMs: 1,
  updatedAtMs: 1,
  updatedLabel: "now",
  updatedBucket: "today",
  linkedRepos: [],
  linkedWorkspaces: [],
  chatHostIds: null,
  pullRequestNumbers: [],
  worktreeBranches: [],
  worktreePaths: [],
  ownership: "mine",
  permissionRole: "owner",
  isPinned: false,
}));

vi.mock("@/components/epics/epics-list-panel", () => ({
  PickerEpicsListPanel: (props: {
    readonly onOpenItem: ((item: HistoryItem) => void) | null;
  }) => (
    <div data-testid="embedded-history-panel">
      <button
        type="button"
        onClick={() => props.onOpenItem?.(chooserHistoryItem)}
      >
        History Epic
      </button>
    </div>
  ),
}));

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  SplitSlotChooserContent,
  type SplitSlotChooserProps,
} from "@/components/layout/tabs/split-slot-chooser";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  registerTabStructuralLockPredicate,
  resetTabStructuralLockForTesting,
} from "@/stores/tabs/tab-structural-lock";
import { executeTabSplitCommand } from "@/stores/tabs/tab-split-commands";
import { setTabSplitCompatibility } from "@/stores/tabs/tab-split-compatibility";
import type { TabRef } from "@/stores/tabs/types";

const PARTNER: TabRef = { kind: "epic", id: "partner" };
const REUSABLE: TabRef = { kind: "epic", id: "reusable" };
const SPLIT_START_PAGE: TabRef = { kind: "draft", id: "split-start-page" };
const SPLIT_TASK: TabRef = { kind: "epic", id: "split-task" };
const OPEN_START_PAGE_A: TabRef = { kind: "draft", id: "open-start-page-a" };
const OPEN_TASK: TabRef = { kind: "epic", id: "open-task" };

async function renderChooser(
  props: SplitSlotChooserProps & { readonly historyAvailable: boolean },
): Promise<void> {
  const rootRoute = createRootRoute({
    component: () => <SplitSlotChooserContent {...props} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByLabelText(
    `${props.slot.kind === "unavailable" ? "Unavailable" : "Empty"} split view`,
  );
}

function seedSplitLayout(includeReusable: boolean) {
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId(PARTNER.id, "partner-epic", "Partner");
  if (includeReusable) {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(REUSABLE.id, "reusable-epic", "Reusable Epic");
  }
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "split",
        id: "split-a",
        left: { kind: "empty" },
        right: { kind: "tab", ref: PARTNER },
        focusedSide: "right",
        routeBackingSide: "right",
        leftRatio: 0.5,
      },
      ...(includeReusable
        ? [{ kind: "tab" as const, id: "tab:epic:reusable", ref: REUSABLE }]
        : []),
    ],
    activeItemId: "split-a",
    stripOrder: includeReusable ? [PARTNER, REUSABLE] : [PARTNER],
    systemTabs: { history: null, settings: null },
  });
}

function seedStartPageLayoutWithStaleLegacyOrder() {
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId(SPLIT_TASK.id, "split-task-epic", "Split task");
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId(OPEN_TASK.id, "open-task-epic", "Open task");
  useLandingDraftStore.getState().createDraftWithId(OPEN_START_PAGE_A.id, null);
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "tab",
        id: "tab:draft:open-start-page-a",
        ref: OPEN_START_PAGE_A,
      },
      {
        kind: "split",
        id: "split-a",
        left: { kind: "empty" },
        right: { kind: "tab", ref: SPLIT_TASK },
        focusedSide: "right",
        routeBackingSide: "right",
        leftRatio: 0.5,
      },
      {
        kind: "tab",
        id: "tab:epic:open-task",
        ref: OPEN_TASK,
      },
    ],
    activeItemId: "split-a",
    // Reproduces the live regression: the grouped header is authoritative and
    // visible while the legacy flattened projection has not caught up.
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
}

afterEach(() => {
  cleanup();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetTabStructuralLockForTesting();
  setTabSplitCompatibility(true);
});

describe("Escape in the split chooser", () => {
  /** Two tasks side by side in the strip, the first of them in front. */
  function seedFlatLayout(): void {
    const { openEpicTabWithId } = useEpicCanvasStore.getState();
    openEpicTabWithId(PARTNER.id, "partner-epic", "Partner");
    openEpicTabWithId(REUSABLE.id, "reusable-epic", "Reusable Epic");
    useTabsStore.setState({
      version: 2,
      items: [
        { kind: "tab", id: "tab:epic:partner", ref: PARTNER },
        { kind: "tab", id: "tab:epic:reusable", ref: REUSABLE },
      ],
      activeItemId: "tab:epic:partner",
      stripOrder: [PARTNER, REUSABLE],
      systemTabs: { history: null, settings: null },
    });
  }

  function layout() {
    const { items, activeItemId, stripOrder } = useTabsStore.getState();
    return { items, activeItemId, stripOrder };
  }

  it("puts the tabs back exactly as they were before Split with…", async () => {
    seedFlatLayout();
    const before = layout();
    expect(executeTabSplitCommand("add", PARTNER)).toBe(true);
    const split = useTabsStore.getState().items[0];
    await renderChooser({
      splitId: split.id,
      side: "right",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });

    const newTask = screen.getByRole("button", { name: "New task" });
    fireEvent.keyDown(newTask, { key: "Escape", isComposing: true });
    expect(layout()).not.toEqual(before);
    fireEvent.keyDown(newTask, { key: "Escape" });
    expect(layout()).toEqual(before);
  });

  it("leaves a half that held a view it cannot show", async () => {
    seedSplitLayout(false);
    const before = layout();
    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: {
        kind: "unavailable",
        previousRef: REUSABLE,
        label: "Unavailable view",
      },
      dropActive: false,
      historyAvailable: true,
    });
    fireEvent.keyDown(screen.getByRole("button", { name: "New task" }), {
      key: "Escape",
    });
    expect(layout()).toEqual(before);
  });
});

describe("SplitSlotChooserContent grouped destinations", () => {
  it("groups reusable tabs above New task and the embedded landing History panel", async () => {
    seedSplitLayout(true);

    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });

    expect(screen.getByRole("heading", { name: "Open tabs" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Create" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "History" })).toBeDefined();
    expect(screen.getByTestId("embedded-history-panel")).toBeDefined();
    expect(
      within(screen.getByTestId("split-open-tabs")).getByRole("button", {
        name: "Reusable Epic",
      }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "New task" })).toBeDefined();
    [
      "split-open-tabs-card",
      "split-create-actions-card",
      "split-history-card",
    ].forEach((testId) => {
      const cardClassName = screen.getByTestId(testId).className;
      expect(cardClassName).not.toContain("rounded-lg");
      expect(cardClassName).not.toContain("border");
      expect(cardClassName).not.toContain("bg-card/40");
    });
    expect(screen.queryByText("Settings")).toBeNull();
    expect(screen.queryByLabelText("Search tabs and destinations")).toBeNull();
    expect(screen.getByTestId("split-slot-chooser-left").className).toContain(
      "overflow-hidden",
    );
    expect(screen.getByTestId("split-history").className).toContain("flex-1");
    expect(screen.getByTestId("split-create-actions").className).toContain(
      "border-t",
    );
    expect(screen.getByTestId("split-history").className).toContain("border-t");
    expect(screen.getByTestId("split-history-card").className).toContain(
      "overflow-y-auto",
    );
  });

  it("moves a reusable open tab into the empty split side", async () => {
    seedSplitLayout(true);
    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "Reusable Epic" }));

    expect(useTabsStore.getState().items[0]).toMatchObject({
      kind: "split",
      left: { kind: "tab", ref: REUSABLE },
      right: { kind: "tab", ref: PARTNER },
    });
  });

  // A lock taken while the chooser is open must pull the tab out of the list:
  // a stale list kept offering a tab whose click then resolved invalid.
  it("stops offering an open tab once it becomes structurally locked", async () => {
    seedSplitLayout(true);
    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });
    expect(screen.getByRole("button", { name: "Reusable Epic" })).toBeDefined();

    let release = (): void => undefined;
    act(() => {
      release = registerTabStructuralLockPredicate(
        (ref) => ref.id === REUSABLE.id,
      );
    });
    expect(screen.queryByRole("button", { name: "Reusable Epic" })).toBeNull();

    act(() => {
      release();
    });
    expect(screen.getByRole("button", { name: "Reusable Epic" })).toBeDefined();
  });

  it("detects visible draft tabs from authoritative grouped items", async () => {
    seedStartPageLayoutWithStaleLegacyOrder();
    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });

    const startPageButtons = within(
      screen.getByTestId("split-open-tabs"),
    ).getAllByRole("button", { name: "New task" });
    expect(startPageButtons).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Open task" })).toBeDefined();

    fireEvent.click(startPageButtons[0]);
    expect(useTabsStore.getState().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "split",
          id: "split-a",
          left: { kind: "tab", ref: OPEN_START_PAGE_A },
        }),
      ]),
    );
  });

  it("creates a draft in the empty side from New task", async () => {
    seedStartPageLayoutWithStaleLegacyOrder();
    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });

    fireEvent.click(
      within(screen.getByTestId("split-create-actions")).getByRole("button", {
        name: "New task",
      }),
    );

    expect(useTabsStore.getState().items[0]).toMatchObject({
      kind: "tab",
    });
    const split = useTabsStore
      .getState()
      .items.find((item) => item.kind === "split" && item.id === "split-a");
    expect(split).toMatchObject({
      kind: "split",
      id: "split-a",
      left: { kind: "tab", ref: { kind: "draft" } },
    });
  });

  it("creates a draft from a right-side chooser beside Start Page", async () => {
    useLandingDraftStore
      .getState()
      .createDraftWithId(SPLIT_START_PAGE.id, null);
    useTabsStore.setState({
      version: 2,
      items: [
        {
          kind: "split",
          id: "split-a",
          left: { kind: "tab", ref: SPLIT_START_PAGE },
          right: { kind: "empty" },
          focusedSide: "right",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      activeItemId: "split-a",
      stripOrder: [SPLIT_START_PAGE],
      systemTabs: { history: null, settings: null },
    });
    setTabSplitCompatibility(false);
    await renderChooser({
      splitId: "split-a",
      side: "right",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "New task" }));

    expect(useTabsStore.getState().items[0]).toMatchObject({
      kind: "split",
      left: { kind: "tab", ref: SPLIT_START_PAGE },
      right: { kind: "tab", ref: { kind: "draft" } },
      focusedSide: "right",
      routeBackingSide: "right",
    });
  });

  it("fills the split from a row in the reused History panel", async () => {
    seedSplitLayout(false);
    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: { kind: "empty" },
      dropActive: false,
      historyAvailable: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "History Epic" }));

    expect(useTabsStore.getState().items[0]).toMatchObject({
      kind: "split",
      left: { kind: "tab", ref: { kind: "epic" } },
    });
    expect(
      Object.values(useEpicCanvasStore.getState().tabsById).some(
        (tab) => tab?.epicId === chooserHistoryItem.epicId,
      ),
    ).toBe(true);
  });

  it("keeps unavailable metadata visible while offering the same groups", async () => {
    seedSplitLayout(false);
    await renderChooser({
      splitId: "split-a",
      side: "left",
      slot: {
        kind: "unavailable",
        previousRef: { kind: "epic", id: "lost" },
        label: "Lost task unavailable",
      },
      dropActive: false,
      historyAvailable: false,
    });

    expect(screen.getByText("Lost task unavailable")).toBeDefined();
    expect(
      screen.getByText(
        "History is unavailable while the host is disconnected.",
      ),
    ).toBeDefined();
  });
});
