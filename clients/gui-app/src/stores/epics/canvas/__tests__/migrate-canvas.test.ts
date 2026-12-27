/**
 * Safety net for the canvas (de)serializer.
 *
 * `parseEpicCanvasState` is the single parse entry point for BOTH persist
 * paths (zustand localStorage merge and the desktop per-window projection),
 * over the current N-ary shape: `{kind:"pane", tabInstanceIds}` leaves under
 * `{kind:"group", direction, children}` containers, with `activePaneId` /
 * `tilesByInstanceId` / `sizesByGroupId` at the state level.
 *
 * These tests assert parsing is total (returns `null` only for non-object
 * input), the result always satisfies the tiles/tree/sizes invariants, and the
 * current-shape round-trip (`parse(serialize(state))`) deep-equals the input.
 */
import {
  savedMarkOf,
  tileSavedWithMark,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { describe, expect, it } from "vitest";
import {
  parseCanvasByTabId,
  parseDesktopEpicCanvasState,
  parseEpicCanvasState,
  serializeEpicCanvasState,
  serializeTileNode,
} from "@/stores/epics/canvas/migrate-canvas";
import { serializeTileRef } from "@/stores/epics/canvas/tile-schema";
import { openTile } from "@/stores/epics/canvas/actions";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { DesktopJsonValue } from "@/lib/windows/types";
import type { TileGroup, TilePane } from "@/stores/epics/canvas/tile-tree";
import {
  CHAT_A,
  GIT_FILE_B,
  SPEC_A,
  SPEC_B,
  TICKET_C,
  TEST_HOST_ID,
  expectCanvasInvariants,
  pane,
  reachableInstanceIds,
} from "./canvas-test-fixtures";

// Serialized tile ref in the exact shape the tile-schema writes.
function ser(ref: EpicCanvasTileRef): DesktopJsonValue {
  return serializeTileRef(ref);
}

function requireParse(value: unknown): EpicCanvasState {
  const parsed = parseEpicCanvasState(value);
  if (parsed === null) throw new Error("expected a parsed canvas");
  return parsed;
}

const PUBLISHED_COPY = makePublishedChatTileRef({
  taskId: "task-1",
  chatId: "chat-a",
  ownerUserId: "owner-1",
  ownerHostId: TEST_HOST_ID,
  name: "Copy",
  hostId: TEST_HOST_ID,
});

const FULL_BOT_MARK: DesktopJsonValue = {
  kind: "bot",
  appearance: {
    mark: { kind: "mascot", shape: "cat" },
    color: "#e5484d",
    eyewear: "round",
    accessory: "bow",
    createdColor: "#30a46c",
  },
};

describe("a published chat's tab, saved and loaded", () => {
  it.each([
    { named: "none", tile: PUBLISHED_COPY },
    {
      named: "the id its live tab is under",
      tile: { ...PUBLISHED_COPY, firstChatId: "chat-first" },
    },
  ])("keeps what it names, which is $named", ({ tile }) => {
    const saved = serializeEpicCanvasState(
      openTile(createEmptyCanvas(), tile, false, null),
    );

    expect(
      requireParse(saved).tilesByInstanceId[tile.instanceId],
    ).toStrictEqual(tile);
  });
});

describe("a chat tile's remembered mark", () => {
  it.each<{
    readonly tile: EpicCanvasTileRef;
    readonly mark: DesktopJsonValue;
  }>([
    { tile: CHAT_A, mark: FULL_BOT_MARK },
    { tile: CHAT_A, mark: { kind: "bot", appearance: null } },
    { tile: PUBLISHED_COPY, mark: FULL_BOT_MARK },
    { tile: PUBLISHED_COPY, mark: { kind: "thread" } },
    { tile: PUBLISHED_COPY, mark: { kind: "agent" } },
  ])(
    "survives a save and a load on a $tile.type tile: $mark",
    ({ tile, mark }) => {
      const loaded = tileSavedWithMark(tile, mark);

      expect(savedMarkOf(tileSavedWithMark(tile, savedMarkOf(loaded)))).toEqual(
        mark,
      );
    },
  );

  // Guards: an older build drops any mark, so these pass there too.
  it.each<{ readonly saved: string; readonly mark: DesktopJsonValue }>([
    { saved: "an unknown kind", mark: { kind: "squad" } },
    {
      saved: "a damaged look",
      mark: { kind: "bot", appearance: { color: 7 } },
    },
    { saved: "something that is no mark", mark: "bot" },
  ])("loses only the mark, keeping the tile, for $saved", ({ mark }) => {
    expect(tileSavedWithMark(CHAT_A, mark)).toEqual(CHAT_A);
    expect(tileSavedWithMark(PUBLISHED_COPY, mark)).toEqual(PUBLISHED_COPY);
  });
});

describe("parseEpicCanvasState", () => {
  it("returns null only for non-object input", () => {
    expect(parseEpicCanvasState(null)).toBeNull();
    expect(parseEpicCanvasState(42)).toBeNull();
    expect(parseEpicCanvasState("nope")).toBeNull();
    expect(parseEpicCanvasState([1, 2])).toBeNull();
  });

  it("returns an empty canvas when the root resolves to nothing", () => {
    const state = requireParse({
      root: {
        kind: "pane",
        id: "pane-dead",
        // References an instanceId with no tile payload -> resolves to none.
        tabInstanceIds: ["missing-instance"],
        activeTabId: null,
        previewTabId: null,
      },
      activePaneId: "pane-dead",
      tilesByInstanceId: {},
      sizesByGroupId: {},
    });
    expect(state.root).toBeNull();
    expect(state.activePaneId).toBeNull();
    expect(state.tilesByInstanceId).toEqual({});
    expect(state.sizesByGroupId).toEqual({});
  });

  it("drops only an unparsable tab inside a pane, keeping its siblings", () => {
    const state = requireParse({
      root: {
        kind: "pane",
        // The pane references the malformed tab between two valid siblings, so the
        // parser must drop the unparsable entry and keep the rest.
        id: "pane-1",
        tabInstanceIds: [
          CHAT_A.instanceId,
          "broken-instance",
          SPEC_B.instanceId,
        ],
        activeTabId: CHAT_A.instanceId,
        previewTabId: null,
      },
      activePaneId: "pane-1",
      tilesByInstanceId: {
        [CHAT_A.instanceId]: ser(CHAT_A),
        // A malformed tile payload (invalid type) is dropped; its siblings survive.
        "broken-instance": {
          id: "broken",
          instanceId: "broken-instance",
          type: "???",
        },
        [SPEC_B.instanceId]: ser(SPEC_B),
      },
      sizesByGroupId: {},
    });
    expect(reachableInstanceIds(state)).toEqual([
      CHAT_A.instanceId,
      SPEC_B.instanceId,
    ]);
    expect(state.tilesByInstanceId[CHAT_A.instanceId]).toEqual(CHAT_A);
    expect(state.tilesByInstanceId[SPEC_B.instanceId]).toEqual(SPEC_B);
    expectCanvasInvariants(state);
  });

  it("keeps one blank picker beside content and preserves an empty split pane", () => {
    const firstBlank = makeBlankTileRef();
    const activeBlank = makeBlankTileRef();
    const emptyPaneBlank = makeBlankTileRef();
    const state = requireParse({
      root: {
        kind: "group",
        id: "group-with-pickers",
        direction: "horizontal",
        children: [
          {
            kind: "pane",
            id: "pane-populated",
            tabInstanceIds: [
              firstBlank.instanceId,
              activeBlank.instanceId,
              SPEC_B.instanceId,
            ],
            activeTabId: activeBlank.instanceId,
            previewTabId: null,
            activationHistory: [
              firstBlank.instanceId,
              activeBlank.instanceId,
              SPEC_B.instanceId,
            ],
          },
          {
            kind: "pane",
            id: "pane-empty",
            tabInstanceIds: [emptyPaneBlank.instanceId],
            activeTabId: emptyPaneBlank.instanceId,
            previewTabId: null,
          },
        ],
      },
      activePaneId: "pane-empty",
      tilesByInstanceId: {
        [firstBlank.instanceId]: ser(firstBlank),
        [activeBlank.instanceId]: ser(activeBlank),
        [emptyPaneBlank.instanceId]: ser(emptyPaneBlank),
        [SPEC_B.instanceId]: ser(SPEC_B),
      },
      sizesByGroupId: {},
    });

    if (state.root === null || state.root.kind !== "group") {
      throw new Error("expected a split canvas");
    }
    const populated = state.root.children.at(0);
    const empty = state.root.children.at(1);
    if (
      populated === undefined ||
      empty === undefined ||
      populated.kind !== "pane" ||
      empty.kind !== "pane"
    ) {
      throw new Error("expected split panes");
    }
    expect(populated.tabInstanceIds).toEqual([
      activeBlank.instanceId,
      SPEC_B.instanceId,
    ]);
    expect(empty.tabInstanceIds).toEqual([]);
    expect(state.activePaneId).toBe("pane-empty");
    expectCanvasInvariants(state);
  });
});

describe("parseEpicCanvasState current N-ary round-trip", () => {
  it("restores long chat ids under their cloud id and leaves terminal ids alone", () => {
    const phaseChatId =
      "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const cloudChatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const ordinaryChatId = "4b3d6e4a-3cc1-4f32-8ef3-8ed5b1666fc7";
    const phaseChat = { ...CHAT_A, id: phaseChatId };
    const ordinaryChat = {
      ...CHAT_A,
      id: ordinaryChatId,
      instanceId: "inst-ordinary-chat",
    };
    const terminal = {
      id: phaseChatId,
      instanceId: "inst-terminal",
      type: "terminal",
      name: "Terminal",
      hostId: TEST_HOST_ID,
      cwd: "/repo",
    };
    const pane: TilePane = {
      kind: "pane",
      id: "pane-restored-chat-ids",
      tabInstanceIds: [
        phaseChat.instanceId,
        ordinaryChat.instanceId,
        terminal.instanceId,
      ],
      activeTabId: phaseChat.instanceId,
      previewTabId: null,
      activationHistory: [phaseChat.instanceId],
    };

    const restored = requireParse({
      root: serializeTileNode(pane),
      activePaneId: pane.id,
      tilesByInstanceId: {
        [phaseChat.instanceId]: ser(phaseChat),
        [ordinaryChat.instanceId]: ser(ordinaryChat),
        [terminal.instanceId]: terminal,
      },
      sizesByGroupId: {},
    });

    expect(restored.tilesByInstanceId[phaseChat.instanceId]?.id).toBe(
      cloudChatId,
    );
    expect(restored.tilesByInstanceId[ordinaryChat.instanceId]?.id).toBe(
      ordinaryChatId,
    );
    expect(restored.tilesByInstanceId[terminal.instanceId]?.id).toBe(
      phaseChatId,
    );
    expectCanvasInvariants(restored);
  });

  it("restores a persisted agent conversation tab after a restart", () => {
    const ref = makeAgentConversationTileRef({
      epicId: "epic-restored-conversation",
      fromChatId: "launch",
      toChatId: "changelog",
      name: "Launch lead ⇄ Changelog bot",
    });
    const pane: TilePane = {
      kind: "pane",
      id: "pane-conversation",
      tabInstanceIds: [ref.instanceId],
      activeTabId: ref.instanceId,
      previewTabId: null,
      activationHistory: [ref.instanceId],
    };
    const restored = requireParse(
      serializeEpicCanvasState({
        root: pane,
        activePaneId: pane.id,
        tilesByInstanceId: { [ref.instanceId]: ref },
        sizesByGroupId: {},
      }),
    );

    expect(restored.tilesByInstanceId[ref.instanceId]).toEqual(ref);
  });

  it("round-trips a representative state (2 groups / 3 panes / preview / sizes)", () => {
    const paneA: TilePane = {
      kind: "pane",
      id: "pane-a",
      tabInstanceIds: [CHAT_A.instanceId, SPEC_B.instanceId],
      activeTabId: CHAT_A.instanceId,
      previewTabId: SPEC_B.instanceId,
      activationHistory: [SPEC_B.instanceId, CHAT_A.instanceId],
    };
    const paneB: TilePane = {
      kind: "pane",
      id: "pane-b",
      tabInstanceIds: [TICKET_C.instanceId],
      activeTabId: TICKET_C.instanceId,
      previewTabId: null,
      activationHistory: [TICKET_C.instanceId],
    };
    const paneC: TilePane = {
      kind: "pane",
      id: "pane-c",
      tabInstanceIds: [GIT_FILE_B.instanceId],
      activeTabId: GIT_FILE_B.instanceId,
      previewTabId: null,
      activationHistory: [],
    };
    const innerGroup: TileGroup = {
      kind: "group",
      id: "group-inner",
      direction: "vertical",
      children: [paneB, paneC],
    };
    const rootGroup: TileGroup = {
      kind: "group",
      id: "group-root",
      direction: "horizontal",
      children: [paneA, innerGroup],
    };
    const state: EpicCanvasState = {
      root: rootGroup,
      activePaneId: "pane-b",
      tilesByInstanceId: {
        [CHAT_A.instanceId]: CHAT_A,
        [SPEC_B.instanceId]: SPEC_B,
        [TICKET_C.instanceId]: TICKET_C,
        [GIT_FILE_B.instanceId]: GIT_FILE_B,
      },
      sizesByGroupId: {
        "group-root": [0.6, 0.4],
        "group-inner": [0.7, 0.3],
      },
    };

    const roundTripped = requireParse(serializeEpicCanvasState(state));
    expect(roundTripped).toEqual(state);
    expectCanvasInvariants(roundTripped);
  });

  it("reconciles a current-shape state with a stale activePaneId to the first pane", () => {
    const pane: TilePane = {
      kind: "pane",
      id: "pane-only",
      tabInstanceIds: [CHAT_A.instanceId],
      activeTabId: CHAT_A.instanceId,
      previewTabId: null,
      activationHistory: [CHAT_A.instanceId],
    };
    const serialized = {
      root: serializeTileNode(pane),
      activePaneId: "does-not-exist",
      tilesByInstanceId: { [CHAT_A.instanceId]: ser(CHAT_A) },
      sizesByGroupId: {},
    };
    const state = requireParse(serialized);
    expect(state.activePaneId).toBe("pane-only");
    expectCanvasInvariants(state);
  });

  it("seeds missing legacy activation history from the resolved active tab only", () => {
    const state = requireParse({
      root: {
        kind: "pane",
        id: "pane-legacy",
        tabInstanceIds: [CHAT_A.instanceId, SPEC_B.instanceId],
        activeTabId: "missing-active",
        previewTabId: null,
      },
      activePaneId: "pane-legacy",
      tilesByInstanceId: {
        [CHAT_A.instanceId]: ser(CHAT_A),
        [SPEC_B.instanceId]: ser(SPEC_B),
      },
      sizesByGroupId: {},
    });

    expect(state.root?.kind).toBe("pane");
    if (state.root?.kind !== "pane") throw new Error("expected pane");
    expect(state.root.activeTabId).toBe(CHAT_A.instanceId);
    expect(state.root.activationHistory).toEqual([CHAT_A.instanceId]);
    expectCanvasInvariants(state);
  });

  it("filters persisted activation history to unique live ids", () => {
    const state = requireParse({
      root: {
        kind: "pane",
        id: "pane-history",
        tabInstanceIds: [CHAT_A.instanceId, SPEC_B.instanceId],
        activeTabId: CHAT_A.instanceId,
        previewTabId: null,
        activationHistory: [
          SPEC_B.instanceId,
          "stale-instance",
          SPEC_B.instanceId,
          42,
          CHAT_A.instanceId,
        ],
      },
      activePaneId: "pane-history",
      tilesByInstanceId: {
        [CHAT_A.instanceId]: ser(CHAT_A),
        [SPEC_B.instanceId]: ser(SPEC_B),
        "stale-instance": ser(TICKET_C),
      },
      sizesByGroupId: {},
    });

    expect(state.root?.kind).toBe("pane");
    if (state.root?.kind !== "pane") throw new Error("expected pane");
    expect(state.root.activationHistory).toEqual([
      SPEC_B.instanceId,
      CHAT_A.instanceId,
    ]);
    expectCanvasInvariants(state);
  });

  it("reseeds stale-only persisted activation history from the resolved active tab", () => {
    const state = requireParse({
      root: {
        kind: "pane",
        id: "pane-stale-only-history",
        tabInstanceIds: [CHAT_A.instanceId, SPEC_B.instanceId],
        activeTabId: SPEC_B.instanceId,
        previewTabId: null,
        activationHistory: ["stale-instance", 42],
      },
      activePaneId: "pane-stale-only-history",
      tilesByInstanceId: {
        [CHAT_A.instanceId]: ser(CHAT_A),
        [SPEC_B.instanceId]: ser(SPEC_B),
        "stale-instance": ser(TICKET_C),
      },
      sizesByGroupId: {},
    });

    expect(state.root?.kind).toBe("pane");
    if (state.root?.kind !== "pane") throw new Error("expected pane");
    expect(state.root.activationHistory).toEqual([SPEC_B.instanceId]);
    expectCanvasInvariants(state);
  });

  it("keeps an explicit empty persisted activation history empty", () => {
    const state = requireParse({
      root: {
        kind: "pane",
        id: "pane-empty-history",
        tabInstanceIds: [CHAT_A.instanceId],
        activeTabId: CHAT_A.instanceId,
        previewTabId: null,
        activationHistory: [],
      },
      activePaneId: "pane-empty-history",
      tilesByInstanceId: { [CHAT_A.instanceId]: ser(CHAT_A) },
      sizesByGroupId: {},
    });

    expect(state.root?.kind).toBe("pane");
    if (state.root?.kind !== "pane") throw new Error("expected pane");
    expect(state.root.activationHistory).toEqual([]);
    expectCanvasInvariants(state);
  });
});

describe("parseCanvasByTabId", () => {
  it("keeps valid entries and drops invalid ones", () => {
    const pane: TilePane = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [CHAT_A.instanceId],
      activeTabId: CHAT_A.instanceId,
      previewTabId: null,
      activationHistory: [CHAT_A.instanceId],
    };
    const valid = serializeEpicCanvasState({
      root: pane,
      activePaneId: "pane-1",
      tilesByInstanceId: { [CHAT_A.instanceId]: CHAT_A },
      sizesByGroupId: {},
    });

    const parsed = parseCanvasByTabId({
      "tab-valid": valid,
      // Non-object canvas -> parseEpicCanvasState returns null, entry dropped.
      "tab-invalid": 123,
    });

    expect(Object.keys(parsed)).toEqual(["tab-valid"]);
    const canvas = parsed["tab-valid"];
    expect(reachableInstanceIds(canvas)).toEqual([CHAT_A.instanceId]);
    expect(canvas.root?.kind).toBe("pane");
    if (canvas.root?.kind !== "pane") throw new Error("expected pane");
    expect(canvas.root.activationHistory).toEqual([CHAT_A.instanceId]);
    expectCanvasInvariants(canvas);
  });
});

describe("a chat that is still opening, in the saved canvas", () => {
  const opening: EpicCanvasTileRef = {
    type: "chat-opening",
    id: "chat-opening-1",
    instanceId: "inst-opening",
    name: "New chat",
    hostId: UNKNOWN_HOST_PLACEHOLDER,
  };
  const held: EpicCanvasState = {
    root: pane("pane-1", [SPEC_A.instanceId, opening.instanceId]),
    activePaneId: "pane-1",
    tilesByInstanceId: {
      [SPEC_A.instanceId]: SPEC_A,
      [opening.instanceId]: opening,
    },
    sizesByGroupId: {},
  };

  it("stays in the window that holds it when desktop echoes the save", () => {
    const echoed = parseDesktopEpicCanvasState(
      serializeEpicCanvasState(held),
      held,
    );

    expect(echoed?.tilesByInstanceId[opening.instanceId]).toEqual(opening);
    expect(echoed === null ? [] : reachableInstanceIds(echoed)).toEqual([
      SPEC_A.instanceId,
      opening.instanceId,
    ]);
  });

  it("is not there for a window that reads the save without holding it", () => {
    const fresh = requireParse(serializeEpicCanvasState(held));

    expect(reachableInstanceIds(fresh)).toEqual([SPEC_A.instanceId]);
    expectCanvasInvariants(fresh);
  });
});
