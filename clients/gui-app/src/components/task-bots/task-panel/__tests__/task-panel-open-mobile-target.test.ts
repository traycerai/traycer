import { act, cleanup, renderHook } from "@testing-library/react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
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
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  openAgentChat,
  openBotTab,
} from "@/components/task-bots/task-panel/task-panel-open";
import { useOpenCloudTaskChat } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import {
  cachePublicationTargets,
  signInViewer,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { queryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const viewport = vi.hoisted(() => ({ twoTilesFit: true }));
const TASK_ID = "mobile-open-target-task";
const HOST_ID = TEST_HOST_ID;
const BASE_BOT_ID = "base-bot";
const BASE_THREAD_ID = "base-thread";
const PICKED_BOT_ID = "picked-bot";
const PICKED_THREAD_ID = "picked-thread";
const PICKED_AGENT_ID = "picked-agent";
const CLOUD_BOT_ID = "cloud-bot";
const SECOND_ID = "cloud-bot-carried-on";
const PUBLISHED_BOT_ID = `published-chat:${TASK_ID}:viewer:${CLOUD_BOT_ID}`;

vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-layout-form")>();
  return { ...actual, readMobileTwoTilesFit: () => viewport.twoTilesFit };
});

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => HOST_ID,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

interface OpenerCase {
  readonly name: string;
  readonly pickedId: string;
  /** Whether the opener reads the picked chat from the task's own store. */
  readonly warm: boolean;
  /** The saved layout once it opened with no target tile. */
  readonly layoutWithoutTarget: ReadonlyArray<{
    readonly role: string;
    readonly tabs: ReadonlyArray<string>;
  }>;
  readonly open: (target: MobileTileOpenTarget | null) => void;
}

const botRow = {
  id: PICKED_BOT_ID,
  title: "Picked bot",
  parentId: null,
  parentKind: "none" as const,
  threadOf: null,
  chatKind: "bot" as const,
  appearance: undefined,
  createdAt: 2,
  updatedAt: 2,
  archivedAt: null,
  ownedByViewer: true,
  hostId: HOST_ID,
  userId: "viewer",
  starterUserId: null,
  pendingMove: false,
};

const cloudBot: CloudChatSummaryV13 = {
  identity: { taskId: TASK_ID, chatId: CLOUD_BOT_ID, ownerUserId: "viewer" },
  ownerHostId: HOST_ID,
  createdAt: 3,
  visibility: "task",
  title: "Cloud bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  chatKind: "bot",
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 3,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: true,
};

function tile(id: string, name: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "chat",
    name,
    hostId: HOST_ID,
  };
}

function setupTask(warm: boolean): string {
  if (warm) {
    warmEpic(TASK_ID, [
      chatProjection(BASE_BOT_ID, {
        chatKind: "bot",
        hostId: HOST_ID,
        userId: "viewer",
        title: "Base bot",
      }),
      chatProjection(BASE_THREAD_ID, {
        chatKind: "thread",
        threadOf: BASE_BOT_ID,
        hostId: HOST_ID,
        userId: "viewer",
        title: "Base thread",
      }),
      chatProjection(PICKED_BOT_ID, {
        chatKind: "bot",
        hostId: HOST_ID,
        userId: "viewer",
        title: "Picked bot",
      }),
      chatProjection(PICKED_THREAD_ID, {
        chatKind: "thread",
        threadOf: BASE_BOT_ID,
        hostId: HOST_ID,
        userId: "viewer",
        title: "Picked thread",
      }),
      chatProjection(PICKED_AGENT_ID, {
        chatKind: "agent",
        parentId: BASE_BOT_ID,
        hostId: HOST_ID,
        userId: "viewer",
        title: "Picked agent",
      }),
    ]);
  }
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(TASK_ID, "Task");
  store.openBotsPaneTileInTab(tabId, tile(BASE_BOT_ID, "Base bot"));
  store.openSidePaneTileInTab(tabId, tile(BASE_THREAD_ID, "Base thread"));
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined || canvas.root === null) {
    throw new Error("expected the two pane task canvas");
  }
  const botsPane = collectPanes(canvas.root).find(
    (pane) => pane.role === "bots",
  );
  if (botsPane === undefined) throw new Error("expected the bots pane");
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [tabId]: { ...canvas, activePaneId: botsPane.id },
    },
  }));
  const baseThread = Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  ).find((entry) => entry?.id === BASE_THREAD_ID);
  if (baseThread === undefined)
    throw new Error("expected the base thread tile");
  useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
    instanceId: baseThread.instanceId,
    transient: false,
  });
  return tabId;
}

function slotsOf(tabId: string): readonly [string | null, string | null] {
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected canvas for " + tabId);
  const primary = selectMobileTile(canvas);
  const secondary = selectMobileSecondaryTile(
    canvas,
    state.mobileSecondaryTileByTabId[tabId],
    primary,
  );
  return [primary?.ref.id ?? null, secondary?.ref.id ?? null];
}

const OPENERS: ReadonlyArray<OpenerCase> = [
  {
    name: "openBotTab",
    pickedId: PICKED_BOT_ID,
    warm: false,
    layoutWithoutTarget: [
      { role: "bots", tabs: [BASE_BOT_ID, PICKED_BOT_ID] },
      { role: "threads", tabs: [BASE_THREAD_ID] },
    ],
    open: (target) => openBotTab(TASK_ID, botRow, HOST_ID, target),
  },
  {
    name: "openAgentChat",
    pickedId: PICKED_AGENT_ID,
    warm: false,
    layoutWithoutTarget: [
      { role: "bots", tabs: [BASE_BOT_ID] },
      { role: "threads", tabs: [BASE_THREAD_ID, PICKED_AGENT_ID] },
    ],
    open: (target) =>
      openAgentChat(
        TASK_ID,
        HOST_ID,
        { ...botRow, id: PICKED_AGENT_ID, title: "Picked agent" },
        target,
      ),
  },
  {
    name: "openThread",
    pickedId: PICKED_THREAD_ID,
    warm: true,
    layoutWithoutTarget: [
      { role: "bots", tabs: [BASE_BOT_ID] },
      { role: "threads", tabs: [BASE_THREAD_ID, PICKED_THREAD_ID] },
    ],
    open: (target) =>
      openThread(
        TASK_ID,
        { ...botRow, id: PICKED_THREAD_ID, title: "Picked thread" },
        target,
      ),
  },
  {
    name: "useOpenCloudTaskChat",
    pickedId: PUBLISHED_BOT_ID,
    warm: true,
    layoutWithoutTarget: [
      { role: "bots", tabs: [BASE_BOT_ID, PUBLISHED_BOT_ID] },
      { role: "threads", tabs: [BASE_THREAD_ID] },
    ],
    open: (target) => {
      const { result } = renderHook(() =>
        useOpenCloudTaskChat(TASK_ID, target),
      );
      act(() => result.current(cloudBot, "Cloud bot", "bots"));
    },
  },
];

beforeEach(() => {
  viewport.twoTilesFit = true;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("task chat openers on a two-tile phone", () => {
  it.each(OPENERS)(
    "$name with a null target opens on the left, in its usual pane",
    ({ open, pickedId, warm, layoutWithoutTarget }) => {
      const tabId = setupTask(warm);

      open(null);

      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("expected a canvas");
      expect(paneLayout(canvas)).toEqual(layoutWithoutTarget);
      expect(slotsOf(tabId)).toEqual([pickedId, BASE_THREAD_ID]);
    },
  );

  it.each(OPENERS)(
    "$name with the right tile as target opens there and leaves the left tile",
    ({ open, pickedId, warm }) => {
      const tabId = setupTask(warm);

      open({ tabId, slot: "secondary" });

      expect(slotsOf(tabId)).toEqual([BASE_BOT_ID, pickedId]);
    },
  );
});

describe("a copy opened into the slot another owner's chat holds for now", () => {
  it.each([
    {
      held: "another owner's tab at the chat's address",
      id: CLOUD_BOT_ID,
      publishedAs: CLOUD_BOT_ID,
    },
    {
      held: "that tab, where the chat is published under a second id",
      id: CLOUD_BOT_ID,
      publishedAs: SECOND_ID,
    },
    {
      held: "a tab of another chat",
      id: "elsewhere",
      publishedAs: CLOUD_BOT_ID,
    },
  ])("keeps on the canvas only what it must: $held", ({ id, publishedAs }) => {
    if (publishedAs !== CLOUD_BOT_ID) {
      onTestFinished(() => {
        queryClient.clear();
        useAuthStore.setState(useAuthStore.getInitialState(), true);
      });
      signInViewer("viewer");
      cachePublicationTargets({
        hostId: HOST_ID,
        epicId: TASK_ID,
        chatIds: [CLOUD_BOT_ID],
        viewerUserId: "viewer",
        redirected: [{ chatId: CLOUD_BOT_ID, publicationChatId: publishedAs }],
      });
    }
    const tabId = setupTask(true);
    const theirs: EpicCanvasTileRef = {
      id,
      instanceId: `inst-${id}`,
      type: "chat",
      name: "Theirs",
      hostId: HOST_ID,
      ownerUserId: "someone-else",
    };
    const store = useEpicCanvasStore.getState();
    store.openSidePaneTileInTab(tabId, theirs);
    // The first slot stays on the left pane's bot.
    const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
    if (root === null || root === undefined) throw new Error("expected panes");
    const bots = collectPanes(root).find((pane) => pane.role === "bots");
    if (bots === undefined) throw new Error("expected the bots pane");
    store.setActiveTilePane(tabId, bots.id);
    store.setMobileSecondaryTile(tabId, {
      instanceId: theirs.instanceId,
      transient: true,
    });
    expect(slotsOf(tabId)[1]).toBe(id);
    const { result } = renderHook(() =>
      useOpenCloudTaskChat(TASK_ID, { tabId, slot: "secondary" }),
    );

    act(() => result.current(cloudBot, "Cloud bot", "bots"));

    expect(slotsOf(tabId)[1]).toBe(
      `published-chat:${TASK_ID}:viewer:${publishedAs}`,
    );
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        theirs.instanceId
      ] !== undefined,
    ).toBe(id === CLOUD_BOT_ID);
  });
});
