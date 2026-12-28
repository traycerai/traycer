/**
 * The Artifacts header's Export on a task read through the index lane: the
 * real left-panel section against the fake index lane and a fake stream
 * client that serves the export plan. The export is offered only for a
 * selection of two Markdown artifacts, asks the serving computer for one
 * frozen plan, reads the current bodies by planned id, and saves one
 * ZIP of what it read.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import userEvent from "@testing-library/user-event";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  EpicLeftPanelHost,
  EpicLeftPanelLoneSection,
} from "@/components/epic-canvas/sidebar/epic-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TaskRailScope } from "@/components/task-bots/task-panel/task-rail-scope";
import {
  createFakeIndexExportStreamClient,
  endFrame,
  entryFrame,
  PLAN_EPOCH,
  unavailablePlanFrame,
  type FakeIndexExportStreamClient,
  type PlanFrame,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { handleStreamClients } from "@/lib/registries/epic-session-registry";
import { epicMutationKeys } from "@/lib/query-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { applyRail, currentLayoutArrangement } from "@/lib/layout/rail-view";
import { unstackRailPanel } from "@/lib/layout/layout-arrangement";
import { DEFAULT_LAYOUT_SNAPSHOT } from "@/stores/layout/layout-store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";

const toasts = vi.hoisted(() => ({ messages: [] as string[] }));
const saves = vi.hoisted(() => ({
  blobs: [] as Blob[],
  names: [] as string[],
}));
vi.mock("sonner", () => {
  const record = (message: unknown): string => {
    if (typeof message === "string") toasts.messages.push(message);
    return "toast";
  };
  return {
    toast: Object.assign(record, {
      error: record,
      message: record,
      warning: record,
      info: record,
      success: record,
      dismiss: () => undefined,
    }),
  };
});
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>();
  return {
    ...original,
    saveBlobToDiskWithAdmission: (blob: Blob, name: string) => {
      saves.blobs.push(blob);
      saves.names.push(name);
      return Promise.resolve({ name, path: null });
    },
  };
});
vi.mock("@/lib/files/saved-file-toast", () => ({
  toastSavedFile: () => undefined,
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
  useEffectiveHostId: () => mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));

const EPIC_ID = "epic-bulk-export";
const TAB_ID = "tab-bulk-export";
const NONE = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};
const SNAPSHOT_LOADED = { snapshotLoaded: true, snapshotFetchError: null };

let rig: IndexLaneRig;
let stream: FakeIndexExportStreamClient;

function entry(id: string, parentId: string | null): PlanFrame {
  return entryFrame({
    id,
    parentId,
    title: `Spec ${id}`,
    authorityEpoch: PLAN_EPOCH,
  });
}

function isDisabled(element: HTMLElement): boolean {
  return (
    (element as HTMLButtonElement).disabled ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

function ExportTask(props: { readonly children: ReactNode }): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (handle !== null) handleStreamClients.set(handle, stream.stream);
  }, [handle]);
  return handle === null ? null : props.children;
}

function renderPanel(): void {
  render(
    <ExportTask>
      <SnapshotLoadingProvider value={SNAPSHOT_LOADED}>
        <SidebarProvider>
          <TaskRailScope epicId={EPIC_ID} tabId={TAB_ID}>
            <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
          </TaskRailScope>
        </SidebarProvider>
      </SnapshotLoadingProvider>
    </ExportTask>,
    { wrapper: rig.Wrapper },
  );
}

function renderDrawer(): void {
  render(
    <ExportTask>
      <SnapshotLoadingProvider value={SNAPSHOT_LOADED}>
        <EpicLeftPanelLoneSection
          epicId={EPIC_ID}
          tabId={TAB_ID}
          panelId="artifacts"
        />
      </SnapshotLoadingProvider>
    </ExportTask>,
    { wrapper: rig.Wrapper },
  );
}

async function openSelection(): Promise<void> {
  renderPanel();
  await screen.findByTestId("epic-sidebar-more-artifacts");
  act(() => {
    usePanelHeaderMenuStore
      .getState()
      .setMenuOpen(TAB_ID, "artifacts", "more", true);
  });
  fireEvent.click(await screen.findByText("Select artifacts"));
}

async function openMoreActions(): Promise<void> {
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: "More artifact actions" }),
    { button: 0, ctrlKey: false },
  );
  await screen.findByRole("menu");
}

async function closeMenu(): Promise<void> {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

async function toggleFileTypeFilter(): Promise<void> {
  window.innerWidth = 400;
  fireEvent.pointerDown(
    screen.getByRole("button", { name: /^Filter artifacts/u }),
    { button: 0 },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Type/u }));
  fireEvent.click(
    await screen.findByRole("menuitemcheckbox", { name: "File" }),
  );
  await closeMenu();
  window.innerWidth = 1024;
}

async function chooseSelectArtifacts(): Promise<void> {
  await openMoreActions();
  fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
}

function expand(id: string): void {
  const row = screen.getByTestId(`epic-sidebar-item-${id}`);
  const chevron = row.querySelector<HTMLElement>("span.cursor-pointer");
  if (chevron === null) throw new Error(`${id} has no expansion control`);
  fireEvent.click(chevron);
}

async function select(...ids: string[]): Promise<void> {
  for (const id of ids) {
    fireEvent.click(await screen.findByTestId(`epic-sidebar-select-${id}`));
  }
}

function exportButton(): HTMLElement {
  return screen.getByLabelText("Export selected artifacts");
}

/** Opens the Export menu as a person would: the pointer arrives, then Enter. */
async function chooseExport(format: "markdown" | "pdf"): Promise<void> {
  await waitFor(() => expect(isDisabled(exportButton())).toBe(false));
  fireEvent.keyDown(exportButton(), { key: "Enter" });
  fireEvent.click(
    await screen.findByTestId(`epic-sidebar-export-selected-${format}`),
  );
}

async function savedArchive(): Promise<Record<string, string>> {
  await waitFor(() => expect(saves.blobs).toHaveLength(1));
  const bytes = unzipSync(new Uint8Array(await saves.blobs[0].arrayBuffer()));
  return Object.fromEntries(
    Object.entries(bytes).map(([path, content]) => [
      path,
      new TextDecoder().decode(content),
    ]),
  );
}

beforeEach(() => {
  applyRail(DEFAULT_LAYOUT_SNAPSHOT.arrangement.rail);
  window.innerWidth = 1024;
  toasts.messages.length = 0;
  saves.blobs.length = 0;
  saves.names.length = 0;
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
  usePanelHeaderMenuStore.setState(
    usePanelHeaderMenuStore.getInitialState(),
    true,
  );
  usePanelHeaderSearchStore.setState(
    usePanelHeaderSearchStore.getInitialState(),
    true,
  );
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  rig.lane.upsert([
    entryOf("a-1", { kind: "spec", title: "Spec one" }),
    entryOf("a-2", { kind: "spec", title: "Spec two" }),
    entryOf("a-3", { kind: "spec", title: "Spec three" }),
  ]);
  stream = createFakeIndexExportStreamClient();
  stream.serveBodies((body) => body.emitDoc(`Body of ${body.artifactId}`));
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "bots");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("the Artifacts header's Export on the index lane", () => {
  it("opens artifact search from the folded stacked header and keeps Bots folded", async () => {
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { bots: true, artifacts: true },
    });
    renderPanel();

    await openMoreActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Search artifacts" }));

    expect(screen.getByRole("combobox", { name: "Search artifacts" })).toBe(
      document.activeElement,
    );
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.artifacts,
    ).not.toBe(true);
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).toBe(true);
  });

  it("disables row actions for folded indexed artifacts and enables them when opened", async () => {
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { bots: true, artifacts: true },
    });
    renderPanel();
    expect(
      await screen.findAllByRole("button", {
        name: /^Expand (Bots|Artifacts)$/u,
      }),
    ).toHaveLength(2);

    await openMoreActions();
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
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Expand Artifacts" }));
    await openMoreActions();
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
  });

  it.each(["stacked", "lone"] as const)(
    "ends indexed selection when Artifacts folds in the %s layout",
    async (layout) => {
      if (layout === "lone") {
        act(() => {
          applyRail(
            unstackRailPanel(currentLayoutArrangement(), "railArtifacts").rail,
          );
        });
      }
      await openSelection();
      if (layout === "lone") {
        expect(
          screen.getAllByTestId(/^epic-left-panel-section-/u),
        ).toHaveLength(1);
      } else {
        expect(
          screen.getByRole("button", { name: "Collapse Bots" }),
        ).not.toBeNull();
      }
      await select("a-1", "a-2");
      expect(
        screen.getByTestId("epic-sidebar-artifact-selection-count"),
      ).not.toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Collapse Artifacts" }),
      );
      expect(
        screen.queryByTestId("epic-sidebar-artifact-selection-count"),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
      expect(
        screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Expand Artifacts" }));

      expect(
        screen.queryByTestId("epic-sidebar-artifact-selection-count"),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
      expect(
        screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Add artifact" }),
      ).not.toBeNull();
    },
  );

  it("does not restore indexed ticks after filtering while lone Artifacts is folded", async () => {
    act(() => {
      applyRail(
        unstackRailPanel(currentLayoutArrangement(), "railArtifacts").rail,
      );
    });
    await openSelection();
    await select("a-1", "a-2");
    fireEvent.click(screen.getByRole("button", { name: "Collapse Artifacts" }));

    await toggleFileTypeFilter();
    fireEvent.click(screen.getByRole("button", { name: "Expand Artifacts" }));
    expect(
      screen.queryByTestId("epic-sidebar-artifact-selection-count"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
    expect(
      screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
    ).toBeNull();

    await openMoreActions();
    expect(
      screen
        .getByRole("menuitem", { name: "Select artifacts" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await closeMenu();
    await toggleFileTypeFilter();

    const rowCount = screen.getAllByRole("treeitem").length;
    expect(rowCount).toBeGreaterThan(0);
    await chooseSelectArtifacts();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(
      screen
        .getByTestId("epic-sidebar-artifact-selection-count")
        .textContent.replace(/\s+/gu, " ")
        .trim(),
    ).toBe(`${rowCount} selected`);
  });

  it("does not restore indexed ticks after searching while lone Artifacts is folded", async () => {
    act(() => {
      applyRail(
        unstackRailPanel(currentLayoutArrangement(), "railArtifacts").rail,
      );
    });
    await openSelection();
    await select("a-1", "a-2");
    fireEvent.click(screen.getByRole("button", { name: "Collapse Artifacts" }));

    await openMoreActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Search artifacts" }));
    const input = await screen.findByRole("combobox", {
      name: "Search artifacts",
    });
    await userEvent.type(input, "no-matching-artifact-title");

    if (!(input instanceof HTMLInputElement)) {
      throw new Error("artifact search did not render an input");
    }
    expect(input.value).toBe("no-matching-artifact-title");
    expect(
      screen.queryByTestId("epic-sidebar-artifact-selection-count"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
    expect(
      screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
    ).toBeNull();
  });

  it("keeps phone drawer search independent of desktop fold state", async () => {
    useLeftPanelStore.setState({
      mainCollapsedByTabId: { [TAB_ID]: true },
      panelSectionCollapsedByPanelId: { artifacts: true },
    });
    const before = {
      mainCollapsedByTabId: {
        ...useLeftPanelStore.getState().mainCollapsedByTabId,
      },
      panelSectionCollapsedByPanelId: {
        ...useLeftPanelStore.getState().panelSectionCollapsedByPanelId,
      },
    };
    renderDrawer();
    await waitFor(() =>
      expect(
        screen.getByTestId("epic-sidebar-item-a-1").closest("[inert]"),
      ).toBeNull(),
    );

    await openMoreActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Search artifacts" }));
    const input = screen.getByRole("combobox", { name: "Search artifacts" });

    expect(input).toBe(document.activeElement);
    expect({
      mainCollapsedByTabId: {
        ...useLeftPanelStore.getState().mainCollapsedByTabId,
      },
      panelSectionCollapsedByPanelId: {
        ...useLeftPanelStore.getState().panelSectionCollapsedByPanelId,
      },
    }).toEqual(before);
  });

  it("starts a bulk export while the list is held and fetches the plan once it answers", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-3", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await openSelection();
    await select("a-1", "a-3");
    fireEvent.keyDown(exportButton(), { key: "Enter" });
    const item = await screen.findByTestId(
      "epic-sidebar-export-selected-markdown",
    );

    act(() => rig.lane.setIndexConfirmed(false));
    expect(screen.getByTestId("epic-sidebar-export-selected-markdown")).toBe(
      item,
    );
    expect(isDisabled(item)).toBe(false);
    fireEvent.click(item);
    expect(stream.plans).toEqual([]);

    act(() => rig.lane.setIndexConfirmed(true));
    expect(Object.values(await savedArchive()).sort()).toEqual([
      "Body of a-1",
      "Body of a-3",
    ]);
  });

  it("opens bulk Export during a reconnect for two shown Markdown documents", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-3", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await openSelection();
    await select("a-1", "a-3");

    act(() => rig.lane.setIndexConfirmed(false));
    expect(isDisabled(exportButton())).toBe(false);
    fireEvent.keyDown(exportButton(), { key: "Enter" });
    const item = await screen.findByTestId(
      "epic-sidebar-export-selected-markdown",
    );
    expect(isDisabled(item)).toBe(false);
    fireEvent.click(item);
    expect(stream.plans).toEqual([]);

    act(() => rig.lane.setIndexConfirmed(true));
    expect(Object.values(await savedArchive()).sort()).toEqual([
      "Body of a-1",
      "Body of a-3",
    ]);
  });

  it("exports two selected Markdown artifacts as one ZIP read from one plan, asking the computer nothing", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-3", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await openSelection();
    await select("a-1", "a-3");

    await chooseExport("markdown");

    const files = await savedArchive();
    expect(Object.values(files).sort()).toEqual(["Body of a-1", "Body of a-3"]);
    expect(stream.plans).toHaveLength(1);
    expect(stream.plans[0].request.selection).toEqual({
      kind: "selection",
      selection: { positions: [], include: ["a-1", "a-3"], exclude: [] },
      includeNested: false,
    });
    expect(stream.bodies.map((body) => body.request)).toEqual(
      ["a-1", "a-3"].map((artifactId) => ({
        epicId: EPIC_ID,
        artifactId,
        authorityEpoch: PLAN_EPOCH,
        identityGuard: null,
      })),
    );
    expect(rig.questions.requests("canExportSelection")).toHaveLength(0);
  });

  it("exports a selected parent and its expanded child as two direct picks, with no descendants added", async () => {
    rig.lane.upsert([
      entryOf("c-1", { kind: "spec", title: "Spec c-1", parentId: "a-1" }),
    ]);
    stream.servePlan([
      entry("a-1", null),
      entry("c-1", "a-1"),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await openSelection();
    await screen.findByTestId("epic-sidebar-item-a-1");
    expand("a-1");
    await select("c-1", "a-1");

    await chooseExport("markdown");

    expect(await savedArchive()).toEqual({
      "Spec a-1/Spec a-1.md": "Body of a-1",
      "Spec a-1/Spec c-1.md": "Body of c-1",
    });
    const wire = stream.plans[0].request.selection;
    if (wire.kind !== "selection") throw new Error("not a selection");
    expect({
      positions: wire.selection.positions,
      include: [...wire.selection.include].sort(),
      exclude: wire.selection.exclude,
      includeNested: wire.includeNested,
    }).toEqual({
      positions: [],
      include: ["a-1", "c-1"],
      exclude: [],
      includeNested: false,
    });
    expect(stream.bodies).toHaveLength(2);
    expect(rig.questions.requests("canExportSelection")).toHaveLength(0);
  });

  it("keeps the export eligible after the Delete confirmation for the same selection met an entry too large to read", async () => {
    rig.questions.answer("summarizeSubtrees", (request) =>
      request.cursor === null
        ? {
            kind: "answer",
            subtrees: [
              { artifactId: "a-1", subtreeToken: "token-a-1", selected: 1 },
            ],
            notLive: [],
            selectedByKind: { ...NONE, spec: 1 },
            descendantsByKind: NONE,
            nextCursor: "cursor-1",
          }
        : { kind: "unavailable", reason: "entryTooLarge" },
    );
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await openSelection();
    await select("a-1", "a-2");

    fireEvent.click(
      await screen.findByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    await screen.findByRole("dialog");
    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(2),
    );
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await chooseExport("markdown");

    expect(Object.keys(await savedArchive()).sort()).toEqual([
      "Spec a-1.md",
      "Spec a-2.md",
    ]);
    expect(rig.questions.requests("deleteSubtree")).toHaveLength(0);
    expect(rig.questions.requests("canExportSelection")).toHaveLength(0);
  });

  it("opens no plan from either old menu item that is still mounted while a different positive selection replaces the first", async () => {
    // Radix keeps closed content mounted while a CSS exit animation runs, and
    // the test DOM runs none. Presence reads the computed style it captured
    // when the content mounted, so each element answers with a style decided
    // at access time: an exit animation that never ends once closed.
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) =>
        new Proxy(real(element, pseudo), {
          get(target, property) {
            if (property === "animationName") {
              return element.getAttribute("data-state") === "closed"
                ? "menu-exit"
                : "none";
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function"
              ? (...args: unknown[]): unknown =>
                  Reflect.apply(value, target, args)
              : value;
          },
        }),
    );
    try {
      stream.servePlan([]);
      await openSelection();
      await select("a-1", "a-2");
      await waitFor(() => expect(isDisabled(exportButton())).toBe(false));
      fireEvent.keyDown(exportButton(), { key: "Enter" });
      const oldMarkdown = await screen.findByTestId(
        "epic-sidebar-export-selected-markdown",
      );
      const oldPdf = screen.getByTestId("epic-sidebar-export-selected-pdf");

      await select("a-3", "a-2");

      expect(document.body.contains(oldMarkdown)).toBe(true);
      expect(document.body.contains(oldPdf)).toBe(true);
      expect(isDisabled(exportButton())).toBe(false);
      expect(isDisabled(oldMarkdown)).toBe(true);
      expect(isDisabled(oldPdf)).toBe(true);
      await act(async () => {
        fireEvent.click(oldMarkdown);
        fireEvent.click(oldPdf);
        fireEvent.keyDown(oldMarkdown, { key: "Enter" });
        await Promise.resolve();
      });

      expect(
        rig.queryClient.getMutationCache().findAll({
          mutationKey: epicMutationKeys.exportArtifacts(),
        }),
      ).toHaveLength(0);
      expect(stream.opened).toEqual([]);
      expect(stream.plans).toHaveLength(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("offers nothing for one selected artifact and opens no stream", async () => {
    stream.servePlan([]);
    await openSelection();
    await select("a-1");

    fireEvent.pointerEnter(exportButton());
    fireEvent.keyDown(exportButton(), { key: "Enter" });

    expect(isDisabled(exportButton())).toBe(true);
    expect(
      screen.queryByTestId("epic-sidebar-export-selected-markdown"),
    ).toBeNull();
    expect(stream.opened).toEqual([]);
  });

  it.each([
    { held: false, standing: "connected" },
    { held: true, standing: "reconnecting" },
  ])(
    "keeps the selection export closed for one Markdown artifact and one file while $standing",
    async ({ held }) => {
      rig.lane.upsert([entryOf("f-1", { kind: "file", title: "File one" })]);
      await openSelection();
      await select("a-1", "f-1");
      if (held) act(() => rig.lane.setIndexConfirmed(false));

      fireEvent.keyDown(exportButton(), { key: "Enter" });

      expect(isDisabled(exportButton())).toBe(true);
      expect(
        screen.queryByTestId("epic-sidebar-export-selected-markdown"),
      ).toBeNull();
      expect(stream.opened).toEqual([]);
    },
  );

  it("offers no export when the negotiated body minor could serve the old room", async () => {
    await openSelection();
    await select("a-1", "a-2");
    await waitFor(() => expect(isDisabled(exportButton())).toBe(false));
    act(() => {
      stream.setSchemaVersion("artifact.subscribe", { major: 1, minor: 1 });
    });

    fireEvent.keyDown(exportButton(), { key: "Enter" });

    expect(isDisabled(exportButton())).toBe(true);
    expect(
      screen.queryByTestId("epic-sidebar-export-selected-markdown"),
    ).toBeNull();
    expect(stream.opened).toEqual([]);
  });

  it("waits for export and body support, then reads at the older negotiated body minor", async () => {
    stream.setSupport("epic.index.exportSelection", "unsupported");
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await openSelection();
    await select("a-1", "a-2");

    await waitFor(() => expect(isDisabled(exportButton())).toBe(true));
    stream.setSchemaVersion("artifact.subscribe", null);
    stream.setSupport("epic.index.exportSelection", "supported");
    await chooseExport("markdown");
    expect(stream.opened).toEqual([]);

    stream.setSchemaVersion("artifact.subscribe", { major: 1, minor: 6 });

    expect(await savedArchive()).toEqual({
      "Spec a-1.md": "Body of a-1",
      "Spec a-2.md": "Body of a-2",
    });
    expect(stream.bodies.map((body) => body.request)).toEqual(
      ["a-1", "a-2"].map((artifactId) => ({
        epicId: EPIC_ID,
        artifactId,
        authorityEpoch: PLAN_EPOCH,
      })),
    );
    expect(stream.bodies.map((body) => body.version.minor)).toEqual([6, 6]);
  });

  it("writes the current same-id body after reopening while keeping the plan's title and parent", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", "a-1"),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    stream.serveBodies((body) => {
      if (body.artifactId === "a-2" && body.attempt === 0) {
        body.emitUnavailable("bodyMoved", true);
        return;
      }
      body.emitDoc(
        body.artifactId === "a-2" ? "Replacement body" : "Parent body",
      );
    });
    await openSelection();
    await select("a-1", "a-2");

    await chooseExport("markdown");

    expect(await savedArchive()).toEqual({
      "Spec a-1/Spec a-1.md": "Parent body",
      "Spec a-1/Spec a-2.md": "Replacement body",
    });
    expect(stream.plans).toHaveLength(1);
    expect(stream.bodies.map((body) => body.request)).toEqual(
      ["a-1", "a-2", "a-2"].map((artifactId) => ({
        epicId: EPIC_ID,
        artifactId,
        authorityEpoch: PLAN_EPOCH,
        identityGuard: null,
      })),
    );
  });

  it("does not save a bulk archive when the plan has only one entry", async () => {
    stream.servePlan([
      entry("a-1", null),
      endFrame({ entries: 1, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await openSelection();
    await select("a-1", "a-2");

    await chooseExport("markdown");

    await waitFor(() =>
      expect(toasts.messages).toContain("Failed to export artifacts"),
    );
    expect(stream.bodies).toHaveLength(1);
    expect(saves.blobs).toHaveLength(0);
  });

  it("writes the readable bodies, names the ones it skipped, and keeps a child whose parent was unreadable", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", "a-1"),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    stream.serveBodies((body) => {
      if (body.artifactId === "a-1") {
        body.emitUnavailable("artifactNotFound", true);
        return;
      }
      body.emitDoc(`Body of ${body.artifactId}`);
    });
    await openSelection();
    await select("a-1", "a-2");

    await chooseExport("markdown");

    const files = await savedArchive();
    expect(Object.keys(files)).toEqual(["Spec a-1/Spec a-2.md"]);
    expect(toasts.messages).toContain("Exported 1 of 2 artifacts.");
  });

  it("waits to save until the computer supplies an export plan", async () => {
    stream.servePlan([unavailablePlanFrame()]);
    await openSelection();
    await select("a-1", "a-2");
    await chooseExport("markdown");

    await waitFor(() => expect(stream.plans[0]?.closed).toBe(true));
    expect(toasts.messages).toHaveLength(0);
    expect(saves.blobs).toHaveLength(0);
    expect(stream.bodies).toHaveLength(0);

    stream.servePlan([
      entry("a-1", null),
      entry("a-2", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    expect(Object.values(await savedArchive()).sort()).toEqual([
      "Body of a-1",
      "Body of a-2",
    ]);
  });

  it("saves nothing when the stream to the computer closes while a body is read", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    stream.serveBodies(() => undefined);
    await openSelection();
    await select("a-1", "a-2");

    await chooseExport("markdown");
    await waitFor(() => expect(stream.bodies).toHaveLength(2));
    act(() => stream.stream.close("test-closed"));

    await waitFor(() => expect(toasts.messages).not.toHaveLength(0));
    expect(saves.blobs).toHaveLength(0);
    expect(stream.plans[0].closed).toBe(true);
  });

  it("closes the unfinished export attempt while the index subscription is down", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    stream.serveBodies(() => undefined);
    await openSelection();
    await select("a-1", "a-2");

    await chooseExport("markdown");
    await waitFor(() => expect(stream.bodies).toHaveLength(2));
    act(() => rig.lane.sessions[0].drop());

    await waitFor(() =>
      expect(stream.bodies.every((body) => body.closed)).toBe(true),
    );
    expect(saves.blobs).toHaveLength(0);
  });

  it("saves nothing when the next body negotiates below the floor and reports stale authority", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", null),
      entry("a-3", null),
      endFrame({ entries: 3, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    stream.serveBodies((body) => {
      if (body.artifactId === "a-1") {
        stream.setBodyNegotiatedVersion({ major: 1, minor: 1 });
        body.emitDoc("First body");
      } else if (body.artifactId === "a-2") {
        body.emitDoc("Second body");
      } else {
        body.emitUnavailable("staleAuthorityEpoch", true);
      }
    });
    await openSelection();
    await select("a-1", "a-2", "a-3");

    await chooseExport("markdown");

    await waitFor(() =>
      expect(toasts.messages).toContain("Failed to export artifacts"),
    );
    expect(stream.bodies.map((body) => body.version.minor)).toEqual([
      ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
      ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
      1,
    ]);
    expect(stream.stream.getMethodSchemaVersion("artifact.subscribe")).toEqual({
      major: 1,
      minor: ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
    });
    expect(saves.blobs).toHaveLength(0);
  });

  it("takes no second export while one is running", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("a-2", null),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    stream.serveBodies(() => undefined);
    await openSelection();
    await select("a-1", "a-2");

    await chooseExport("markdown");
    await waitFor(() => expect(stream.bodies).toHaveLength(2));
    await waitFor(() => expect(isDisabled(exportButton())).toBe(true));
    fireEvent.keyDown(exportButton(), { key: "Enter" });

    expect(stream.plans).toHaveLength(1);
    expect(screen.queryByTestId("epic-sidebar-export-selected-pdf")).toBeNull();
  });

  it("offers no export and opens no stream on a computer that does not serve the plan", async () => {
    stream.setSupport("epic.index.exportSelection", "unsupported");
    stream.servePlan([]);
    await openSelection();
    await select("a-1", "a-2");

    await waitFor(() => expect(isDisabled(exportButton())).toBe(true));
    fireEvent.keyDown(exportButton(), { key: "Enter" });

    expect(
      screen.queryByTestId("epic-sidebar-export-selected-markdown"),
    ).toBeNull();
    expect(stream.plans).toHaveLength(0);
    expect(stream.opened).toEqual([]);
  });

  it("can press single Export from an open menu while its row pin is held", async () => {
    stream.servePlan([
      entryFrame({
        id: "a-1",
        parentId: null,
        title: "Current Spec",
        authorityEpoch: PLAN_EPOCH,
      }),
      endFrame({ entries: 1, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    renderPanel();
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "Artifact actions for Spec one",
      }),
      { button: 0 },
    );
    const id = "epic-sidebar-export-markdown-a-1";
    const item = await screen.findByTestId(id);
    act(() => rig.lane.setIndexConfirmed(false));
    expect(screen.getByTestId(id)).toBe(item);
    expect(isDisabled(item)).toBe(false);
    fireEvent.click(item);
    expect(stream.plans).toHaveLength(0);

    act(() => rig.lane.setIndexConfirmed(true));
    await waitFor(() => expect(saves.blobs).toHaveLength(1));
    expect(stream.bodies.map((body) => body.artifactId)).toEqual(["a-1"]);
    expect(saves.names).toEqual(["Current Spec.md"]);
  });

  it("does not export with a pinned title when the computer cannot serve an export plan", async () => {
    stream.setSupport("epic.index.exportSelection", "unsupported");
    renderPanel();
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "Artifact actions for Spec one",
      }),
      { button: 0 },
    );
    const entry = await screen.findByTestId("epic-sidebar-export-markdown-a-1");
    expect(isDisabled(entry)).toBe(true);
    fireEvent.click(entry);
    expect(stream.opened).toEqual([]);
    expect(saves.blobs).toEqual([]);
  });
});
