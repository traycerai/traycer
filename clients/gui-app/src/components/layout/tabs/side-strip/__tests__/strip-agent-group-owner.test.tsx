/**
 * A click on a nested agent row opens that row's owner's chat: people's chats
 * can share an id on one computer, and another owner's tab may already be open
 * at it.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useTabsStore } from "@/stores/tabs/store";
import { StripAgentGroup } from "../strip-agent-group";
import type { StripTaskGroup } from "../strip-task-group";
import { NO_DRAWN_FAILURES } from "../task-failures";
import {
  chatProjection,
  coolAllEpics,
  holdChatRecordRefs,
  warmEpicAtHost,
} from "./warm-epic-fixture";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => () => Promise.resolve(),
}));
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, prepare: () => unknown) => {
      return prepare();
    },
}));

// The row has no prompt, and the activation it would use reads the app's hosts.
vi.mock("../use-needs-you-activation", () => ({
  useNeedsYouActivation: () => () => undefined,
}));

const EPIC_ID = "epic-strip-owner";
const CHAT_ID = "chat-shared";
const CHAT_HOST_ID = "chat-host";
const SESSION_HOST_ID = "session-host";
const OWNER_A = "owner-a";
const OWNER_B = "owner-b";

const THEIR_TAB: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: "inst-theirs",
  type: "chat",
  name: "Their chat",
  hostId: CHAT_HOST_ID,
  ownerUserId: OWNER_B,
};
const FRONT_TAB: EpicCanvasTileRef = {
  id: "chat-front",
  instanceId: "inst-front",
  type: "chat",
  name: "In front",
  hostId: CHAT_HOST_ID,
};

beforeEach(() => {
  window.localStorage.clear();
  __resetTabNavigationControllerForTesting();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  __resetTabNavigationControllerForTesting();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

/**
 * The task lists owner A's chat, and its records hold A's and B's at one
 * address. Nothing of A's is in Traycer cloud, so the row's tile names no
 * owner.
 */
function holdTwoOwners(): void {
  warmEpicAtHost(
    EPIC_ID,
    [chatProjection(CHAT_ID, { userId: OWNER_A, hostId: CHAT_HOST_ID })],
    SESSION_HOST_ID,
  );
  holdChatRecordRefs(EPIC_ID, CHAT_ID, CHAT_HOST_ID, [OWNER_A, OWNER_B]);
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected the task's canvas");
  return canvas;
}

function groupOf(tabId: string, active: boolean): StripTaskGroup {
  return {
    tabId,
    epicId: EPIC_ID,
    active,
    rows: [
      {
        agent: {
          id: CHAT_ID,
          openId: CHAT_ID,
          title: "Shared chat",
          titleKind: "agent",
          status: "turn",
          marks: { activity: "working", needsYou: null, failed: false },
          since: 0,
          unread: false,
        },
        notification: null,
        prompt: null,
      },
    ],
    more: 0,
    showAll: () => undefined,
    disclosure: null,
    undrawnNeedsYou: null,
    says: {
      needsYou: 0,
      needsYouSaid: false,
      failed: NO_DRAWN_FAILURES,
      working: false,
    },
  };
}

describe("a click on a nested agent row beside another owner's tab", () => {
  it.each([
    { task: "the task in front", active: true },
    { task: "a task not in front", active: false },
  ])("opens the row's owner's copy, in $task", ({ active }) => {
    holdTwoOwners();
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(tabId, THEIR_TAB);
    store.openTileInTab(tabId, FRONT_TAB);
    const theirs = canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <StripAgentGroup group={groupOf(tabId, active)} caption={null} />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId(`strip-agent-${CHAT_ID}`));

    const canvas = canvasOf(tabId);
    const pane = findPaneById(canvas.root, canvas.activePaneId ?? "");
    expect(canvas.tilesByInstanceId[pane?.activeTabId ?? ""]).toMatchObject({
      type: "published-chat",
      chatId: CHAT_ID,
      ownerUserId: OWNER_A,
      ownerHostId: CHAT_HOST_ID,
    });
    expect(canvas.tilesByInstanceId[THEIR_TAB.instanceId]).toBe(theirs);
    expect(Object.keys(canvas.tilesByInstanceId)).toHaveLength(3);
  });
});
