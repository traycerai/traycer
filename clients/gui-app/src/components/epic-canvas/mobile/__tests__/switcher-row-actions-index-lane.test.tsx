/**
 * A switcher artifact row's menu and Delete dialog over a task read through
 * the index lane: the row is pinned only while its menu is open, the export
 * entries wait for the pin and the serving computer's summary, and the Delete
 * dialog counts from the summary and sends nothing. Without a session the row
 * keeps counting from its own tree.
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
import { useLayoutEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { EpicIndexSummarizeSubtreesResponse } from "@traycer/protocol/host/epic/index-questions";
import { SwitcherRowActions } from "@/components/epic-canvas/mobile/switcher-row-actions";
import {
  openSeededArtifactStore,
  addSeededArtifacts,
  seededSpec,
  type SeededArtifact,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { observeInFlightIndexQuestion } from "@/lib/host/test-support/fake-epic-index-questions";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  EpicSessionContext,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  endFrame,
  entryFrame,
  PLAN_EPOCH,
  createFakeIndexExportStreamClient,
  type FakeIndexExportStreamClient,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const mutations = vi.hoisted(() => ({
  deletes: [] as unknown[],
  exports: [] as unknown[],
}));

vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({
    isPending: false,
    mutate: (input: unknown) => {
      mutations.exports.push(input);
    },
  }),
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
    useEpicRenameArtifact: () => ({ mutate: vi.fn(), isPending: false }),
  };
});
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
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

const EPIC_ID = "epic-switcher-lane";
const TAB_ID = "tab-switcher-lane";
const ROW = "s-row";

const NONE: ArtifactDescendantCounts = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};

const TREE: readonly SeededArtifact[] = [
  seededSpec(ROW, 2, null),
  seededSpec("s-child", 1, ROW),
];

function answerOf(
  counts: ArtifactDescendantCounts,
): EpicIndexSummarizeSubtreesResponse {
  return {
    kind: "answer",
    descendantsByKind: counts,
    selectedByKind: { ...NONE, file: 1 },
    notLive: [],
    subtrees: [{ artifactId: ROW, subtreeToken: "token", selected: 1 }],
    nextCursor: null,
  };
}

let rig: IndexLaneRig | null = null;
let exportStream: FakeIndexExportStreamClient | null = null;
let handle: OpenedStoreForTest | null = null;

function Actions(): ReactNode {
  return (
    <SwitcherRowActions
      epicId={EPIC_ID}
      tabId={TAB_ID}
      kind="artifact"
      nodeId={ROW}
      name="Spec row"
      artifactType="spec"
      pressHandle={null}
    />
  );
}

function Row(): ReactNode {
  if (handle === null) throw new Error("no store");
  return (
    <EpicSessionContext value={handle}>
      <Actions />
    </EpicSessionContext>
  );
}

function PagedRow(): ReactNode {
  const task = useMaybeOpenEpicHandle();
  const index = useArtifactIndexDisplaySession();
  useLayoutEffect(() => {
    if (task !== null && exportStream !== null)
      handleStreamClients.set(task, exportStream.stream);
  }, [task]);
  return index === null ? null : <Actions />;
}

async function renderOnLane(): Promise<void> {
  if (rig === null) throw new Error("no rig");
  render(<PagedRow />, { wrapper: rig.Wrapper });
  await screen.findByTestId(`switcher-more-${ROW}`);
}

function isDisabled(element: HTMLElement): boolean {
  return (
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

function openMenu(): void {
  fireEvent.pointerDown(screen.getByTestId(`switcher-more-${ROW}`), {
    button: 0,
  });
}

function pinFrames(): number {
  return (
    rig?.lane.sessions.reduce(
      (frames, session) => frames + session.sentOfKind("pin").length,
      0,
    ) ?? 0
  );
}

function unpinFrames(): number {
  return (
    rig?.lane.sessions.reduce(
      (frames, session) => frames + session.sentOfKind("unpin").length,
      0,
    ) ?? 0
  );
}

/** Another reader holds the row's pin, so the row's kind is known the moment a menu opens. */
async function holdRowPinOutside(): Promise<void> {
  await waitFor(() =>
    expect(
      getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID)
        .artifactIndexSession,
    ).not.toBeNull(),
  );
  getEpicSessionController()
    .readTabSnapshot(EPIC_ID, TAB_ID)
    .artifactIndexSession?.acquirePin(ROW, "row");
  await waitFor(() => expect(pinFrames()).toBe(1));
}

function closeMenu(): void {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
}

function loseConfirmation(): void {
  act(() => {
    rig?.lane.setIndexConfirmed(false);
  });
}

/** Observers on every summarizeSubtrees query the Query client holds. */
function summaryObservers(queryClient: QueryClient): number {
  return queryClient
    .getQueryCache()
    .findAll({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
    })
    .reduce((count, query) => count + query.getObserversCount(), 0);
}

function summaryQueries(queryClient: QueryClient): number {
  return queryClient.getQueryCache().findAll({
    predicate: (query) =>
      JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
  }).length;
}

function summaryRequests(): number {
  return rig?.questions.requests("summarizeSubtrees").length ?? 0;
}

const EXPORT_IDS = [
  `switcher-export-markdown-${ROW}`,
  `switcher-export-pdf-${ROW}`,
  `switcher-export-nested-markdown-${ROW}`,
  `switcher-export-nested-pdf-${ROW}`,
];

/** What a computer that serves the checked delete negotiated. */
const CHECKED_COMPUTER = ["epic.index.deleteSubtree", "epic.deleteArtifact"];

beforeEach(() => {
  mutations.deletes.length = 0;
  mutations.exports.length = 0;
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
  handle?.dispose();
  handle = null;
  if (rig !== null) disposeIndexLaneRig();
  rig = null;
});

describe("a switcher artifact row on the index lane", () => {
  beforeEach(() => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    rig.lane.upsert([entryOf(ROW, { kind: "spec", title: "Spec row" })]);
  });

  it("keeps Export enabled and phone edits disabled while the index is held", async () => {
    if (rig === null) throw new Error("expected a paged task");
    const { lane, questions } = rig;
    const answer = answerOf({ ...NONE, spec: 1 });
    questions.answer("summarizeSubtrees", answer);
    await renderOnLane();
    openMenu();
    const nested = await screen.findByTestId(EXPORT_IDS[2]);
    const rename = screen.getByTestId(`switcher-rename-${ROW}`);
    const deleteItem = screen.getByTestId(`switcher-delete-${ROW}`);
    await waitFor(() => expect(isDisabled(nested)).toBe(false));

    act(() => lane.setIndexConfirmed(false));

    expect(screen.getByTestId(EXPORT_IDS[2])).toBe(nested);
    expect(isDisabled(nested)).toBe(false);
    for (const item of [rename, deleteItem])
      expect(isDisabled(item)).toBe(true);
    expect(exportStream?.plans).toEqual([]);

    act(() => lane.setIndexConfirmed(true));
    await waitFor(() => expect(isDisabled(nested)).toBe(false));
    expect(isDisabled(rename)).toBe(false);
    expect(isDisabled(deleteItem)).toBe(false);
  });

  it("offers all exports on the first menu open during a hold with no descendant answer", async () => {
    await renderOnLane();
    act(() => rig?.lane.setIndexConfirmed(false));
    openMenu();
    for (const id of EXPORT_IDS) {
      expect(isDisabled(await screen.findByTestId(id))).toBe(false);
    }
    expect(summaryRequests()).toBe(0);
  });

  it("is pinned only once its menu opens", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    await renderOnLane();
    expect(pinFrames()).toBe(0);

    openMenu();

    await waitFor(() => expect(pinFrames()).toBe(1));
  });

  it("lets the row go when its menu closes", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    await renderOnLane();
    openMenu();
    await waitFor(() => expect(pinFrames()).toBe(1));

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    await waitFor(() => expect(unpinFrames()).toBe(1));
  });

  it("offers single export from the drawn Markdown row while the pin waits", async () => {
    if (rig === null) throw new Error("no rig");
    const summary = rig.questions.holdNext("summarizeSubtrees");
    await renderOnLane();
    rig.lane.mode = "queued";
    openMenu();

    for (const id of EXPORT_IDS.slice(0, 2)) {
      expect(isDisabled(await screen.findByTestId(id))).toBe(false);
    }
    for (const id of EXPORT_IDS.slice(2)) {
      expect(isDisabled(screen.getByTestId(id))).toBe(true);
    }

    await summary.requested;
    act(() => {
      rig?.lane.flush();
      summary.release(answerOf({ ...NONE, spec: 1 }));
    });
    await waitFor(() => {
      for (const id of EXPORT_IDS)
        expect(isDisabled(screen.getByTestId(id))).toBe(false);
    });
  });

  it("keeps single export enabled through a hold and a delayed fresh pin", async () => {
    if (rig === null) throw new Error("no index rig");
    const { lane } = rig;
    await renderOnLane();
    openMenu();
    const item = await screen.findByTestId(EXPORT_IDS[0]);
    expect(isDisabled(item)).toBe(false);

    loseConfirmation();
    expect(isDisabled(item)).toBe(false);
    lane.mode = "queued";
    act(() => lane.setIndexConfirmed(true));

    await waitFor(() => expect(pinFrames()).toBe(2));
    expect(isDisabled(item)).toBe(false);
    act(() => lane.flush());
    expect(screen.getByTestId(EXPORT_IDS[0])).toBe(item);
    expect(isDisabled(item)).toBe(false);
  });

  it("exports the row with its nested Markdown through the plan once the nested answer arrives, and not through the legacy export", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf({ ...NONE, spec: 1 }));
    exportStream?.servePlan([
      entryFrame({
        id: ROW,
        parentId: null,
        title: "Spec row",
        authorityEpoch: PLAN_EPOCH,
      }),
      entryFrame({
        id: "s-child",
        parentId: ROW,
        title: "Child",
        authorityEpoch: PLAN_EPOCH,
      }),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await renderOnLane();
    openMenu();
    const nested = await screen.findByTestId(
      `switcher-export-nested-markdown-${ROW}`,
    );
    await waitFor(() => expect(isDisabled(nested)).toBe(false));

    fireEvent.click(nested);

    await waitFor(() => expect(exportStream?.bodies).toHaveLength(2));
    expect(exportStream?.plans).toHaveLength(1);
    expect(exportStream?.plans[0].request).toEqual({
      epicId: EPIC_ID,
      selection: {
        kind: "selection",
        selection: { positions: [], include: [ROW], exclude: [] },
        includeNested: true,
      },
    });
    expect(
      exportStream?.bodies.map((body) => [body.request, body.version.minor]),
    ).toEqual(
      [ROW, "s-child"].map((artifactId) => [
        {
          epicId: EPIC_ID,
          artifactId,
          authorityEpoch: PLAN_EPOCH,
          identityGuard: null,
        },
        ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
      ]),
    );
    expect(mutations.exports).toEqual([]);
  });

  it("removes the export entries for a pin that is a page", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    rig?.lane.upsert([entryOf(ROW, { kind: "html", title: "Spec row" })]);
    if (rig === null) throw new Error("no rig");
    await renderOnLane();
    rig.lane.mode = "queued";
    openMenu();
    await screen.findByTestId(EXPORT_IDS[0]);

    rig.lane.flush();

    await waitFor(() => expect(screen.queryByTestId(EXPORT_IDS[0])).toBeNull());
    for (const id of EXPORT_IDS) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.getByTestId(`switcher-delete-${ROW}`)).toBeTruthy();
  });

  it("counts the Delete dialog from the summary, enables Delete, and sends the checked delete with its token, never the unchecked one", async () => {
    rig?.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, ticket: 2 }),
    );
    rig?.questions.answer("deleteSubtree", {
      outcome: "deleted",
      descendantsByKind: NONE,
    });
    await renderOnLane();
    openMenu();
    fireEvent.click(await screen.findByTestId(`switcher-delete-${ROW}`));
    const dialog = await screen.findByRole("dialog");

    await within(dialog).findByText(/2 tickets/);
    expect(within(dialog).queryByText(/1 spec/)).toBeNull();
    const confirm = within(dialog).getByTestId("confirm-action");
    await waitFor(() =>
      expect(
        isDisabled(confirm) || (confirm as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(rig?.questions.requests("deleteSubtree")).toHaveLength(1),
    );
    expect(rig?.questions.requests("deleteSubtree")[0]).toMatchObject({
      epicId: EPIC_ID,
      artifactId: ROW,
      subtreeToken: "token",
    });
    expect(mutations.deletes).toEqual([]);
  });

  it.each([
    {
      case: "an answer with a page still to come",
      reply: { ...answerOf({ ...NONE, ticket: 2 }), nextCursor: "cursor-1" },
    },
    {
      case: "an entry too large",
      reply: { kind: "unavailable" as const, reason: "entryTooLarge" as const },
    },
  ])(
    "shows no count for $case, keeps Delete disabled and asks no further page",
    async ({ reply }) => {
      rig?.questions.answer("summarizeSubtrees", reply);
      await renderOnLane();
      openMenu();
      fireEvent.click(await screen.findByTestId(`switcher-delete-${ROW}`));
      const dialog = await screen.findByRole("dialog");
      await waitFor(() => expect(summaryRequests()).toBeGreaterThan(0));
      await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

      expect(within(dialog).queryByText(/\d+ tickets?/)).toBeNull();
      const confirm = within(dialog).getByTestId("confirm-action");
      expect(
        isDisabled(confirm) || (confirm as HTMLButtonElement).disabled,
      ).toBe(true);
      // The menu and the dialog each read the row; neither asks a next page.
      for (const request of rig?.questions.requests("summarizeSubtrees") ??
        []) {
        expect(request).toEqual({
          epicId: EPIC_ID,
          selection: { positions: [], include: [ROW], exclude: [] },
          cursor: null,
        });
      }
      expect(rig?.questions.requests("deleteSubtree")).toHaveLength(0);
      expect(mutations.deletes).toEqual([]);
    },
  );
});

describe("a switcher artifact row's menu on the index lane as the answers move", () => {
  beforeEach(() => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    rig.lane.upsert([entryOf(ROW, { kind: "spec", title: "Spec row" })]);
  });

  const NESTED = EXPORT_IDS.slice(2);

  it("keeps the nested entries out of the open menu after an answer without a markdown descendant, whatever the lane does next", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    await renderOnLane();
    openMenu();
    await waitFor(() => {
      for (const id of NESTED) expect(screen.queryByTestId(id)).toBeNull();
    });
    expect(screen.getByTestId(EXPORT_IDS[0])).toBeTruthy();

    loseConfirmation();
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    for (const id of NESTED) expect(screen.queryByTestId(id)).toBeNull();
  });

  it.each([
    { label: "no descendants", counts: NONE },
    { label: "only pages below it", counts: { ...NONE, html: 3 } },
  ])(
    "omits both ZIP entries for a paged document with $label",
    async ({ counts }) => {
      rig?.questions.answer("summarizeSubtrees", answerOf(counts));
      await renderOnLane();
      openMenu();
      await waitFor(() => expect(summaryRequests()).toBe(1));
      await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

      for (const id of EXPORT_IDS.slice(0, 2)) {
        expect(isDisabled(screen.getByTestId(id))).toBe(false);
      }
      for (const id of NESTED) expect(screen.queryByTestId(id)).toBeNull();
    },
  );

  it("omits ZIP entries when a paged document already known to be a leaf reconnects", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    await renderOnLane();
    await holdRowPinOutside();
    loseConfirmation();
    openMenu();
    await screen.findByTestId(EXPORT_IDS[0]);

    for (const id of NESTED) expect(screen.queryByTestId(id)).toBeNull();
    expect(summaryRequests()).toBe(0);
  });

  it("keeps the export entries out of the open menu for a page, whatever the lane does next", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    rig?.lane.upsert([entryOf(ROW, { kind: "html", title: "Spec row" })]);
    await renderOnLane();
    openMenu();
    await waitFor(() => expect(screen.queryByTestId(EXPORT_IDS[0])).toBeNull());

    // A new authority epoch voids the pin's answer: the row's kind is unknown again.
    act(() => {
      if (rig === null) throw new Error("no rig");
      rig.lane.authorityEpoch = "epoch-2";
      rig.lane.session.deliver({
        kind: "standing",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-2",
        indexConfirmed: true,
      });
    });
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    for (const id of EXPORT_IDS) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("lets a present nested entry follow the live answer: enabled for a markdown descendant before and during a reconnect", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf({ ...NONE, spec: 1 }));
    await renderOnLane();
    openMenu();
    await waitFor(() => {
      for (const id of NESTED) {
        expect(isDisabled(screen.getByTestId(id))).toBe(false);
      }
    });

    loseConfirmation();

    await waitFor(() => {
      for (const id of NESTED) {
        expect(isDisabled(screen.getByTestId(id))).toBe(false);
      }
    });
  });

  it("asks again on a reopened menu, and shows the nested entries disabled until the new answer", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    await renderOnLane();
    // Another reader holds the row's pin, so its kind is known the moment a
    // menu opens.
    await waitFor(() =>
      expect(
        getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID)
          .artifactIndexSession,
      ).not.toBeNull(),
    );
    const outside = getEpicSessionController().readTabSnapshot(
      EPIC_ID,
      TAB_ID,
    ).artifactIndexSession;
    const releaseOutside = outside?.acquirePin(ROW, "row");
    await waitFor(() => expect(pinFrames()).toBe(1));
    openMenu();
    await waitFor(() => expect(screen.queryByTestId(NESTED[0])).toBeNull());
    closeMenu();
    await waitFor(() => expect(screen.queryByTestId(EXPORT_IDS[0])).toBeNull());
    // The question's cached answer is gone, so the reopened menu asks again.
    rig?.queryClient.removeQueries({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
    });
    const held = rig?.questions.holdNext("summarizeSubtrees");

    openMenu();

    // The earlier answer is not this opening's: until the new one lands the
    // entries are offered and wait.
    expect(await screen.findByTestId(NESTED[0])).toBeTruthy();
    expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(true);

    held?.release(answerOf({ ...NONE, spec: 1 }));

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(false),
    );
    releaseOutside?.();
  });

  it("decides a reopened menu from a fresh cached answer at once, with no new request", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    await renderOnLane();
    openMenu();
    await waitFor(() => expect(screen.queryByTestId(NESTED[0])).toBeNull());
    closeMenu();
    await waitFor(() => expect(screen.queryByTestId(EXPORT_IDS[0])).toBeNull());

    openMenu();

    await screen.findByTestId(EXPORT_IDS[0]);
    await waitFor(() => expect(screen.queryByTestId(NESTED[0])).toBeNull());
    expect(summaryRequests()).toBe(1);
  });

  it("does not let a stale cached answer decide a reopened menu: the nested entries wait for the read that asks again", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf(NONE));
    await renderOnLane();
    await holdRowPinOutside();
    openMenu();
    await waitFor(() => expect(screen.queryByTestId(NESTED[0])).toBeNull());
    closeMenu();
    await waitFor(() => expect(screen.queryByTestId(EXPORT_IDS[0])).toBeNull());
    // The query is idle, so its data stays and it is only marked stale.
    await act(async () => {
      await rig?.queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
        refetchType: "none",
      });
    });
    const held = rig?.questions.holdNext("summarizeSubtrees");

    openMenu();

    expect(await screen.findByTestId(NESTED[0])).toBeTruthy();
    expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(true);

    held?.release(answerOf({ ...NONE, spec: 1 }));

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(false),
    );
  });

  it("keeps refreshed nested entries disabled when the pin answers before the summary", async () => {
    if (rig === null) throw new Error("no rig");
    const laneRig = rig;
    laneRig.questions.answer(
      "summarizeSubtrees",
      answerOf({ ...NONE, spec: 1 }),
    );
    await renderOnLane();
    laneRig.lane.mode = "queued";
    openMenu();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(false),
    );
    const held = laneRig.questions.holdNext("summarizeSubtrees");

    act(() => {
      void laneRig.queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("summarizeSubtrees"),
      });
      laneRig.lane.flush();
    });

    await held.requested;
    await waitFor(() => {
      expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(true);
    });
    act(() => held.release(answerOf({ ...NONE, spec: 1 })));
    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(false),
    );
  });

  it("does not remove the nested entries for a late answer from before a reconnect", async () => {
    if (rig === null) throw new Error("no rig");
    const laneRig = rig;
    laneRig.lane.upsert([
      entryOf("possible-descendant", { kind: "html", parentId: ROW }),
    ]);
    const earlier = laneRig.questions.holdNext("summarizeSubtrees");
    const resumed = laneRig.questions.holdNext("summarizeSubtrees");
    await renderOnLane();
    openMenu();

    await earlier.requested;
    expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(true);
    const previous = observeInFlightIndexQuestion(
      laneRig.queryClient,
      "summarizeSubtrees",
    );
    try {
      loseConfirmation();
      act(() => laneRig.lane.setIndexConfirmed(true));

      const answer = answerOf(NONE);
      await act(async () => {
        earlier.release(answer);
        expect(await previous.processed).toEqual(answer);
      });
      expect((await resumed.requested).selection.include).toEqual([ROW]);
      expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(true);
    } finally {
      previous.unsubscribe();
    }
    act(() => resumed.release(answerOf({ ...NONE, spec: 1 })));
    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(NESTED[0]))).toBe(false),
    );
  });

  it("holds no summary observer once the menu is dismissed, and sends no request after", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf({ ...NONE, spec: 1 }));
    await renderOnLane();
    openMenu();
    await waitFor(() => expect(summaryRequests()).toBe(1));
    expect(summaryObservers(rig?.queryClient ?? new QueryClient())).toBe(1);

    closeMenu();
    await waitFor(() => expect(screen.queryByTestId(EXPORT_IDS[0])).toBeNull());

    expect(summaryObservers(rig?.queryClient ?? new QueryClient())).toBe(0);
    act(() => {
      rig?.lane.setIndexConfirmed(false);
      rig?.lane.setIndexConfirmed(true);
    });
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));
    expect(summaryRequests()).toBe(1);
  });
});

describe("a switcher artifact row's menu whose content outlives it while it animates out", () => {
  beforeEach(() => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    rig.lane.upsert([entryOf(ROW, { kind: "spec", title: "Spec row" })]);
    // Radix keeps closed content mounted while a CSS exit animation runs.
    // jsdom runs none. Presence reads the computed style it captured when
    // the content mounted, so every element answers with a style that
    // decides at access time: an exit animation that never ends once closed.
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lets the row go and asks nothing more while its closed content is still in the document, and keeps the entries' look", async () => {
    rig?.questions.answer("summarizeSubtrees", answerOf({ ...NONE, spec: 1 }));
    await renderOnLane();
    openMenu();
    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(EXPORT_IDS[2]))).toBe(false),
    );
    expect(pinFrames()).toBe(1);
    expect(summaryRequests()).toBe(1);

    closeMenu();
    await waitFor(() =>
      expect(
        document.querySelector('[role="menu"][data-state="closed"]'),
      ).not.toBeNull(),
    );
    // Still in the document, and still drawn as it was.
    expect(screen.getByTestId(EXPORT_IDS[2])).toBeTruthy();
    expect(isDisabled(screen.getByTestId(EXPORT_IDS[2]))).toBe(false);
    await waitFor(() => expect(unpinFrames()).toBe(1));

    act(() => {
      rig?.lane.setIndexConfirmed(false);
      rig?.lane.setIndexConfirmed(true);
    });
    await waitFor(() => expect(rig?.queryClient.isFetching()).toBe(0));

    expect(summaryRequests()).toBe(1);
    expect(screen.getByTestId(EXPORT_IDS[2])).toBeTruthy();
    expect(isDisabled(screen.getByTestId(EXPORT_IDS[2]))).toBe(false);
  });
});

describe("a switcher artifact row without an index session", () => {
  it("counts the Delete dialog from its own tree and deletes when confirmed", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Row />
      </QueryClientProvider>,
    );
    openMenu();
    fireEvent.click(await screen.findByTestId(`switcher-delete-${ROW}`));
    const dialog = await screen.findByRole("dialog");

    await within(dialog).findByText(/1 spec/);
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(mutations.deletes).toHaveLength(1);
  });

  it("offers the export entries from its own tree, enabled", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Row />
      </QueryClientProvider>,
    );
    openMenu();

    for (const id of EXPORT_IDS) {
      expect(isDisabled(await screen.findByTestId(id))).toBe(false);
    }
  });

  it("creates no summarizeSubtrees query for its menu or its dialog", async () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <Row />
      </QueryClientProvider>,
    );
    openMenu();
    await screen.findByTestId(EXPORT_IDS[0]);
    fireEvent.click(screen.getByTestId(`switcher-delete-${ROW}`));
    await screen.findByRole("dialog");

    expect(summaryQueries(queryClient)).toBe(0);
  });

  it("lets the nested entries follow its own tree while the menu stays open", async () => {
    handle?.dispose();
    handle = openSeededArtifactStore(EPIC_ID, [seededSpec(ROW, 2, null)], null);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Row />
      </QueryClientProvider>,
    );
    openMenu();
    await screen.findByTestId(EXPORT_IDS[0]);
    expect(screen.queryByTestId(EXPORT_IDS[2])).toBeNull();

    act(() => {
      if (handle === null) throw new Error("no store");
      addSeededArtifacts(handle, [seededSpec("s-late", 1, ROW)]);
    });

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(EXPORT_IDS[2]))).toBe(false),
    );
  });
});
