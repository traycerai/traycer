import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { showChatTabAs } from "./chat-tab-shown-as";
import {
  makeOpenableNodeRef,
  type EpicArtifactRef,
} from "@/stores/epics/canvas/types";
import type { ChatPlacementAuthority } from "@/lib/chats/chat-placement-authority";
import { type TileOpenIntent, chatTileIntent } from "../intent";
import { wasTileOpenRequested } from "../tile-open-provenance";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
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
  const intent = chatTileIntent(
    { node: chatNode("inst-new"), chatOwnerUserId: owner },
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
  it("places nothing and focuses nothing, when the held tile is tagged with another owner than the one verified: the resolver guard refuses it", () => {
    holdChatTile(OWNER_A);
    const intent = openByAddress(OWNER_B);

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

describe("an open by address beside a tab that names nobody and shows another owner's chat", () => {
  afterEach(() => {
    cleanup();
    __resetChatOpenExpectationsForTests();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    coolAllEpics();
  });

  it("is refused before it is placed, and placing it would add no copy", () => {
    warmEpic(EPIC_ID, [
      chatProjection(CHAT_ID, { userId: OWNER_A, hostId: HOST_ID }),
    ]);
    holdChatTile(null);
    showChatTabAs(EPIC_ID, chatNode("inst-held"), OWNER_B);

    expect(
      installChatOpenExpectation(
        { epicId: EPIC_ID, chatId: CHAT_ID, hostId: HOST_ID },
        { ownerUserId: OWNER_A, publicId: "agent-public-id" },
        "agent-public-id",
      ).kind,
    ).toBe("refused");

    openTileReportingPlacement(
      openByAddress(OWNER_A),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    expect(Object.values(canvas?.tilesByInstanceId ?? {})).toEqual([
      chatNode("inst-held"),
    ]);
  });
});

describe("a focus-only open by address whose dedupe hit is in a header tab the person closed", () => {
  const HELD_INSTANCE = "inst-closed-header-held";

  /** Matching authority on purpose: only the header tab's absence from the strip can refuse. */
  const focusOnly: ChatPlacementAuthority = {
    address: { epicId: EPIC_ID, chatId: CHAT_ID, hostId: HOST_ID },
    token: null,
    focusOnly: true,
    isCurrent: () => true,
    allows: () => true,
  };

  function focusOnlyOpen(): TileOpenIntent {
    return { ...openByAddress(null), addressAuthority: focusOnly };
  }

  /** The header tab holds the chat's tile under an instance id no other test wakes. */
  function holdUniqueChatTile(): void {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
    store.openTileInTab(TAB_ID, chatNode(HELD_INSTANCE));
  }

  function expectNothingFocusedOrWoken(): void {
    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([]);
    expect(state.activeTabId).not.toBe(TAB_ID);
    expect(wasTileOpenRequested(HELD_INSTANCE)).toBe(false);
  }

  it("focuses and wakes nothing when the task's pointer still names the closed, preserved tab", () => {
    holdUniqueChatTile();
    useEpicCanvasStore.getState().closeTab(TAB_ID);
    const state = useEpicCanvasStore.getState();
    // The pointer and the preserved canvas still lead to the tile.
    expect(state.mostRecentTabIdByEpicId[EPIC_ID]).toBe(TAB_ID);
    expect(state.canvasByTabId[TAB_ID]?.tilesByInstanceId).toHaveProperty(
      HELD_INSTANCE,
    );
    const intent = focusOnlyOpen();

    expect(openTileLandsOnOpenTile(intent)).toBe(false);
    const { placement } = openTileReportingPlacement(
      intent,
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement.kind).not.toBe("focused-existing");
    expect(placement.kind).not.toBe("created");
    expectNothingFocusedOrWoken();
  });

  it("focuses and wakes nothing when the header tab closes between planning and the navigation's preparation", () => {
    holdUniqueChatTile();
    const intent = focusOnlyOpen();
    expect(openTileLandsOnOpenTile(intent)).toBe(true);

    const { placement } = openTileReportingPlacement(
      intent,
      (_epicId, _tabId, prepare) => {
        useEpicCanvasStore.getState().closeTab(TAB_ID);
        return prepare();
      },
      OPEN_OPTIONS,
    );

    expect(placement.kind).not.toBe("focused-existing");
    expect(placement.kind).not.toBe("created");
    expectNothingFocusedOrWoken();
  });
});
