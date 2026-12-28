import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactCardSegment } from "@/components/chat/segments/artifact-card-segment";
import { readEpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { commitResolvedCanvasDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";

import {
  buildChatFindRows,
  chatFindSegmentUnitId,
} from "@/components/chat/chat-find";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { expectUnits } from "@/components/chat/__tests__/chat-find-drawn-units";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
type TestArtifactProjection = {
  readonly id: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly status: number | null;
};

type TestDeletedArtifactProjection = TestArtifactProjection & {
  readonly deletedAt: string;
};

type TestProjectionState = {
  artifacts: Record<string, TestArtifactProjection>;
  deleted: Record<string, TestDeletedArtifactProjection>;
  hostId: string | null;
  // The tab `resolveTabIdForEpic` resolves to for the open epic (constraint
  // C1). `null` models "no open tab" - a defensively non-draggable card.
  resolvedTabId: string | null;
};

// Captured `useDraggable` inputs, one entry per card rendered, so a test can
// read the emitted drag payload / disabled state and assert occurrence-unique
// ids (constraint C3) across multiple cards.
type CapturedDraggable = {
  readonly id: string;
  readonly disabled: boolean;
  readonly data: unknown;
};

// Mutable projection state the mocked selectors read on every render, so a test
// can flip an id from absent → present and re-render to exercise the card's
// reactive (subscription, not one-shot) resolution.
const projection = vi.hoisted<TestProjectionState>(() => ({
  artifacts: {},
  deleted: {},
  hostId: "host-1",
  resolvedTabId: "tab-1",
}));

const canvas = vi.hoisted(() => ({
  tabsById: {
    "tab-1": {
      tabId: "tab-1",
      epicId: "epic-1",
      name: "Epic 1",
    },
  },
  // No canvas for "tab-1", so nothing is already open and the drop's own pane
  // placement reaches the `*FromSource` seam recorded below.
  canvasByTabId: {} as Record<string, unknown>,
  resolveTargetTabForEpic: vi.fn(() => "tab-1"),
  openTileInTab: vi.fn<(tabId: string, node: EpicArtifactRef) => void>(),
  prepareOpenTileInPaneFocusTargetFromSource: vi.fn(
    (tabId: string, _paneId: string, node: EpicArtifactRef) => {
      canvas.openTileInTab(tabId, node);
      return null;
    },
  ),
  // The removed global/MRU resolver. It returns a DIFFERENT tab
  // than the card's owning `useEpicViewTabId` context ("tab-1"), modelling a
  // same-Epic split where a different pane is globally focused. The card must
  // read its owning context, never this resolver: the drag test asserts the
  // payload carries the owner and that this spy is never called, so any regress
  // to MRU resolution flips the emitted tab and goes red.
  resolveTabIdForEpic: vi.fn(() => "tab-focused-partner"),
}));

const rawNestedFocus: NavigateNestedFocus = (_epicId, _tabId, prepare) =>
  prepare();

const dnd = vi.hoisted(() => ({
  draggables: [] as CapturedDraggable[],
}));

// Counts the hooks the card calls on its way to a live form, so a test can
// prove a hidden kind returned before any session or projection work.
const hookCalls = vi.hoisted(() => ({
  openEpicHandle: 0,
  artifactById: 0,
  deletedArtifact: 0,
  tabHostId: 0,
}));

const tileNavigation = vi.hoisted(() => ({
  openTile: vi.fn<(intent: TileOpenIntent) => null>(() => null),
}));

// The open task's record mode, as its handle states it: a whole list here,
// which a test can withdraw.
const openTask = vi.hoisted(() => ({
  holdRecordMode: (): void => undefined,
  serveWholeList: (): void => undefined,
}));

// The card renders its live form only inside an Epic session (the gate asks
// the session handle); outside one it is inert, which the bot transcript
// suite covers. This suite is the in-session half.
vi.mock("@/providers/use-open-epic-handle", async () => {
  const { createStore } = await import("zustand/vanilla");
  const { NO_INDEX_WRITES } =
    await import("@/stores/epics/artifact-index/index-write-overlay");
  const { WHOLE_LIST_MODE } =
    await import("@/stores/epics/open-epic/test-support/whole-list-mode");
  const lists = () => ({
    artifacts: {
      byId: projection.artifacts,
      get allIds() {
        return Object.keys(this.byId);
      },
    },
    deletedArtifacts: {
      byId: projection.deleted,
      get allIds() {
        return Object.keys(this.byId);
      },
    },
  });
  const handle = {
    epicId: "epic-1",
    store: createStore<{
      readonly indexWrites: typeof NO_INDEX_WRITES;
      readonly artifactRecordMode: typeof WHOLE_LIST_MODE | null;
      readonly artifactRecordDisplayMode: null;
      readonly snapshotLoaded: boolean;
      readonly artifactMembershipNeedsSnapshot: boolean;
      readonly artifacts: {
        readonly byId: TestProjectionState["artifacts"];
        readonly allIds: string[];
      };
      readonly deletedArtifacts: {
        readonly byId: TestProjectionState["deleted"];
        readonly allIds: string[];
      };
    }>(() => ({
      indexWrites: NO_INDEX_WRITES,
      artifactRecordMode: WHOLE_LIST_MODE,
      artifactRecordDisplayMode: null,
      snapshotLoaded: true,
      artifactMembershipNeedsSnapshot: false,
      ...lists(),
    })),
  };
  openTask.holdRecordMode = () =>
    handle.store.setState({ artifactRecordMode: null });
  openTask.serveWholeList = () =>
    handle.store.setState({ artifactRecordMode: WHOLE_LIST_MODE, ...lists() });
  return {
    useMaybeOpenEpicHandle: () => {
      hookCalls.openEpicHandle += 1;
      return handle;
    },
    useOpenEpicHandle: () => handle,
  };
});
vi.mock("@/lib/epic-selectors", () => ({
  useArtifactById: (id: string | null) => {
    hookCalls.artifactById += 1;
    return id !== null && Object.hasOwn(projection.artifacts, id)
      ? projection.artifacts[id]
      : null;
  },
  useEpicDeletedArtifact: (id: string | null) => {
    hookCalls.deletedArtifact += 1;
    return id !== null && Object.hasOwn(projection.deleted, id)
      ? projection.deleted[id]
      : null;
  },
  useEpicFileArtifactViewer: () => null,
  useOpenEpicId: () => "epic-1",
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => {
    hookCalls.tabHostId += 1;
    return projection.hostId ?? "host-1";
  },
}));
vi.mock("@/components/epic-canvas/view-tab-context", () => ({
  useEpicViewTabId: () => projection.resolvedTabId,
}));

vi.mock("@/stores/epics/canvas/store", () => {
  const useEpicCanvasStore = (selector: (state: typeof canvas) => unknown) =>
    selector(canvas);
  useEpicCanvasStore.getState = () => canvas;
  return {
    useEpicCanvasStore,
    // The global/MRU resolver the card must NOT consult (it reads its owning
    // `useEpicViewTabId` context instead). Distinct from the owner so the drag
    // test discriminates owner vs MRU.
    resolveTabIdForEpic: canvas.resolveTabIdForEpic,
    trackOpenedCanvasTile: () => undefined,
  };
});

// The card's own open goes through the one `openTile` seam, so the intent is
// what this suite asserts; the drop path below still runs the real executor
// against the store mock above.
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: tileNavigation.openTile }),
}));

// Capture the card's `useDraggable` input while keeping every other real
// `@dnd-kit/core` export (the commit path's transitive deps stay intact).
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...actual,
    useDraggable: (input: CapturedDraggable) => {
      dnd.draggables.push({
        id: input.id,
        disabled: input.disabled,
        data: input.data,
      });
      return {
        listeners: undefined,
        setNodeRef: () => undefined,
        isDragging: false,
      };
    },
  };
});

vi.mock("@/components/chat/segments/snapshot-hash-inline-diff", () => ({
  SnapshotHashInlineDiff: () => <div data-testid="artifact-inline-diff" />,
}));

describe("<ArtifactCardSegment />", () => {
  beforeEach(() => {
    projection.artifacts = {};
    projection.deleted = {};
    projection.hostId = "host-1";
    projection.resolvedTabId = "tab-1";
    openTask.serveWholeList();
    dnd.draggables = [];
    hookCalls.openEpicHandle = 0;
    hookCalls.artifactById = 0;
    hookCalls.deletedArtifact = 0;
    hookCalls.tabHostId = 0;
    canvas.resolveTargetTabForEpic.mockClear();
    canvas.openTileInTab.mockClear();
    canvas.resolveTabIdForEpic.mockClear();
    tileNavigation.openTile.mockClear();
  });
  afterEach(() => {
    cleanup();
  });

  it("renders a create with the live title, kind, and a green '+' badge", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Auth Spec",
      status: null,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="create"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={null}
      />,
    );

    expect(screen.getByText("Created")).toBeTruthy();
    expect(screen.getByText("+")).toBeTruthy();
    expect(screen.getByText("Auth Spec")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Auth Spec" })).toBeTruthy();
    expect(screen.queryByText("Open")).toBeNull();
  });

  it("lights the name find counts, not the card's kind or change", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Retry the upload",
      status: null,
    };
    const unitId = chatFindSegmentUnitId("document-1");
    const [row] = buildChatFindRows(
      [
        {
          ...makeMessage(2, "assistant"),
          segments: [
            {
              id: "document-1",
              kind: "artifact_operation",
              operation: "update",
              artifactKind: "spec",
              artifactId: "a1",
              title: "Retry the upload",
              change: null,
              changedAt: 1,
            },
          ],
        },
      ],
      "artifact-card-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    );
    render(
      <ArtifactCardSegment
        findUnitId={unitId}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={null}
      />,
    );

    expectUnits(row.units, { [unitId]: "Retry the upload" }, [
      "spec",
      "Updated",
    ]);
  });

  it("shows the file-diff toggle when the artifact has a captured change", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Auth Spec",
      status: null,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={{
          beforeHash: "h0",
          afterHash: "h1",
        }}
      />,
    );

    expect(screen.getByRole("button", { name: "View diff" })).toBeTruthy();
  });

  it("does not keep the diff latched open when change data disappears", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Auth Spec",
      status: null,
    };
    const { rerender } = render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={{
          beforeHash: "h0",
          afterHash: "h1",
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View diff" }));
    expect(screen.getByTestId("artifact-inline-diff")).toBeTruthy();
    rerender(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={null}
      />,
    );
    expect(screen.queryByTestId("artifact-inline-diff")).toBeNull();
    rerender(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={{
          beforeHash: "h0",
          afterHash: "h1",
        }}
      />,
    );

    expect(screen.queryByTestId("artifact-inline-diff")).toBeNull();
    expect(screen.getByRole("button", { name: "View diff" })).toBeTruthy();
  });

  it("omits the file-diff toggle when there is no captured change", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Auth Spec",
      status: null,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={null}
      />,
    );

    expect(screen.queryByRole("button", { name: "View diff" })).toBeNull();
  });

  it("omits the toggle for an update whose after-hash is null (incomplete / binary capture)", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Auth Spec",
      status: null,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={{ beforeHash: "h0", afterHash: null }}
      />,
    );

    // A non-delete with no after-hash must NOT offer an all-deletions diff.
    expect(screen.queryByRole("button", { name: "View diff" })).toBeNull();
  });

  it("shows the toggle for a delete with a before-hash (all-deletions diff)", () => {
    projection.deleted["d1"] = {
      id: "d1",
      kind: "spec",
      title: "Removed Spec",
      deletedAt: "2026-06-10T00:00:00Z",
      status: null,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="delete"
        artifactKind="spec"
        artifactId="d1"
        title={null}
        change={{ beforeHash: "h0", afterHash: null }}
      />,
    );

    expect(screen.getByRole("button", { name: "View diff" })).toBeTruthy();
  });

  it("renders an update with the live ticket status and an amber badge", () => {
    projection.artifacts["t1"] = {
      id: "t1",
      kind: "ticket",
      title: "Wire the card",
      status: 1,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="ticket"
        artifactId="t1"
        title={null}
        change={null}
      />,
    );

    expect(screen.getByText("Updated")).toBeTruthy();
    expect(screen.getByText("Wire the card")).toBeTruthy();
    // Live ticket status appears in the secondary kind + status line.
    expect(screen.getByText("Ticket · In Progress")).toBeTruthy();
  });

  it("renders a delete from the tombstone: strikethrough title, no Open, '−' badge", () => {
    projection.deleted["d1"] = {
      id: "d1",
      kind: "spec",
      title: "Removed Spec",
      deletedAt: "2026-06-10T00:00:00Z",
      status: null,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="delete"
        artifactKind="spec"
        artifactId="d1"
        title={null}
        change={null}
      />,
    );

    expect(screen.getByText("Deleted")).toBeTruthy();
    expect(screen.getByText("−")).toBeTruthy();
    const title = screen.getByText("Removed Spec");
    expect(title.className).toContain("line-through");
    expect(tooltipTextNear(title)).toBe("This artifact was deleted.");
    expect(screen.queryByText("deleted")).toBeNull();
    // A tombstone has no body - it cannot be opened.
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("renders a delete with a fallback title before the tombstone projects", () => {
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="delete"
        artifactKind="spec"
        artifactId="pending-delete"
        title="Fallback Deleted Spec"
        change={null}
      />,
    );

    expect(screen.getByText("Deleted")).toBeTruthy();
    expect(screen.getByText("−")).toBeTruthy();
    const title = screen.getByText("Fallback Deleted Spec");
    expect(title.className).toContain("line-through");
    expect(tooltipTextNear(title)).toBe("This artifact was deleted.");
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("renders an unavailable titled update with deleted styling but keeps the update badge", () => {
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="deleted-before-tombstone"
        title="Deleted Before Tombstone"
        change={null}
      />,
    );

    expect(screen.getByText("Updated")).toBeTruthy();
    expect(screen.queryByText("Deleted")).toBeNull();
    expect(screen.queryByText("−")).toBeNull();
    const title = screen.getByText("Deleted Before Tombstone");
    expect(title.className).toContain("line-through");
    expect(tooltipTextNear(title)).toBe("This artifact was deleted.");
    expect(screen.queryByText("deleted")).toBeNull();
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("renders an unavailable titled create with deleted styling but keeps the create badge", () => {
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="create"
        artifactKind="spec"
        artifactId="created-then-missing"
        title="Missing Created Spec"
        change={null}
      />,
    );

    expect(screen.getByText("Created")).toBeTruthy();
    expect(screen.getByText("+")).toBeTruthy();
    expect(screen.queryByText("Deleted")).toBeNull();
    expect(screen.queryByText("−")).toBeNull();
    const title = screen.getByText("Missing Created Spec");
    expect(title.className).toContain("line-through");
    expect(tooltipTextNear(title)).toBe("This artifact was deleted.");
    expect(screen.queryByText("deleted")).toBeNull();
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("does not draw an absent titled artifact as deleted while the task states no record mode", () => {
    openTask.holdRecordMode();
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="not-listed"
        title="Captured Spec"
        change={null}
      />,
    );

    const title = screen.getByText("Captured Spec");
    expect(title.className).not.toContain("line-through");
    expect(tooltipTextNear(title)).not.toBe("This artifact was deleted.");
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("renders a graceful pending placeholder for an unresolved id, then resolves without remount", () => {
    const { rerender } = render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="create"
        artifactKind="spec"
        artifactId="late"
        title={null}
        change={null}
      />,
    );

    // Pending: badge + kind placeholder in title, meta line also shows "Spec",
    // not openable yet.
    expect(screen.getByText("Created")).toBeTruthy();
    // Both the italic title placeholder and the meta line show the kind label.
    expect(screen.getAllByText("Spec").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();

    // The id syncs into the projection; a re-render re-reads the subscription.
    projection.artifacts["late"] = {
      id: "late",
      kind: "spec",
      title: "Arrived Late",
      status: null,
    };
    rerender(
      <ArtifactCardSegment
        findUnitId={null}
        operation="create"
        artifactKind="spec"
        artifactId="late"
        title={null}
        change={null}
      />,
    );

    expect(screen.getByText("Arrived Late")).toBeTruthy();
    // After resolve: title placeholder is gone; only the meta line shows "Spec".
    expect(screen.getAllByText("Spec")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Open Arrived Late" }),
    ).toBeTruthy();
  });

  it("opens the artifact in the epic's canvas on click", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "story",
      title: "My Story",
      status: 2,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="story"
        artifactId="a1"
        title={null}
        change={null}
      />,
    );

    fireEvent.click(screen.getByText("My Story"));

    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    const [intent] = tileNavigation.openTile.mock.calls[0];
    // The card names the EPIC, never a tab: which canvas that lands on is the
    // resolver's call, not the card's.
    expect(intent.target).toEqual({ epicId: "epic-1" });
    // A card open is a deliberate button press, so it is permanent-by-gesture
    // and de-duped onto an already-open tile.
    expect(intent.gesture).toBe("explicit");
    expect(intent.dedupe).toBe(true);
    expect(intent.placement).toBeNull();
    expect(intent.source).toBe("direct_ui");
    // A real click is in hand, so the modifier triple travels with it.
    expect(intent.modifiers).toEqual({
      shift: false,
      alt: false,
      middle: false,
    });
    expect(intent.node).toMatchObject({
      id: "a1",
      type: "story",
      name: "My Story",
      hostId: "host-1",
    });
    expect(typeof intent.node.instanceId).toBe("string");
  });

  it("stays non-crashing and non-openable for an entirely unknown id", () => {
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="review"
        artifactId="ghost"
        title={null}
        change={null}
      />,
    );

    // Both the italic title placeholder and the meta line show the kind label.
    expect(screen.getAllByText("Review").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("emits a chat-artifact drag payload and opens a tile via the canvas store on drop", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "ticket",
      title: "Fix resolution",
      status: 1,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="ticket"
        artifactId="a1"
        title={null}
        change={null}
      />,
    );

    const drag = dnd.draggables.at(-1) ?? null;
    expect(drag).not.toBeNull();
    if (drag === null) return;
    expect(drag.disabled).toBe(false);
    expect(drag.id.startsWith("chat-artifact:")).toBe(true);
    // The payload carries the card's OWNING view tab ("tab-1", from
    // `useEpicViewTabId`), never the global/MRU resolver's "tab-focused-partner".
    // In a same-Epic split with a different pane focused, an MRU-resolving drag
    // source would emit the partner's tab and reject its own drop; asserting the
    // owner here (distinct from MRU) is what makes that regression go red.
    expect(canvas.resolveTabIdForEpic).not.toHaveBeenCalled();
    expect(drag.data).toMatchObject({
      kind: "chat-artifact",
      epicId: "epic-1",
      viewTabId: "tab-1",
      artifact: {
        id: "a1",
        type: "ticket",
        name: "Fix resolution",
        hostId: "host-1",
      },
    });

    // The emitted payload validates, and dropped into an empty pane it opens a
    // tile through the canvas store (drop behavior inherited from the sidebar).
    const source = readEpicCanvasDragSourceData(drag.data);
    expect(source).not.toBeNull();
    if (source === null) return;
    commitResolvedCanvasDrop(
      {
        source,
        target: {
          kind: "artifact-tab-group-body",
          viewTabId: "tab-1",
          groupId: "pane-1",
          tabCount: 0,
        },
        preview: {
          kind: "artifact-tab-group-body",
          groupId: "pane-1",
          position: "center",
        },
      },
      rawNestedFocus,
    );

    expect(canvas.openTileInTab).toHaveBeenCalledTimes(1);
    const [tabId, node] = canvas.openTileInTab.mock.calls[0];
    expect(tabId).toBe("tab-1");
    expect(node).toMatchObject({
      id: "a1",
      type: "ticket",
      name: "Fix resolution",
      hostId: "host-1",
    });
    expect(typeof node.instanceId).toBe("string");
  });

  it("gives each occurrence of the same artifact a unique drag id (C3)", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Auth Spec",
      status: null,
    };
    render(
      <>
        <ArtifactCardSegment
          findUnitId={null}
          operation="update"
          artifactKind="spec"
          artifactId="a1"
          title={null}
          change={null}
        />
        <ArtifactCardSegment
          findUnitId={null}
          operation="update"
          artifactKind="spec"
          artifactId="a1"
          title={null}
          change={null}
        />
      </>,
    );

    expect(dnd.draggables).toHaveLength(2);
    const [first, second] = dnd.draggables;
    expect(first.id.startsWith("chat-artifact:")).toBe(true);
    expect(first.id).not.toBe(second.id);
  });

  it("marks a deleted / tombstone card as non-draggable, driven by the deleted gate alone", () => {
    // A delete can race tombstone projection, so BOTH the live entry and the
    // tombstone are present here. With hasLiveArtifact true and a host set, the
    // `!isDeleted` term in canOpenArtifactCard is the SOLE reason the card is
    // non-draggable - removing that gate (regressing the tombstone guard) would
    // flip this card back to draggable and open a bodyless / broken tile.
    projection.artifacts["d1"] = {
      id: "d1",
      kind: "spec",
      title: "Removed Spec",
      status: null,
    };
    projection.deleted["d1"] = {
      id: "d1",
      kind: "spec",
      title: "Removed Spec",
      deletedAt: "2026-06-10T00:00:00Z",
      status: null,
    };
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="delete"
        artifactKind="spec"
        artifactId="d1"
        title={null}
        change={null}
      />,
    );

    const drag = dnd.draggables.at(-1) ?? null;
    expect(drag).not.toBeNull();
    expect(drag?.disabled).toBe(true);
  });

  it("is non-draggable when no epic tab resolves (defensive, C1)", () => {
    projection.artifacts["a1"] = {
      id: "a1",
      kind: "spec",
      title: "Auth Spec",
      status: null,
    };
    projection.resolvedTabId = null;
    render(
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="a1"
        title={null}
        change={null}
      />,
    );

    const drag = dnd.draggables.at(-1) ?? null;
    expect(drag).not.toBeNull();
    expect(drag?.disabled).toBe(true);
  });

  describe("kinds with a plain object card (html, canvas, file)", () => {
    const objectKinds = ["html", "canvas", "file"] as const;

    it.each(objectKinds)(
      "renders the live title with an open control for a %s block",
      (objectKind) => {
        projection.artifacts["h1"] = {
          id: "h1",
          kind: objectKind,
          title: "My Page",
          status: null,
        };
        render(
          <ArtifactCardSegment
            findUnitId={null}
            operation="create"
            artifactKind={objectKind}
            artifactId="h1"
            title="Fallback Title"
            change={{ beforeHash: "h0", afterHash: "h1" }}
          />,
        );

        expect(screen.getByText("My Page")).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Open My Page" }),
        ).toBeTruthy();
      },
    );

    it.each(objectKinds)(
      "falls back to the block's own title with no open control for a %s artifact that is not yet projected",
      (objectKind) => {
        render(
          <ArtifactCardSegment
            findUnitId={null}
            operation="update"
            artifactKind={objectKind}
            artifactId="unseen"
            title="Fallback Title"
            change={null}
          />,
        );

        expect(screen.getByText("Fallback Title")).toBeTruthy();
        expect(screen.queryByRole("button")).toBeNull();
      },
    );

    it.each(objectKinds)(
      "registers a drag source for a live %s card, so it can be dropped as a tile",
      (objectKind) => {
        projection.artifacts["h1"] = {
          id: "h1",
          kind: objectKind,
          title: "My Page",
          status: null,
        };
        render(
          <ArtifactCardSegment
            findUnitId={null}
            operation="update"
            artifactKind={objectKind}
            artifactId="h1"
            title={null}
            change={null}
          />,
        );

        expect(dnd.draggables).toHaveLength(1);
        expect(dnd.draggables[0].disabled).toBe(false);
      },
    );

    it("opens the object artifact's tile on click, same as a markdown card's button", () => {
      projection.artifacts["h1"] = {
        id: "h1",
        kind: "html",
        title: "My Page",
        status: null,
      };
      render(
        <ArtifactCardSegment
          findUnitId={null}
          operation="create"
          artifactKind="html"
          artifactId="h1"
          title={null}
          change={null}
        />,
      );

      fireEvent.click(screen.getByRole("button"));

      expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    });

    it("renders a card for every object kind beside a markdown card in the same transcript", () => {
      projection.artifacts["a1"] = {
        id: "a1",
        kind: "spec",
        title: "Auth Spec",
        status: null,
      };
      projection.artifacts["h1"] = {
        id: "h1",
        kind: "html",
        title: "Landing Page",
        status: null,
      };
      projection.artifacts["c1"] = {
        id: "c1",
        kind: "canvas",
        title: "Design Board",
        status: null,
      };
      projection.artifacts["f1"] = {
        id: "f1",
        kind: "file",
        title: "Report",
        status: null,
      };
      render(
        <>
          <ArtifactCardSegment
            findUnitId={null}
            operation="create"
            artifactKind="html"
            artifactId="h1"
            title={null}
            change={null}
          />
          <ArtifactCardSegment
            findUnitId={null}
            operation="create"
            artifactKind="spec"
            artifactId="a1"
            title={null}
            change={null}
          />
          <ArtifactCardSegment
            findUnitId={null}
            operation="create"
            artifactKind="canvas"
            artifactId="c1"
            title={null}
            change={null}
          />
          <ArtifactCardSegment
            findUnitId={null}
            operation="create"
            artifactKind="file"
            artifactId="f1"
            title={null}
            change={null}
          />
        </>,
      );

      expect(screen.getByText("Auth Spec")).toBeTruthy();
      expect(screen.getByText("Landing Page")).toBeTruthy();
      expect(screen.getByText("Design Board")).toBeTruthy();
      expect(screen.getByText("Report")).toBeTruthy();
      // Every live card is openable and draggable: the markdown card and the
      // three object cards each register one drag source.
      expect(dnd.draggables).toHaveLength(4);
      expect(screen.getAllByRole("button")).toHaveLength(4);
    });

    afterEach(() => {
      useSettingsStore.setState({ artifactIconColorMode: "byType" });
    });

    it("shows a neutral 'Unavailable' label with no open control for a tombstoned object artifact", () => {
      projection.deleted["h1"] = {
        id: "h1",
        kind: "html",
        title: "My Page",
        status: null,
        deletedAt: "2026-01-01T00:00:00.000Z",
      };
      render(
        <ArtifactCardSegment
          findUnitId={null}
          operation="update"
          artifactKind="html"
          artifactId="h1"
          title="Fallback Title"
          change={null}
        />,
      );

      expect(screen.getByText(/Unavailable/)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      expect(tileNavigation.openTile).not.toHaveBeenCalled();
    });

    it("shows 'Unavailable' for a delete operation on an object artifact even while its live projection still resolves", () => {
      projection.artifacts["h1"] = {
        id: "h1",
        kind: "canvas",
        title: "Board",
        status: null,
      };
      render(
        <ArtifactCardSegment
          findUnitId={null}
          operation="delete"
          artifactKind="canvas"
          artifactId="h1"
          title="Fallback Title"
          change={null}
        />,
      );

      expect(screen.getByText(/Unavailable/)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
    });
  });
});
