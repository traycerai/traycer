import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCallback, type MouseEvent } from "react";
import { useTraycerReferenceOpenHandler } from "@/markdown/components/use-traycer-reference-open";
import { TracyTranscriptOriginScope } from "@/components/bots/tracy-transcript-origin-scope";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";

const testRefState = vi.hoisted<{ testRef: EpicNodeRef }>(() => ({
  testRef: {
    id: "spec-1",
    instanceId: "spec-instance-1",
    type: "spec",
    name: "Spec One",
    hostId: "host-1",
  },
}));
const testState = vi.hoisted(() => ({
  openTile: vi.fn(
    (
      _intent: TileOpenIntent,
      _provenance: NestedFocusProvenance,
    ): NestedFocusTarget | null => null,
  ),
  navigateToTabIntent: vi.fn<(navigate: unknown, intent: unknown) => void>(),
  openEpicHandle: {
    epicId: "epic-1",
    store: {
      getState: () => ({}),
    },
  },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: testState.navigateToTabIntent,
}));

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-1",
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => testState.openEpicHandle,
}));

vi.mock("@/lib/epic-selectors", () => ({
  epicNodeRefForNodeId: () => testRefState.testRef,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: testState.openTile }),
}));

describe("useTraycerReferenceOpenHandler", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    // The spy runs the REAL seam, so the store still transitions and the
    // recorded intent is the thing under test.
    testState.openTile.mockImplementation(
      (
        intent: TileOpenIntent,
        provenance: NestedFocusProvenance,
      ): NestedFocusTarget | null =>
        openTileWithNavigation(
          intent,
          (_epicId, _tabId, prepare) => prepare(),
          // Forwarded, never hardcoded: a double that supplied its own claim
          // would pass whatever the caller got wrong.
          { ...MANUAL_TILE_OPEN, provenance },
        ),
    );
    testState.openTile.mockClear();
    testState.navigateToTabIntent.mockClear();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    testRefState.testRef = {
      id: "spec-1",
      instanceId: "spec-instance-1",
      type: "spec",
      name: "Spec One",
      hostId: "host-1",
    };
  });

  it("routes same-epic reference preview opens through the tile navigation boundary", () => {
    const viewTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-1", "Epic");

    render(<ReferenceButton epicId="epic-1" />);

    fireEvent.click(screen.getByRole("button", { name: "Open reference" }));

    // A revert to the raw canvas preview call would still mutate the store, but
    // it would bypass this route-aware boundary spy.
    // A click on a reference is a SINGLE gesture on the epic, de-duped, with
    // the click's modifier triple attached: preview-vs-permanent is then the
    // resolver's call, not this hook's.
    expect(testState.openTile).toHaveBeenCalledWith(
      {
        node: testRefState.testRef,
        target: { epicId: "epic-1" },
        gesture: "single",
        modifiers: { shift: false, alt: false, middle: false },
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      "user",
    );
    const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    if (canvas?.root?.kind !== "pane") throw new Error("expected pane");
    const activeTile =
      canvas.tilesByInstanceId[canvas.root.activeTabId ?? ""] ?? null;
    expect(activeTile).toMatchObject({
      id: testRefState.testRef.id,
      type: testRefState.testRef.type,
      name: testRefState.testRef.name,
      hostId: testRefState.testRef.hostId,
    } satisfies Partial<EpicNodeRef>);
  });

  it("leaves a cross-task reference without a Tracy origin outside a transcript", () => {
    render(<ReferenceButton epicId="epic-2" />);

    fireEvent.click(screen.getByRole("button", { name: "Open reference" }));

    expect(testState.navigateToTabIntent.mock.calls[0]?.[1]).toMatchObject({
      kind: "open-epic",
      epicId: "epic-2",
      tracyOrigin: null,
    });
  });

  it("refuses a same-epic chat reference while its record is pending", () => {
    const chatId = "chat-pending-reference";
    testRefState.testRef = makeOpenableNodeRef({
      id: chatId,
      instanceId: "pending-reference-instance",
      type: "chat",
      name: "Moving chat",
      hostId: "host-1",
    });
    const pendingRow: ChatRecordSummaryV17 = {
      chatId,
      ownerUserId: "user-1",
      originHostId: "host-1",
      title: "Moving chat",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      evicted: false,
      pendingMove: true,
    };
    const session = newEmptyEpicSessionForUser("epic-1", "host-1", "user-1");
    session.store.getState().applyChatRecords([pendingRow], null);
    const openTabsBefore = useEpicCanvasStore.getState().openTabOrder;

    render(<ReferenceButton epicId="epic-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Open reference" }));

    expect(testState.openTile).toHaveBeenCalledTimes(1);
    expect(testState.openTile.mock.results[0]?.value).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(openTabsBefore);
    expect(testState.navigateToTabIntent).not.toHaveBeenCalled();
  });

  it("hands the controller the transcript's bot for a cross-task reference drawn in a Tracy transcript", () => {
    render(
      <TracyTranscriptOriginScope botId="bot-1">
        <ReferenceButton epicId="epic-2" />
      </TracyTranscriptOriginScope>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open reference" }));

    expect(testState.navigateToTabIntent.mock.calls[0]?.[1]).toMatchObject({
      kind: "open-epic",
      epicId: "epic-2",
      tracyOrigin: { botId: "bot-1" },
    });
  });
});

function ReferenceButton(props: { readonly epicId: string }) {
  const { onOpen } = useTraycerReferenceOpenHandler({
    epicId: props.epicId,
    nodeId: testRefState.testRef.id,
    requiresNode: true,
  });
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>): void => {
      if (onOpen === null) return;
      onOpen(event);
    },
    [onOpen],
  );
  return (
    <button type="button" onClick={handleClick}>
      Open reference
    </button>
  );
}
