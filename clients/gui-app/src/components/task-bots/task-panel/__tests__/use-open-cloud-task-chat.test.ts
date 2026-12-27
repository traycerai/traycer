/**
 * A teammate's bot opened from its row over the real tile builders, panes and
 * canvas, in a build where Traycer cloud serves chats unless a case says
 * otherwise.
 */
import {
  coolAllEpics,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { act, cleanup, renderHook } from "@testing-library/react";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import { useOpenCloudTaskChat } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import {
  CHAT_A,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { showChatTabAs } from "@/lib/canvas/tile-open/__tests__/chat-tab-shown-as";
import { useAuthStore } from "@/stores/auth/auth-store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

const build = vi.hoisted(() => ({ pool: true }));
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

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => TEST_HOST_ID,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

const TASK_ID = "cloud-open-task";
const UNPUBLISHED_BOT: CloudChatSummaryV13 = {
  identity: {
    taskId: TASK_ID,
    chatId: "their-bot",
    ownerUserId: "teammate",
  },
  ownerHostId: "their-host",
  createdAt: 1,
  visibility: "task",
  title: "Their bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  chatKind: "bot",
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 1,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
};
const PUBLISHED_BOT: CloudChatSummaryV13 = {
  ...UNPUBLISHED_BOT,
  headSha256: "a".repeat(64),
  publishedAt: 2,
};

function pressRow(chat: CloudChatSummaryV13): void {
  const { result } = renderHook(() => useOpenCloudTaskChat(TASK_ID, null));
  act(() => result.current(chat, "Their bot", "bots"));
}

function tilesOf(tabId: string): ReadonlyArray<EpicCanvasTileRef | undefined> {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

function selectedInstanceIds(tabId: string): ReadonlyArray<string | null> {
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null;
  return collectPanes(root).map((pane) => pane.activeTabId);
}

const SAVED_COPY = makePublishedChatTileRef({
  taskId: TASK_ID,
  chatId: "their-bot",
  ownerUserId: "teammate",
  ownerHostId: "their-host",
  name: "Their bot",
  hostId: TEST_HOST_ID,
});

beforeEach(() => {
  settleProcessHostRpcTierPlan(poolEntry);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  warmEpicAtHost(TASK_ID, [], TEST_HOST_ID);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  build.pool = true;
});

describe("useOpenCloudTaskChat", () => {
  it("keeps one tab for a bot pressed before and after its first copy is published", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    store.openBotsPaneTileInTab(tabId, SAVED_COPY);

    pressRow(UNPUBLISHED_BOT);
    const [opened] = tilesOf(tabId);
    expect(opened).toMatchObject({ type: "chat", id: "their-bot" });
    expect(opened).not.toHaveProperty("ownerUserId");

    store.openBotsPaneTileInTab(tabId, CHAT_A);
    pressRow(PUBLISHED_BOT);

    expect(tilesOf(tabId).filter((tile) => tile?.id === "their-bot")).toEqual([
      { ...opened, ownerUserId: "teammate", chatMark: undefined },
    ]);
  });

  it("keeps the older chat tab of a layout that also holds the bot's copy", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    store.openBotsPaneTileInTab(tabId, SAVED_COPY);
    store.openBotsPaneTileInTab(tabId, {
      id: "their-bot",
      instanceId: "pre-head",
      type: "chat",
      name: "Their bot",
      hostId: "their-host",
    });
    store.openBotsPaneTileInTab(tabId, CHAT_A);
    expect(tilesOf(tabId)).toHaveLength(3);

    pressRow(PUBLISHED_BOT);

    expect(tilesOf(tabId)).toMatchObject([
      { instanceId: "pre-head", ownerUserId: "teammate" },
      { id: CHAT_A.id },
    ]);
    expect(selectedInstanceIds(tabId)).toEqual(["pre-head"]);
  });

  it.each([
    { when: "its copy is open", copyOpen: true },
    { when: "no copy is open", copyOpen: false },
  ])(
    "shows the bot's copy when $when, not the tab another owner holds at its address",
    ({ copyOpen }) => {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab(TASK_ID, "Task");
      if (copyOpen) store.openBotsPaneTileInTab(tabId, SAVED_COPY);
      const theirs: EpicCanvasTileRef = {
        id: "their-bot",
        instanceId: "other-owner",
        type: "chat",
        name: "Another owner's",
        hostId: "their-host",
        ownerUserId: "someone-else",
      };
      store.openBotsPaneTileInTab(tabId, theirs);

      pressRow(UNPUBLISHED_BOT);

      const tiles = tilesOf(tabId);
      expect(tiles).toHaveLength(2);
      expect(tiles).toContainEqual(theirs);
      const copy = tiles.find((tile) => tile?.type === "published-chat");
      expect(copy).toMatchObject({
        ownerUserId: "teammate",
        ownerHostId: "their-host",
        hostId: TEST_HOST_ID,
      });
      expect(selectedInstanceIds(tabId)).toEqual([copy?.instanceId]);
    },
  );

  it.each([
    { opens: "the copy", ownOpen: false },
    { opens: "the bot's own tab", ownOpen: true },
  ])(
    "opens $opens, and names no owner on a tab that names nobody beside another owner's tab",
    ({ ownOpen }) => {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab(TASK_ID, "Task");
      const unnamed: EpicCanvasTileRef = {
        id: "their-bot",
        instanceId: "unnamed",
        type: "chat",
        name: "Their bot",
        hostId: "their-host",
      };
      store.openBotsPaneTileInTab(tabId, unnamed);
      store.openSidePaneTileInTab(tabId, {
        ...unnamed,
        instanceId: "other-owner",
        ownerUserId: "someone-else",
      });
      if (ownOpen) {
        store.openTileInTab(tabId, {
          ...unnamed,
          instanceId: "own",
          ownerUserId: "teammate",
        });
      }
      expect(tilesOf(tabId)).toHaveLength(ownOpen ? 3 : 2);

      pressRow(PUBLISHED_BOT);

      expect(
        tilesOf(tabId).find((tile) => tile?.instanceId === "unnamed"),
      ).toEqual(unnamed);
      expect(tilesOf(tabId)).toHaveLength(3);
      const [front] = tilesOf(tabId).filter(
        (tile) =>
          tile?.instanceId !== "unnamed" && tile?.instanceId !== "other-owner",
      );
      expect(front).toMatchObject(
        ownOpen
          ? { type: "chat", instanceId: "own" }
          : { type: "published-chat", ownerUserId: "teammate" },
      );
      expect(selectedInstanceIds(tabId)).toContain(front?.instanceId);
    },
  );

  it("opens the copy beside a tab that names nobody and shows another owner's chat, and leaves it unnamed", () => {
    onTestFinished(() => {
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    const unnamed: EpicCanvasTileRef = {
      id: "their-bot",
      instanceId: "unnamed",
      type: "chat",
      name: "Their bot",
      hostId: "their-host",
    };
    store.openBotsPaneTileInTab(tabId, unnamed);
    showChatTabAs(TASK_ID, unnamed, "someone-else");

    pressRow(PUBLISHED_BOT);

    expect(tilesOf(tabId)).toHaveLength(2);
    expect(tilesOf(tabId)).toContainEqual(unnamed);
    expect(
      tilesOf(tabId).filter((tile) => tile?.type === "published-chat"),
    ).toMatchObject([{ ownerUserId: "teammate" }]);
  });

  it("brings the copy forward for a row that asks for one, beside the bot's open live tab", () => {
    // With no pool a computer out of reach serves no live chat, so the row
    // asks for the copy.
    build.pool = false;
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(TASK_ID, "Task");
    const live: EpicCanvasTileRef = {
      id: "their-bot",
      instanceId: "live",
      type: "chat",
      name: "Their bot",
      hostId: "their-host",
      ownerUserId: "teammate",
    };
    store.openBotsPaneTileInTab(tabId, live);
    store.openBotsPaneTileInTab(tabId, SAVED_COPY);
    store.openBotsPaneTileInTab(tabId, CHAT_A);

    pressRow(PUBLISHED_BOT);

    expect(selectedInstanceIds(tabId)).toEqual([SAVED_COPY.instanceId]);
    expect(tilesOf(tabId)).toHaveLength(3);
    expect(tilesOf(tabId)).toContainEqual(live);
  });
});
