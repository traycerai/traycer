/**
 * Two people's chats share an id on one computer, and only one of them has a
 * tab. An opener that holds the id alone cannot say whose chat is meant, so it
 * lands on that tab; an opener that holds a row opens the row's owner's chat.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { openProjectedSidebarNodeInTabWhenAvailable } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import {
  chatProjection,
  coolAllEpics,
  holdChatRecordRefs,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  openTaskChat,
  openTaskChatRow,
} from "@/components/task-bots/task-panel/task-panel-open";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import {
  chatTileIntent,
  type RequestedChatTile,
  type TileOpenIntent,
} from "@/lib/canvas/tile-open/intent";
import {
  chatHostEntry,
  directoryOf,
  publishChatHostLease,
} from "@/lib/chats/test-support/chat-hosts";
import { botsSource } from "@/lib/commands/sources/bots.source";
import type { CommandContext } from "@/lib/commands/types";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileWithNavigation,
} from "../open-tile";

const build = vi.hoisted(
  (): { pool: boolean; directory: HostDirectoryService | null } => ({
    pool: false,
    directory: null,
  }),
);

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
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable", hostLabel: "Host" }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    build.directory === null ? null : { directory: build.directory },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: openOnCanvas }),
}));

const TASK_ID = "task-by-id-alone";
const CHAT_ID = "chat-shared";
const CHAT_HOST_ID = "chat-host";
const SESSION_HOST_ID = "session-host";
const OWNER_A = "owner-a";
const OWNER_B = "owner-b";

const A_TAB: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: "inst-a",
  type: "chat",
  name: "A's bot",
  hostId: CHAT_HOST_ID,
  ownerUserId: OWNER_A,
};
const FRONT_TAB: EpicCanvasTileRef = {
  id: "chat-front",
  instanceId: "inst-front",
  type: "chat",
  name: "In front",
  hostId: CHAT_HOST_ID,
};
const B_COPY = {
  type: "published-chat",
  chatId: CHAT_ID,
  ownerUserId: OWNER_B,
  ownerHostId: CHAT_HOST_ID,
};

function openOnCanvas(intent: TileOpenIntent): void {
  openTileWithNavigation(intent, commitWithoutNavigation, {
    ...MANUAL_TILE_OPEN,
    provenance: "user",
  });
}

function sessionOf() {
  const handle = getOpenEpicRegistry().peek(TASK_ID);
  if (handle === null) throw new Error("the task has no session");
  return handle;
}

/** B's bot is the row the task holds; A's is known by a record reference. */
function openTask(recorded: "both" | "only B"): string {
  warmEpicAtHost(
    TASK_ID,
    [
      chatProjection(CHAT_ID, {
        userId: OWNER_B,
        hostId: CHAT_HOST_ID,
        chatKind: "bot",
        ownedByViewer: false,
      }),
    ],
    SESSION_HOST_ID,
  );
  if (recorded === "both")
    holdChatRecordRefs(TASK_ID, CHAT_ID, CHAT_HOST_ID, [OWNER_A]);
  const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  useEpicCanvasStore.getState().openTileInTab(tabId, A_TAB);
  useEpicCanvasStore.getState().openTileInTab(tabId, FRONT_TAB);
  return tabId;
}

/** A build with a pool, where B's chat has a copy and its computer runs. */
function publishCopyOfB(): void {
  const entry = chatHostEntry("another computer", CHAT_HOST_ID, true);
  build.pool = true;
  build.directory = directoryOf(entry);
  publishChatHostLease(entry, true);
  sessionOf().store.setState({
    chatRecordHeads: {
      [chatRecordKey(OWNER_B, CHAT_HOST_ID, CHAT_ID)]: {
        headSha256: "a".repeat(64),
        publishedAt: 1,
        throughRecordSeq: 1,
      },
    },
  });
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  return canvas;
}

function frontTile(tabId: string): EpicCanvasTileRef | undefined {
  const canvas = canvasOf(tabId);
  const pane = findPaneById(canvas.root, canvas.activePaneId ?? "");
  return canvas.tilesByInstanceId[pane?.activeTabId ?? ""];
}

function tileCount(tabId: string): number {
  return Object.keys(canvasOf(tabId).tilesByInstanceId).length;
}

function sessionWrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <EpicSessionContext value={sessionOf()}>
      {props.children}
    </EpicSessionContext>
  );
}

/** The open an opener hands the canvas once it has the tile. */
function openRequested(tabId: string, requested: RequestedChatTile): void {
  openOnCanvas(chatTileIntent(requested, { tabId }, "explicit", "direct_ui"));
}

/** The palette over the task's view tab, whose router no bot row reads. */
function paletteContext(tabId: string): CommandContext {
  return {
    pathname: "/",
    router: {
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
      navigateNestedFocus: vi.fn(),
    },
    activeTabId: tabId,
    activeEpicId: TASK_ID,
    focusedComposerKind: null,
    targetGroupId: null,
  };
}

interface Opener {
  readonly opener: string;
  readonly press: (tabId: string) => void;
}

const BY_ID: ReadonlyArray<Opener> = [
  {
    opener: "a link to the task's chat",
    press: () => {
      openTaskChat(TASK_ID, CHAT_ID, null);
    },
  },
  {
    opener: "a quote surface's reveal",
    press: (tabId) => {
      const { result } = renderHook(
        () => useRevealChatInTab({ epicId: TASK_ID, viewTabId: tabId }),
        { wrapper: sessionWrapper },
      );
      result.current(CHAT_ID);
    },
  },
  {
    opener: "the sidebar's open of a projected node",
    press: (tabId) => {
      openProjectedSidebarNodeInTabWhenAvailable({
        epicHandle: sessionOf(),
        nodeId: CHAT_ID,
        fallbackHostId: SESSION_HOST_ID,
        openNode: (node, chatOwnerUserId) =>
          openRequested(tabId, { node, chatOwnerUserId }),
        onBeforeOpen: null,
        onOpened: () => undefined,
        onUnavailable: () => undefined,
        onCleanup: null,
      });
    },
  },
  {
    opener: "an agent's reference",
    press: (tabId) => {
      const { result } = renderHook(
        () =>
          useEpicAgentOpenRef({
            epicId: TASK_ID,
            nodeId: CHAT_ID,
            name: "Chat",
          }),
        { wrapper: sessionWrapper },
      );
      openRequested(tabId, result.current());
    },
  },
];

const BY_ROW: ReadonlyArray<Opener> = [
  {
    opener: "the task panel's row",
    press: () => {
      openTaskChatRow(
        TASK_ID,
        sessionOf().store.getState().chats.byId[CHAT_ID],
        null,
      );
    },
  },
  {
    opener: "a thread's row",
    press: () => {
      openThread(
        TASK_ID,
        sessionOf().store.getState().chats.byId[CHAT_ID],
        null,
      );
    },
  },
  {
    opener: "the palette's bot",
    press: (tabId) => {
      const context = paletteContext(tabId);
      const { result } = renderHook(() => botsSource.useItems(context));
      const item = result.current.find(
        (candidate) => candidate.id === `bot:${TASK_ID}:${CHAT_ID}`,
      );
      if (item === undefined) throw new Error("the palette lists no such bot");
      void item.run(context);
    },
  },
];

beforeEach(() => {
  build.pool = false;
  build.directory = null;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe.each(BY_ID)("$opener, which holds the id alone", ({ press }) => {
  it("lands on the one tab at the address, with two owners recorded", () => {
    const tabId = openTask("both");
    const theirs = canvasOf(tabId).tilesByInstanceId[A_TAB.instanceId];

    press(tabId);

    expect(frontTile(tabId)).toBe(theirs);
    expect(tileCount(tabId)).toBe(2);
  });

  it("opens the copy of the one owner recorded, beside another owner's tab", () => {
    const tabId = openTask("only B");

    press(tabId);

    expect(frontTile(tabId)).toMatchObject(B_COPY);
  });
});

describe("an agent's reference in a build with a pool, which tags a live tile", () => {
  const reference = BY_ID[BY_ID.length - 1];

  it("tags no owner with two recorded, and lands on the tab at the address", () => {
    const tabId = openTask("both");
    publishCopyOfB();
    const theirs = canvasOf(tabId).tilesByInstanceId[A_TAB.instanceId];

    reference.press(tabId);

    expect(frontTile(tabId)).toBe(theirs);
    expect(tileCount(tabId)).toBe(2);
  });

  it("opens the copy of the one owner recorded", () => {
    const tabId = openTask("only B");
    publishCopyOfB();

    reference.press(tabId);

    expect(frontTile(tabId)).toMatchObject(B_COPY);
  });
});

describe.each(BY_ROW)("$opener, which holds B's row", ({ press }) => {
  it("opens B's published copy, and leaves A's tab as it is", () => {
    const tabId = openTask("both");
    const theirs = canvasOf(tabId).tilesByInstanceId[A_TAB.instanceId];

    press(tabId);

    expect(frontTile(tabId)).toMatchObject(B_COPY);
    expect(canvasOf(tabId).tilesByInstanceId[A_TAB.instanceId]).toBe(theirs);
  });
});
