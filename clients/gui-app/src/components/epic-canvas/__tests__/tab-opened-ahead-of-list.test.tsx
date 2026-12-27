/**
 * Every way to open a chat that is drawn ahead of its task's own list. The
 * tab is there at once, and the layout this device keeps says no name of it
 * before that list does.
 */
import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { A2APeerLink } from "@/components/chat/segments/a2a-peer-link";
import { StripAgentGroup } from "@/components/layout/tabs/side-strip/strip-agent-group";
import type { StripAgent } from "@/components/layout/tabs/side-strip/strip-task-agents";
import { NO_DRAWN_FAILURES } from "@/components/layout/tabs/side-strip/task-failures";
import {
  coolAllEpics,
  rowAhead,
  warmEpicAhead,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { openBotTab } from "@/components/task-bots/task-panel/task-panel-open";
import { taskChatRowOf } from "@/components/task-bots/task-panel/task-bots-model";
import { useA2AMessagePeer } from "@/hooks/agent/use-a2a-message-peer";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { serializeEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => null,
}));
vi.mock("@/components/layout/tabs/side-strip/use-needs-you-activation", () => ({
  useNeedsYouActivation: () => vi.fn(),
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable" }),
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({ data: undefined, error: null }),
}));

const EPIC = "epic-ahead";
const ROWS = [
  rowAhead("bot", { chatKind: "bot" }),
  rowAhead("thread", { chatKind: "thread", threadOf: "bot" }),
  rowAhead("worker", { chatKind: "agent", parentChatId: "bot" }),
  rowAhead("converting", { pendingMove: true }),
];

const converted = listedChatRecord({
  chatId: "converting",
  title: "The converting",
  parentChatId: null,
  ownerUserId: "viewer",
  originHostId: "host-a",
  docResident: false,
});

/** What the task's computer still says: that the rows go, or are its list. */
let takeBack: () => void;
let list: () => void;

function openTask() {
  const handle = getOpenEpicRegistry().peek(EPIC);
  if (handle === null) throw new Error("the task is open");
  return handle;
}

/** The task's tabs, as they are written to this device. */
function savedTabs(): ReadonlyArray<{ id: string; name: string }> {
  return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    (canvas) =>
      canvas === undefined
        ? []
        : Object.values(
            (
              serializeEpicCanvasState(canvas) as {
                tilesByInstanceId: Record<string, { id: string; name: string }>;
              }
            ).tilesByInstanceId,
          ).map(({ id, name }) => ({ id, name })),
  );
}

function openTab(node: EpicCanvasTileRef): void {
  openTileWithNavigation(
    chatTileIntent(
      { node, chatOwnerUserId: null },
      { epicId: EPIC },
      "explicit",
      "direct_ui",
    ),
    commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}

function chatTab(id: string, name: string): EpicCanvasTileRef {
  return { id, instanceId: `tab-${id}`, type: "chat", name, hostId: "host-a" };
}

async function pressRow(row: Partial<StripAgent>): Promise<void> {
  const agent: StripAgent = {
    id: "bot",
    openId: "bot",
    title: "The bot",
    titleKind: "bot",
    status: "turn",
    marks: { activity: "working", needsYou: null, failed: false },
    since: 0,
    unread: false,
    ...row,
  };
  render(
    <StripAgentGroup
      group={{
        tabId: useEpicCanvasStore.getState().openTabOrder[0],
        epicId: EPIC,
        active: true,
        rows: [{ agent, notification: null, prompt: null }],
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
      }}
      caption={null}
    />,
  );
  await userEvent.click(screen.getByTestId(`strip-agent-${agent.id}`));
}

function SenderOfAMessage(props: { readonly agentId: string }): ReactNode {
  const peer = useA2AMessagePeer(props.agentId, null);
  return <A2APeerLink peer={peer} name={peer?.title ?? ""} jump={null} />;
}

async function pressSender(agentId: string): Promise<void> {
  render(
    <EpicSessionContext value={openTask()}>
      <SenderOfAMessage agentId={agentId} />
    </EpicSessionContext>,
  );
  await userEvent.click(screen.getByRole("button", { name: `The ${agentId}` }));
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const { say, listed } = warmEpicAhead(EPIC, ROWS);
  takeBack = () => {
    say("ended");
  };
  list = listed;
  useEpicCanvasStore.getState().resolveTargetTabForEpic(EPIC, undefined);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

const OPENERS: ReadonlyArray<
  readonly [string, () => void | Promise<void>, { id: string; name: string }]
> = [
  [
    "a bot's row in the left list",
    () => pressRow({}),
    { id: "bot", name: "New bot" },
  ],
  [
    "a bot's row there that opens the worker it waits on",
    () => pressRow({ openId: "worker", status: "waiting" }),
    { id: "worker", name: "Untitled worker" },
  ],
  [
    "the sender's name on a message",
    () => pressSender("bot"),
    { id: "bot", name: "New bot" },
  ],
  [
    "a bot's row in the task's panel",
    () => {
      const { byId } = taskAsDrawn(openTask().store.getState()).chats;
      act(() => {
        openBotTab(EPIC, taskChatRowOf(byId.bot, {}), "host-a", null);
      });
    },
    { id: "bot", name: "New bot" },
  ],
  [
    "a thread's row in the task's panel",
    () => {
      const { byId } = taskAsDrawn(openTask().store.getState()).chats;
      act(() => {
        openThread(EPIC, byId.thread, null);
      });
    },
    { id: "thread", name: "New thread" },
  ],
];

describe("a tab opened for a chat that is drawn ahead of its task's list", () => {
  it.each(OPENERS)(
    "is saved without its name, from %s",
    async (_, open, tab) => {
      await open();
      expect(savedTabs()).toEqual([tab]);
    },
  );

  it.each(OPENERS)(
    "is saved by its name once the list has it, from %s",
    async (_, open, { id }) => {
      list();
      await open();
      expect(savedTabs()).toEqual([{ id, name: `The ${id}` }]);
    },
  );

  it("is none for a bot its computer still converts, until that is done", async () => {
    await pressSender("converting");
    expect(savedTabs()).toEqual([]);

    act(() => {
      openTask()
        .store.getState()
        .applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: EPIC,
            record: {
              ...converted,
              publicId: null,
              ownerEpoch: 0,
              revision: 2,
            },
          },
        ]);
    });
    await userEvent.click(
      screen.getByRole("button", { name: "The converting" }),
    );
    expect(savedTabs()).toEqual([{ id: "converting", name: "The converting" }]);
  });

  it("is saved without its name as a published copy too", () => {
    openTab(
      makePublishedChatTileRef({
        taskId: EPIC,
        chatId: "bot",
        ownerUserId: "viewer",
        ownerHostId: "host-a",
        name: "The bot",
        hostId: "host-a",
      }),
    );
    expect(savedTabs().map(({ name }) => name)).toEqual(["New bot"]);
  });

  it("has no name to be saved when its computer takes it back", async () => {
    await pressRow({});
    takeBack();
    expect(savedTabs()).toEqual([{ id: "bot", name: "New bot" }]);
  });

  it("keeps the name it is opened by where nothing early names the chat", () => {
    openTab(chatTab("elsewhere", "From a notification"));
    expect(savedTabs()).toEqual([
      { id: "elsewhere", name: "From a notification" },
    ]);
  });
});
