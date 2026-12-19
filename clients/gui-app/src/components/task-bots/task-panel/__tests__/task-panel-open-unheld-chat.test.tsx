import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import {
  attachChatLookupTransport,
  chatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { openTaskChat } from "../task-panel-open";

vi.mock("@/components/agent-conversation/use-open-agent-conversation", () => ({
  useOpenAgentConversation: () => vi.fn(),
}));

/** The task `openLookupSession` opens. */
const TASK = "epic-lookups";
const BOT: EpicNodeRef = {
  id: "chat-bot",
  instanceId: "inst-bot",
  type: "chat",
  name: "A bot",
  hostId: TEST_HOST_ID,
};

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;
let tabId: string;

/** An archived agent of the bot, which the task's list of unarchived chats does not hold. */
function serveArchivedAgent(): void {
  host.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        chatKind: "agent",
        parentChatId: BOT.id,
        archived: true,
        archivedAt: 5,
      }),
    ),
    absent: [],
    notChat: [],
  });
}

function canvasOf(id: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[id];
  if (canvas === undefined) throw new Error(`expected a canvas for ${id}`);
  return canvas;
}

const BOT_ONLY = [{ role: "bots", tabs: [BOT.id] }];
const BOT_AND_AGENT = [
  { role: "bots", tabs: [BOT.id] },
  { role: "threads", tabs: ["chat-archived"] },
];

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  session.store.setState({ chatRecordListAuthoritative: true });
  session.store
    .getState()
    .applyChatRecords([lookupRow(BOT.id, { chatKind: "bot" })], null);
  host = createLookupHost(13, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
  __getOpenEpicRegistryForTests().acquire(TASK, () => session);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  tabId = useEpicCanvasStore.getState().openEpicTab(TASK, "Task");
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, BOT);
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  __getOpenEpicRegistryForTests().disposeAll();
  detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("opening a chat of the task the task does not hold", () => {
  it("opens an archived agent on the first click, once it is read by id", async () => {
    serveArchivedAgent();

    expect(openTaskChat(TASK, "chat-archived", null)).toBe(true);

    await expect.poll(() => paneLayout(canvasOf(tabId))).toEqual(BOT_AND_AGENT);
    expect(host.requests).toEqual([["chat-archived"]]);
  });

  it.each([
    ["a chat the host has no row of", allAbsent],
    [
      "an id that names no chat",
      (ids: readonly string[]): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [...ids],
      }),
    ],
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
  ] as const)(
    "opens nothing for %s, and refuses the next click without reading again",
    async (_name, answer) => {
      host.answer = answer;
      expect(openTaskChat(TASK, "chat-archived", null)).toBe(true);
      await expect
        .poll(() => chatLookupVerdict(session.store, "chat-archived"))
        .not.toBe("unknown");

      expect(openTaskChat(TASK, "chat-archived", null)).toBe(false);

      expect(paneLayout(canvasOf(tabId))).toEqual(BOT_ONLY);
      expect(host.requests).toEqual([["chat-archived"]]);
    },
  );

  it("opens nothing and reads nothing while the task lists every chat", () => {
    session.store.setState({ chatListCoverage: "whole" });

    expect(openTaskChat(TASK, "chat-archived", null)).toBe(false);

    expect(paneLayout(canvasOf(tabId))).toEqual(BOT_ONLY);
    expect(host.requests).toEqual([]);
  });

  it("opens an archived peer from the name its courier exchange line shows", async () => {
    serveArchivedAgent();
    const handle = __getOpenEpicRegistryForTests().peek(TASK);
    if (handle === null) throw new Error("task missing");
    handleHostIds.set(handle, "host-a");
    const { container } = render(
      <EpicSessionContext value={handle}>
        <CourierChatScopeContext
          value={{
            taskId: TASK,
            chatId: BOT.id,
            hostId: "host-a",
            botChatId: BOT.id,
            botName: "A bot",
            botTitle: "A bot",
            canCreateThread: true,
          }}
        >
          <CourierBotExchangeLine
            exchange={{
              direction: "sent",
              peers: ["chat-archived"],
              messageId: "message-1",
            }}
          />
        </CourierChatScopeContext>
      </EpicSessionContext>,
    );
    const name = container.querySelector("p button");
    if (name === null) throw new Error("expected the peer's name");

    await userEvent.click(name);

    await expect.poll(() => paneLayout(canvasOf(tabId))).toEqual(BOT_AND_AGENT);
    expect(host.requests).toEqual([["chat-archived"]]);
  });
});
