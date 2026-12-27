/**
 * A press on a chat whose computer refuses the task's data, over the real
 * canvas, task session and openers: a tab that can be read stays, else the
 * chat's place is its published copy, else its live tab.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import { createElement, type ReactNode } from "react";
import { CONFIRMED_DEATH_REFUSAL_STREAK } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  CloudChatSummaryV13,
  ListCloudChatsResponseV16,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  chatProjection,
  coolAllEpics,
  holdChatRecordRefs,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  publishEnvironmentArmScope,
  useEnvironmentArmChats,
} from "@/hooks/environment/use-environment-arms";
import { useOpenCloudTaskChat } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import {
  openThread,
  type ThreadToOpen,
} from "@/lib/bots-in-tasks/open-task-pane";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import {
  modifiersFromMouseEvent,
  chatTileIntent,
} from "@/lib/canvas/tile-open/intent";
import {
  ChatServingWitnessContext,
  useChatServing,
} from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { closeCopiesBesideTheirChat } from "@/lib/canvas/tile-open/replace-published-copy-tabs";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  clearHostOlderThanDataRefusal,
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import {
  cachePublicationTargets,
  holdPublicationLookup,
  signInViewer,
  type PublicationLookup,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { queryClient } from "@/lib/query-client";
import {
  useNoteChatTabReading,
  type ChatTabReading,
} from "@/stores/chats/chat-tab-reading";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/** A build with no pool, unless a case says otherwise. */
const build = vi.hoisted(() => ({ pool: false }));
vi.mock(
  import("@traycer-clients/shared/host-client/host-rpc-routing"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        build.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);
vi.mock(
  import("@traycer-clients/shared/host-client/host-connection-registry"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      readHostDirectoryEntry: (hostId: string) => ({
        hostId,
        label: "Their computer",
        kind: "remote" as const,
        websocketUrl: "ws://their-host.test",
        version: null,
        transportDialability: "dialable" as const,
      }),
    };
  },
);
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "session-host",
}));
// Which the serving witness asks about its chat's computer.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => readHostDirectoryEntry(hostId),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  // A build with a pool reads the owner's state off the directory.
  useHostBinding: () =>
    build.pool
      ? {
          directory: {
            findById: readHostDirectoryEntry,
            hasConcludedDiscovery: () => true,
            hasFailedDiscovery: () => false,
          },
        }
      : null,
}));

const TASK_ID = "task-while-refused";
const CHAT_ID = "chat-refused";
const CHAT_HOST_ID = "their-host";
const SESSION_HOST_ID = "session-host";
const OWNER_ID = "owner-a";

type Publication = "published" | "none" | "not said";
type Opener = "record" | "listed";

const COPY_TAB = makePublishedChatTileRef({
  taskId: TASK_ID,
  chatId: CHAT_ID,
  ownerUserId: OWNER_ID,
  ownerHostId: CHAT_HOST_ID,
  name: "Their bot",
  hostId: SESSION_HOST_ID,
});
const LIVE_TAB: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: "inst-live",
  type: "chat",
  name: "Their bot",
  hostId: CHAT_HOST_ID,
  ownerUserId: OWNER_ID,
};
const RECORD_ROW: ThreadToOpen = {
  id: CHAT_ID,
  title: "Their bot",
  hostId: CHAT_HOST_ID,
  userId: OWNER_ID,
};
/** A tab of another chat, in front when the press comes. */
const OTHER_TAB: EpicCanvasTileRef = {
  id: "chat-elsewhere",
  instanceId: "inst-elsewhere",
  type: "chat",
  name: "Elsewhere",
  hostId: CHAT_HOST_ID,
};

function cloudRow(headSha256: string | null): CloudChatSummaryV13 {
  return {
    identity: { taskId: TASK_ID, chatId: CHAT_ID, ownerUserId: OWNER_ID },
    ownerHostId: CHAT_HOST_ID,
    createdAt: 1,
    visibility: "task",
    title: "Their bot",
    isTitleEditedByUser: false,
    parentChatId: null,
    chatKind: "thread",
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256,
    publishedAt: headSha256 === null ? null : 1,
    throughRecordSeq: headSha256 === null ? null : 1,
    isOwnedByViewer: false,
  };
}

function headOf(publication: Publication): string | null {
  return publication === "published" ? "a".repeat(64) : null;
}

/** What the task's list of cloud chats says, as its query holds it. */
function listCloudChats(publication: Publication): void {
  const response: ListCloudChatsResponseV16 = {
    chats: publication === "not said" ? [] : [cloudRow(headOf(publication))],
  };
  queryClient.setQueryData(
    cloudChatListQueryKey({
      hostId: SESSION_HOST_ID,
      viewerUserId: cloudChatViewerIdSnapshot(),
      taskId: TASK_ID,
    }),
    response,
  );
}

/** Opens the task, with a record of the chat where `opener` needs one. */
function openTask(opener: Opener): string {
  warmEpicAtHost(
    TASK_ID,
    opener === "record"
      ? [
          chatProjection(CHAT_ID, {
            userId: OWNER_ID,
            hostId: CHAT_HOST_ID,
            chatKind: "thread",
            ownedByViewer: false,
          }),
        ]
      : [],
    SESSION_HOST_ID,
  );
  return useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
}

function refuse(): void {
  recordHostOlderThanDataRefusal({
    hostId: CHAT_HOST_ID,
    epicId: TASK_ID,
    hostVersion: null,
    now: 1,
  });
}

/** Puts `tile` on the canvas, noted as having `reading` to show. */
function hold(
  tabId: string,
  tile: EpicCanvasTileRef,
  reading: ChatTabReading,
): void {
  useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, tile);
  if (reading !== "unknown")
    renderHook(() => useNoteChatTabReading(tile.instanceId, reading));
}

function press(opener: Opener, publication: Publication): void {
  if (opener === "record") {
    act(() => openThread(TASK_ID, RECORD_ROW, null));
    return;
  }
  const { result } = renderHook(() => useOpenCloudTaskChat(TASK_ID, null));
  act(() => result.current(cloudRow(headOf(publication)), "Their bot", "side"));
}

/**
 * Every pane's tabs as `kind:which`, `which` being the tab held before or a
 * new one, with `*` on the one in front.
 */
function canvasOf(tabId: string): ReadonlyArray<ReadonlyArray<string>> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected the task's canvas");
  const names = new Map([
    [COPY_TAB.instanceId, "copy"],
    [LIVE_TAB.instanceId, "live"],
    [OTHER_TAB.instanceId, "other"],
    [THEIRS_TAB.instanceId, "theirs"],
  ]);
  return collectPanes(canvas.root).map((pane) =>
    pane.tabInstanceIds.map((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      const front = pane.activeTabId === instanceId ? "*" : "";
      return `${tile?.type}:${names.get(instanceId) ?? "new"}${front}`;
    }),
  );
}

interface Row {
  readonly open: string;
  readonly copy: ChatTabReading | null;
  readonly live: ChatTabReading | null;
  readonly published: readonly Publication[];
  readonly after: readonly string[];
}

const ALL: readonly Publication[] = ["published", "none", "not said"];

const ROWS: readonly Row[] = [
  {
    open: "nothing",
    copy: null,
    live: null,
    published: ["published", "not said"],
    after: ["chat:other", "published-chat:new*"],
  },
  {
    open: "nothing",
    copy: null,
    live: null,
    published: ["none"],
    after: ["chat:other", "chat:new*"],
  },
  {
    open: "a readable copy",
    copy: "readable",
    live: null,
    published: ALL,
    after: ["published-chat:copy*", "chat:other"],
  },
  {
    open: "an unreadable copy",
    copy: "unreadable",
    live: null,
    published: ["none"],
    after: ["chat:new*", "chat:other"],
  },
  {
    open: "an unreadable copy",
    copy: "unreadable",
    live: null,
    published: ["published", "not said"],
    after: ["published-chat:copy*", "chat:other"],
  },
  {
    open: "a copy nothing is known of",
    copy: "unknown",
    live: null,
    published: ["none"],
    after: ["published-chat:copy", "chat:other", "chat:new*"],
  },
  {
    open: "a copy nothing is known of",
    copy: "unknown",
    live: null,
    published: ["published", "not said"],
    after: ["published-chat:copy*", "chat:other"],
  },
  {
    open: "an unreadable live tab",
    copy: null,
    live: "unreadable",
    published: ["published"],
    after: ["published-chat:new*", "chat:other"],
  },
  {
    open: "an unreadable live tab",
    copy: null,
    live: "unreadable",
    published: ["none", "not said"],
    after: ["chat:live*", "chat:other"],
  },
  {
    open: "a readable live tab",
    copy: null,
    live: "readable",
    published: ALL,
    after: ["chat:live*", "chat:other"],
  },
  {
    open: "a live tab nothing is known of",
    copy: null,
    live: "unknown",
    published: ALL,
    after: ["chat:live*", "chat:other"],
  },
  {
    open: "a readable copy and an unreadable live tab",
    copy: "readable",
    live: "unreadable",
    published: ALL,
    after: ["published-chat:copy*", "chat:other"],
  },
  {
    open: "a readable copy and a readable live tab",
    copy: "readable",
    live: "readable",
    published: ALL,
    after: ["published-chat:copy", "chat:live*", "chat:other"],
  },
  {
    open: "a readable copy and a live tab nothing is known of",
    copy: "readable",
    live: "unknown",
    published: ["published"],
    after: ["published-chat:copy", "chat:live*", "chat:other"],
  },
  {
    open: "a copy nothing is known of and an unreadable live tab",
    copy: "unknown",
    live: "unreadable",
    published: ["not said"],
    after: ["published-chat:copy*", "chat:live", "chat:other"],
  },
  {
    open: "an unreadable copy and an unreadable live tab",
    copy: "unreadable",
    live: "unreadable",
    published: ["published"],
    after: ["published-chat:copy*", "chat:other"],
  },
  {
    open: "an unreadable copy and an unreadable live tab",
    copy: "unreadable",
    live: "unreadable",
    published: ["none"],
    after: ["chat:live*", "chat:other"],
  },
  {
    open: "an unreadable copy and an unreadable live tab",
    copy: "unreadable",
    live: "unreadable",
    published: ["not said"],
    after: ["published-chat:copy", "chat:live*", "chat:other"],
  },
];

/** Another person's chat under the same id, on the same computer. */
const THEIRS_TAB: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: "inst-theirs",
  type: "chat",
  name: "Another's",
  hostId: CHAT_HOST_ID,
  ownerUserId: "owner-b",
};

const OPENERS: readonly Opener[] = ["record", "listed"];

const CASES = ROWS.flatMap((row) =>
  row.published.flatMap((publication) =>
    OPENERS.map((opener) => ({
      ...row,
      publication,
      opener,
    })),
  ),
);

function paneOf(tabId: string): string {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const [pane] = collectPanes(canvas?.root ?? null);
  return pane.id;
}

/** The sidebar's middle-click: a second view of the chat, asked for afresh. */
function middleClick(tabId: string): void {
  act(() => {
    openTileWithNavigation(
      {
        ...chatTileIntent(
          {
            node: { ...LIVE_TAB, instanceId: "inst-asked" },
            chatOwnerUserId: OWNER_ID,
          },
          { tabId },
          "explicit",
          "direct_ui",
        ),
        modifiers: modifiersFromMouseEvent({
          shiftKey: false,
          altKey: false,
          button: 1,
        }),
      },
      commitWithoutNavigation,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
  });
}

beforeEach(() => {
  build.pool = false;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  resetHostOlderThanDataRefusalsForTests();
  queryClient.clear();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("a press on a chat whose computer refuses the task's data", () => {
  it.each(CASES)(
    "$opener row, $open open, published: $publication",
    ({ opener, publication, copy, live, after }) => {
      const tabId = openTask(opener);
      listCloudChats(publication);
      if (copy !== null) hold(tabId, COPY_TAB, copy);
      if (live !== null) hold(tabId, LIVE_TAB, live);
      hold(tabId, OTHER_TAB, "unknown");
      refuse();

      press(opener, publication);

      expect(canvasOf(tabId)).toEqual([after]);
    },
  );
});

describe("a refusal recorded or cleared under open tabs", () => {
  it.each(OPENERS)(
    "changes nothing until the next press on the %s row",
    (opener) => {
      const tabId = openTask(opener);
      listCloudChats("published");
      press(opener, "published");
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      const [live] = Object.keys(canvas?.tilesByInstanceId ?? {});
      expect(canvasOf(tabId)).toEqual([["chat:new*"]]);
      hold(tabId, OTHER_TAB, "unknown");
      renderHook(() => useNoteChatTabReading(live, "unreadable"));

      act(refuse);

      expect(canvasOf(tabId)).toEqual([["chat:new", "chat:other*"]]);

      press(opener, "published");

      expect(canvasOf(tabId)).toEqual([["published-chat:new*", "chat:other"]]);
    },
  );

  // A record's row lands on the open copy, which turns live where it is
  // drawn; a listed chat's row puts the live tab in its place itself.
  it.each(
    [false, true].flatMap((cleared) => [
      {
        cleared,
        opener: "record" as const,
        copy: null,
        after: ["chat:other", "chat:new*"],
      },
      {
        cleared,
        opener: "listed" as const,
        copy: null,
        after: ["chat:other", "chat:new*"],
      },
      {
        cleared,
        opener: "record" as const,
        copy: "readable" as const,
        after: ["published-chat:copy*", "chat:other"],
      },
      {
        cleared,
        opener: "listed" as const,
        copy: "readable" as const,
        after: ["chat:new*", "chat:other"],
      },
    ]),
  )(
    "opens the $opener row as ever with a $copy copy open, a refusal cleared: $cleared",
    ({ cleared, opener, copy, after }) => {
      const tabId = openTask(opener);
      listCloudChats("published");
      if (copy !== null) hold(tabId, COPY_TAB, copy);
      hold(tabId, OTHER_TAB, "unknown");
      if (cleared) {
        refuse();
        clearHostOlderThanDataRefusal({
          hostId: CHAT_HOST_ID,
          epicId: TASK_ID,
        });
      }

      press(opener, "published");

      expect(canvasOf(tabId)).toEqual([after]);
    },
  );
});

describe("a task tab drawn again with the chat and its copy both open", () => {
  it.each<{
    readonly copy: ChatTabReading;
    readonly publication: Publication;
    readonly refused: boolean;
    readonly copyStays: boolean;
  }>([
    {
      copy: "readable",
      publication: "none",
      refused: true,
      copyStays: true,
    },
    { copy: "unknown", publication: "none", refused: true, copyStays: true },
    {
      copy: "unreadable",
      publication: "published",
      refused: true,
      copyStays: true,
    },
    {
      copy: "unreadable",
      publication: "none",
      refused: true,
      copyStays: false,
    },
    { copy: "readable", publication: "none", refused: false, copyStays: false },
  ])(
    "keeps a $copy copy, published: $publication, refused: $refused: $copyStays",
    ({ copy, publication, refused, copyStays }) => {
      const tabId = openTask("record");
      listCloudChats(publication);
      hold(tabId, COPY_TAB, copy);
      hold(tabId, LIVE_TAB, "unknown");
      if (refused) refuse();

      act(() => closeCopiesBesideTheirChat(tabId));

      expect(canvasOf(tabId)).toEqual([
        copyStays ? ["published-chat:copy", "chat:live*"] : ["chat:live*"],
      ]);
    },
  );
});

describe("a second view of a refused chat", () => {
  // A middle-click leaves the tab in front where it was.
  it.each<{
    readonly tabs: "unreadable" | "readable";
    readonly publication: Publication;
    readonly opened: string;
  }>([
    {
      tabs: "unreadable",
      publication: "published",
      opened: "published-chat:new",
    },
    { tabs: "unreadable", publication: "none", opened: "chat:new" },
    {
      tabs: "readable",
      publication: "published",
      opened: "published-chat:new",
    },
    { tabs: "readable", publication: "none", opened: "chat:new" },
  ])(
    "opens beside $tabs tabs on a middle-click, published: $publication",
    ({ tabs, publication, opened }) => {
      const tabId = openTask("record");
      listCloudChats(publication);
      hold(tabId, COPY_TAB, tabs);
      hold(tabId, LIVE_TAB, tabs);
      refuse();

      middleClick(tabId);

      expect(canvasOf(tabId)).toEqual([
        ["published-chat:copy", "chat:live*", opened],
      ]);
    },
  );
});

describe("a refused chat asked for without its owner", () => {
  it("opens live in the place of its unreadable copy, with one owner on record", () => {
    const tabId = openTask("record");
    listCloudChats("none");
    hold(tabId, COPY_TAB, "unreadable");
    hold(tabId, OTHER_TAB, "unknown");
    refuse();

    act(() => {
      openTileWithNavigation(
        chatTileIntent(
          {
            node: {
              ...LIVE_TAB,
              ownerUserId: undefined,
              instanceId: "inst-asked",
            },
            chatOwnerUserId: null,
          },
          { tabId },
          "explicit",
          "direct_ui",
        ),
        commitWithoutNavigation,
        { ...MANUAL_TILE_OPEN, provenance: "user" },
      );
    });

    expect(canvasOf(tabId)).toEqual([["chat:new*", "chat:other"]]);
  });
});

describe("a refused chat opened by its address, its owner proven", () => {
  it.each<{
    readonly copy: ChatTabReading;
    readonly publication: Publication;
    readonly after: readonly string[];
  }>([
    {
      copy: "readable",
      publication: "published",
      after: ["published-chat:copy", "chat:other", "chat:new*"],
    },
    {
      copy: "unreadable",
      publication: "none",
      after: ["chat:new*", "chat:other"],
    },
  ])(
    "opens live with a $copy copy open, published: $publication",
    ({ copy, publication, after }) => {
      const tabId = openTask("record");
      listCloudChats(publication);
      hold(tabId, COPY_TAB, copy);
      hold(tabId, OTHER_TAB, "unknown");
      refuse();

      act(() => {
        openTileWithNavigation(
          {
            ...chatTileIntent(
              {
                node: { ...LIVE_TAB, instanceId: "inst-asked" },
                chatOwnerUserId: OWNER_ID,
              },
              { tabId },
              "explicit",
              "direct_ui",
            ),
            addressOwnerUserId: OWNER_ID,
          },
          commitWithoutNavigation,
          { ...MANUAL_TILE_OPEN, provenance: "user" },
        );
      });

      expect(canvasOf(tabId)).toEqual([after]);
    },
  );
});

describe("two live tabs of a refused chat, one of them with a transcript", () => {
  const NAMELESS_TAB: EpicCanvasTileRef = {
    ...LIVE_TAB,
    instanceId: "inst-nameless",
    ownerUserId: undefined,
  };

  function instanceIds(tabId: string): readonly string[] {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    return Object.keys(canvas?.tilesByInstanceId ?? {});
  }

  it("keeps the second view when the first gives way to the copy", () => {
    const tabId = openTask("record");
    listCloudChats("published");
    hold(tabId, LIVE_TAB, "unreadable");
    hold(tabId, OTHER_TAB, "unknown");
    middleClick(tabId);
    const second = instanceIds(tabId).find(
      (id) => id !== LIVE_TAB.instanceId && id !== OTHER_TAB.instanceId,
    );
    if (second === undefined) throw new Error("expected a second view");
    renderHook(() => useNoteChatTabReading(second, "readable"));
    refuse();

    press("record", "published");

    expect(instanceIds(tabId)).toContain(second);
    expect(instanceIds(tabId)).not.toContain(LIVE_TAB.instanceId);
  });

  it("lands on the one with a transcript though the other is found first", () => {
    const tabId = openTask("record");
    listCloudChats("published");
    hold(tabId, NAMELESS_TAB, "readable");
    hold(tabId, LIVE_TAB, "unreadable");
    hold(tabId, OTHER_TAB, "unknown");
    refuse();

    press("record", "published");

    // The nameless tab is the one `canvasOf` has no name for.
    expect(canvasOf(tabId)).toEqual([["chat:new*", "chat:live", "chat:other"]]);
  });
});

describe("two second views of a refused chat's copy, one with nothing to show", () => {
  const OTHER_SERVING_HOST_ID = "another-serving-host";

  function viewsOf(tabId: string): {
    readonly instanceIds: readonly string[];
    readonly active: string | null | undefined;
  } {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const panes = collectPanes(canvas?.root ?? null);
    return {
      instanceIds: panes.flatMap((pane) => pane.tabInstanceIds),
      active: panes.find((pane) => pane.id === canvas?.activePaneId)
        ?.activeTabId,
    };
  }

  /**
   * The copy's tab `instanceId` as one that reads from `hostId`, in its place.
   * A tab keeps its computer for life, so that is another tab: its id is
   * answered.
   */
  function servedFrom(
    tabId: string,
    instanceId: string,
    hostId: string,
  ): string {
    if (hostId === SESSION_HOST_ID) return instanceId;
    const served = `${instanceId}-served-elsewhere`;
    useEpicCanvasStore.setState((state) => {
      const canvas = state.canvasByTabId[tabId];
      const tile = canvas?.tilesByInstanceId[instanceId];
      const [pane] = collectPanes(canvas?.root ?? null);
      if (canvas === undefined || tile === undefined) return state;
      const tiles = { ...canvas.tilesByInstanceId };
      delete tiles[instanceId];
      return {
        canvasByTabId: {
          ...state.canvasByTabId,
          [tabId]: {
            ...canvas,
            root: {
              ...pane,
              tabInstanceIds: pane.tabInstanceIds.map((id) =>
                id === instanceId ? served : id,
              ),
            },
            tilesByInstanceId: {
              ...tiles,
              [served]: { ...tile, instanceId: served, hostId },
            },
          },
        },
      };
    });
    return served;
  }

  it.each(
    (["unreadable", "unknown"] as const).flatMap((other) =>
      [false, true].flatMap((readableFirst) =>
        [SESSION_HOST_ID, OTHER_SERVING_HOST_ID].map((otherHostId) => ({
          other,
          readableFirst,
          otherHostId,
        })),
      ),
    ),
  )(
    "comes to the readable one beside an unreadable live tab: other $other, readable first: $readableFirst, other served by $otherHostId",
    ({ other, readableFirst, otherHostId }) => {
      const tabId = openTask("record");
      listCloudChats("published");
      hold(tabId, LIVE_TAB, "unreadable");
      hold(tabId, OTHER_TAB, "unknown");
      refuse();
      middleClick(tabId);
      middleClick(tabId);
      const copies = viewsOf(tabId).instanceIds.filter(
        (id) => id !== LIVE_TAB.instanceId && id !== OTHER_TAB.instanceId,
      );
      expect(copies).toHaveLength(2);
      // One pane holds the live tab, the other chat's and the two copies.
      expect(viewsOf(tabId).instanceIds).toHaveLength(4);
      const [readable, made] = readableFirst ? copies : [copies[1], copies[0]];
      const empty = servedFrom(tabId, made, otherHostId);
      renderHook(() => useNoteChatTabReading(readable, "readable"));
      if (other === "unreadable")
        renderHook(() => useNoteChatTabReading(empty, other));
      expect(viewsOf(tabId).active).not.toBe(readable);

      press("record", "published");

      const after = viewsOf(tabId);
      expect(after.active).toBe(readable);
      expect(after.instanceIds).not.toContain(LIVE_TAB.instanceId);
    },
  );
});

describe("another person's tab at the refused chat's address", () => {
  it.each(OPENERS)(
    "gets the %s row the copy, though none is published",
    (opener) => {
      const tabId = openTask(opener);
      listCloudChats("none");
      hold(tabId, THEIRS_TAB, "unreadable");
      hold(tabId, OTHER_TAB, "unknown");
      refuse();

      press(opener, "none");

      expect(canvasOf(tabId)).toEqual([
        ["chat:theirs", "chat:other", "published-chat:new*"],
      ]);
    },
  );
});

describe("a refused chat published under another id than its own", () => {
  const PUBLISHED_ID = "chat-continued";
  const COPY_OF_IT = makePublishedChatTileRef({
    taskId: TASK_ID,
    chatId: PUBLISHED_ID,
    ownerUserId: OWNER_ID,
    ownerHostId: CHAT_HOST_ID,
    name: "Their bot",
    hostId: SESSION_HOST_ID,
  });

  it.each([
    {
      open: "its live tab with nothing to read",
      tab: LIVE_TAB,
      reading: "unreadable" as const,
      after: ["published-chat:new*", "chat:other"],
    },
    {
      open: "its live tab with a transcript",
      tab: LIVE_TAB,
      reading: "readable" as const,
      after: ["chat:live*", "chat:other"],
    },
    {
      open: "its copy",
      tab: COPY_OF_IT,
      reading: "readable" as const,
      after: ["published-chat:new*", "chat:other"],
    },
  ])("has its copy under that id, with $open open", (row) => {
    const tabId = openTask("record");
    signInViewer(OWNER_ID);
    onTestFinished(() => {
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    cachePublicationTargets({
      hostId: CHAT_HOST_ID,
      epicId: TASK_ID,
      chatIds: [CHAT_ID],
      viewerUserId: OWNER_ID,
      redirected: [{ chatId: CHAT_ID, publicationChatId: PUBLISHED_ID }],
    });
    const listed = cloudRow(headOf("published"));
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: SESSION_HOST_ID,
        viewerUserId: cloudChatViewerIdSnapshot(),
        taskId: TASK_ID,
      }),
      {
        chats: [
          { ...listed, identity: { ...listed.identity, chatId: PUBLISHED_ID } },
        ],
      } satisfies ListCloudChatsResponseV16,
    );
    hold(tabId, row.tab, row.reading);
    hold(tabId, OTHER_TAB, "unknown");
    refuse();

    press("record", "published");

    expect(canvasOf(tabId)).toEqual([row.after]);
    const tiles = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
    expect(
      tiles.flatMap((tile) =>
        tile?.type === "published-chat" ? [tile.chatId] : [],
      ),
    ).toEqual(
      row.reading === "readable" && row.tab === LIVE_TAB ? [] : [PUBLISHED_ID],
    );
  });

  it("counts its owner under the chat's own id once the copy opened under the other takes the press", () => {
    const tabId = openTask("record");
    signInViewer(OWNER_ID);
    onTestFinished(() => {
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    cachePublicationTargets({
      hostId: CHAT_HOST_ID,
      epicId: TASK_ID,
      chatIds: [CHAT_ID],
      viewerUserId: OWNER_ID,
      redirected: [{ chatId: CHAT_ID, publicationChatId: PUBLISHED_ID }],
    });
    const listed = cloudRow(headOf("published"));
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: SESSION_HOST_ID,
        viewerUserId: cloudChatViewerIdSnapshot(),
        taskId: TASK_ID,
      }),
      {
        chats: [
          { ...listed, identity: { ...listed.identity, chatId: PUBLISHED_ID } },
        ],
      } satisfies ListCloudChatsResponseV16,
    );
    // Opened under the other id itself: it names no first id.
    hold(tabId, COPY_OF_IT, "readable");
    hold(tabId, OTHER_TAB, "unknown");
    const otherHostId = "another-computer";
    hold(
      tabId,
      {
        ...THEIRS_TAB,
        instanceId: "inst-elsewhere-theirs",
        hostId: otherHostId,
      },
      "unknown",
    );
    refuse();

    press("record", "published");

    const copies = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    ).filter((tile) => tile?.type === "published-chat");
    expect(copies).toHaveLength(1);
    expect.soft(copies[0]).toMatchObject({
      instanceId: COPY_OF_IT.instanceId,
      chatId: PUBLISHED_ID,
      firstChatId: CHAT_ID,
    });

    // Its owner's row under the chat's own id is gone: the tabs alone tell.
    holdChatRecordRefs(TASK_ID, CHAT_ID, CHAT_HOST_ID, []);
    build.pool = true;
    const client = new FakeStreamClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);
    onTestFinished(() => witness.dispose());
    const chat = { hostId: otherHostId, epicId: TASK_ID, chatId: CHAT_ID };
    const view = renderHook(() => useChatServing(chat), {
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(
          ChatServingWitnessContext.Provider,
          { value: witness },
          props.children,
        ),
    });
    const serving: ChatServing = {
      ownerHostId: otherHostId,
      state: "live",
      catchingUp: null,
    };
    act(() =>
      client.sessions[0].emit(
        { kind: "serving", hasBinaryPayload: false, serving },
        null,
      ),
    );

    expect(witness.servingFor(chat)).toEqual(serving);
    expect(view.result.current).toBeNull();
  });

  /** The viewer's own chat, whose computer has yet to say which id it is under. */
  function openOwnTask(): {
    readonly tabId: string;
    readonly lookup: PublicationLookup;
  } {
    const tabId = openTask("record");
    signInViewer(OWNER_ID);
    onTestFinished(() => {
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    refuse();
    return { tabId, lookup: holdPublicationLookup(TASK_ID, CHAT_HOST_ID) };
  }

  function copiesOn(tabId: string): readonly string[] {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
      tile?.type === "published-chat" ? [tile.chatId] : [],
    );
  }

  it.each([
    {
      open: "nothing",
      copy: null,
      before: ["chat:other*"],
      after: ["chat:other", "published-chat:new*"],
    },
    {
      open: "an unreadable copy under its first id",
      copy: "unreadable" as const,
      before: ["published-chat:copy", "chat:other*"],
      after: ["published-chat:new*", "chat:other"],
    },
    {
      open: "a copy under its first id nothing is known of",
      copy: "unknown" as const,
      before: ["published-chat:copy", "chat:other*"],
      after: ["published-chat:new*", "chat:other"],
    },
  ])(
    "waits for its computer to name that id, with $open open",
    async ({ copy, before, after }) => {
      const { tabId, lookup } = openOwnTask();
      if (copy !== null) hold(tabId, COPY_TAB, copy);
      hold(tabId, OTHER_TAB, "unknown");

      press("record", "not said");

      expect(canvasOf(tabId)).toEqual([before]);
      await waitFor(() => expect(lookup.asked()).toBe(1));

      lookup.answer([{ chatId: CHAT_ID, publicationChatId: PUBLISHED_ID }]);

      await waitFor(() => expect(canvasOf(tabId)).toEqual([after]));
      expect(copiesOn(tabId)).toEqual([PUBLISHED_ID]);
    },
  );

  it("opens the copy under its first id where its computer refuses that question too", async () => {
    const { tabId, lookup } = openOwnTask();
    hold(tabId, OTHER_TAB, "unknown");
    press("record", "not said");
    await waitFor(() => expect(lookup.asked()).toBe(1));

    lookup.fail(new Error("the computer refuses"));

    await waitFor(() =>
      expect(canvasOf(tabId)).toEqual([["chat:other", "published-chat:new*"]]),
    );
    expect(copiesOn(tabId)).toEqual([CHAT_ID]);
  });

  it.each([
    {
      open: "its live tab with nothing to read",
      tab: LIVE_TAB,
      reading: "unreadable" as const,
      after: ["chat:live*", "chat:other"],
    },
    {
      open: "its readable copy",
      tab: COPY_TAB,
      reading: "readable" as const,
      after: ["published-chat:copy*", "chat:other"],
    },
  ])("asks nobody with $open open", ({ tab, reading, after }) => {
    const { tabId, lookup } = openOwnTask();
    hold(tabId, tab, reading);
    hold(tabId, OTHER_TAB, "unknown");

    press("record", "not said");

    expect(canvasOf(tabId)).toEqual([after]);
    expect(lookup.asked()).toBe(0);
  });
});

describe("a refused chat the task's records name two owners for", () => {
  it("is the row's owner's, whose unreadable copy gives way to the live tab", () => {
    const tabId = openTask("record");
    holdChatRecordRefs(TASK_ID, CHAT_ID, CHAT_HOST_ID, [OWNER_ID, "owner-b"]);
    listCloudChats("none");
    hold(tabId, COPY_TAB, "unreadable");
    hold(tabId, OTHER_TAB, "unknown");
    refuse();

    press("record", "none");

    expect(canvasOf(tabId)).toEqual([["chat:new*", "chat:other"]]);
  });
});

describe("a refused chat in a build where Traycer cloud serves chats", () => {
  it.each([
    { lease: "dead" as const, opened: "chat:new*" },
    { lease: "ready" as const, opened: "published-chat:new*" },
  ])(
    "opens a listed chat of a computer with a $lease lease as $opened, in a build with a pool",
    ({ lease, opened }) => {
      build.pool = true;
      const authority = mountTestSelectionAuthority({
        hosts: [fleetHost(CHAT_HOST_ID, "remote")],
        readyComputers: lease === "ready" ? [CHAT_HOST_ID] : [],
      });
      if (lease === "dead") {
        for (let dial = 0; dial < CONFIRMED_DEATH_REFUSAL_STREAK; dial += 1)
          authority.refuseDial(CHAT_HOST_ID);
      }
      expect(
        authority.snapshot().leases.find((held) => held.hostId === CHAT_HOST_ID)
          ?.status,
      ).toBe(lease);
      const tabId = openTask("listed");
      listCloudChats("published");
      hold(tabId, OTHER_TAB, "unknown");
      refuse();

      press("listed", "published");

      expect(canvasOf(tabId)).toEqual([["chat:other", opened]]);
    },
  );
});

describe("a refused chat of a team, listed by the team's own list alone", () => {
  const TEAM_ID = "env_team";

  /** The team's list as its arm serves it, holding the chat's row. */
  function listTeamChats(row: CloudChatSummaryV13): void {
    const pool = new PoolArmClient();
    publishEnvironmentArmScope(
      {
        poolHostId: `pool-${row.headSha256 === null ? "none" : "published"}`,
        client: pool,
        viewerId: OWNER_ID,
        environmentIds: [TEAM_ID],
        environmentIdByTeamId: new Map([["team-1", TEAM_ID]]),
        supported: new Set(["environment.chats.subscribe"]),
      },
      "ready",
      false,
    );
    onTestFinished(() => publishEnvironmentArmScope(null, "ready", false));
    const view = renderHook(() => useEnvironmentArmChats(TASK_ID));
    act(() =>
      pool.armSessions[0].emit(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          generation: 0,
          chats: [row],
        },
        null,
      ),
    );
    expect(view.result.current).toHaveLength(1);
  }

  it.each<{ readonly publication: Publication; readonly opened: string }>([
    { publication: "published", opened: "published-chat:new*" },
    { publication: "none", opened: "chat:new*" },
  ])(
    "opens as $opened with nothing open, published: $publication",
    ({ publication, opened }) => {
      const listed = cloudRow(headOf(publication));
      const row: CloudChatSummaryV13 = {
        ...listed,
        identity: { ...listed.identity, ownerUserId: TEAM_ID },
      };
      const tabId = openTask("listed");
      listTeamChats(row);
      hold(tabId, OTHER_TAB, "unknown");
      refuse();
      const { result } = renderHook(() => useOpenCloudTaskChat(TASK_ID, null));

      act(() => result.current(row, "Their bot", "side"));

      expect(canvasOf(tabId)).toEqual([["chat:other", opened]]);
    },
  );
});

describe("a chat tab closed and brought back under its own id", () => {
  it("is not held to what it showed before it closed", () => {
    const tabId = openTask("record");
    listCloudChats("published");
    hold(tabId, LIVE_TAB, "unreadable");
    hold(tabId, OTHER_TAB, "unknown");
    const store = useEpicCanvasStore.getState();
    const paneId = paneOf(tabId);
    store.closeCanvasTab(tabId, paneId, LIVE_TAB.instanceId);
    store.restoreClosedTilePreview(tabId, paneId, LIVE_TAB);
    expect(canvasOf(tabId)).toEqual([["chat:other", "chat:live*"]]);
    store.setActiveTileTab(tabId, paneId, OTHER_TAB.instanceId);
    refuse();

    press("record", "published");

    expect(canvasOf(tabId)).toEqual([["chat:other", "chat:live*"]]);
  });
});
