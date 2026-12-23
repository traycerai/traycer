/**
 * A memoized sidebar row must not re-render through its PARENT when a different
 * row's record changes.
 *
 * ## Why this exists beside the subscription pin
 *
 * `sidebar-row-tree-subscription-churn.test.tsx` pins the row's own store
 * subscription and it is green - but the field still rendered all forty rows
 * after that fix landed. The reason is structural: that pin renders a bare probe
 * under `EpicSessionContext` with NO PANEL ABOVE IT, so there is no parent to
 * propagate and it cannot exercise the parent path even in principle. It pins
 * one of two stacked mechanisms. This pins the other.
 *
 * ## The mechanism
 *
 * `ArtifactNode` is `memo`'d and receives 12 props. Eleven are identity-stable.
 * The twelfth, `expansion`, re-mints on every record change through a chain that
 * is unconditional:
 *
 *     body write -> `tree` slice re-mints
 *   -> `usePanelRootIds` useMemo (dep `tree`) recomputes
 *        -> `yDocRootIds.filter(...)` ALWAYS allocates a new array
 *   -> `rootIds` useMemo (dep allRootIds)
 *   -> `useEpicSidebarEffectiveExpanded` useMemo (dep rootIds)
 *        -> `deriveEffectiveExpanded` ALWAYS allocates a new Set
 *   -> `toggleExpanded` useCallback (dep expandedIds)
 *   -> `expansion` useMemo (dep toggleExpanded)
 *   -> every memoized `ArtifactNode` compares unequal and re-renders
 *
 * `useRootIds()` itself is NOT the churn: `stabilizeTree` preserves `rootIds`
 * identity when the id set is unchanged (`epic-projector.ts:1449-1451`). The
 * allocation is `usePanelRootIds`'s own filter.
 *
 * A second, conditional entry into the same choke point is `useAncestorIds`,
 * which returns a fresh `Set` per bump whenever the active artifact has
 * ancestors.
 *
 * ## Why it regressed
 *
 * `usePanelRootIds` carries a comment describing this precise chain from an
 * earlier round - it moved off `useEpicArtifactRecords()` because "the tree
 * index (`s.tree`) does NOT change on chat tokens". True for chat tokens. Body
 * writes move `updatedAt`, `TreeNode` carries it, and the premise is false. The
 * guard rail is present and correctly written; it is keyed on something that now
 * moves. Same class as the row-level half, one level up the same tree.
 *
 * ## The instrument
 *
 * Rows are rendered by the panel, so they cannot be wrapped in a `Profiler` from
 * out here. Instead the real `useIsActiveEpicArtifact` - which every
 * `ArtifactNode` calls once per render, unconditionally, with its own id - is
 * wrapped in a counting delegate. The wrapper calls through to the real
 * implementation, so hook order and behaviour are unchanged and the count is
 * exactly "renders of the row with this id".
 *
 * The harness renders the REAL `ArtifactTreePanelBody` against a REAL store. The
 * only wrapper is a `QueryClientProvider`, which the row's mutation hooks
 * require. Nothing is mocked: the sibling suites that mock `use-epic-store` with
 * a fake state object cannot serve here at all, because a fake state never
 * re-mints the tree slice and the re-mint IS the stimulus.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAncestorIds } from "@/lib/epic-selectors";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const rowRenders = vi.hoisted(() => new Map<string, number>());

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/stores/epics/canvas/canvas-selectors", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/epics/canvas/canvas-selectors")
    >();
  return {
    ...actual,
    // Counts, then delegates. Every `ArtifactNode` calls this once per
    // render, unconditionally, with its own id, so the tally is that row's
    // render count.
    useIsActiveEpicArtifact: (
      tabId: string | undefined,
      nodeId: string,
    ): boolean => {
      rowRenders.set(nodeId, (rowRenders.get(nodeId) ?? 0) + 1);
      return actual.useIsActiveEpicArtifact(tabId, nodeId);
    },
  };
});

const EPIC_ID = "epic-panel-path-memo-churn";
const TAB_ID = "tab-panel-path";
const ROW_IDS = ["art-1", "art-2", "art-3", "art-4"] as const;
/** The one whose record moves. Every assertion is about the others. */
const BUMPED_ID = ROW_IDS[0];

/**
 * The FIELD's shape: forty roots, twelve of them bursted per round.
 *
 * The count matters, not just the ratio. The projector orders roots by recency
 * (`makeNodeComparator(DEFAULT_SORT_MODE)`), so how many nodes get stamped
 * decides whether the root ORDER moves - and the order moving is what drives
 * the defect this file's last case pins. Twelve of forty reorders; one of four,
 * all tied, does not.
 */
const FIELD_ROW_IDS: readonly string[] = Array.from(
  { length: 40 },
  (_unused, index) => `art-${index + 1}`,
);
const FIELD_BUMPED_IDS: readonly string[] = FIELD_ROW_IDS.slice(0, 12);

interface PanelSession {
  readonly handle: OpenedStoreForTest;
  readonly lanes: LaneSessionDriver;
  /** The next revision a row of this session is upserted at. */
  nextRevision: number;
}

function artifactRow(
  id: string,
  title: string,
  parentId: string | null,
  revision: number,
) {
  return laneArtifactRecord({ id, kind: "spec", title, parentId, revision });
}

async function createSession(ids: readonly string[]): Promise<PanelSession> {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Panel path memo churn",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(
    laneTask({
      title: "Panel path memo churn",
      permissionRole: "editor",
      artifactRecords: ids.map((id) =>
        artifactRow(id, `Artifact ${id}`, null, 1),
      ),
    }),
  );
  await handle.flush();
  return { handle, lanes, nextRevision: 2 };
}

/**
 * One records-lane commit that upserts each row `change` names, as the host
 * echoes a write: the new title, and an `updatedAt` stamp where one is given.
 */
async function upsertRows(
  session: PanelSession,
  changes: readonly {
    readonly id: string;
    readonly title: string;
    readonly parentId: string | null;
    readonly updatedAt: number | null;
  }[],
): Promise<void> {
  const revision = session.nextRevision;
  session.nextRevision += 1;
  await act(async () => {
    session.lanes.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: changes.map((change) => {
        const row = artifactRow(
          change.id,
          change.title,
          change.parentId,
          revision,
        );
        return change.updatedAt === null
          ? row
          : { ...row, updatedAt: change.updatedAt };
      }),
    });
    await session.handle.flush();
  });
}

describe("a memoized sidebar row, through the panel", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    useLeftPanelStore.setState({ artifactFilterByEpicId: {} });
    for (const handle of opened.splice(0)) handle.dispose();
    cleanup();
    rowRenders.clear();
  });

  async function sessionFor(ids: readonly string[]): Promise<PanelSession> {
    const session = await createSession(ids);
    opened.push(session.handle);
    return session;
  }

  function renderPanelOf(session: PanelSession): void {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext.Provider value={session.handle}>
          <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    // Every row mounted, so a later "unchanged" reading is a row that held
    // still rather than a row that was never there.
    for (const id of ROW_IDS) {
      expect(rowRenders.get(id) ?? 0).toBeGreaterThan(0);
    }
  }

  async function renderPanel(): Promise<PanelSession> {
    const session = await sessionFor(ROW_IDS);
    renderPanelOf(session);
    return session;
  }

  // NOTE: this case does NOT cover the field, and must not be read as doing so.
  // It bumps ONE record in a list whose `updatedAt`s are all tied, so the
  // recency order does not move and the reorder chain the last case pins never
  // fires. It pins a real and distinct property - a row must not re-render for
  // a sibling's change when nothing about the list moved - and it stays for
  // that. The field's stimulus is the last case in this file.
  it("does not re-render when a DIFFERENT row's record changes", async () => {
    const session = await renderPanel();
    const before = new Map(rowRenders);

    // Four record changes, as a body-write burst produces. One would leave the
    // result ambiguous between "held still" and "coalesced".
    for (const title of [
      "Stamped once",
      "Stamped twice",
      "Stamped thrice",
      "Stamped again",
    ]) {
      await upsertRows(session, [
        { id: BUMPED_ID, title, parentId: null, updatedAt: null },
      ]);
    }

    // THE PIN. These rows are memoized, none of their props changed, and none
    // of them reads the bumped row. Any render here arrived through the parent.
    for (const id of ROW_IDS.filter((candidate) => candidate !== BUMPED_ID)) {
      expect({ id, renders: rowRenders.get(id) ?? 0 }).toEqual({
        id,
        renders: before.get(id) ?? 0,
      });
    }
  });

  it("keeps ancestor-set identity across a bump that leaves the chain alone", async () => {
    // The SECOND entry into the same choke point, pinned at its own invariant.
    //
    // The two cases above never exercise it: they have no active artifact, so
    // `useAncestorIds` returns the shared empty constant and cannot churn. It
    // only churns when something IS active, and making that true through the
    // panel would mean seeding the canvas store's tile layout - coupling this
    // pin to machinery the defect has nothing to do with. So this asserts the
    // invariant directly: same ancestor chain in, same Set out.
    //
    // That is the whole of what stabilizes `forcedExpandedIds`, which is the
    // only thing this chain contributes to `expandedIds`.
    const session = await sessionFor(ROW_IDS);
    await upsertRows(session, [
      {
        id: "art-2-child",
        title: "Artifact art-2-child",
        parentId: ROW_IDS[1],
        updatedAt: null,
      },
    ]);

    const { result } = renderHook(() => useAncestorIds("art-2-child"), {
      wrapper: ({ children }) => (
        <EpicSessionContext.Provider value={session.handle}>
          {children}
        </EpicSessionContext.Provider>
      ),
    });
    const before = result.current;
    // Non-vacuity: an empty set is the shared constant and would be stable for
    // free, proving nothing. This one has a real member.
    expect([...before]).toEqual([ROW_IDS[1]]);

    await upsertRows(session, [
      { id: BUMPED_ID, title: "Stamped", parentId: null, updatedAt: null },
    ]);

    // THE PIN. A different root's record moved; `art-2-child`'s ancestry did
    // not, so the very same Set must come back.
    expect(result.current).toBe(before);
  });

  it("holds untouched rows still when a burst REORDERS the roots", async () => {
    // THE FIELD'S STIMULUS, and the one the other cases structurally cannot
    // produce. The capture bursts body text into 12 of 40 artifacts per round;
    // each write stamps `updatedAt`, and the projector orders roots by recency,
    // so the root ORDER genuinely changes.
    //
    // That reorder is a real change and `usePanelRootIds` is right to report it
    // (zustand's shallow compares arrays positionally). What must not follow is
    // a new `expandedIds`: `deriveEffectiveExpanded` only ever ADDS the root ids
    // to a Set, where order is meaningless, so a pure reorder produces a
    // member-identical Set. Rebuilding it re-mints `toggleExpanded` ->
    // `expansion` and defeats memo on every row.
    //
    // The bursted rows are the twelve at the head, so the burst reverses them
    // among themselves and leaves every other row at its place. A row's place is
    // part of what it draws (`aria-posinset`), so a row that MOVED re-renders
    // legitimately; this case is about the 28 that neither moved nor were
    // touched.
    const session = await sessionFor(FIELD_ROW_IDS);
    const handle = session.handle;
    renderPanelOf(session);
    const before = new Map(rowRenders);
    expect(before.size).toBe(FIELD_ROW_IDS.length);
    const rootsBefore = handle.store.getState().tree.rootIds;
    const burstedIds = rootsBefore.slice(0, FIELD_BUMPED_IDS.length);

    // One commit per bursted row: the field's burst lands as separate writes.
    for (const [index, id] of burstedIds.entries()) {
      await upsertRows(session, [
        { id, title: `burst ${id}`, parentId: null, updatedAt: 2000 + index },
      ]);
    }

    // Non-vacuity, and the whole premise: the burst must actually have
    // reordered the roots while leaving the membership alone. If this stops
    // holding, the case below is asserting something else.
    const rootsAfter = handle.store.getState().tree.rootIds;
    expect([...rootsAfter].sort()).toEqual([...rootsBefore].sort());
    expect(rootsAfter.join()).not.toBe(rootsBefore.join());

    // THE PIN.
    const rerendered = rootsBefore
      .slice(burstedIds.length)
      .filter((id) => (rowRenders.get(id) ?? 0) !== (before.get(id) ?? 0));
    expect(rootsAfter.slice(burstedIds.length)).toEqual(
      rootsBefore.slice(burstedIds.length),
    );
    expect({ untouchedThatRerendered: rerendered.length }).toEqual({
      untouchedThatRerendered: 0,
    });
  });

  it.each([
    ["no filter is on", false],
    ["a kind filter is on", true],
  ] as const)(
    "holds even the BURSTED rows still when only `updatedAt` moves and %s",
    async (_label, filtered) => {
      // The field's write is a BODY append: it stamps `updatedAt` and changes
      // nothing the row displays. A rename cannot express that - the row
      // renders the title, so a rename must re-render it - so this upserts each
      // row again with the same title and an `updatedAt` that has moved.
      //
      // The row's render inputs are `type` and `title`, both unchanged here, and
      // the unread marker answers with a VARIANT rather than a timestamp - so a
      // stamp that does not flip the variant is invisible to the row. Before this
      // fix the row read the whole `TreeNode`, which carries `updatedAt`, and so
      // re-rendered on every stamp along with its unmemoized chrome subtree.
      //
      // With a filter on, the panel's visible-id set is rebuilt on every write to
      // the task; it must hand back the same set while its members are the same.
      if (filtered) {
        useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "spec");
      }
      const session = await sessionFor(FIELD_ROW_IDS);
      const handle = session.handle;
      renderPanelOf(session);
      const before = new Map(rowRenders);
      expect(before.size).toBe(FIELD_ROW_IDS.length);
      // The twelve at the head of the recency order, stamped so that they keep
      // it: a row's place is part of what it draws, so a stamp that reordered
      // the list would re-render the rows that moved, which is not this claim.
      // Every row is listed at `updatedAt` 1000, so the stamps sit above it and
      // fall from the first stamped row to the last.
      const rootsBefore = handle.store.getState().tree.rootIds;
      const stampedIds = rootsBefore.slice(0, FIELD_BUMPED_IDS.length);
      const stamps = stampedIds.map(
        (_unused, index) => 2000 + stampedIds.length - index,
      );
      const titlesBefore = stampedIds.map(
        (id) => handle.store.getState().tree.nodeById[id].title,
      );

      await upsertRows(
        session,
        stampedIds.map((id, index) => ({
          id,
          title: titlesBefore[index],
          parentId: null,
          updatedAt: stamps[index],
        })),
      );

      // Non-vacuity: the stamps really landed in the projection, and really left
      // the titles alone. Without this the case could pass by doing nothing.
      const nodesAfter = handle.store.getState().tree.nodeById;
      expect(stampedIds.map((id) => nodesAfter[id].title)).toEqual(
        titlesBefore,
      );
      expect(stampedIds.map((id) => nodesAfter[id].updatedAt)).toEqual(stamps);
      expect(handle.store.getState().tree.rootIds).toEqual(rootsBefore);

      // THE PIN: no row re-renders at all - not the 28 bystanders, and not the
      // 12 whose own timestamps moved.
      const rerendered = FIELD_ROW_IDS.filter(
        (id) => (rowRenders.get(id) ?? 0) !== (before.get(id) ?? 0),
      );
      expect({ rowsThatRerendered: rerendered.length }).toEqual({
        rowsThatRerendered: 0,
      });
    },
  );

  it("still re-renders the row whose OWN record changed", async () => {
    // The counterpart. A fix that froze the panel's props wholesale would pass
    // the case above and leave the renamed row showing its old title.
    const session = await renderPanel();
    const before = rowRenders.get(BUMPED_ID) ?? 0;

    await upsertRows(session, [
      { id: BUMPED_ID, title: "Renamed", parentId: null, updatedAt: null },
    ]);

    expect(rowRenders.get(BUMPED_ID) ?? 0).toBeGreaterThan(before);
  });
});
