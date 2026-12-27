/**
 * People's chats can share an id on one computer. A chat opened while a tab
 * that names another owner holds that address opens as its published copy.
 */
import { cleanup } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  chatProjection,
  coolAllEpics,
  holdChatRecordRefs,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  openCreatedThread,
  openInBotsPane,
  openInSidePane,
  openThread,
} from "@/lib/bots-in-tasks/open-task-pane";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  installChatOpenExpectation,
  placeChatOpenTile,
} from "@/lib/chats/chat-open-expectations";
import {
  cachePublicationTargets,
  signInViewer,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { queryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes, findPaneById } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { type TileOpenIntent, chatTileIntent } from "../intent";
import { expectChatTabStanding, showChatTabAs } from "./chat-tab-shown-as";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileWithNavigation,
} from "../open-tile";

const TASK_ID = "task-beside-other-owner";
const CHAT_ID = "chat-shared";
const CHAT_HOST_ID = "chat-host";
const SESSION_HOST_ID = "session-host";
const OWNER_ID = "owner-a";
const OTHER_OWNER_ID = "owner-b";

const LIVE: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: "inst-asked",
  type: "chat",
  name: "Shared chat",
  hostId: CHAT_HOST_ID,
};
const OWN_TAB: EpicCanvasTileRef = {
  ...LIVE,
  instanceId: "inst-own",
  ownerUserId: OWNER_ID,
};
const THEIR_TAB: EpicCanvasTileRef = {
  ...LIVE,
  instanceId: "inst-theirs",
  ownerUserId: OTHER_OWNER_ID,
};
const FRONT_TAB: EpicCanvasTileRef = {
  id: "chat-front",
  instanceId: "inst-front",
  type: "chat",
  name: "Another chat",
  hostId: CHAT_HOST_ID,
};
const COPY = {
  type: "published-chat",
  chatId: CHAT_ID,
  ownerUserId: OWNER_ID,
  ownerHostId: CHAT_HOST_ID,
  hostId: SESSION_HOST_ID,
};

/** Opens the task's session, its records naming {@link OWNER_ID}. */
function holdRecord(): void {
  warmEpicAtHost(
    TASK_ID,
    [chatProjection(CHAT_ID, { userId: OWNER_ID, hostId: CHAT_HOST_ID })],
    SESSION_HOST_ID,
  );
}

function openTaskTab(): string {
  return useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  return canvas;
}

function tilesOf(tabId: string): ReadonlyArray<EpicCanvasTileRef> {
  return Object.values(canvasOf(tabId).tilesByInstanceId).filter(
    (tile) => tile !== undefined,
  );
}

function paneHolding(tabId: string, instanceId: string) {
  const pane = collectPanes(canvasOf(tabId).root).find((candidate) =>
    candidate.tabInstanceIds.includes(instanceId),
  );
  if (pane === undefined) throw new Error(`no pane holds ${instanceId}`);
  return pane;
}

/** The tile in front of the active pane. */
function frontTile(tabId: string): EpicCanvasTileRef | undefined {
  const canvas = canvasOf(tabId);
  const pane = findPaneById(canvas.root, canvas.activePaneId ?? "");
  return canvas.tilesByInstanceId[pane?.activeTabId ?? ""];
}

function openAsked(
  tabId: string,
  change: (intent: TileOpenIntent) => TileOpenIntent,
): void {
  openTileWithNavigation(
    change(
      chatTileIntent(
        { node: LIVE, chatOwnerUserId: OWNER_ID },
        { tabId },
        "explicit",
        "direct_ui",
      ),
    ),
    commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}

const ORDINARY = (intent: TileOpenIntent): TileOpenIntent => intent;
const UNDEDUPED = (intent: TileOpenIntent): TileOpenIntent => ({
  ...intent,
  dedupe: false,
});
/** An opener that knows no owner, which leaves the gate the records. */
const UNSTATED = (intent: TileOpenIntent): TileOpenIntent => ({
  ...intent,
  chatOwnerUserId: null,
});
const MIDDLE_CLICK = (intent: TileOpenIntent): TileOpenIntent => ({
  ...intent,
  modifiers: { shift: false, alt: false, middle: true },
});

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  __resetChatOpenExpectationsForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

interface Way {
  readonly way: string;
  /** Puts a tab in the pane the way opens in. */
  readonly hold: (tabId: string, tile: EpicCanvasTileRef) => void;
  readonly press: (tabId: string) => void;
  /** Whether what it opens comes to the front. */
  readonly inFront: boolean;
}

function inActivePane(tabId: string, tile: EpicCanvasTileRef): void {
  useEpicCanvasStore.getState().openTileInTab(tabId, tile);
}

function inSidePane(tabId: string, tile: EpicCanvasTileRef): void {
  useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, tile);
}

function inBotsPane(tabId: string, tile: EpicCanvasTileRef): void {
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, tile);
}

const WAYS: ReadonlyArray<Way> = [
  {
    way: "an ordinary open",
    inFront: true,
    hold: inActivePane,
    press: (tabId) => openAsked(tabId, ORDINARY),
  },
  {
    way: "an open that does not dedupe",
    inFront: true,
    hold: inActivePane,
    press: (tabId) => openAsked(tabId, UNDEDUPED),
  },
  {
    way: "a middle-click",
    inFront: false,
    hold: inActivePane,
    press: (tabId) => openAsked(tabId, MIDDLE_CLICK),
  },
  {
    way: "an open in the side pane",
    inFront: true,
    hold: inSidePane,
    press: () =>
      openInSidePane(TASK_ID, { node: LIVE, chatOwnerUserId: OWNER_ID }),
  },
  {
    way: "an open in the bots pane",
    inFront: true,
    hold: inBotsPane,
    press: () =>
      openInBotsPane(TASK_ID, { node: LIVE, chatOwnerUserId: OWNER_ID }),
  },
  {
    way: "a thread just created",
    inFront: true,
    hold: inSidePane,
    press: () =>
      openCreatedThread({
        taskId: TASK_ID,
        chatId: CHAT_ID,
        name: "Shared chat",
        ownerHostId: CHAT_HOST_ID,
        ownerUserId: OWNER_ID,
        sessionHostId: SESSION_HOST_ID,
      }),
  },
  {
    way: "a thread's row",
    inFront: true,
    hold: inSidePane,
    press: () =>
      openThread(
        TASK_ID,
        {
          id: CHAT_ID,
          title: "Shared chat",
          hostId: CHAT_HOST_ID,
          userId: OWNER_ID,
        },
        null,
      ),
  },
];

describe.each(WAYS)("$way", ({ hold, press, inFront }) => {
  it("opens the chat's published copy beside another owner's tab, which it leaves as it is", () => {
    holdRecord();
    const tabId = openTaskTab();
    hold(tabId, THEIR_TAB);
    hold(tabId, FRONT_TAB);
    const theirPaneId = paneHolding(tabId, THEIR_TAB.instanceId).id;

    press(tabId);

    const copies = tilesOf(tabId).filter(
      (tile) => tile.type === "published-chat",
    );
    expect(copies).toMatchObject([COPY]);
    expect(frontTile(tabId)).toEqual(inFront ? copies[0] : FRONT_TAB);
    expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toEqual(
      THEIR_TAB,
    );
    const theirPane = paneHolding(tabId, THEIR_TAB.instanceId);
    expect(theirPane.id).toBe(theirPaneId);
    expect(theirPane.activeTabId).not.toBe(THEIR_TAB.instanceId);
    expect(tilesOf(tabId)).toHaveLength(3);
  });

  it("opens the live chat with no other owner's tab", () => {
    holdRecord();
    const tabId = openTaskTab();
    hold(tabId, FRONT_TAB);

    press(tabId);

    const opened = tilesOf(tabId).find((tile) => tile.id === CHAT_ID);
    expect(opened).toMatchObject({ type: "chat", hostId: CHAT_HOST_ID });
    expect(frontTile(tabId)).toEqual(inFront ? opened : FRONT_TAB);
    expect(tilesOf(tabId)).toHaveLength(2);
  });
});

describe("an open with the chat's owner's tab or copy already open", () => {
  it.each([
    { asked: "an ordinary open", change: ORDINARY, copies: 0 },
    { asked: "an open that does not dedupe", change: UNDEDUPED, copies: 1 },
  ])(
    "leaves both tabs where they are, with both owners' tabs open: $asked",
    ({ change, copies }) => {
      holdRecord();
      const tabId = openTaskTab();
      inActivePane(tabId, OWN_TAB);
      inActivePane(tabId, THEIR_TAB);
      inActivePane(tabId, FRONT_TAB);
      const before = canvasOf(tabId).tilesByInstanceId;

      openAsked(tabId, change);

      expect(canvasOf(tabId).tilesByInstanceId).toMatchObject(before);
      expect(tilesOf(tabId)).toHaveLength(3 + copies);
      expect(frontTile(tabId)).toMatchObject(
        copies === 0 ? { instanceId: OWN_TAB.instanceId } : COPY,
      );
    },
  );

  it("keeps the owner's open copy with both owners' tabs open", () => {
    holdRecord();
    const tabId = openTaskTab();
    const copy = makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: CHAT_ID,
      ownerUserId: OWNER_ID,
      ownerHostId: CHAT_HOST_ID,
      name: "Shared chat",
      hostId: SESSION_HOST_ID,
    });
    inActivePane(tabId, OWN_TAB);
    inActivePane(tabId, THEIR_TAB);
    inActivePane(tabId, copy);
    const before = canvasOf(tabId).tilesByInstanceId;

    openAsked(tabId, ORDINARY);

    expect(canvasOf(tabId).tilesByInstanceId).toEqual(before);
    expect(frontTile(tabId)).toMatchObject({ instanceId: OWN_TAB.instanceId });
  });

  it.each([
    { asked: "an ordinary open", change: ORDINARY, tiles: 2 },
    { asked: "an open that does not dedupe", change: UNDEDUPED, tiles: 3 },
  ])(
    "keeps the live chat, with the owner's tab alone: $asked",
    ({ change, tiles }) => {
      holdRecord();
      const tabId = openTaskTab();
      inActivePane(tabId, OWN_TAB);
      inActivePane(tabId, FRONT_TAB);

      openAsked(tabId, change);

      expect(tilesOf(tabId)).toHaveLength(tiles);
      expect(frontTile(tabId)).toMatchObject({ type: "chat", id: CHAT_ID });
    },
  );

  it.each([
    { asked: "an ordinary open", change: ORDINARY, copies: 1 },
    { asked: "an open that does not dedupe", change: UNDEDUPED, copies: 2 },
  ])(
    "shows the copy beside another owner's tab, with the copy already open: $asked",
    ({ change, copies }) => {
      holdRecord();
      const tabId = openTaskTab();
      inActivePane(tabId, THEIR_TAB);
      openAsked(tabId, ORDINARY);
      const open = frontTile(tabId);
      expect(open).toMatchObject(COPY);
      inActivePane(tabId, FRONT_TAB);

      openAsked(tabId, change);

      expect(
        tilesOf(tabId).filter((tile) => tile.type === "published-chat"),
      ).toHaveLength(copies);
      expect(frontTile(tabId)).toMatchObject(COPY);
      expect(frontTile(tabId)?.instanceId === open?.instanceId).toBe(
        copies === 1,
      );
    },
  );
});

describe("what the task's records say of the chat's owner", () => {
  it.each<{
    readonly records: string;
    readonly row: Partial<ChatProjection> | null;
    readonly refs: readonly string[];
    readonly opensCopy: boolean;
  }>([
    {
      records: "the owner alone, as a row",
      row: { userId: OWNER_ID, hostId: CHAT_HOST_ID },
      refs: [],
      opensCopy: true,
    },
    {
      records: "the owner alone, as a record reference",
      row: null,
      refs: [OWNER_ID],
      opensCopy: true,
    },
    {
      records: "a row of the owner that names no computer",
      row: { userId: OWNER_ID, hostId: null },
      refs: [],
      opensCopy: false,
    },
    {
      records: "a row of the owner on another computer",
      row: { userId: OWNER_ID, hostId: "another-host" },
      refs: [],
      opensCopy: false,
    },
    {
      records:
        "a row of the owner on another computer, and the other at the address",
      row: { userId: OWNER_ID, hostId: "another-host" },
      refs: [OTHER_OWNER_ID],
      opensCopy: false,
    },
    {
      records: "both owners at the address",
      row: { userId: OWNER_ID, hostId: CHAT_HOST_ID },
      refs: [OTHER_OWNER_ID],
      opensCopy: false,
    },
  ])(
    "holding $records, opens the owner's copy for an open that states no owner: $opensCopy",
    ({ row, refs, opensCopy }) => {
      warmEpicAtHost(
        TASK_ID,
        row === null ? [] : [chatProjection(CHAT_ID, row)],
        SESSION_HOST_ID,
      );
      holdChatRecordRefs(TASK_ID, CHAT_ID, CHAT_HOST_ID, refs);
      const tabId = openTaskTab();
      inActivePane(tabId, THEIR_TAB);
      inActivePane(tabId, FRONT_TAB);
      const theirs = canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId];

      openAsked(tabId, UNSTATED);

      expect(frontTile(tabId)).toMatchObject(opensCopy ? COPY : THEIR_TAB);
      expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toBe(
        theirs,
      );
      expect(tilesOf(tabId)).toHaveLength(opensCopy ? 3 : 2);
    },
  );

  it("gives way to the owner an open states, with two recorded at the address", () => {
    holdRecord();
    holdChatRecordRefs(TASK_ID, CHAT_ID, CHAT_HOST_ID, [OTHER_OWNER_ID]);
    const tabId = openTaskTab();
    inActivePane(tabId, THEIR_TAB);
    inActivePane(tabId, FRONT_TAB);

    openAsked(tabId, ORDINARY);

    expect(frontTile(tabId)).toMatchObject(COPY);
    expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toEqual(
      THEIR_TAB,
    );
  });

  it("does not write the stated owner on the live tile it opens", () => {
    holdRecord();
    holdChatRecordRefs(TASK_ID, CHAT_ID, CHAT_HOST_ID, [OTHER_OWNER_ID]);
    const tabId = openTaskTab();
    inActivePane(tabId, FRONT_TAB);

    openAsked(tabId, ORDINARY);

    const opened = frontTile(tabId);
    expect(opened).toMatchObject({ type: "chat", id: CHAT_ID });
    expect(opened?.type === "chat" && "ownerUserId" in opened).toBe(false);
  });

  it("gives way to the owner an open states, where it records one other", () => {
    holdRecord();
    const tabId = openTaskTab();
    inActivePane(tabId, OWN_TAB);
    inActivePane(tabId, FRONT_TAB);

    openAsked(tabId, (intent) => ({
      ...intent,
      chatOwnerUserId: OTHER_OWNER_ID,
    }));

    expect(frontTile(tabId)).toMatchObject({
      ...COPY,
      ownerUserId: OTHER_OWNER_ID,
    });
  });
});

/** The other owner's tab, naming nobody until something says whose it is. */
const UNNAMED_TAB: EpicCanvasTileRef = { ...LIVE, instanceId: "inst-unnamed" };

/** Places an unnamed tab the way an open by address for `ownerUserId` does. */
function placeAwaited(tabId: string, ownerUserId: string): EpicCanvasTileRef {
  const address = {
    epicId: TASK_ID,
    chatId: CHAT_ID,
    hostId: CHAT_HOST_ID,
  };
  const publicId = "agent-public-id";
  const filing = installChatOpenExpectation(
    address,
    { ownerUserId, publicId },
    publicId,
  );
  if (filing.kind !== "filed") throw new Error("expected a fresh filing");
  const authority = chatPlacementAuthority({
    address,
    token: filing.token,
    ownerUserId,
    focusOnly: false,
    checkDestination: () => true,
  });
  const store = useEpicCanvasStore.getState();
  store.ensureEmptyPaneInTab(tabId);
  const paneId = canvasOf(tabId).activePaneId;
  if (paneId === null) throw new Error("expected an active pane");
  const { placement } = placeChatOpenTile(filing, () =>
    store.placeTileInPaneFromSource(tabId, paneId, UNNAMED_TAB, {
      mode: "permanent",
      index: null,
      source: "direct_ui",
      authority,
    }),
  );
  if (placement.kind !== "created") throw new Error("expected a new tab");
  return { ...UNNAMED_TAB, instanceId: placement.instanceId };
}

/** Opens {@link UNNAMED_TAB} or a tab given, and mounts it showing `owner`'s. */
function openShownAs(
  tabId: string,
  tile: EpicCanvasTileRef,
  owner: string,
): EpicCanvasTileRef {
  inActivePane(tabId, tile);
  showChatTabAs(TASK_ID, tile, owner);
  return tile;
}

describe("an open beside a tab whose owner is not only what it names", () => {
  it.each([
    {
      knownBy: "what it shows",
      hold: (tabId: string) => openShownAs(tabId, UNNAMED_TAB, OTHER_OWNER_ID),
    },
    {
      knownBy: "the open that awaits its owner",
      hold: (tabId: string) => placeAwaited(tabId, OTHER_OWNER_ID),
    },
    {
      knownBy: "what it shows, though it names the chat's owner",
      hold: (tabId: string) => openShownAs(tabId, OWN_TAB, OTHER_OWNER_ID),
    },
    {
      knownBy: "the owner it names, though it shows the chat",
      hold: (tabId: string) => openShownAs(tabId, THEIR_TAB, OWNER_ID),
    },
  ])(
    "shows the chat's copy beside another owner's tab known by $knownBy",
    ({ hold }) => {
      holdRecord();
      const tabId = openTaskTab();
      const theirs = hold(tabId);
      expectChatTabStanding(TASK_ID, theirs, OWNER_ID, "other");
      inActivePane(tabId, FRONT_TAB);
      const held = canvasOf(tabId).tilesByInstanceId[theirs.instanceId];
      const paneId = paneHolding(tabId, theirs.instanceId).id;

      openAsked(tabId, ORDINARY);

      expect(frontTile(tabId)).toMatchObject(COPY);
      expect(canvasOf(tabId).tilesByInstanceId[theirs.instanceId]).toBe(held);
      expect(paneHolding(tabId, theirs.instanceId).id).toBe(paneId);
      expect(tilesOf(tabId)).toHaveLength(3);
    },
  );

  it("shows each of two owners their own copy beside a tab that names one and shows the other", () => {
    holdRecord();
    const tabId = openTaskTab();
    openShownAs(tabId, OWN_TAB, OTHER_OWNER_ID);
    inActivePane(tabId, FRONT_TAB);
    const held = canvasOf(tabId).tilesByInstanceId[OWN_TAB.instanceId];

    for (const ownerUserId of [OWNER_ID, OTHER_OWNER_ID]) {
      openAsked(tabId, (intent) => ({
        ...intent,
        node: { ...LIVE, ownerUserId },
        chatOwnerUserId: ownerUserId,
      }));
      expect(frontTile(tabId)).toMatchObject({ ...COPY, ownerUserId });
    }

    expect(canvasOf(tabId).tilesByInstanceId[OWN_TAB.instanceId]).toBe(held);
    expect(tilesOf(tabId)).toHaveLength(4);
  });

  it("brings the tab forward for the owner it shows, though it names nobody", () => {
    holdRecord();
    const tabId = openTaskTab();
    openShownAs(tabId, UNNAMED_TAB, OWNER_ID);
    inActivePane(tabId, FRONT_TAB);

    openAsked(tabId, (intent) => ({
      ...intent,
      node: { ...LIVE, ownerUserId: OWNER_ID },
      chatOwnerUserId: OWNER_ID,
    }));

    expect(frontTile(tabId)?.instanceId).toBe(UNNAMED_TAB.instanceId);
    expect(tilesOf(tabId)).toHaveLength(2);
  });

  it.each([
    { first: "the other owner's", ownFirst: false },
    { first: "the chat's own", ownFirst: true },
  ])(
    "opens what the canvas can show, with $first tab first",
    ({ ownFirst }) => {
      holdRecord();
      const tabId = openTaskTab();
      // The unnamed tab opens first, as the canvas adds none beside a named
      // one. The tabs' order decides which of the two the canvas finds first.
      inActivePane(tabId, UNNAMED_TAB);
      inActivePane(tabId, THEIR_TAB);
      if (!ownFirst) {
        const paneId = paneHolding(tabId, THEIR_TAB.instanceId).id;
        useEpicCanvasStore.getState().moveTabOnTabStrip(tabId, {
          sourcePaneId: paneId,
          tabId: THEIR_TAB.instanceId,
          targetPaneId: paneId,
          targetIndex: 0,
        });
      }
      expect(
        collectPanes(canvasOf(tabId).root)
          .flatMap((pane) => pane.tabInstanceIds)
          .filter((instanceId) => instanceId !== FRONT_TAB.instanceId),
      ).toEqual(
        ownFirst
          ? [UNNAMED_TAB.instanceId, THEIR_TAB.instanceId]
          : [THEIR_TAB.instanceId, UNNAMED_TAB.instanceId],
      );
      showChatTabAs(TASK_ID, UNNAMED_TAB, OWNER_ID);
      expectChatTabStanding(TASK_ID, THEIR_TAB, OWNER_ID, "other");
      inActivePane(tabId, FRONT_TAB);
      const theirs = canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId];

      openAsked(tabId, ORDINARY);

      expect(frontTile(tabId)).toMatchObject(ownFirst ? UNNAMED_TAB : COPY);
      expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toBe(
        theirs,
      );
    },
  );

  it("brings forward a tab that names nobody and of which nothing is known", () => {
    holdRecord();
    const tabId = openTaskTab();
    inActivePane(tabId, UNNAMED_TAB);
    inActivePane(tabId, FRONT_TAB);
    expectChatTabStanding(TASK_ID, UNNAMED_TAB, OWNER_ID, "unknown");

    openAsked(tabId, ORDINARY);

    expect(frontTile(tabId)).toEqual(UNNAMED_TAB);
    expect(tilesOf(tabId)).toHaveLength(2);
  });
});

describe("a single click into a pane whose preview is at the chat's address", () => {
  const PLACEMENTS = [
    { way: "at a place named in the pane", named: true },
    { way: "with no place named", named: false },
  ];

  function singleClick(tabId: string, named: boolean): void {
    const paneId = canvasOf(tabId).activePaneId;
    if (paneId === null) throw new Error("expected a pane in front");
    openAsked(tabId, (intent) => ({
      ...intent,
      gesture: "single",
      placement: named ? { kind: "tab", paneId, index: null } : null,
    }));
  }

  /** A task whose active pane holds `preview` as its preview. */
  function taskPreviewing(preview: EpicCanvasTileRef): string {
    holdRecord();
    const tabId = openTaskTab();
    inActivePane(tabId, FRONT_TAB);
    useEpicCanvasStore.getState().openTilePreviewInTab(tabId, preview);
    expect(paneHolding(tabId, preview.instanceId).previewTabId).toBe(
      preview.instanceId,
    );
    return tabId;
  }

  it.each(PLACEMENTS)(
    "opens the copy beside another owner's preview, $way",
    ({ named }) => {
      const tabId = taskPreviewing(THEIR_TAB);

      singleClick(tabId, named);

      expect(frontTile(tabId)).toMatchObject(COPY);
      expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toEqual(
        THEIR_TAB,
      );
      expect(paneHolding(tabId, THEIR_TAB.instanceId).previewTabId).toBe(
        THEIR_TAB.instanceId,
      );
    },
  );

  // A click beside an open pane never takes this insertion, a preview put
  // into the task's tab by the store does.
  it("keeps another owner's preview where the copy is put in as the next preview", () => {
    const tabId = taskPreviewing(THEIR_TAB);
    const copy = makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: CHAT_ID,
      ownerUserId: OWNER_ID,
      ownerHostId: CHAT_HOST_ID,
      name: "Published",
      hostId: SESSION_HOST_ID,
    });

    useEpicCanvasStore.getState().openTilePreviewInTab(tabId, copy);

    expect(frontTile(tabId)).toEqual(copy);
    expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toEqual(
      THEIR_TAB,
    );
  });

  const SECOND_ID = `${CHAT_ID}-carried-on`;

  /** The chat's computer publishes the owner's chat under {@link SECOND_ID}. */
  function publishUnderASecondId(): void {
    onTestFinished(() => queryClient.clear());
    signInViewer(OWNER_ID);
    cachePublicationTargets({
      hostId: CHAT_HOST_ID,
      epicId: TASK_ID,
      chatIds: [CHAT_ID],
      viewerUserId: OWNER_ID,
      redirected: [{ chatId: CHAT_ID, publicationChatId: SECOND_ID }],
    });
  }

  const COPY_UNDER_SECOND = {
    ...COPY,
    chatId: SECOND_ID,
    firstChatId: CHAT_ID,
  };

  it.each(PLACEMENTS)(
    "opens the copy under the chat's second id beside another owner's preview, $way",
    ({ named }) => {
      publishUnderASecondId();
      const tabId = taskPreviewing(THEIR_TAB);
      const theirs = canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId];

      singleClick(tabId, named);

      expect(frontTile(tabId)).toMatchObject(COPY_UNDER_SECOND);
      expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toBe(
        theirs,
      );
      expect(paneHolding(tabId, THEIR_TAB.instanceId).previewTabId).toBe(
        THEIR_TAB.instanceId,
      );
    },
  );

  it("keeps another owner's preview where the copy under the second id is put in as the next preview", () => {
    publishUnderASecondId();
    const tabId = taskPreviewing(THEIR_TAB);
    // The copy the placement answers, taken from another header tab.
    const elsewhere = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("second-header-tab", TASK_ID, "Task");
    inActivePane(elsewhere, THEIR_TAB);
    openAsked(elsewhere, ORDINARY);
    const copy = frontTile(elsewhere);
    if (copy === undefined) throw new Error("expected the copy");
    expect(copy).toMatchObject(COPY_UNDER_SECOND);

    useEpicCanvasStore.getState().openTilePreviewInTab(tabId, copy);

    expect(frontTile(tabId)).toEqual(copy);
    expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toEqual(
      THEIR_TAB,
    );
  });

  it("names the chat's first id on a copy opened before it was known, brought forward by the chat's row", () => {
    publishUnderASecondId();
    holdRecord();
    const tabId = openTaskTab();
    const early = makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: SECOND_ID,
      ownerUserId: OWNER_ID,
      ownerHostId: CHAT_HOST_ID,
      name: "Published",
      hostId: SESSION_HOST_ID,
    });
    inActivePane(tabId, early);
    inActivePane(tabId, THEIR_TAB);
    const before = paneHolding(tabId, early.instanceId).tabInstanceIds;

    openAsked(tabId, ORDINARY);

    expect(frontTile(tabId)).toEqual({ ...early, firstChatId: CHAT_ID });
    expect(paneHolding(tabId, early.instanceId).tabInstanceIds).toEqual(before);
  });

  it("gives the live chat the tab of the copy under its second id, once no other tab holds the address", () => {
    publishUnderASecondId();
    holdRecord();
    const tabId = openTaskTab();
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makePublishedChatTileRef({
        taskId: TASK_ID,
        chatId: SECOND_ID,
        ownerUserId: OWNER_ID,
        ownerHostId: CHAT_HOST_ID,
        name: "Published",
        hostId: SESSION_HOST_ID,
      }),
    );

    openAsked(tabId, (intent) => ({
      ...intent,
      node: OWN_TAB,
      chatOwnerUserId: OWNER_ID,
    }));

    expect(tilesOf(tabId)).toHaveLength(1);
    expect(frontTile(tabId)).toMatchObject({
      type: "chat",
      id: CHAT_ID,
      hostId: CHAT_HOST_ID,
      ownerUserId: OWNER_ID,
    });
  });

  it.each(PLACEMENTS)(
    "replaces a preview of another chat with the copy, $way",
    ({ named }) => {
      const other = { ...THEIR_TAB, id: "chat-elsewhere" };
      const tabId = taskPreviewing(other);
      // Another owner's tab, not the preview, is why the copy opens.
      inSidePane(tabId, { ...THEIR_TAB, instanceId: "inst-theirs-aside" });
      useEpicCanvasStore
        .getState()
        .setActiveTilePane(tabId, paneHolding(tabId, FRONT_TAB.instanceId).id);

      singleClick(tabId, named);

      expect(frontTile(tabId)).toMatchObject(COPY);
      expect(
        canvasOf(tabId).tilesByInstanceId[other.instanceId],
      ).toBeUndefined();
    },
  );
});
