import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeOpenableNodeRef,
  type EpicArtifactRef,
} from "@/stores/epics/canvas/types";
import { tileIntent, type TileOpenIntent } from "../intent";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileHeldByOtherOwner,
  openTileLandsOnOpenTile,
  openTileReportingPlacement,
  type OpenTileOptions,
} from "../open-tile";

const OPEN_OPTIONS: OpenTileOptions = {
  ...MANUAL_TILE_OPEN,
  provenance: "user",
};

const EPIC_ID = "epic-held-by-other-owner";
const TAB_ID = "tab-held";
const CHAT_ID = "chat-held";
const HOST_ID = "host-held";
const OWNER_A = "owner-a";
const OWNER_B = "owner-b";

function chatNode(instanceId: string): EpicArtifactRef {
  return makeOpenableNodeRef({
    id: CHAT_ID,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: HOST_ID,
  });
}

/** The destination header tab holds the chat's tile `inst-held`, tagged with `owner` (untagged for `null`). */
function holdChatTile(owner: string | null): void {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
  store.openTileInTab(
    TAB_ID,
    owner === null
      ? chatNode("inst-held")
      : { ...chatNode("inst-held"), ownerUserId: owner },
  );
}

/** An open by address that verified `owner`, as a chip or a route opens it. */
function openByAddress(owner: string | null): TileOpenIntent {
  const intent = tileIntent(
    chatNode("inst-new"),
    { epicId: EPIC_ID },
    "explicit",
    "direct_ui",
  );
  return owner === null ? intent : { ...intent, addressOwnerUserId: owner };
}

function chatTiles(): EpicArtifactRef[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
    ref !== undefined && ref.type === "chat" ? [ref] : [],
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("an open by address, with the header tab holding a tile at the address", () => {
  it("places nothing, focuses nothing and reports held by another owner, when the held tile is tagged with another owner than the one verified", () => {
    holdChatTile(OWNER_A);
    const intent = openByAddress(OWNER_B);

    expect(openTileHeldByOtherOwner(intent)).toBe(true);
    expect(openTileLandsOnOpenTile(intent)).toBe(false);
    const { placement } = openTileReportingPlacement(
      intent,
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "not-placed" });
    expect(chatTiles().map((ref) => [ref.instanceId, ref.ownerUserId])).toEqual(
      [["inst-held", OWNER_A]],
    );
  });

  it("places nothing either when the open does not dedupe", () => {
    holdChatTile(OWNER_A);
    const intent = { ...openByAddress(OWNER_B), dedupe: false };

    expect(openTileHeldByOtherOwner(intent)).toBe(true);
    const { placement } = openTileReportingPlacement(
      intent,
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "not-placed" });
    expect(chatTiles().map((ref) => ref.instanceId)).toEqual(["inst-held"]);
  });

  it.each([
    ["tagged with the verified owner", OWNER_B],
    ["untagged", null],
  ])(
    "focuses the held tile as it always did when it is %s: nothing is added",
    (_name, tag) => {
      holdChatTile(tag);
      const intent = openByAddress(OWNER_B);

      expect(openTileHeldByOtherOwner(intent)).toBe(false);
      expect(openTileLandsOnOpenTile(intent)).toBe(true);
      const { placement } = openTileReportingPlacement(
        intent,
        commitWithoutNavigation,
        OPEN_OPTIONS,
      );

      expect(placement).toEqual({
        kind: "focused-existing",
        instanceId: "inst-held",
      });
      expect(chatTiles().map((ref) => ref.instanceId)).toEqual(["inst-held"]);
    },
  );

  it("is not an open by address when it names no owner: a held tile of any tag is focused as before", () => {
    holdChatTile(OWNER_A);
    const intent = openByAddress(null);

    expect(openTileHeldByOtherOwner(intent)).toBe(false);
    const { placement } = openTileReportingPlacement(
      intent,
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({
      kind: "focused-existing",
      instanceId: "inst-held",
    });
  });

  it("creates the tile untagged when the tab holds none: the placed ref carries no owner", () => {
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
    const intent = openByAddress(OWNER_B);

    expect(openTileHeldByOtherOwner(intent)).toBe(false);
    const { placement } = openTileReportingPlacement(
      intent,
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement.kind).toBe("created");
    const [created] = chatTiles();
    expect(chatTiles()).toHaveLength(1);
    expect(created.instanceId).toBe("inst-new");
    expect(created).not.toHaveProperty("ownerUserId");
  });
});
