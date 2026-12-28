import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
/**
 * An artifact row's Delete dialog and "Export with nested" entries, read
 * through the real artifact panel over a task read through the index lane:
 * the serving computer's `summarizeSubtrees` answers what a subtree holds, and
 * the projected tree is not consulted. Without an index session the panel
 * counts from its own tree, as before.
 */
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Suspense, useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  TILES_AFTER_CHECKED_DELETE,
  TILES_UNTOUCHED,
  twoTabArtifactTiles,
} from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicIndexSummarizeSubtreesResponse } from "@traycer/protocol/host/epic/index-questions";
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
import { useArtifactRenameDelete } from "@/components/epic-canvas/sidebar/use-artifact-rename-delete";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RowMenuOpenContext } from "@/components/epic-canvas/sidebar/row-menu-open-context";
import { ArtifactRowDeleteDialog } from "@/components/epic-canvas/sidebar/artifact-row-delete-dialog";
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
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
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

const NONE: ArtifactDescendantCounts = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};

/** The projected tree holds one spec child under the target. */
const FILE_ROW = "f-row";
const TREE: readonly SeededArtifact[] = [
  seededSpec(TARGET, 3, null),
  seededSpec("p-child", 1, TARGET),
  seededFile(FILE_ROW, "f-row.pdf", 2, null),
];

function answerOf(
  counts: ArtifactDescendantCounts,
  id: string,
): Extract<EpicIndexSummarizeSubtreesResponse, { kind: "answer" }> {
  return answerWithToken(counts, id, undefined);
}

function answerWithToken(
  counts: ArtifactDescendantCounts,
  id: string,
  read: string | undefined,
): Extract<EpicIndexSummarizeSubtreesResponse, { kind: "answer" }> {
  return {
    kind: "answer",
    descendantsByKind: counts,
    selectedByKind: { ...NONE, file: 1 },
    notLive: [],
    subtrees: [
      {
        artifactId: id,
        subtreeToken:
          read === undefined ? `token-${id}` : `token-${read}-${id}`,
        selected: 1,
      },
    ],
    nextCursor: null,
  };
}

/** The single-row request: the one id included, no position, from the start. */
function requestFor(artifactId: string) {
  return {
    epicId: EPIC_ID,
    selection: { positions: [], include: [artifactId], exclude: [] },
    cursor: null,
  };
}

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

/** Observers on every summarizeSubtrees query the Query client holds. */
function summaryObservers(): number {
  return (
    rig?.queryClient
      .getQueryCache()
      .findAll({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
      })
      .reduce((count, query) => count + query.getObserversCount(), 0) ?? 0
  );
}

const DELETE_OK = { outcome: "deleted", descendantsByKind: NONE } as const;

function deleteRequests() {
  return rig?.questions.requests("deleteSubtree") ?? [];
}

function legacyRequests() {
  return rig?.questions.requests("deleteArtifact") ?? [];
}

/** What a computer that serves the checked delete negotiated. */
const CHECKED_COMPUTER = ["epic.index.deleteSubtree", "epic.deleteArtifact"];
/** What a computer that serves only the unchecked delete negotiated. */
const LEGACY_COMPUTER = ["epic.deleteArtifact"];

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

/** The lane's dialog is up once its Delete reports itself blocked. */
function waitForLaneDialog(): Promise<void> {
  return waitFor(() =>
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    ),
  );
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog");
}

async function openDeleteDialog(): Promise<void> {
  const trigger = await screen.findByRole("button", {
    name: `Artifact actions for Spec ${TARGET}`,
  });
  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.click(screen.getByTestId(`epic-sidebar-delete-${TARGET}`));
  await screen.findByRole("dialog");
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
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, CHECKED_COMPUTER);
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

describe("the Delete dialog of an artifact row on the index lane", () => {
  beforeEach(() => {
    // A row without Markdown export isolates the Delete dialog's own reads.
    rig = openPagedRig("html");
  });

  it("asks nothing before the dialog opens, and asks for the row alone once it does", async () => {
    // A file takes no document export, so its menu asks nothing itself.
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, FILE_ROW));
    renderOnLane();
    await screen.findByTestId("index-session-ready");
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "Artifact actions for f-row.pdf",
      }),
      { button: 0 },
    );
    const deleteItem = await screen.findByTestId(
      `epic-sidebar-delete-${FILE_ROW}`,
    );
    expect(summaryRequests()).toBe(0);

    fireEvent.click(deleteItem);
    await screen.findByRole("dialog");

    await waitFor(() => expect(summaryRequests()).toBe(1));
    expect(rig?.questions.requests("summarizeSubtrees")).toEqual([
      requestFor(FILE_ROW),
    ]);
  });

  it("keeps the deletion card out of the open tile when the pin arrives before the Delete reply", async () => {
    if (rig === null) throw new Error("expected a paged task");
    const { lane, questions } = rig;
    tiles.open([TARGET]);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    const tile = Object.values(canvas?.tilesByInstanceId ?? {}).find(
      (entry) => entry?.id === TARGET,
    );
    if (!tile || !canvas?.activePaneId)
      throw new Error("expected an open artifact tile");
    const held = questions.holdNext("deleteSubtree");
    questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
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
    await openDeleteDialog();
    const confirm = within(dialog()).getByTestId("confirm-action");
    await waitFor(() => expect(isDisabled(confirm)).toBe(false));
    fireEvent.click(confirm);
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

    act(() => held.release(DELETE_OK));
    await waitFor(() =>
      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(tile.instanceId),
      ).toBe(false),
    );
  });

  it("keeps Delete visible and fenced while the paged task's index is held", async () => {
    if (rig === null) throw new Error("expected a paged task");
    const { lane, questions } = rig;
    questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    questions.answer("deleteSubtree", DELETE_OK);
    renderOnLane();
    await openDeleteDialog();
    const confirm = within(dialog()).getByTestId("confirm-action");
    await waitFor(() => expect(isDisabled(confirm)).toBe(false));

    act(() => lane.setIndexConfirmed(false));

    expect(within(dialog()).getByTestId("confirm-action")).toBe(confirm);
    expect(isDisabled(confirm)).toBe(true);
    fireEvent.click(confirm);
    expect(deleteRequests()).toEqual([]);

    const next = questions.holdNext("summarizeSubtrees");
    act(() => lane.setIndexConfirmed(true));
    expect(await next.requested).toEqual(requestFor(TARGET));
    expect(isDisabled(confirm)).toBe(true);
    act(() => next.release(answerOf(NONE, TARGET)));
    await waitFor(() => expect(isDisabled(confirm)).toBe(false));
  });

  it.each(["deleted", "replaced"] as const)(
    "closes the held Delete dialog when the index confirms the row was %s",
    async (outcome) => {
      if (rig === null) throw new Error("expected a paged task");
      const { lane, questions } = rig;
      questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
      renderOnLane();
      await openDeleteDialog();
      await waitFor(() =>
        expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
          false,
        ),
      );

      act(() => lane.setIndexConfirmed(false));
      expect(dialog()).toBeTruthy();
      const { artifactIndexDisplaySession } =
        getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID);
      if (artifactIndexDisplaySession === null)
        throw new Error("expected the retained index");
      const answer = artifactIndexDisplaySession.awaitPinAnswer(
        TARGET,
        "row",
        null,
      );
      await act(async () => {
        lane.remove([markerOf(TARGET)]);
        if (outcome === "replaced") {
          lane.upsert([
            entryOf(TARGET, {
              kind: "html",
              title: `Spec ${TARGET}`,
              createdAt: 2,
            }),
          ]);
        }
        lane.setIndexConfirmed(true);
        expect((await answer).state).toBe(
          outcome === "deleted" ? "deleted" : "live",
        );
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(questions.requests("deleteSubtree")).toEqual([]);
    },
  );

  it("closes the dialog when the new task epoch withdraws the displayed row", async () => {
    if (rig === null) throw new Error("expected a paged task");
    const paged = rig;
    paged.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    renderOnLane();
    await openDeleteDialog();

    act(() => paged.lane.changeAuthorityEpoch("epoch-2"));

    expect(screen.queryByTestId(`epic-sidebar-item-${TARGET}`)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => paged.serveCurrentEpoch());
    await screen.findByTestId(`epic-sidebar-item-${TARGET}`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(paged.questions.requests("deleteSubtree")).toEqual([]);
  });

  it("stops asking once its dialog is closed, however the lane's confirmation moves", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    fireEvent.click(within(dialog()).getByTestId("confirm-cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => {
      rig?.lane.setIndexConfirmed(false);
      rig?.lane.setIndexConfirmed(true);
    });
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    expect(summaryRequests()).toBe(1);
  });

  it("drops the cascade line when a refetch under the same confirmation fails, and keeps Delete disabled", async () => {
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, ticket: 2 }, TARGET),
    );
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(within(dialog()).getByText(/2 tickets/)).toBeTruthy(),
    );

    rig?.questions.fail("summarizeSubtrees", "the computer failed");
    await act(async () => {
      await rig?.queryClient.refetchQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
      });
    });
    expect(summaryRequests()).toBeGreaterThan(1);

    await waitFor(() =>
      expect(within(dialog()).queryByText(/2 tickets/)).toBeNull(),
    );
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    );
  });

  it("holds no summary observer once its dialog is cancelled", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    expect(summaryObservers()).toBe(1);

    fireEvent.click(within(dialog()).getByTestId("confirm-cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(summaryObservers()).toBe(0);
  });

  it("shows the summary's counts, not the projected tree's", async () => {
    // The projected tree holds one spec under the row; the computer says two
    // tickets and no spec.
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, ticket: 2 }, TARGET),
    );
    renderOnLane();

    await openDeleteDialog();

    await waitFor(() =>
      expect(within(dialog()).getByText(/2 tickets/)).toBeTruthy(),
    );
    expect(within(dialog()).queryByText(/1 spec/)).toBeNull();
  });

  it("enables Delete for a complete answer about the row, and sends the checked delete with its token, never the unchecked one", async () => {
    tiles.open([TARGET]);
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, ticket: 2 }, TARGET),
    );
    rig?.questions.answer("deleteSubtree", DELETE_OK);
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(within(dialog()).getByText(/2 tickets/)).toBeTruthy(),
    );
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );

    fireEvent.click(within(dialog()).getByTestId("confirm-action"));

    await waitFor(() => expect(deleteRequests()).toHaveLength(1));
    expect(deleteRequests()[0]).toMatchObject({
      epicId: EPIC_ID,
      artifactId: TARGET,
      subtreeToken: `token-${TARGET}`,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mutations.deletes).toEqual([]);
    expect(legacyRequests()).toHaveLength(0);
    expect(tiles.stateOf(TARGET)).toEqual(TILES_AFTER_CHECKED_DELETE);
  });

  it("deletes with the unchecked delete, once, on a computer that does not serve the checked one, and closes the dialog", async () => {
    act(() =>
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, LEGACY_COMPUTER),
    );
    tiles.open([TARGET]);
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, ticket: 2 }, TARGET),
    );
    rig?.questions.answer("deleteArtifact", { deleted: true });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );

    fireEvent.click(within(dialog()).getByTestId("confirm-action"));

    await waitFor(() => expect(legacyRequests()).toHaveLength(1));
    expect(legacyRequests()).toEqual([{ epicId: EPIC_ID, artifactId: TARGET }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteRequests()).toHaveLength(0);
    expect(tiles.stateOf(TARGET)).toEqual(TILES_AFTER_CHECKED_DELETE);
  });

  it("keeps Delete disabled and sends nothing while the computer has not said which delete it serves", async () => {
    resetNegotiatedManifests();
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, ticket: 2 }, TARGET),
    );
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    );
    fireEvent.click(within(dialog()).getByTestId("confirm-action"));
    expect(legacyRequests()).toHaveLength(0);
    expect(deleteRequests()).toHaveLength(0);

    act(() =>
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, LEGACY_COMPUTER),
    );

    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );
  });

  it("keeps saved previews of the deleted artifact in both the same task and another task", async () => {
    const { sameTaskTabId, otherTaskTabId } = tiles.seedClosedPreviews(TARGET);
    expect(tiles.stateOf(TARGET).openInActingTab).toBe(false);
    expect(tiles.keepsClosedPreview(sameTaskTabId, TARGET)).toBe(true);
    expect(tiles.keepsClosedPreview(otherTaskTabId, TARGET)).toBe(true);
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    rig?.questions.answer("deleteSubtree", DELETE_OK);
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );

    fireEvent.click(within(dialog()).getByTestId("confirm-action"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteRequests()).toHaveLength(1);
    expect(tiles.keepsClosedPreview(sameTaskTabId, TARGET)).toBe(true);
    expect(tiles.keepsClosedPreview(otherTaskTabId, TARGET)).toBe(true);
    expect(tiles.stateOf(TARGET).globalDeleteMark).toBe(false);
  });

  it("asks again with the same action while the computer says pending, and applies the delete once it is terminal", async () => {
    tiles.open([TARGET]);
    vi.spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep").mockResolvedValue();
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    let asked = 0;
    rig?.questions.answer("deleteSubtree", () => {
      asked += 1;
      return asked < 3 ? { outcome: "pending" } : DELETE_OK;
    });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );

    fireEvent.click(within(dialog()).getByTestId("confirm-action"));

    await waitFor(() =>
      expect(tiles.stateOf(TARGET)).toEqual(TILES_AFTER_CHECKED_DELETE),
    );
    expect(deleteRequests()).toHaveLength(3);
    expect(new Set(deleteRequests().map((r) => r.actionId)).size).toBe(1);
  });

  it("reads the row again and keeps the dialog up when the row has changed, then sends the fresh token under a new action", async () => {
    tiles.open([TARGET]);
    let reads = 0;
    rig?.questions.answer("summarizeSubtrees", () => {
      reads += 1;
      return answerWithToken(NONE, TARGET, `read${String(reads)}`);
    });
    let writes = 0;
    rig?.questions.answer("deleteSubtree", () => {
      writes += 1;
      return writes === 1 ? { outcome: "changed" } : DELETE_OK;
    });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );

    fireEvent.click(within(dialog()).getByTestId("confirm-action"));
    await waitFor(() => expect(summaryRequests()).toBe(2));
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(tiles.stateOf(TARGET)).toEqual(TILES_UNTOUCHED);
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );
    fireEvent.click(within(dialog()).getByTestId("confirm-action"));

    await waitFor(() => expect(deleteRequests()).toHaveLength(2));
    expect(deleteRequests().map((r) => r.subtreeToken)).toEqual([
      `token-read1-${TARGET}`,
      `token-read2-${TARGET}`,
    ]);
    expect(deleteRequests()[0].actionId).not.toBe(deleteRequests()[1].actionId);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("applies nothing when the confirmation moves while the delete is out", async () => {
    tiles.open([TARGET]);
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    const held = rig?.questions.holdNext("deleteSubtree");
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );
    fireEvent.click(within(dialog()).getByTestId("confirm-action"));
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));

    act(() => {
      rig?.lane.setIndexConfirmed(false);
      rig?.lane.setIndexConfirmed(true);
    });
    act(() => held?.release(DELETE_OK));
    await waitFor(() => expect(rig?.queryClient.isMutating()).toBe(0));

    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    expect(tiles.stateOf(TARGET)).toEqual(TILES_UNTOUCHED);
    expect(deleteRequests()).toHaveLength(1);
  });

  it("leaves the newer summary alone when the old delete's reply lands after the new read was refused as too large", async () => {
    tiles.open([TARGET]);
    let reads = 0;
    rig?.questions.answer("summarizeSubtrees", () => {
      reads += 1;
      return reads === 1
        ? answerOf(NONE, TARGET)
        : { kind: "unavailable", reason: "entryTooLarge" };
    });
    const held = rig?.questions.holdNext("deleteSubtree");
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );
    fireEvent.click(within(dialog()).getByTestId("confirm-action"));
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));

    act(() => {
      rig?.lane.setIndexConfirmed(false);
      rig?.lane.setIndexConfirmed(true);
    });
    await waitFor(() => expect(summaryRequests()).toBe(2));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    act(() => held?.release(DELETE_OK));
    await waitFor(() => expect(rig?.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    expect(summaryRequests()).toBe(2);
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    );
    expect(tiles.stateOf(TARGET)).toEqual(TILES_UNTOUCHED);
  });

  it("says it could not confirm the deletion, never that no reply came back, and applies nothing, when the checked delete finds the row not live", async () => {
    tiles.open([TARGET]);
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    rig?.questions.answer("deleteSubtree", { outcome: "notLive" });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );

    fireEvent.click(within(dialog()).getByTestId("confirm-action"));

    await waitFor(() =>
      expect(toasts.messages).toEqual(["Couldn't confirm deletion."]),
    );
    expect(tiles.stateOf(TARGET)).toEqual(TILES_UNTOUCHED);
    expect(mutations.deletes).toEqual([]);
  });

  it("leaves the row in place when the computer refuses the delete", async () => {
    tiles.open([TARGET]);
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
    rig?.questions.answer("deleteSubtree", () => {
      const error = new HostRpcError({
        code: "FORBIDDEN",
        message: "not allowed",
        requestId: "refused-delete",
        method: "epic.index.deleteSubtree",
        fatalDetails: null,
      });
      markTargetAnswer(error);
      throw error;
    });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() =>
      expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
        false,
      ),
    );

    fireEvent.click(within(dialog()).getByTestId("confirm-action"));

    await waitFor(() => expect(deleteRequests()).toHaveLength(1));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    expect(tiles.stateOf(TARGET)).toEqual(TILES_UNTOUCHED);
    expect(mutations.deletes).toEqual([]);
  });

  it("says it couldn't load, with no cascade line, for an answer about another artifact, and keeps Delete disabled", async () => {
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, ticket: 2 }, "p-child"),
    );
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    await waitForLaneDialog();

    within(dialog()).getByText("Couldn't load this selection.");
    expect(within(dialog()).queryByText(/\d+ tickets?/)).toBeNull();
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    );
  });

  it("says it couldn't load, with no cascade line, for an answer with a page still to come, keeps Delete disabled and asks no further page", async () => {
    rig?.questions.answer("summarizeSubtrees", {
      ...answerOf({ ...NONE, ticket: 2 }, TARGET),
      nextCursor: "cursor-1",
    });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    await waitForLaneDialog();

    within(dialog()).getByText("Couldn't load this selection.");
    expect(within(dialog()).queryByText(/\d+ tickets?/)).toBeNull();
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    );
    expect(rig?.questions.requests("summarizeSubtrees")).toEqual([
      requestFor(TARGET),
    ]);
  });

  it("says it couldn't load, with no cascade line, when an entry is too large, keeps Delete disabled and asks no further page", async () => {
    rig?.questions.answer("summarizeSubtrees", {
      kind: "unavailable",
      reason: "entryTooLarge",
    });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    await waitForLaneDialog();

    within(dialog()).getByText("Couldn't load this selection.");
    expect(within(dialog()).queryByText(/\d+ (tickets?|specs?)/)).toBeNull();
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    );
    expect(rig?.questions.requests("summarizeSubtrees")).toEqual([
      requestFor(TARGET),
    ]);
  });

  it("shows no cascade line for an `unavailable` summary, and keeps Delete disabled", async () => {
    rig?.questions.answer("summarizeSubtrees", {
      kind: "unavailable",
      reason: "loading",
    });
    renderOnLane();
    await openDeleteDialog();
    await waitFor(() => expect(summaryRequests()).toBeGreaterThan(0));
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    await waitForLaneDialog();

    expect(within(dialog()).queryByText(/\d+ specs?/)).toBeNull();
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      true,
    );
  });
});

describe("confirming the delete of an artifact row", () => {
  function rowDelete(wrapper: (props: { children: ReactNode }) => ReactNode) {
    return renderHook(
      () =>
        useArtifactRenameDelete({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          nodeId: TARGET,
          nodeName: "Spec row",
          canMutate: true,
        }),
      { wrapper },
    );
  }

  function withStore(inner: (props: { children: ReactNode }) => ReactNode) {
    return function Wrapped(props: { children: ReactNode }): ReactNode {
      if (handle === null) throw new Error("no store");
      return inner({
        children: (
          <EpicSessionContext.Provider value={handle}>
            {props.children}
          </EpicSessionContext.Provider>
        ),
      });
    };
  }

  it("sends nothing on the index lane, whoever calls it", async () => {
    rig = openPagedRig("spec");
    const wrapper = rig.Wrapper;
    const view = rowDelete((props) =>
      wrapper({
        children: <ExportTransport>{props.children}</ExportTransport>,
      }),
    );
    // The task's index session opens its lane subscription once published.
    await waitFor(() => expect(rig?.lane.sessions).toHaveLength(1));
    view.rerender();

    act(() => {
      view.result.current.confirmDelete();
    });

    expect(mutations.deletes).toEqual([]);
  });

  it("keeps an open delete dialog from confirming while its whole list is held", () => {
    const view = rowDelete(
      withStore((props) => (
        <QueryClientProvider client={new QueryClient()}>
          {props.children}
        </QueryClientProvider>
      )),
    );
    act(() => view.result.current.performDelete());
    expect(view.result.current.confirmDeleteOpen).toBe(true);

    if (handle === null) throw new Error("no store");
    const { store } = handle;
    act(() => {
      store.setState((state) => ({
        artifactRecordDisplayMode: state.artifactRecordMode,
        artifactRecordMode: null,
      }));
    });
    act(() => view.result.current.confirmDelete());

    expect(mutations.deletes).toEqual([]);
  });

  it("sends the delete without an index session", () => {
    const view = rowDelete(
      withStore((props) => (
        <QueryClientProvider client={new QueryClient()}>
          {props.children}
        </QueryClientProvider>
      )),
    );

    act(() => {
      view.result.current.confirmDelete();
    });

    expect(mutations.deletes).toHaveLength(1);
  });
});

describe("the Delete dialog of an artifact row without an index session", () => {
  it("counts from the projected tree and deletes when confirmed", async () => {
    renderWithoutSession();

    await openDeleteDialog();

    await waitFor(() =>
      expect(within(dialog()).getByText(/1 spec/)).toBeTruthy(),
    );
    expect(isDisabled(within(dialog()).getByTestId("confirm-action"))).toBe(
      false,
    );
    fireEvent.click(within(dialog()).getByTestId("confirm-action"));
    expect(mutations.deletes).toHaveLength(1);
  });
});

describe("the nested export entries of an artifact row on the index lane", () => {
  beforeEach(() => {
    rig = openPagedRig("spec");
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
      rig?.questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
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
      requestFor(TARGET),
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
      const { lane, questions } = rig;
      const answer = answerOf({ ...NONE, spec: 1 }, TARGET);
      questions.answer("summarizeSubtrees", answer);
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
    const { lane, questions } = rig;
    questions.answer("summarizeSubtrees", answerOf(NONE, TARGET));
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
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, spec: 1 }, TARGET),
    );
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

describe("an artifact row's Delete dialog without an index session, mounted with no query client", () => {
  it("opens its Delete dialog, counting from its tree, without touching TanStack Query", async () => {
    if (handle === null) throw new Error("no store");
    render(
      <EpicSessionContext.Provider value={handle}>
        <ArtifactRowDeleteDialog
          tabId={TAB_ID}
          nodeId={TARGET}
          name="Spec row"
          titleOf={(name) => `Delete spec "${name}"?`}
          open
          onOpenChange={() => undefined}
          isPending={false}
          onConfirm={() => undefined}
        />
      </EpicSessionContext.Provider>,
    );

    await waitFor(() =>
      expect(within(dialog()).getByText(/1 spec/)).toBeTruthy(),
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
