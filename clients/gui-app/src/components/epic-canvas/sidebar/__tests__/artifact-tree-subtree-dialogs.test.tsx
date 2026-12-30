import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Suspense, useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { twoTabArtifactTiles } from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { ArtifactIndexSelectionProvider } from "@/components/epic-canvas/sidebar/artifact-index-selection-provider";
import { ArtifactIndexTreePanelBody } from "@/components/epic-canvas/sidebar/artifact-index-tree-panel";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  EpicSessionContext,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  createFakeIndexExportStreamClient,
  type FakeIndexExportStreamClient,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RowMenuOpenContext } from "@/components/epic-canvas/sidebar/row-menu-open-context";
import {
  ArtifactRowMenuItems,
  type ArtifactRowMenuInput,
} from "@/components/epic-canvas/sidebar/artifact-row-menu-items";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import {
  openSeededArtifactStore,
  seededFile,
  seededSpec,
  type SeededArtifact,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import {
  NO_DESCENDANTS as NONE,
  summaryOfRows,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  serveArtifactShare,
  SHARE_METHODS,
} from "@/components/epic-canvas/artifact-share/__tests__/artifact-share-rig";
import { createArtifactShareServer } from "@/components/epic-canvas/artifact-share/test-support/artifact-share-server";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const toasts = vi.hoisted(() => ({ messages: [] as string[] }));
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

const mutations = vi.hoisted(() => ({
  deletes: [] as unknown[],
  exports: [] as unknown[],
  /** Finishes the export in flight, as the host answering it would. */
  finishExport: null as (() => void) | null,
}));

vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-node-mutations")
    >();
  return {
    ...actual,
    useEpicDeleteArtifact: () => ({
      mutate: (input: unknown) => {
        mutations.deletes.push(input);
      },
      isPending: false,
    }),
  };
});

// The export's pending flag lives in whichever component calls the hook: a
// row that holds it keeps it across its menu closing.
vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", async () => {
  const { useState: useLocalState } = await import("react");
  return {
    useEpicExportArtifacts: () => {
      const [isPending, setPending] = useLocalState(false);
      return {
        isPending,
        mutate: (input: unknown) => {
          mutations.exports.push(input);
          setPending(true);
          mutations.finishExport = () => setPending(false);
        },
      };
    },
  };
});

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/lib/host", async () => ({
  hostRpcRegistry: (await import("@traycer/protocol/host/index"))
    .hostRpcRegistry,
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

vi.mock("@/components/epic-canvas/renderers/epic-node-tile", () => ({
  EpicNodeTile: () => <div data-testid="paged-active-artifact" />,
}));

const EPIC_ID = "epic-subtree-dialogs";
const tiles = twoTabArtifactTiles(
  EPIC_ID,
  "tab-subtree-dialogs",
  "tab-subtree-dialogs-other",
);
const TAB_ID = "tab-subtree-dialogs";
const TARGET = "p-target";

function answerOf(descendantsByKind: typeof NONE, artifactId: string) {
  return {
    kind: "answer" as const,
    descendantsByKind,
    selectedByKind: { ...NONE, spec: 1 },
    notLive: [],
    subtrees: [{ artifactId, selected: 1, subtreeToken: `menu-${artifactId}` }],
    nextCursor: null,
  };
}

/** The projected tree holds one spec child under the target. */
const FILE_ROW = "f-row";
const TREE: readonly SeededArtifact[] = [
  seededSpec(TARGET, 3, null),
  seededSpec("p-child", 1, TARGET),
  seededFile(FILE_ROW, "f-row.pdf", 2, null),
];

let rig: IndexLaneRig | null = null;
let handle: OpenedStoreForTest | null = null;
let exportStream: FakeIndexExportStreamClient | null = null;

/** Rendered once the task's index session is published to the panel. */
function IndexSessionProbe(): ReactNode {
  return useArtifactIndexSession() === null ? null : (
    <output data-testid="index-session-ready" />
  );
}

function Panel(): ReactNode {
  if (handle === null) throw new Error("no store");
  return (
    <EpicSessionContext.Provider value={handle}>
      <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
    </EpicSessionContext.Provider>
  );
}

function openPagedRig(targetKind: "spec" | "html"): IndexLaneRig {
  const paged = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  paged.lane.upsert(
    TREE.map((row) =>
      entryOf(row.id, {
        ...row,
        kind: row.id === TARGET ? targetKind : row.kind,
      }),
    ),
  );
  return paged;
}

function ExportTransport(props: { readonly children: ReactNode }): ReactNode {
  const task = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (task !== null && exportStream !== null)
      handleStreamClients.set(task, exportStream.stream);
  }, [task]);
  return task === null ? null : props.children;
}

function PagedPanel({ children }: { readonly children: ReactNode }): ReactNode {
  const index = useArtifactIndexDisplaySession();
  if (index === null) return null;
  return (
    <ExportTransport>
      <ArtifactIndexSelectionProvider session={index} tabId={TAB_ID}>
        <IndexSessionProbe />
        <ArtifactIndexTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
        {children}
      </ArtifactIndexSelectionProvider>
    </ExportTransport>
  );
}

function renderOnLane(): void {
  if (rig === null) throw new Error("no rig");
  render(<PagedPanel>{null}</PagedPanel>, { wrapper: rig.Wrapper });
}

function renderWithoutSession(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Panel />
    </QueryClientProvider>,
  );
}

function summaryRequests(): number {
  return rig?.questions.requests("summarizeSubtrees").length ?? 0;
}

function openMoreMenu(): void {
  fireEvent.pointerDown(
    screen.getByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    }),
    { button: 0 },
  );
}

function closeMenu(): void {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
}

function openContextMenu(): void {
  fireEvent.contextMenu(
    document.querySelector(`[data-sidebar-node-id="${TARGET}"]`) ??
      document.body,
  );
}

/** A menu item is pressable unless it reports itself disabled. */
function isDisabled(element: HTMLElement): boolean {
  return (
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled") ||
    (element instanceof HTMLButtonElement && element.disabled)
  );
}

const NESTED_MARKDOWN = `epic-sidebar-export-nested-markdown-${TARGET}`;
const NESTED_PDF = `epic-sidebar-export-nested-pdf-${TARGET}`;
const CONTEXT_NESTED_MARKDOWN = `epic-sidebar-context-export-nested-markdown-${TARGET}`;
const CONTEXT_NESTED_PDF = `epic-sidebar-context-export-nested-pdf-${TARGET}`;

async function pressRowDelete(id: string, title: string): Promise<void> {
  fireEvent.pointerDown(
    await screen.findByRole("button", {
      name: `Artifact actions for ${title}`,
    }),
    { button: 0 },
  );
  fireEvent.click(await screen.findByTestId(`epic-sidebar-delete-${id}`));
}

beforeEach(() => {
  taskPanelLayout.reset();
  mutations.deletes.length = 0;
  toasts.messages.length = 0;
  mutations.exports.length = 0;
  mutations.finishExport = null;
  handle = openSeededArtifactStore(EPIC_ID, TREE, null);
  exportStream = createFakeIndexExportStreamClient();
  exportStream.serveBodies((body) =>
    body.emitDoc(`Body of ${body.artifactId}`),
  );
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
    "epic.deleteArtifact",
  ]);
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  handle?.dispose();
  handle = null;
  if (rig !== null) disposeIndexLaneRig();
  rig = null;
});

describe("deleting an artifact row", () => {
  it.each([
    { id: FILE_ROW, title: "f-row.pdf" },
    { id: TARGET, title: `Spec ${TARGET}` },
  ])(
    "sends only the id of the paged row $id, without confirming",
    async ({ id, title }) => {
      rig = openPagedRig("spec");
      rig.questions.answer("deleteArtifact", { deleted: true });
      renderOnLane();
      await pressRowDelete(id, title);
      await waitFor(() =>
        expect(rig?.questions.requests("deleteArtifact")).toEqual([
          { epicId: EPIC_ID, artifactId: id },
        ]),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(summaryRequests()).toBe(id === TARGET ? 1 : 0);
      expect(rig.questions.requests("deleteSubtree")).toEqual([]);
    },
  );

  it.each([
    { id: FILE_ROW, title: "f-row.pdf" },
    { id: TARGET, title: `Spec ${TARGET}` },
  ])(
    "sends only the id of the whole-list row $id, without confirming",
    async ({ id, title }) => {
      renderWithoutSession();
      await pressRowDelete(id, title);
      expect(mutations.deletes).toEqual([{ epicId: EPIC_ID, artifactId: id }]);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("shows only the pressed row's Delete progress until the host replies", async () => {
    rig = openPagedRig("spec");
    const refusal = rig.questions.holdNext("deleteArtifact");
    renderOnLane();
    await pressRowDelete(TARGET, `Spec ${TARGET}`);
    await refusal.requested;
    const indicator = `epic-sidebar-delete-progress-${TARGET}`;
    const actions = screen.getByTestId(`epic-sidebar-more-${TARGET}`);
    await screen.findByTestId(indicator);
    expect(actions.getAttribute("aria-busy")).toBe("true");
    const status = screen.getByText(`Deleting Spec ${TARGET}`);
    expect(screen.getAllByRole("status")).toContain(status);
    expect(status.closest('[role="menu"]')).toBeNull();
    expect(
      screen.getByTestId(`epic-sidebar-item-${TARGET}`).textContent,
    ).toContain(`Spec ${TARGET}`);
    expect(
      screen.queryByTestId(`epic-sidebar-delete-progress-${FILE_ROW}`),
    ).toBeNull();
    fireEvent.pointerDown(actions, { button: 0 });
    const pendingDeleteItem = await screen.findByRole("menuitem", {
      name: "Delete",
    });
    expect(isDisabled(pendingDeleteItem)).toBe(true);
    expect(
      within(pendingDeleteItem).getByTestId(
        `epic-sidebar-delete-menu-progress-${TARGET}`,
      ),
    ).toBeTruthy();

    act(() => refusal.release({ deleted: false }));
    await waitFor(() => expect(screen.queryByTestId(indicator)).toBeNull());
    expect(status.isConnected).toBe(true);
    expect(status.textContent).toBe("");
    const deleteItem = screen.getByTestId(`epic-sidebar-delete-${TARGET}`);
    expect(isDisabled(deleteItem)).toBe(false);
    expect(
      within(deleteItem).queryByTestId(
        `epic-sidebar-delete-menu-progress-${TARGET}`,
      ),
    ).toBeNull();

    const success = rig.questions.holdNext("deleteArtifact");
    fireEvent.click(deleteItem);
    await success.requested;
    await screen.findByTestId(indicator);
    act(() => success.release({ deleted: true }));
    await waitFor(() => expect(screen.queryByTestId(indicator)).toBeNull());
  });

  it("keeps saved previews across an acknowledged paged delete", async () => {
    const { sameTaskTabId, otherTaskTabId } = tiles.seedClosedPreviews(TARGET);
    rig = openPagedRig("spec");
    const held = rig.questions.holdNext("deleteArtifact");
    renderOnLane();
    await pressRowDelete(TARGET, `Spec ${TARGET}`);
    const request = await held.requested;
    expect(request).toEqual({ epicId: EPIC_ID, artifactId: TARGET });
    const indicator = `epic-sidebar-delete-progress-${TARGET}`;
    await screen.findByTestId(indicator);
    act(() => held.release({ deleted: true }));
    await waitFor(() => expect(screen.queryByTestId(indicator)).toBeNull());
    expect(tiles.keepsClosedPreview(sameTaskTabId, TARGET)).toBe(true);
    expect(tiles.keepsClosedPreview(otherTaskTabId, TARGET)).toBe(true);
    expect(tiles.stateOf(TARGET).globalDeleteMark).toBe(false);
  });

  it.each([
    { standing: "unchanged", warns: false },
    { standing: "refreshed", warns: false },
    { standing: "unconfirmed", warns: true },
    { standing: "replaced", warns: true },
  ])(
    "settles a Delete reply after its row disappears with $standing standing",
    async ({ standing, warns }) => {
      const paged = openPagedRig("spec");
      rig = paged;
      const { lane, questions, queryClient } = paged;
      const held = questions.holdNext("deleteArtifact");
      renderOnLane();
      await pressRowDelete(TARGET, `Spec ${TARGET}`);
      expect((await held.requested).artifactId).toBe(TARGET);
      expect(queryClient.isMutating()).toBeGreaterThan(0);
      const { artifactIndexDisplaySession: session } =
        getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID);
      if (session === null) throw new Error("expected the open index");
      const before = session.store.getState();

      act(() => lane.remove([markerOf(TARGET)]));
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: `Artifact actions for Spec ${TARGET}`,
          }),
        ).toBeNull(),
      );
      if (standing === "unconfirmed" || standing === "refreshed") {
        act(() => lane.setIndexConfirmed(false));
        await waitFor(() =>
          expect(session.store.getState().indexConfirmed).toBe(false),
        );
      }
      if (standing === "refreshed") {
        act(() => lane.setIndexConfirmed(true));
        await waitFor(() => {
          const state = session.store.getState();
          expect(state.indexConfirmed).toBe(true);
          expect(state.indexConfirmations).toBeGreaterThan(
            before.indexConfirmations,
          );
        });
      }
      if (standing === "replaced") {
        act(() => lane.changeAuthorityEpoch("replacement"));
        await waitFor(() =>
          expect(session.store.getState().authorityEpoch).not.toBe(
            before.authorityEpoch,
          ),
        );
      }
      expect(toasts.messages).toEqual([]);

      act(() => held.release({ deleted: true }));
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(toasts.messages).toEqual(
        warns ? [HOST_UNKNOWN_OUTCOME_NOTICE] : [],
      );
    },
  );

  it("keeps the deletion card out of the open tile when the pin arrives before the Delete reply", async () => {
    rig = openPagedRig("spec");
    const { lane, questions } = rig;
    tiles.open([TARGET]);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    const tile = Object.values(canvas?.tilesByInstanceId ?? {}).find(
      (entry) => entry?.id === TARGET,
    );
    if (!tile || !canvas?.activePaneId)
      throw new Error("expected an open artifact tile");
    const held = questions.holdNext("deleteArtifact");
    render(
      <PagedPanel>
        <Suspense fallback={null}>
          <ActiveTabBody
            activeTab={tile}
            epicId={EPIC_ID}
            groupId={canvas.activePaneId}
            tabId={TAB_ID}
            selected
            globallyActive
          />
        </Suspense>
      </PagedPanel>,
      { wrapper: rig.Wrapper },
    );

    await screen.findByTestId("paged-active-artifact");
    await pressRowDelete(TARGET, `Spec ${TARGET}`);
    await held.requested;

    const { artifactIndexDisplaySession } =
      getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID);
    if (artifactIndexDisplaySession === null)
      throw new Error("expected the open index");
    act(() => lane.remove([markerOf(TARGET)]));
    await waitFor(() => {
      expect(artifactIndexDisplaySession.pinAnswerConfirmed(TARGET)).toBe(true);
      expect(
        readArtifactPin(artifactIndexDisplaySession, TARGET, "row").state,
      ).toBe("deleted");
    });
    expect(screen.getByTestId("paged-active-artifact")).toBeTruthy();
    expect(screen.queryByTestId("deleted-node-body")).toBeNull();

    act(() => held.release({ deleted: true }));
    await waitFor(() =>
      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(tile.instanceId),
      ).toBe(false),
    );
  });
});

describe("the nested export entries of an artifact row on the index lane", () => {
  beforeEach(() => {
    const paged = openPagedRig("spec");
    paged.questions.answer("summarizeSubtrees", (request) =>
      summaryOfRows(
        paged,
        request,
        "menu-offer",
        paged.lane.entry("p-child") === undefined ? 0 : 1,
      ),
    );
    rig = paged;
  });

  it.each([
    { menu: "the dropdown", open: openMoreMenu, nested: NESTED_MARKDOWN },
    {
      menu: "the context menu",
      open: openContextMenu,
      nested: CONTEXT_NESTED_MARKDOWN,
    },
  ])(
    "omits nested export after the computer confirms a leaf in $menu",
    async ({ open, nested }) => {
      rig?.lane.remove([markerOf("p-child")]);
      renderOnLane();
      await screen.findByRole("button", {
        name: `Artifact actions for Spec ${TARGET}`,
      });
      open();
      await waitFor(() => expect(summaryRequests()).toBe(1));
      await waitFor(() => expect(screen.queryByTestId(nested)).toBeNull());
    },
  );

  it.each([
    { desc: "without a descendant answer", nest: true },
    { desc: "for a known leaf", nest: false },
  ])(
    "decides the first menu opened during a reconnect $desc",
    async ({ nest }) => {
      if (!nest) rig?.lane.remove([markerOf("p-child")]);
      renderOnLane();
      await screen.findByRole("button", {
        name: `Artifact actions for Spec ${TARGET}`,
      });

      act(() => rig?.lane.setIndexConfirmed(false));
      openMoreMenu();
      await screen.findByTestId(`epic-sidebar-export-markdown-${TARGET}`);

      for (const id of [NESTED_MARKDOWN, NESTED_PDF]) {
        if (nest) expect(isDisabled(screen.getByTestId(id))).toBe(false);
        else expect(screen.queryByTestId(id)).toBeNull();
      }
      expect(summaryRequests()).toBe(0);
    },
  );

  it("asks nothing while the tree is drawn, and asks for the row once a menu opens", async () => {
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, spec: 1 }, TARGET),
    );
    renderOnLane();
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });
    expect(summaryRequests()).toBe(0);

    openMoreMenu();

    await waitFor(() => expect(summaryRequests()).toBe(1));
    expect(rig?.questions.requests("summarizeSubtrees")).toEqual([
      {
        epicId: EPIC_ID,
        selection: { positions: [], include: [TARGET], exclude: [] },
        cursor: null,
      },
    ]);
  });

  it.each([
    {
      menu: "the “…” menu",
      open: openMoreMenu,
      nestedIds: [NESTED_MARKDOWN, NESTED_PDF],
    },
    {
      menu: "the context menu",
      open: openContextMenu,
      nestedIds: [CONTEXT_NESTED_MARKDOWN, CONTEXT_NESTED_PDF],
    },
  ])(
    "are present and disabled while the answer is awaited, and enabled for a markdown descendant ($menu)",
    async ({ open, nestedIds }) => {
      const held = rig?.questions.holdNext("summarizeSubtrees");
      renderOnLane();
      await screen.findByRole("button", {
        name: `Artifact actions for Spec ${TARGET}`,
      });

      open();

      for (const id of nestedIds) {
        expect(isDisabled(await screen.findByTestId(id))).toBe(true);
      }

      held?.release(answerOf({ ...NONE, spec: 1 }, TARGET));

      await waitFor(() => {
        for (const id of nestedIds) {
          expect(isDisabled(screen.getByTestId(id))).toBe(false);
        }
      });
    },
  );

  it.each([
    { menu: "the “…” menu", open: openMoreMenu, nested: NESTED_MARKDOWN },
    {
      menu: "the context menu",
      open: openContextMenu,
      nested: CONTEXT_NESTED_MARKDOWN,
    },
  ])(
    "are removed after an answer with only pages below the row ($menu)",
    async ({ open, nested }) => {
      const held = rig?.questions.holdNext("summarizeSubtrees");
      renderOnLane();
      await screen.findByRole("button", {
        name: `Artifact actions for Spec ${TARGET}`,
      });
      open();
      await screen.findByTestId(nested);

      held?.release(answerOf({ ...NONE, html: 3 }, TARGET));

      await waitFor(() => expect(screen.queryByTestId(nested)).toBeNull());
      expect(
        screen.getByTestId(
          nested.replace("nested-markdown", "markdown").replace("-nested", ""),
        ),
      ).toBeTruthy();
    },
  );

  it.each([
    { menu: "the “…” menu", open: openMoreMenu, nested: NESTED_MARKDOWN },
    {
      menu: "the context menu",
      open: openContextMenu,
      nested: CONTEXT_NESTED_MARKDOWN,
    },
  ])(
    "keep a markdown descendant's nested entry disabled, and open no plan, on a computer that does not serve the plan ($menu)",
    async ({ open, nested }) => {
      exportStream?.setSupport("epic.index.exportSelection", "unsupported");
      rig?.questions.answer(
        "summarizeSubtrees",
        answerOf({ ...NONE, spec: 1 }, TARGET),
      );
      renderOnLane();
      await screen.findByRole("button", {
        name: `Artifact actions for Spec ${TARGET}`,
      });

      open();
      await waitFor(() => expect(summaryRequests()).toBe(1));
      await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

      expect(isDisabled(screen.getByTestId(nested))).toBe(true);
      fireEvent.click(screen.getByTestId(nested));
      expect(exportStream?.plans).toHaveLength(0);
      expect(exportStream?.opened).toEqual([]);
    },
  );

  it("keeps the nested entries out of the open menu after an answer without a markdown descendant, whatever the lane does next", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    renderOnLane();
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });
    openMoreMenu();
    await screen.findByTestId(`epic-sidebar-export-markdown-${TARGET}`);
    await waitFor(() =>
      expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull(),
    );

    act(() => {
      rig?.lane.setIndexConfirmed(false);
    });
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull();
    expect(screen.queryByTestId(NESTED_PDF)).toBeNull();
  });

  it.each([
    {
      menu: "dropdown",
      open: openMoreMenu,
      nested: NESTED_MARKDOWN,
      prefix: "epic-sidebar",
    },
    {
      menu: "context",
      open: openContextMenu,
      nested: CONTEXT_NESTED_MARKDOWN,
      prefix: "epic-sidebar-context",
    },
  ])(
    "accepts $menu export during a hold and waits to request the plan until reconnect",
    async ({ open, nested, prefix }) => {
      if (rig === null) throw new Error("expected a paged task");
      const { lane } = rig;
      renderOnLane();
      await screen.findByRole("button", {
        name: `Artifact actions for Spec ${TARGET}`,
      });
      open();
      const item = await screen.findByTestId(nested);
      await waitFor(() => expect(isDisabled(item)).toBe(false));

      act(() => lane.setIndexConfirmed(false));

      expect(screen.getByTestId(nested)).toBe(item);
      expect(isDisabled(item)).toBe(false);
      expect(isDisabled(screen.getByTestId(`${prefix}-rename-${TARGET}`))).toBe(
        true,
      );
      expect(isDisabled(screen.getByTestId(`${prefix}-delete-${TARGET}`))).toBe(
        true,
      );
      fireEvent.click(item);
      expect(exportStream?.plans).toEqual([]);

      act(() => lane.setIndexConfirmed(true));
      await waitFor(() => expect(exportStream?.plans).toHaveLength(1));
    },
  );

  it("keeps the open rename draft read-only during a hold", async () => {
    if (rig === null) throw new Error("expected a paged task");
    const { lane } = rig;
    renderOnLane();
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });
    openMoreMenu();
    fireEvent.click(await screen.findByTestId(`epic-sidebar-rename-${TARGET}`));
    const input = await screen.findByRole("textbox", {
      name: `Rename Spec ${TARGET}`,
    });
    fireEvent.change(input, { target: { value: "Local draft" } });

    act(() => lane.setIndexConfirmed(false));
    expect(input.hasAttribute("readonly")).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveProperty("value", "Local draft");

    act(() => lane.setIndexConfirmed(true));
    expect(input.hasAttribute("readonly")).toBe(false);
    expect(input).toHaveProperty("value", "Local draft");
  });

  it("decides a reopened “…” menu from a fresh cached answer at once, with no new request", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    renderOnLane();
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });
    openMoreMenu();
    await screen.findByTestId(`epic-sidebar-export-markdown-${TARGET}`);
    await waitFor(() =>
      expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull(),
    );
    closeMenu();
    await waitFor(() =>
      expect(
        screen.queryByTestId(`epic-sidebar-export-markdown-${TARGET}`),
      ).toBeNull(),
    );

    openMoreMenu();

    await screen.findByTestId(`epic-sidebar-export-markdown-${TARGET}`);
    expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull();
    expect(summaryRequests()).toBe(1);
  });

  it("does not let a stale cached answer decide a reopened “…” menu: the nested entries wait for the read that asks again", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    renderOnLane();
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });
    openMoreMenu();
    await screen.findByTestId(`epic-sidebar-export-markdown-${TARGET}`);
    await waitFor(() =>
      expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull(),
    );
    closeMenu();
    await waitFor(() =>
      expect(
        screen.queryByTestId(`epic-sidebar-export-markdown-${TARGET}`),
      ).toBeNull(),
    );
    // The query is idle, so its data stays and it is only marked stale.
    await act(async () => {
      await rig?.queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
        refetchType: "none",
      });
    });
    const held = rig?.questions.holdNext("summarizeSubtrees");

    openMoreMenu();

    expect(await screen.findByTestId(NESTED_MARKDOWN)).toBeTruthy();
    expect(isDisabled(screen.getByTestId(NESTED_MARKDOWN))).toBe(true);

    held?.release(answerOf({ ...NONE, spec: 1 }, TARGET));

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED_MARKDOWN))).toBe(false),
    );
  });

  it("keep a running export's entries disabled when the menu is closed and opened again", async () => {
    renderOnLane();
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });
    openMoreMenu();
    const nested = await screen.findByTestId(NESTED_MARKDOWN);
    await waitFor(() => expect(isDisabled(nested)).toBe(false));
    fireEvent.click(nested);
    await waitFor(() => expect(exportStream?.plans).toHaveLength(1));
    expect(exportStream?.plans[0].request).toEqual({
      epicId: EPIC_ID,
      selection: {
        kind: "selection",
        selection: { positions: [], include: [TARGET], exclude: [] },
        includeNested: true,
      },
    });

    closeMenu();
    await waitFor(() =>
      expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull(),
    );
    openMoreMenu();

    expect(isDisabled(await screen.findByTestId(NESTED_MARKDOWN))).toBe(true);
    expect(
      isDisabled(screen.getByTestId(`epic-sidebar-export-markdown-${TARGET}`)),
    ).toBe(true);
  });
});

describe("the nested export entries of an artifact row without an index session", () => {
  it("come from the projected tree: shown for a markdown child, with no request to any computer", async () => {
    renderWithoutSession();
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });

    openMoreMenu();

    const nested = await screen.findByTestId(NESTED_MARKDOWN);
    expect(isDisabled(nested)).toBe(false);
  });
});

describe("an artifact row's Share dialog", () => {
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("hands focus back to the row's … button when it closes", async () => {
    if (handle === null) throw new Error("no store");
    const server = createArtifactShareServer({});
    const host = serveArtifactShare({
      handle,
      methods: SHARE_METHODS,
      read: server.read,
      update: server.update,
    });
    // The panel asks which host serves the task; this file names it.
    recordNegotiatedHostMethods("host-1", SHARE_METHODS);
    render(<Panel />, { wrapper: host.Wrapper });
    await screen.findByRole("button", {
      name: `Artifact actions for Spec ${TARGET}`,
    });
    openMoreMenu();
    const share = await screen.findByRole("menuitem", { name: "Share" });
    await waitFor(() => expect(isDisabled(share)).toBe(false));
    fireEvent.click(share);
    const opened = await screen.findByRole("dialog", {
      name: "Share artifact",
    });

    fireEvent.click(within(opened).getByRole("button", { name: "Close" }));

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByTestId(`epic-sidebar-more-${TARGET}`),
      ),
    );
  });
});

describe("a lane row menu whose content stays mounted after it closes", () => {
  const INPUT: ArtifactRowMenuInput = {
    epicId: EPIC_ID,
    nodeId: TARGET,
    nodeName: "Spec row",
    markdown: true,
    artifactType: "spec",
    canMutate: true,
    renameBusy: false,
    exportPending: false,
    deletePending: false,
    onExport: () => undefined,
    onShare: () => undefined,
    onStartRename: () => undefined,
    onPerformDelete: () => undefined,
  };

  beforeEach(() => {
    rig = openPagedRig("spec");
  });

  /** The content stays mounted; `open` is what the menu around it says. */
  function Menu(props: { readonly open: boolean }): ReactNode {
    return (
      <ExportTransport>
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger>menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <RowMenuOpenContext.Provider value={props.open}>
              <ArtifactRowMenuItems input={INPUT} surface="dropdown" />
            </RowMenuOpenContext.Provider>
          </DropdownMenuContent>
        </DropdownMenu>
      </ExportTransport>
    );
  }

  function renderMenu(open: boolean) {
    if (rig === null) throw new Error("no rig");
    return render(<Menu open={open} />, { wrapper: rig.Wrapper });
  }

  it("asks nothing while it is closed, whatever the lane's confirmation does", async () => {
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, spec: 1 }, TARGET),
    );
    const view = renderMenu(true);
    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED_MARKDOWN))).toBe(false),
    );
    expect(summaryRequests()).toBe(1);

    view.rerender(<Menu open={false} />);
    act(() => {
      rig?.lane.setIndexConfirmed(false);
      rig?.lane.setIndexConfirmed(true);
    });
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    expect(summaryRequests()).toBe(1);
  });

  it("keeps the entries it left out out while closed", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    const view = renderMenu(true);
    await screen.findByTestId(`epic-sidebar-export-markdown-${TARGET}`);
    await waitFor(() =>
      expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull(),
    );

    view.rerender(<Menu open={false} />);
    act(() => {
      rig?.lane.setIndexConfirmed(false);
    });
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull();
  });

  it("starts the latch afresh when it reopens before its content unmounts", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    const view = renderMenu(true);
    await screen.findByTestId(`epic-sidebar-export-markdown-${TARGET}`);
    await waitFor(() =>
      expect(screen.queryByTestId(NESTED_MARKDOWN)).toBeNull(),
    );
    view.rerender(<Menu open={false} />);
    rig?.queryClient.removeQueries({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
    });
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, spec: 1 }, TARGET),
    );

    view.rerender(<Menu open />);

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED_MARKDOWN))).toBe(false),
    );
  });
});
