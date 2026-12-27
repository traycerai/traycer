/**
 * What a chat tile opened under an open expectation leaves behind when its
 * last tile at the address goes while the entry is still unchecked: no closed
 * payload and no recovery entry, so no Back/Forward step and no reopened task
 * brings back a tile that would subscribe without the expectation. Real
 * canvas, tab and recovery stores, real history navigation and reopen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { goBack } from "@/lib/commands/actions/history-navigation";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import {
  recoveryTiles,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { seedActiveEpicTabInTabsStore } from "@/stores/tabs/test-support/tabs-store-fixtures";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
/** Tiles whose mounted body shows the answered owner: the evidence seam, fed as a placed tile's body feeds it. */
const mountedInstances = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/chats/chat-tile-surface-owner", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-tile-surface-owner")
  >()),
  readChatTileSurfaceOwner: (tile: { readonly instanceId: string }) =>
    mountedInstances.has(tile.instanceId) ? "owner-1" : null,
}));

const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };
const TAB = "tab-1";
const OTHER_TAB = "tab-2";
const WINDOW_ID = "chat-open-expectation-retirement-window";

const router: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

beforeEach(() => {
  minted.clear();
  mountedInstances.clear();
  window.localStorage.clear();
  __resetChatOpenExpectationsForTests();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(TAB, ADDRESS.epicId, "Task");
  store.openEpicTabWithId(OTHER_TAB, ADDRESS.epicId, "Task");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function chatTile(instanceId: string): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id: ADDRESS.chatId,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: ADDRESS.hostId,
  });
}

/** A tile that is never the chat's: it keeps the pane, and the task, alive. */
function bystander(): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id: "spec-bystander",
    instanceId: "inst-bystander",
    type: "spec",
    name: "Bystander",
    hostId: ADDRESS.hostId,
  });
}

/** Files the entry at the address. */
function fileExpectation(): void {
  installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
}

/** The pane an open places into mints its own instance id: `name` as the placement landed. */
const minted = new Map<string, string>();
function id(name: string): string {
  return minted.get(name) ?? name;
}

/** Places `instanceId` as the open that filed the entry does: under its exact token. */
function placeUnderEntry(tabId: string, instanceId: string): void {
  const entry = readChatOpenExpectation(ADDRESS);
  if (entry === null) throw new Error("no expectation is held");
  const { placement } = openTileReportingPlacement(
    {
      ...chatTileIntent(
        { node: chatTile(instanceId), chatOwnerUserId: EXPECTED.ownerUserId },
        { tabId },
        "explicit",
        "direct_ui",
      ),
      dedupe: false,
      addressAuthority: chatPlacementAuthority({
        address: ADDRESS,
        token: entry.token,
        ownerUserId: EXPECTED.ownerUserId,
        focusOnly: false,
        checkDestination: () => true,
      }),
    },
    commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
  if (placement.kind !== "created") {
    throw new Error(`the open did not place ${instanceId}`);
  }
  minted.set(instanceId, placement.instanceId);
  mountedInstances.add(placement.instanceId);
}

function checkExpectation(): void {
  const entry = readChatOpenExpectation(ADDRESS);
  if (entry === null) throw new Error("no expectation is held");
  markChatOpenExpectationChecked(ADDRESS, entry.token);
}

function closeTile(tabId: string, instanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
}

/** The retirement of an unchecked entry's instances is deferred out of the canvas notification. */
async function settled(): Promise<void> {
  await Promise.resolve();
}

function payloadOf(tabId: string, instanceId: string) {
  return useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
    instanceId
  ];
}

/** Every chat tile of the address open on any canvas, by instance. */
function openChatInstances(): string[] {
  return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    (canvas) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
        ref?.type === "chat" && ref.id === ADDRESS.chatId
          ? [ref.instanceId]
          : [],
      ),
  );
}

/** Steps Back onto the entry that names the closed tile `instanceId`. */
function stepBackOnto(tabId: string, instanceId: string): void {
  const paneId =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
  if (paneId === null || paneId === undefined) throw new Error("no pane");
  const landing = `/epics/${ADDRESS.epicId}/${tabId}?focusPaneId=${paneId}&focusTileInstanceId=${instanceId}`;
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${WINDOW_ID}`,
    JSON.stringify({
      entries: [landing, `/epics/${ADDRESS.epicId}/${tabId}`],
      index: 1,
    }),
  );
  const history = createPersistentMemoryHistory(null, WINDOW_ID);
  vi.spyOn(history, "go").mockImplementation(() => undefined);
  goBack({ history });
}

/**
 * Opens the task `tabId` holding the chat tile and the bystander, then closes it
 * as the strip does. A checked entry is checked while the tile is still open:
 * the close ends an unchecked entry as its last member hides.
 */
function closeTaskHoldingChat(
  tabId: string,
  instanceId: string,
  checked: boolean,
): void {
  const store = useEpicCanvasStore.getState();
  store.openTileInTab(tabId, bystander());
  if (readChatOpenExpectation(ADDRESS) === null) {
    store.openTileInTab(tabId, chatTile(instanceId));
  } else {
    placeUnderEntry(tabId, instanceId);
  }
  if (checked) checkExpectation();
  seedActiveEpicTabInTabsStore(tabId);
  expect(
    tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
  ).toBe(true);
}

/** Takes the closed task's canvas out of the store, so the journal is the only place its tiles are held. */
function dropCanvasOf(tabId: string): void {
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: Object.fromEntries(
      Object.entries(state.canvasByTabId).filter(([id]) => id !== tabId),
    ),
  }));
}

describe("the last tile of an open expectation's address closing while the entry is unchecked", () => {
  it("leaves no closed payload, and Back brings nothing back", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    closeTile(TAB, id("inst-1"));
    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();

    await settled();

    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    stepBackOnto(TAB, id("inst-1"));
    expect(openChatInstances()).toEqual([]);
  });

  it("brings no chat tile back when the closed task is reopened, and no recovery entry holds it", async () => {
    fileExpectation();
    closeTaskHoldingChat(TAB, id("inst-1"), false);
    dropCanvasOf(TAB);

    await settled();

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
      "inst-bystander",
    ]);
    await reopenClosedTab(router);
    const reopened = useEpicCanvasStore.getState().canvasByTabId[TAB];
    expect(Object.keys(reopened?.tilesByInstanceId ?? {})).toEqual([
      "inst-bystander",
    ]);
    expect(openChatInstances()).toEqual([]);
  });

  it("retires every tile the entry was held for, one closed earlier and one in another task tab", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    placeUnderEntry(OTHER_TAB, id("inst-2"));
    closeTile(TAB, id("inst-1"));
    await settled();
    expect(payloadOf(TAB, id("inst-1"))).toBeDefined();
    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();

    closeTile(OTHER_TAB, id("inst-2"));
    await settled();

    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();
    expect(payloadOf(OTHER_TAB, id("inst-2"))).toBeUndefined();
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("keeps the payload of an instance closed before the entry was filed", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    store.openTileInTab(TAB, chatTile("inst-old"));
    closeTile(TAB, "inst-old");
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));

    closeTile(TAB, id("inst-1"));
    await settled();

    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();
    expect(payloadOf(TAB, "inst-old")?.node.instanceId).toBe("inst-old");
  });
});

describe("the last tile of an open expectation's address closing after the entry was checked", () => {
  it("keeps the closed payload, and Back brings the tile back as it does without an expectation", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    checkExpectation();
    closeTile(TAB, id("inst-1"));

    await settled();

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(payloadOf(TAB, id("inst-1"))?.node.instanceId).toBe(id("inst-1"));
    stepBackOnto(TAB, id("inst-1"));
    expect(openChatInstances()).toEqual([id("inst-1")]);
  });

  it("keeps the closed task's recovery entry, and reopening it brings the chat tile back", async () => {
    fileExpectation();
    closeTaskHoldingChat(TAB, id("inst-1"), true);
    dropCanvasOf(TAB);

    await settled();

    expect(
      recoveryTiles()
        .map(({ tile }) => tile.instanceId)
        .sort(),
    ).toEqual([id("inst-1"), "inst-bystander"]);
    await reopenClosedTab(router);
    expect(openChatInstances()).toEqual([id("inst-1")]);
  });
});

/** A notification for the chat, routed as the app routes it: whether it found a tile to focus, and whether it navigated. */
function routeNotification(): {
  readonly routed: boolean;
  readonly navigated: boolean;
} {
  const navigate = vi.fn();
  const routed = routeNotificationForHost(
    navigate,
    { kind: "chat", epicId: ADDRESS.epicId, chatId: ADDRESS.chatId },
    1_000,
    { originHostId: ADDRESS.hostId, effectiveHostId: ADDRESS.hostId },
  );
  return { routed, navigated: navigate.mock.calls.length > 0 };
}

/**
 * The last tile of an unchecked entry's address closes, and something tries
 * to bring an instance back in the same call stack. The write that closed it
 * already pruned its payload and recovery entries. No session is mounted
 * for a canvas tile here, so "nothing subscribed unexpected" is checked as no
 * tile of the address existing once the write has landed.
 */
describe("restoring in the call stack of the close that ended an unchecked entry", () => {
  it("brings nothing back by Back/Forward, before or after the store write", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    closeTile(TAB, id("inst-1"));
    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();

    stepBackOnto(TAB, id("inst-1"));

    expect(openChatInstances()).toEqual([]);
    await settled();
    expect(openChatInstances()).toEqual([]);
    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();
  });

  it("brings nothing back by a notification of the chat: it finds no tile and opens none", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    closeTile(TAB, id("inst-1"));

    expect(routeNotification()).toEqual({ routed: false, navigated: false });

    expect(openChatInstances()).toEqual([]);
    await settled();
    expect(openChatInstances()).toEqual([]);
    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();
  });

  it("brings no chat tile back with the reopened task, and no recovery entry holds it after the store write", async () => {
    fileExpectation();
    closeTaskHoldingChat(TAB, id("inst-1"), false);
    dropCanvasOf(TAB);
    expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
      "inst-bystander",
    ]);

    const reopened = reopenClosedTab(router);
    await reopened;

    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB];
    expect(Object.keys(canvas?.tilesByInstanceId ?? {})).toEqual([
      "inst-bystander",
    ]);
    await settled();
    expect(recoveryTiles()).toEqual([]);
    expect(openChatInstances()).toEqual([]);
  });

  it("restores an older instance of the chat, closed before the entry existed, by Back and by a notification", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    store.openTileInTab(TAB, chatTile("inst-old"));
    closeTile(TAB, "inst-old");
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    closeTile(TAB, id("inst-1"));

    stepBackOnto(TAB, "inst-old");

    expect(openChatInstances()).toEqual(["inst-old"]);
    closeTile(TAB, "inst-old");
    expect(routeNotification().routed).toBe(true);
    expect(openChatInstances()).toEqual(["inst-old"]);
    await settled();
    expect(payloadOf(TAB, id("inst-1"))).toBeUndefined();
  });

  it("restores the instance by Back after the entry was checked", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    checkExpectation();
    closeTile(TAB, id("inst-1"));

    stepBackOnto(TAB, id("inst-1"));

    expect(openChatInstances()).toEqual([id("inst-1")]);
    await settled();
  });

  it("restores the instance by a notification after the entry was checked", async () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    fileExpectation();
    placeUnderEntry(TAB, id("inst-1"));
    checkExpectation();
    closeTile(TAB, id("inst-1"));

    expect(routeNotification().routed).toBe(true);

    expect(openChatInstances()).toEqual([id("inst-1")]);
    await settled();
  });

  it("brings the chat tile back with the reopened task after the entry was checked", async () => {
    fileExpectation();
    closeTaskHoldingChat(TAB, id("inst-1"), true);
    dropCanvasOf(TAB);

    await reopenClosedTab(router);

    expect(openChatInstances()).toEqual([id("inst-1")]);
    await settled();
  });
});

describe("a refusal retiring chat tiles from a tab whose closed-tile cache is full", () => {
  const CACHE_SIZE = 20;
  const OLDEST = "inst-old-0";

  function oldTile(index: number): EpicCanvasTileRef {
    return makeOpenableNodeRef({
      id: `spec-old-${index}`,
      instanceId: `inst-old-${index}`,
      type: "spec",
      name: `Old ${index}`,
      hostId: ADDRESS.hostId,
    });
  }

  /** The tab's closed-tile cache holds exactly its bound of payloads, the oldest being `OLDEST`, with the tab left holding two chat tiles and a bystander. */
  function fillTheCache(): void {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, bystander());
    for (let index = 0; index < CACHE_SIZE; index += 1) {
      store.openTileInTab(TAB, oldTile(index));
      closeTile(TAB, `inst-old-${index}`);
    }
    expect(cachedInstances()).toHaveLength(CACHE_SIZE);
    expect(payloadOf(TAB, OLDEST)).toBeDefined();
  }

  function cachedInstances(): string[] {
    return Object.keys(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[TAB] ?? {},
    );
  }

  function openedTile(instanceId: string): EpicCanvasTileRef | undefined {
    return useEpicCanvasStore.getState().canvasByTabId[TAB]?.tilesByInstanceId[
      instanceId
    ];
  }

  it("holds the oldest unrelated payload, captures neither refused tile, and keeps the cache at its bound: Back restores the oldest and brings neither tile back", () => {
    fillTheCache();
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile("inst-refused-1"));
    store.openTileInTab(TAB, chatTile("inst-refused-2"));

    useEpicCanvasStore
      .getState()
      .retireRefusedChatTiles(
        ADDRESS.epicId,
        new Set(["inst-refused-1", "inst-refused-2"]),
        TAB,
      );

    expect(openChatInstances()).toEqual([]);
    expect(payloadOf(TAB, OLDEST)).toBeDefined();
    expect(payloadOf(TAB, "inst-refused-1")).toBeUndefined();
    expect(payloadOf(TAB, "inst-refused-2")).toBeUndefined();
    expect(cachedInstances()).toHaveLength(CACHE_SIZE);
    stepBackOnto(TAB, OLDEST);
    expect(openedTile(OLDEST)).toBeDefined();
    stepBackOnto(TAB, "inst-refused-1");
    stepBackOnto(TAB, "inst-refused-2");
    expect(openChatInstances()).toEqual([]);
  });

  it("still captures an ordinary close in the same full state, and evicts the oldest as it always did", () => {
    fillTheCache();
    useEpicCanvasStore.getState().openTileInTab(TAB, chatTile("inst-closed"));

    closeTile(TAB, "inst-closed");

    expect(payloadOf(TAB, "inst-closed")?.node.instanceId).toBe("inst-closed");
    expect(payloadOf(TAB, OLDEST)).toBeUndefined();
    expect(cachedInstances()).toHaveLength(CACHE_SIZE);
  });
});
