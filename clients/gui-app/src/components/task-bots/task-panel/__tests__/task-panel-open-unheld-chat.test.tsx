import { act, cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { toast } from "sonner";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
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
let toastError: MockInstance<typeof toast.error>;

const NOT_LOADED = "Couldn't open the chat: it didn't load.";

/** The tab ids of every pane of the task's canvas, in order. */
function openedTabs(): string[] {
  return paneLayout(canvasOf(tabId)).flatMap((pane) => pane.tabs);
}

/** Lets what a read's answer set going run its course, so a negative claim is not read too soon. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}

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
  toastError = vi.spyOn(toast, "error");
});

afterEach(() => {
  vi.useRealTimers();
  toastError.mockRestore();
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
    ["a chat the host has no row of", allAbsent, false],
    [
      "an id that names no chat",
      (ids: readonly string[]): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [...ids],
      }),
      false,
    ],
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
      true,
    ],
  ] as const)(
    "opens nothing for %s, says so only when the read failed, and refuses the next click without reading again",
    async (_name, answer, says) => {
      host.answer = answer;
      expect(openTaskChat(TASK, "chat-archived", null)).toBe(true);
      await expect
        .poll(() => chatLookupVerdict(session.store, "chat-archived"))
        .not.toBe("unknown");
      expect(toastError).toHaveBeenCalledTimes(says ? 1 : 0);
      if (says) {
        expect(toastError).toHaveBeenCalledWith(NOT_LOADED, {
          id: `task-chat-read:${TASK}`,
        });
      }

      expect(openTaskChat(TASK, "chat-archived", null)).toBe(false);

      expect(paneLayout(canvasOf(tabId))).toEqual(BOT_ONLY);
      expect(host.requests).toEqual([["chat-archived"]]);
    },
  );

  it("says the chat didn't load when no read answers within the wait, and not before", async () => {
    host.answer = () => new Promise<LookupReply>(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    expect(openTaskChat(TASK, "chat-silent", null)).toBe(true);
    await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1);
    expect(toastError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_LOADED, {
      id: `task-chat-read:${TASK}`,
    });
    expect(paneLayout(canvasOf(tabId))).toEqual(BOT_ONLY);
  });

  it("opens a child read before its parent on the same click, once the parent is read and its kind is settled", async () => {
    const parentGate = Promise.withResolvers<void>();
    host.answer = async (ids): Promise<LookupReply> => {
      if (ids.includes("chat-parent")) {
        await parentGate.promise;
        return {
          kind: "rows",
          chats: ids.map((id) =>
            lookupRow(id, {
              chatKind: "bot",
              archived: true,
              archivedAt: 4,
            }),
          ),
          absent: [],
          notChat: [],
        };
      }
      return {
        kind: "rows",
        chats: ids.map((id) =>
          lookupRow(id, {
            parentChatId: "chat-parent",
            archived: true,
            archivedAt: 5,
          }),
        ),
        absent: [],
        notChat: [],
      };
    };

    expect(openTaskChat(TASK, "chat-child", null)).toBe(true);
    await expect
      .poll(() => host.requests)
      .toEqual([["chat-child"], ["chat-parent"]]);
    await settled();
    expect(openedTabs()).toEqual([BOT.id]);

    parentGate.resolve();

    await expect.poll(openedTabs).toContain("chat-child");
    expect(host.requests).toEqual([["chat-child"], ["chat-parent"]]);
  });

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
