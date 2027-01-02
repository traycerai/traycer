import type { ReactNode } from "react";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import * as writePress from "@/hooks/use-write-press";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer-clients/shared/host-transport/remote/config";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { EPIC_INDEX_MAX_ROWS_PER_RANGE } from "@traycer/protocol/host/epic/index-subscribe";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import {
  deriveEpicWriteCommandAlert,
  summarizeEpicWriteCommands,
} from "@/lib/epic-sync-pill-state";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  ArtifactIndexSessionContext,
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import { artifactPageRowSightings } from "@/stores/epics/artifact-index/artifact-page-cache";
import { createArtifactPageSession } from "@/stores/epics/artifact-index/artifact-page-session";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { findOpenArtifactInTab } from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";

const notices = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("sonner", () => {
  const record = (message: string) => {
    notices.messages.push(message);
    return "toast";
  };
  return {
    toast: Object.assign(record, {
      error: record,
      message: record,
      warning: record,
      dismiss: () => undefined,
    }),
  };
});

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

let rig: IndexLaneRig;
let pageIndex: ArtifactIndexSession | null = null;
let closePages: (() => void) | null = null;

const TOP_LEVEL_IDS = ["a-1", "a-2", "a-3"];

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

function PagedArtifactSection(props: {
  readonly session: ArtifactIndexSession;
  readonly children: ReactNode;
}): ReactNode {
  const attached = useArtifactIndexSession();
  if (attached === null) return null;

  return (
    <ArtifactIndexSessionContext.Provider value={props.session}>
      {props.children}
    </ArtifactIndexSessionContext.Provider>
  );
}

function renderArtifactSection(tabId: string): void {
  const section = (
    <SnapshotLoadingProvider value={SNAPSHOT_LOADED}>
      <section data-testid="artifact-view-a">
        <EpicLeftPanelLoneSection
          epicId={EPIC_ID}
          tabId={tabId}
          panelId="artifacts"
        />
      </section>
    </SnapshotLoadingProvider>
  );
  render(
    pageIndex === null ? (
      section
    ) : (
      <PagedArtifactSection session={pageIndex}>{section}</PagedArtifactSection>
    ),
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

async function pressDelete(): Promise<void> {
  fireEvent.click(
    await screen.findByTestId("epic-sidebar-delete-selected-artifacts"),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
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

const DELETE_METHODS = ["epic.deleteArtifact"];

beforeEach(() => {
  notices.messages.length = 0;
  useEpicSidebarExpansionStore.setState(
    useEpicSidebarExpansionStore.getInitialState(),
    true,
  );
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
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, DELETE_METHODS);
  rig.lane.upsert([
    entryOf("a-1", { kind: "spec", title: "Spec one" }),
    entryOf("a-2", { kind: "spec", title: "Spec two" }),
    entryOf("a-3", { kind: "spec", title: "Spec three" }),
  ]);
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  closePages?.();
  closePages = null;
  pageIndex?.dispose();
  pageIndex = null;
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

  it("keeps Select all and Delete disabled when another tab filters the task's tree", async () => {
    const user = userEvent.setup();
    renderArtifactSections();
    const viewA = within(screen.getByTestId("artifact-view-a"));
    const viewB = within(screen.getByTestId("artifact-view-b"));

    const search = await openSearchAndSelectArtifactsInView(
      screen.getByTestId("artifact-view-a"),
    );

    rig.questions.answer("deleteArtifact", { deleted: true });
    await user.click(viewA.getByTestId("epic-sidebar-select-a-1"));
    const remove = () =>
      viewA.getByTestId("epic-sidebar-delete-selected-artifacts");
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
    ).toBe("1 selected");
    expect(isDisabled(remove())).toBe(true);
    fireEvent.click(remove());
    expect(rig.questions.requests("deleteArtifact")).toEqual([]);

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
    fireEvent.click(remove());
    await waitFor(() =>
      expect(rig.questions.requests("deleteArtifact")).toEqual([
        { epicId: EPIC_ID, artifactId: "a-1" },
      ]),
    );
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

  it.each(["row", "selection"] as const)(
    "closes the open tab after a successful %s Delete while its old pin is still live",
    async (surface) => {
      const canvas = useEpicCanvasStore.getState();
      const tabId = canvas.openEpicTab(EPIC_ID, "Task");
      const tile = {
        id: "a-1",
        instanceId: "delete-before-pin-update",
        type: "spec" as const,
        name: "Spec one",
        hostId: mockLocalHostEntry.hostId,
      };
      canvas.openTileInTab(tabId, tile);
      useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
      const attempt = rig.questions.holdNext("deleteArtifact");
      if (surface === "row") {
        renderArtifactSection(tabId);
        await screen.findByTestId("epic-sidebar-more-a-1");
      } else await openSelection(tabId);

      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      if (session === null) throw new Error("Expected an active index session");
      const releasePin = session.acquirePin(tile.id, "row");
      try {
        await waitFor(() => {
          expect(session.pinAnswerConfirmed(tile.id)).toBe(true);
          expect(readArtifactPin(session, tile.id, "row").state).toBe("live");
        });
        if (surface === "row") {
          fireEvent.pointerDown(
            await screen.findByTestId("epic-sidebar-more-a-1"),
            { button: 0, ctrlKey: false },
          );
          fireEvent.click(
            await screen.findByRole("menuitem", { name: "Delete" }),
          );
        } else {
          fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
          await pressDelete();
        }
        expect((await attempt.requested).artifactId).toBe(tile.id);
        act(() => attempt.release({ deleted: true }));
        await waitFor(() =>
          expect(
            useEpicCanvasStore.getState().canvasByTabId[tabId]
              ?.tilesByInstanceId[tile.instanceId],
          ).toBeUndefined(),
        );
        expect(readArtifactPin(session, tile.id, "row").state).toBe("live");
      } finally {
        releasePin();
      }
    },
  );

  it("closes the original tile when a row Delete succeeds during a selection Delete", async () => {
    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTab(EPIC_ID, "Task");
    const artifactId = "a-1";
    const instanceId = "overlapping-deletes";
    canvas.openTileInTab(tabId, {
      id: artifactId,
      instanceId,
      type: "spec",
      name: "Spec one",
      hostId: mockLocalHostEntry.hostId,
    });
    useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
    const row = rig.questions.holdNext("deleteArtifact");
    const selection = rig.questions.holdNext("deleteArtifact");
    await act(() => Promise.resolve(renderArtifactSection(tabId)));
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("Expected an active index session");
    const releasePin = session.acquirePin(artifactId, "row");
    const readMark = () =>
      useEpicCanvasStore.getState().ownArtifactDeletionTabs.get(instanceId);
    try {
      await act(async () => {
        await session.awaitPinAnswer(artifactId, "row", null);
      });
      expect(readArtifactPin(session, artifactId, "row").state).toBe("live");

      fireEvent.pointerDown(screen.getByTestId("epic-sidebar-more-a-1"), {
        button: 0,
        ctrlKey: false,
      });
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      expect((await row.requested).artifactId).toBe(artifactId);
      const rowMark = readMark();
      expect(rowMark).toBeDefined();

      act(() => {
        usePanelHeaderMenuStore
          .getState()
          .setMenuOpen(tabId, "artifacts", "more", true);
      });
      fireEvent.click(screen.getByText("Select artifacts"));
      fireEvent.click(screen.getByTestId("epic-sidebar-select-a-1"));
      const selectionMarked = Promise.withResolvers<void>();
      const unsubscribe = useEpicCanvasStore.subscribe(() => {
        const mark = readMark();
        if (mark !== undefined && mark !== rowMark) selectionMarked.resolve();
      });
      try {
        await act(() => {
          fireEvent.click(
            screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
          );
          return selectionMarked.promise;
        });
      } finally {
        unsubscribe();
      }
      expect(readMark()).toBeDefined();
      expect(readMark()).not.toBe(rowMark);

      await act(() => Promise.resolve(row.release({ deleted: true })));
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          instanceId
        ],
      ).toBeUndefined();
      expect(readMark()).toBeUndefined();
      expect((await selection.requested).artifactId).toBe(artifactId);
      await act(() => Promise.resolve(selection.release({ deleted: false })));
    } finally {
      releasePin();
    }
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
    const first = rig.questions.holdNext("deleteArtifact");
    const last = rig.questions.holdNext("deleteArtifact");
    await openSelection(tabId);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-3"));

    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("Expected an active index session");
    const releasePin = session.acquirePin(tile.id, "row");
    try {
      await pressDelete();
      expect((await first.requested).artifactId).toBe(tile.id);
      expect((await last.requested).artifactId).toBe("a-3");
      const deleted = { deleted: true };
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
      await waitFor(() =>
        expect(
          screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
        ).toBeNull(),
      );
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          tile.instanceId
        ],
      ).toEqual(tile);
    } finally {
      releasePin();
    }
  });

  it("keeps a restored tile reopened after its last Delete pin is released", async () => {
    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTab(EPIC_ID, "Task");
    const tile = {
      id: "a-1",
      instanceId: "restored-from-back",
      type: "spec" as const,
      name: "Spec one",
      hostId: mockLocalHostEntry.hostId,
    };
    canvas.openTileInTab(tabId, tile);
    canvas.openTileInTab(tabId, {
      ...tile,
      id: "a-3",
      instanceId: "still-open",
      name: "Spec three",
    });
    const original = findOpenArtifactInTab(tabId, tile.id);
    if (original === null) throw new Error("Expected an open artifact tile");
    useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
    const first = rig.questions.holdNext("deleteArtifact");
    const last = rig.questions.holdNext("deleteArtifact");
    await openSelection(tabId);
    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-3"));

    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("Expected an active index session");
    const releasePin = session.acquirePin(tile.id, "row");
    try {
      await act(async () => {
        await session.awaitPinAnswer(tile.id, "row", null);
      });
      await pressDelete();
      expect((await first.requested).artifactId).toBe(tile.id);
      expect((await last.requested).artifactId).toBe("a-3");
      await act(() => {
        rig.lane.remove([markerOf(tile.id)]);
        return Promise.resolve(first.release({ deleted: true }));
      });
      expect(readArtifactPin(session, tile.id, "row").state).toBe("deleted");
      await act(() => {
        canvas.closeCanvasTab(tabId, original.paneId, tile.instanceId);
        return Promise.resolve(releasePin());
      });
      expect(session.store.getState().pins[tile.id]).toBeUndefined();

      await act(() => {
        rig.lane.upsert([
          entryOf(tile.id, { kind: "spec", title: "Restored spec" }),
        ]);
        return Promise.resolve(
          canvas.restoreClosedTilePreview(tabId, original.paneId, tile),
        );
      });
      expect(screen.queryByText("Restored spec")).not.toBeNull();
      expect(findOpenArtifactInTab(tabId, tile.id)?.instanceId).toBe(
        tile.instanceId,
      );

      await act(() => Promise.resolve(last.release({ deleted: true })));
      expect(
        screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
      ).toBeNull();
      expect(findOpenArtifactInTab(tabId, "a-3")).toBeNull();
      expect(screen.queryByText("Restored spec")).not.toBeNull();
      expect(findOpenArtifactInTab(tabId, tile.id)?.instanceId).toBe(
        tile.instanceId,
      );
    } finally {
      releasePin();
    }
  });

  it("sends one delete per picked artifact on a double press", async () => {
    const first = rig.questions.holdNext("deleteArtifact");
    const second = rig.questions.holdNext("deleteArtifact");
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-3"));
    const button = screen.getByTestId("epic-sidebar-delete-selected-artifacts");
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(await first.requested).toEqual({
      epicId: EPIC_ID,
      artifactId: "a-1",
    });
    expect(await second.requested).toEqual({
      epicId: EPIC_ID,
      artifactId: "a-3",
    });
    expect(rig.questions.requests("deleteArtifact")).toHaveLength(2);
    expect(rig.questions.requests("summarizeSubtrees")).toEqual([]);
    expect(rig.questions.requests("deleteSubtree")).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      first.release({ deleted: true });
      second.release({ deleted: true });
    });
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
      ).toBeNull(),
    );
  });

  it("reads the selected level and excludes a row unchecked after Select all", async () => {
    rig.questions.answer("deleteArtifact", { deleted: true });
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByText("Select all"));
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-2"));
    await pressDelete();
    await waitFor(() =>
      expect(rig.questions.requests("deleteArtifact")).toEqual([
        { epicId: EPIC_ID, artifactId: "a-1" },
        { epicId: EPIC_ID, artifactId: "a-3" },
      ]),
    );
    expect(rig.questions.requests("summarizeSubtrees")).toEqual([]);
  });

  function serveParentAndChildPages() {
    const authorityEpoch = rig.lane.authorityEpoch;
    const pages = createArtifactPageSession(EPIC_ID, undefined);
    const parent = entryOf("a-1", { kind: "spec", title: "Spec one" }).artifact;
    let child = entryOf("a-0", {
      kind: "spec",
      title: "Child",
      parentId: parent.id,
    }).artifact;
    let published = 1;
    const attachment = pages.attach({
      authorityEpoch,
      current: () => true,
      read: (request) => {
        const nested = child.parentId !== null;
        const parentRow = {
          row: "artifact" as const,
          artifact: parent,
          childCount: Number(nested),
        };
        const childRow = {
          row: "artifact" as const,
          artifact: child,
          childCount: 0,
        };
        return Promise.resolve({
          authorityEpoch,
          revision: { published, edits: 0 },
          windows: request.windows.map(
            ({ position, offset, limit, points }) => {
              let rows: (typeof parentRow)[] = [];
              if (position.kind === "root") {
                rows = nested ? [parentRow] : [parentRow, childRow];
              } else if (
                position.kind === "artifact" &&
                position.artifactId === parent.id &&
                nested
              ) {
                rows = [childRow];
              }
              return {
                total: rows.length,
                folderCount: 0,
                rows: rows.slice(offset, offset + limit),
                points: (points ?? []).map((point) => {
                  if (point.row !== "artifact") return null;
                  const at = rows.findIndex(
                    (row) => row.artifact.id === point.artifactId,
                  );
                  return at < 0 ? null : at;
                }),
              };
            },
          ),
          ids: request.ids.map((artifactId) => {
            const row = artifactId === parent.id ? parentRow : childRow;
            return row.artifact.id !== artifactId
              ? { artifactId, result: "unknown" }
              : {
                  artifactId,
                  result: "live",
                  row: {
                    artifact: row.artifact,
                    childCount: row.childCount,
                    parent: nested && artifactId === child.id ? 0 : null,
                    refs: null,
                  },
                };
          }),
          ancestors: [
            [
              {
                step: "artifact",
                id: parent.id,
                kind: parent.kind,
                title: parent.title,
                folderName: parent.folderName,
                relativePath: parent.relativePath,
              },
              null,
            ],
          ],
          reveal:
            request.reveal === undefined
              ? null
              : { artifactId: request.reveal.artifactId, result: "unknown" },
        });
      },
    });
    closePages = () => attachment.close();
    pageIndex = createArtifactPageReaders(EPIC_ID, pages);
    return {
      pages,
      moveChildToRoot() {
        child = { ...child, parentId: null };
        published++;
        attachment.notice({
          kind: "artifactsChanged",
          hasBinaryPayload: false,
          authorityEpoch,
          revision: { published, edits: 0 },
          deletedIds: [],
          deletionsOverflowed: false,
        });
      },
    };
  }

  async function selectParentAndChild(source: "stream" | "pages") {
    const paged = source === "pages" ? serveParentAndChildPages() : null;
    rig.lane.upsert([
      entryOf("a-0", { kind: "spec", title: "Child", parentId: "a-1" }),
    ]);
    await openSelection(TAB_ID);
    const parent = await screen.findByTestId("epic-sidebar-item-a-1");
    const chevron = parent.querySelector<HTMLElement>("span.cursor-pointer");
    if (chevron === null) throw new Error("parent has no expansion control");
    fireEvent.click(chevron);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-0"));
    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-1"));
    return paged;
  }

  it("counts a selected child as deleted with its parent when the index refreshes before the reply", async () => {
    const parent = rig.questions.holdNext("deleteArtifact");
    await selectParentAndChild("stream");
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the open index");
    await pressDelete();
    expect((await parent.requested).artifactId).toBe("a-1");

    act(() => rig.lane.remove([markerOf("a-1"), markerOf("a-0")]));
    act(() => rig.lane.setIndexConfirmed(false));
    await waitFor(() =>
      expect(session.store.getState().indexConfirmed).toBe(false),
    );
    act(() => rig.lane.setIndexConfirmed(true));
    await waitFor(() =>
      expect(session.store.getState().indexConfirmed).toBe(true),
    );
    act(() => parent.release({ deleted: true }));
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull(),
    );

    expect(
      rig.questions
        .requests("deleteArtifact")
        .map(({ artifactId }) => artifactId),
    ).toEqual(["a-1"]);
    expect(notices.messages).toEqual([]);
  });

  it.each(["stream", "pages"] as const)(
    "waits for the selected parent's reply and counts its child as deleted with it (%s)",
    async (source) => {
      const parent = rig.questions.holdNext("deleteArtifact");
      await selectParentAndChild(source);
      const deleteButton = screen.getByTestId(
        "epic-sidebar-delete-selected-artifacts",
      );
      const label = deleteButton.getAttribute("aria-label");
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull();
      await pressDelete();

      expect((await parent.requested).artifactId).toBe("a-1");
      expect(rig.questions.requests("deleteArtifact")).toHaveLength(1);
      await screen.findByTestId("epic-sidebar-delete-selection-progress");
      expect(isDisabled(deleteButton)).toBe(true);
      expect(deleteButton.getAttribute("aria-label")).toBe(label);
      act(() => parent.release({ deleted: true }));
      await waitFor(() =>
        expect(
          screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
        ).toBeNull(),
      );
      expect(rig.questions.requests("deleteArtifact")).toHaveLength(1);
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull();
      expect(notices.messages).toEqual([]);
    },
  );

  it.each(["stream", "pages"] as const)(
    "deletes the child after a refusal and keeps the refused parent selected (%s)",
    async (source) => {
      const parent = rig.questions.holdNext("deleteArtifact");
      const child = rig.questions.holdNext("deleteArtifact");
      await selectParentAndChild(source);
      await pressDelete();

      expect((await parent.requested).artifactId).toBe("a-1");
      expect(rig.questions.requests("deleteArtifact")).toHaveLength(1);
      act(() => parent.release({ deleted: false }));
      expect((await child.requested).artifactId).toBe("a-0");
      act(() => child.release({ deleted: true }));
      await waitFor(() =>
        expect(notices.messages).toContain(
          "Deleted 1 of 2 selected artifacts. 1 couldn't be deleted.",
        ),
      );
      expect(
        artifactCheckboxInView(screen.getByTestId("artifact-view-a")).checked,
      ).toBe(true);
      expect(
        screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
      ).toBe("1 selected");
    },
  );

  it("deletes a selected child separately after a paged reparent during its parent's Delete", async () => {
    const parent = rig.questions.holdNext("deleteArtifact");
    const child = rig.questions.holdNext("deleteArtifact");
    const paged = await selectParentAndChild("pages");
    if (paged === null) throw new Error("Expected artifact pages");
    await pressDelete();
    expect((await parent.requested).artifactId).toBe("a-1");
    expect(rig.questions.requests("deleteArtifact")).toHaveLength(1);

    act(() => paged.moveChildToRoot());
    await waitFor(() => {
      const sightings = artifactPageRowSightings(
        paged.pages.store.getState().cache,
        "a-0",
      );
      expect(
        sightings.some((row) => row.current && row.artifact.parentId === null),
      ).toBe(true);
    });
    act(() => parent.release({ deleted: true }));
    expect((await child.requested).artifactId).toBe("a-0");
    act(() => child.release({ deleted: true }));
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
      ).toBeNull(),
    );
  });

  it("keeps selection when the serving computer did not negotiate Delete", async () => {
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "epic.index.subscribe",
    ]);
    await openSelection(TAB_ID);
    const checkbox = await screen.findByTestId("epic-sidebar-select-a-1");
    fireEvent.click(checkbox);
    await pressDelete();

    expect(notices.messages).toContain("Couldn't delete artifact.");
    expect(rig.questions.requests("deleteArtifact")).toEqual([]);
    expect(
      screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
    ).toBe("1 selected");
  });

  it("keeps a selection edit made while an earlier Delete is still answering", async () => {
    const receipt = rig.questions.holdNext("deleteArtifact");
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    await pressDelete();
    expect((await receipt.requested).artifactId).toBe("a-1");
    await screen.findByTestId("epic-sidebar-delete-selection-progress");

    const next = await screen.findByTestId("epic-sidebar-select-a-2");
    fireEvent.click(next);
    expect(next).toHaveProperty("checked", true);

    act(() => receipt.release({ deleted: true }));
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull(),
    );

    expect(screen.getByTestId("epic-sidebar-select-a-2")).toHaveProperty(
      "checked",
      true,
    );
    expect(
      rig.questions
        .requests("deleteArtifact")
        .map((request) => request.artifactId),
    ).toEqual(["a-1"]);
  });

  it("does not send the selected child after the task's edit grant ends", async () => {
    const parent = rig.questions.holdNext("deleteArtifact");
    await selectParentAndChild("stream");
    await pressDelete();
    expect((await parent.requested).artifactId).toBe("a-1");
    await screen.findByTestId("epic-sidebar-delete-selection-progress");
    const handle = getEpicSessionController().readTabSnapshot(
      EPIC_ID,
      TAB_ID,
    ).handle;
    if (handle === null) throw new Error("Expected an open task");

    act(() => {
      handle.store.setState({
        permissionRole: null,
        confirmedPermissionRole: null,
      });
      parent.release({ deleted: false });
    });
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull(),
    );

    expect(
      rig.questions
        .requests("deleteArtifact")
        .map((request) => request.artifactId),
    ).toEqual(["a-1"]);
  });

  it("does not send the selected child after another computer serves the task", async () => {
    const parent = rig.questions.holdNext("deleteArtifact");
    await selectParentAndChild("stream");
    await pressDelete();
    expect((await parent.requested).artifactId).toBe("a-1");
    await screen.findByTestId("epic-sidebar-delete-selection-progress");

    act(() => {
      rig.lane.changeAuthorityEpoch("replacement");
      parent.release({ deleted: false });
    });
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull(),
    );

    expect(
      rig.questions
        .requests("deleteArtifact")
        .map((request) => request.artifactId),
    ).toEqual(["a-1"]);
  });

  it("keeps a late delete reply from changing the next account's selection or notice", async () => {
    const receipt = rig.questions.holdNext("deleteArtifact");
    const account = { signedIn: true };
    const press = vi
      .spyOn(writePress, "useWritePress")
      .mockImplementation(() => () => ({
        signIn: { isCurrent: () => account.signedIn },
        notice: { shows: () => account.signedIn, hold: () => undefined },
        legs: new writePress.PressLegs(),
      }));
    try {
      await openSelection(TAB_ID);
      fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
      await pressDelete();
      await receipt.requested;
      await screen.findByTestId("epic-sidebar-delete-selection-progress");

      account.signedIn = false;
      act(() => receipt.release({ deleted: true }));
      await waitFor(() =>
        expect(
          screen.queryByTestId("epic-sidebar-delete-selection-progress"),
        ).toBeNull(),
      );

      expect(
        artifactCheckboxInView(screen.getByTestId("artifact-view-a")).checked,
      ).toBe(true);
      expect(notices.messages).toEqual([]);
    } finally {
      press.mockRestore();
    }
  });

  it.each([
    { standing: "refreshed", secondDeleted: true, expected: [] },
    {
      standing: "refreshed",
      secondDeleted: false,
      expected: [
        "Couldn't confirm all 1 selected artifacts were deleted. Check them and delete any that weren't.",
      ],
    },
    {
      standing: "replaced",
      secondDeleted: true,
      expected: [
        "Couldn't confirm all 2 selected artifacts were deleted. Check them and delete any that weren't.",
      ],
    },
  ])(
    "counts bulk Delete receipts with $standing standing and second deleted $secondDeleted",
    async ({ standing, secondDeleted, expected }) => {
      const first = rig.questions.holdNext("deleteArtifact");
      const second = rig.questions.holdNext("deleteArtifact");
      await openSelection(TAB_ID);
      fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
      fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-3"));
      await pressDelete();
      expect((await first.requested).artifactId).toBe("a-1");
      expect((await second.requested).artifactId).toBe("a-3");
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      if (session === null) throw new Error("expected the open index");
      const before = session.store.getState();

      act(() => rig.lane.remove([markerOf("a-1"), markerOf("a-3")]));
      await waitFor(() => expect(screen.queryByText("Spec one")).toBeNull());
      if (standing === "refreshed") {
        act(() => rig.lane.setIndexConfirmed(false));
        await waitFor(() =>
          expect(session.store.getState().indexConfirmed).toBe(false),
        );
        act(() => rig.lane.setIndexConfirmed(true));
        await waitFor(() => {
          const state = session.store.getState();
          expect(state.indexConfirmed).toBe(true);
          expect(state.indexConfirmations).toBeGreaterThan(
            before.indexConfirmations,
          );
        });
      } else {
        act(() => rig.lane.changeAuthorityEpoch("replacement"));
        await waitFor(() =>
          expect(session.store.getState().authorityEpoch).not.toBe(
            before.authorityEpoch,
          ),
        );
      }
      expect(notices.messages).toEqual([]);
      expect(rig.queryClient.isMutating()).toBeGreaterThan(0);

      act(() => {
        first.release({ deleted: true });
        second.release({ deleted: secondDeleted });
      });
      await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
      expect(notices.messages).toEqual(expected);
    },
  );

  it("keeps the selection when a bulk Delete receipt arrives on reconfirmation", async () => {
    const receipt = rig.questions.holdNext("deleteArtifact");
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    await pressDelete();
    expect((await receipt.requested).artifactId).toBe("a-1");
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the open index");

    act(() => rig.lane.setIndexConfirmed(false));
    await waitFor(() =>
      expect(session.store.getState().indexConfirmed).toBe(false),
    );
    const settled = Promise.withResolvers<void>();
    const unsubscribe = rig.queryClient.getMutationCache().subscribe(() => {
      if (rig.queryClient.isMutating() === 0) settled.resolve();
    });
    try {
      await act(async () => {
        rig.lane.setIndexConfirmed(true);
        expect(session.store.getState().indexConfirmed).toBe(true);
        receipt.release({ deleted: true });
        await settled.promise;
      });
    } finally {
      unsubscribe();
    }

    expect(notices.messages).toEqual([]);
    expect(
      artifactCheckboxInView(screen.getByTestId("artifact-view-a")).checked,
    ).toBe(true);
  });

  it("counts only the unanswered selection when a refusal and a late bulk Delete receipt have arrived", async () => {
    const refusal = rig.questions.holdNext("deleteArtifact");
    const receipt = rig.questions.holdNext("deleteArtifact");
    const unanswered = rig.questions.holdNext("deleteArtifact");
    await openSelection(TAB_ID);
    for (const id of TOP_LEVEL_IDS)
      fireEvent.click(await screen.findByTestId("epic-sidebar-select-" + id));
    await pressDelete();
    expect((await refusal.requested).artifactId).toBe("a-1");
    expect((await receipt.requested).artifactId).toBe("a-2");
    expect((await unanswered.requested).artifactId).toBe("a-3");

    act(() => refusal.release({ deleted: false }));
    await waitFor(() =>
      expect(
        rig.queryClient.isMutating({
          mutationKey: epicMutationKeys.deleteArtifact(),
          exact: true,
        }),
      ).toBe(2),
    );
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the open index");
    act(() => rig.lane.setIndexConfirmed(false));
    await waitFor(() =>
      expect(session.store.getState().indexConfirmed).toBe(false),
    );
    act(() => rig.lane.setIndexConfirmed(true));
    await waitFor(() =>
      expect(session.store.getState().indexConfirmed).toBe(true),
    );
    act(() => receipt.release({ deleted: true }));
    await waitFor(() =>
      expect(
        rig.queryClient.isMutating({
          mutationKey: epicMutationKeys.deleteArtifact(),
          exact: true,
        }),
      ).toBe(1),
    );
    expect(notices.messages).toEqual([]);

    act(() => unanswered.release({ deleted: false }));
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
    expect(notices.messages).toEqual([
      "Couldn't confirm all 1 selected artifacts were deleted. Check them and delete any that weren't.",
    ]);
  });

  it("does not send a queued selection after a refreshed index accepts bulk Delete receipts", async () => {
    rig.lane.upsert([entryOf("a-4", { kind: "spec", title: "Spec four" })]);
    const held = [
      rig.questions.holdNext("deleteArtifact"),
      rig.questions.holdNext("deleteArtifact"),
      rig.questions.holdNext("deleteArtifact"),
    ];
    rig.questions.answer("deleteArtifact", { deleted: true });
    await openSelection(TAB_ID);
    for (const id of [...TOP_LEVEL_IDS, "a-4"]) {
      fireEvent.click(await screen.findByTestId(`epic-sidebar-select-${id}`));
    }
    await pressDelete();
    const sent = await Promise.all(held.map(({ requested }) => requested));
    expect(sent.map(({ artifactId }) => artifactId)).toEqual(TOP_LEVEL_IDS);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the open index");
    const before = session.store.getState();

    act(() => rig.lane.setIndexConfirmed(false));
    await waitFor(() =>
      expect(session.store.getState().indexConfirmed).toBe(false),
    );
    act(() => rig.lane.setIndexConfirmed(true));
    await waitFor(() => {
      const state = session.store.getState();
      expect(state.indexConfirmed).toBe(true);
      expect(state.indexConfirmations).toBeGreaterThan(
        before.indexConfirmations,
      );
    });
    expect(notices.messages).toEqual([]);
    act(() => held.forEach(({ release }) => release({ deleted: true })));
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));

    expect(
      rig.questions
        .requests("deleteArtifact")
        .map(({ artifactId }) => artifactId),
    ).toEqual(TOP_LEVEL_IDS);
    expect(notices.messages).toEqual([
      "Couldn't confirm all 1 selected artifacts were deleted. Check them and delete any that weren't.",
    ]);
  });

  it("keeps a refused artifact selected and reports the existing failure", async () => {
    const attempt = rig.questions.holdNext("deleteArtifact");
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    await pressDelete();
    await screen.findByTestId("epic-sidebar-delete-selection-progress");
    act(() => attempt.release({ deleted: false }));
    await waitFor(() =>
      expect(notices.messages).toContain("Couldn't delete artifact."),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull(),
    );
    expect(
      artifactCheckboxInView(screen.getByTestId("artifact-view-a")).checked,
    ).toBe(true);
  });

  it("reports a lost reply without making a new keyed delete", async () => {
    const attempt = rig.questions.holdNext("deleteArtifact");
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-a-1"));
    await pressDelete();
    expect((await attempt.requested).artifactId).toBe("a-1");
    await screen.findByTestId("epic-sidebar-delete-selection-progress");
    act(() =>
      attempt.reject(
        new HostRpcError({
          code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
          message: "The delete reply is no longer replayable.",
          requestId: "lost-delete",
          method: "epic.deleteArtifact",
          fatalDetails: null,
        }),
      ),
    );

    await waitFor(() =>
      expect(notices.messages).toContain(HOST_UNKNOWN_OUTCOME_NOTICE),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeNull(),
    );
    expect(
      artifactCheckboxInView(screen.getByTestId("artifact-view-a")).checked,
    ).toBe(true);
    expect(rig.questions.artifactDeleteKeys()).toEqual([expect.any(String)]);
  });

  it("reports an authority change during the selected ID read", async () => {
    addWideLevel();
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByText("Select all"));
    const session = rig.lane.sessions[0];
    rig.lane.mode = "queued";
    await pressDelete();
    await waitFor(() => expect(session.queued.length).toBeGreaterThan(0));
    act(() => rig.lane.changeAuthorityEpoch("replacement"));
    await waitFor(() =>
      expect(notices.messages).toContain("Couldn't delete artifact."),
    );
    expect(rig.questions.requests("deleteArtifact")).toEqual([]);
  });

  it("keeps the selection and re-enables Delete when a selected level never answers", async () => {
    const ids = addWideLevel();
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByText("Select all"));
    const deleteButton = screen.getByTestId(
      "epic-sidebar-delete-selected-artifacts",
    );
    const session = rig.lane.sessions[0];
    rig.lane.mode = "queued";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(() => {
        fireEvent.click(deleteButton);
        return vi.advanceTimersByTimeAsync(0);
      });
      expect(session.queued.length).toBeGreaterThan(0);
      expect(isDisabled(deleteButton)).toBe(true);
      expect(
        screen.getByTestId("epic-sidebar-delete-selection-progress"),
      ).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS));
      await act(() => vi.advanceTimersByTimeAsync(1));
    } finally {
      vi.useRealTimers();
    }
    expect(rig.questions.requests("deleteArtifact")).toEqual([]);
    expect(notices.messages).toEqual(["Couldn't delete artifact."]);
    await waitFor(() => expect(isDisabled(deleteButton)).toBe(false));
    expect(
      screen.queryByTestId("epic-sidebar-delete-selection-progress"),
    ).toBeNull();
    expect(
      screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
    ).toBe(`${ids.length + TOP_LEVEL_IDS.length} selected`);
  });

  it.each(["stream", "pages"] as const)(
    "keeps a parent and child selected and leaves the child unsent after the parent's lost reply (%s)",
    async (source) => {
      const parent = rig.questions.holdNext("deleteArtifact");
      await selectParentAndChild(source);
      await pressDelete();
      expect((await parent.requested).artifactId).toBe("a-1");
      act(() =>
        parent.reject(
          new HostRpcError({
            code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
            message: "The delete reply is no longer replayable.",
            requestId: "lost-parent-delete",
            method: "epic.deleteArtifact",
            fatalDetails: null,
          }),
        ),
      );

      const deleteButton = screen.getByTestId(
        "epic-sidebar-delete-selected-artifacts",
      );
      await waitFor(() => expect(isDisabled(deleteButton)).toBe(false));
      expect(notices.messages).toEqual([HOST_UNKNOWN_OUTCOME_NOTICE]);
      expect(rig.questions.requests("deleteArtifact")).toEqual([
        { epicId: EPIC_ID, artifactId: "a-1" },
      ]);
      expect(
        screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
      ).toBe("2 selected");

      rig.questions.answer("deleteArtifact", { deleted: true });
      await pressDelete();
      await waitFor(() =>
        expect(
          screen.queryByTestId("epic-sidebar-delete-selected-artifacts"),
        ).toBeNull(),
      );
      expect(rig.questions.requests("deleteArtifact")).toEqual([
        { epicId: EPIC_ID, artifactId: "a-1" },
        { epicId: EPIC_ID, artifactId: "a-1" },
      ]);
      expect(new Set(rig.questions.artifactDeleteKeys()).size).toBe(2);
    },
  );

  function addWideLevel(): string[] {
    const ids = Array.from(
      { length: EPIC_INDEX_MAX_ROWS_PER_RANGE + 1 },
      (_, n) => `extra-${n}`,
    );
    rig.lane.upsert(ids.map((id) => entryOf(id, { kind: "spec", title: id })));
    return ids;
  }

  it("deletes every chosen artifact across more than one range", async () => {
    const ids = addWideLevel();
    rig.questions.answer("deleteArtifact", { deleted: true });
    await openSelection(TAB_ID);
    fireEvent.click(await screen.findByText("Select all"));
    await pressDelete();
    await waitFor(() => {
      expect(
        rig.questions
          .requests("deleteArtifact")
          .map(({ artifactId }) => artifactId)
          .toSorted(),
      ).toEqual([...TOP_LEVEL_IDS, ...ids].toSorted());
    });
  });

  it("sends an explicitly checked child as its own delete", async () => {
    rig.lane.upsert([
      entryOf("c-1", { kind: "spec", title: "Child", parentId: "a-1" }),
    ]);
    rig.questions.answer("deleteArtifact", { deleted: true });
    await openSelection(TAB_ID);
    const parent = await screen.findByTestId("epic-sidebar-item-a-1");
    const chevron = parent.querySelector<HTMLElement>("span.cursor-pointer");
    if (chevron === null) throw new Error("parent has no expansion control");
    fireEvent.click(chevron);
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-c-1"));
    await pressDelete();
    await waitFor(() =>
      expect(rig.questions.requests("deleteArtifact")).toEqual([
        { epicId: EPIC_ID, artifactId: "c-1" },
      ]),
    );
  });
});

function PagedPhone() {
  const index = useArtifactIndexDisplaySession();
  if (index === null) return null;
  return (
    <SwitcherArtifactsList
      epicId={EPIC_ID}
      tabId={TAB_ID}
      onClose={() => undefined}
    />
  );
}

it.each(["row menu", "selection", "phone"] as const)(
  "keeps the saved rename when the paged %s Delete arrives first",
  async (surface) => {
    const authBefore = useAuthStore.getState();
    const viewer = AUTHENTICATED_USER_FIXTURE_ID;
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: viewer, userName: viewer, email: viewer },
      contextMetadata: { userId: viewer, username: viewer },
    });
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      ...DELETE_METHODS,
      "epic.renameArtifact",
    ]);
    const rename = rig.questions.holdNext("renameArtifact");
    const reply = rig.questions.holdNext("deleteArtifact");
    const id = "a-1";
    const phone = surface === "phone";
    try {
      if (phone) {
        render(<PagedPhone />, { wrapper: rig.Wrapper });
      } else {
        renderArtifactSection(TAB_ID);
      }
      const row = phone
        ? `switcher-artifact-row-${id}`
        : `epic-sidebar-item-${id}`;
      await screen.findByTestId(row);
      const { handle } = getEpicSessionController().readTabSnapshot(
        EPIC_ID,
        TAB_ID,
      );
      if (handle === null) throw new Error("expected the task's open session");
      const state = handle.store.getState;
      const title = "Saved before Delete";
      const renameId = await act(() =>
        state().enqueueWriteCommand({
          kind: "rename-artifact",
          artifactId: id,
          title,
        }),
      );
      if (renameId === null) throw new Error("expected the rename to queue");
      expect(await rename.requested).toEqual({
        epicId: EPIC_ID,
        artifactId: id,
        title,
      });
      const renamed = state().waitForWriteCommand(renameId);
      await act(async () => {
        rename.release({ updated: true });
        await renamed;
      });
      expect(await renamed).toMatchObject({ state: "committed" });

      if (surface === "selection") {
        await chooseSelectArtifactsInView(
          screen.getByTestId("artifact-view-a"),
        );
        fireEvent.click(await screen.findByTestId(`epic-sidebar-select-${id}`));
        await pressDelete();
      } else {
        const prefix = phone ? "switcher" : "epic-sidebar";
        fireEvent.pointerDown(
          await screen.findByTestId(`${prefix}-more-${id}`),
          { button: 0 },
        );
        fireEvent.click(await screen.findByTestId(`${prefix}-delete-${id}`));
      }
      expect(await reply.requested).toEqual({
        epicId: EPIC_ID,
        artifactId: id,
      });
      const deleteMutations = {
        mutationKey: epicMutationKeys.deleteArtifact(),
      };
      expect(rig.queryClient.isMutating(deleteMutations)).toBeGreaterThan(0);
      act(() => rig.lane.remove([markerOf(id)]));
      await waitFor(() => expect(screen.queryByTestId(row)).toBeNull());
      act(() => reply.release({ deleted: true }));
      await waitFor(() =>
        expect(rig.queryClient.isMutating(deleteMutations)).toBe(0),
      );
      expect(
        state().writeCommands.find((command) => command.commandId === renameId)
          ?.state,
      ).toBe("committed");
      expect(
        deriveEpicWriteCommandAlert(
          summarizeEpicWriteCommands(state().writeCommands),
        ),
      ).toBeNull();
      expect(notices.messages).toEqual([]);
    } finally {
      useAuthStore.setState(authBefore, true);
    }
  },
);
