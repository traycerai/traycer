import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { warmSendToTask } from "@/components/task-bots/__tests__/send-to-task";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { showChatTabAs } from "@/lib/canvas/tile-open/__tests__/chat-tab-shown-as";
import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  recordFocusedChat,
  useLastFocusedChatStore,
} from "@/stores/chat/last-focused-chat-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "send-to-epic";
const VIEW_TAB_ID = "view-tab";
const HERE = "host-a";
const ELSEWHERE = "host-b";

function bot(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { chatKind: "bot", title: id, ...overrides });
}

const FIRST_BOT = bot("bot-first", { createdAt: 1, hostId: HERE });
const SECOND_BOT = bot("bot-second", { createdAt: 2, hostId: HERE });
const REMOTE_BOT = bot("bot-remote", { createdAt: 3, hostId: ELSEWHERE });
const TEAMMATES_BOT = bot("bot-teammates", {
  createdAt: 0,
  hostId: HERE,
  ownedByViewer: false,
});
const WORKER = chatProjection("worker-of-second", {
  chatKind: "agent",
  parentId: "bot-second",
  title: "A worker",
  hostId: HERE,
});
const SECOND_BOTS_THREAD = chatProjection("thread-second", {
  chatKind: "thread",
  threadOf: "bot-second",
  title: "A thread",
  hostId: HERE,
});

function openInView(chatIds: ReadonlyArray<string>): void {
  act(() => {
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [VIEW_TAB_ID]: {
          ...createEmptyCanvas(),
          tilesByInstanceId: Object.fromEntries(
            chatIds.map((id) => [
              `instance-${id}`,
              {
                id,
                instanceId: `instance-${id}`,
                type: "chat" as const,
                name: id,
                hostId: HERE,
              },
            ]),
          ),
        },
      },
    });
  });
}

function renderRecipients(
  chats: ReadonlyArray<ChatProjection>,
  sourceHostId: string | null,
) {
  const opened = warmSendToTask(EPIC_ID, chats);
  return renderHook(
    () =>
      useSendToRecipients({
        epicId: EPIC_ID,
        viewTabId: VIEW_TAB_ID,
        sourceHostId,
      }),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <EpicSessionContext.Provider value={opened}>
          {children}
        </EpicSessionContext.Provider>
      ),
    },
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLastFocusedChatStore.setState(
    useLastFocusedChatStore.getInitialState(),
    true,
  );
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("useSendToRecipients", () => {
  it("names the recipient whose message box the person used last", () => {
    const { result } = renderRecipients([FIRST_BOT, SECOND_BOT], null);
    openInView(["bot-first"]);

    act(() => recordFocusedChat(EPIC_ID, "bot-second"));

    expect(result.current.sendTo?.chatId).toBe("bot-second");
    expect(result.current.recipients.map((entry) => entry.chatId)).toEqual([
      "bot-first",
      "bot-second",
    ]);
  });

  it("names the first recipient open in the view when none was used", () => {
    const { result } = renderRecipients(
      [FIRST_BOT, SECOND_BOT, SECOND_BOTS_THREAD],
      null,
    );

    expect(result.current.sendTo?.chatId).toBe("bot-first");

    openInView(["thread-second"]);
    expect(result.current.sendTo?.chatId).toBe("thread-second");
  });

  it("does not take a worker open in the view", () => {
    const { result } = renderRecipients([FIRST_BOT, SECOND_BOT, WORKER], null);

    openInView(["worker-of-second"]);

    expect(result.current.sendTo?.chatId).toBe("bot-first");
  });

  it("follows the last used chat when the person moves to another message box", () => {
    const { result } = renderRecipients([FIRST_BOT, SECOND_BOT], null);
    openInView(["bot-second"]);
    expect(result.current.sendTo?.chatId).toBe("bot-second");

    act(() => recordFocusedChat(EPIC_ID, "bot-first"));

    expect(result.current.sendTo?.chatId).toBe("bot-first");
  });

  it("skips a last used chat on another computer when the source is a terminal", () => {
    const { result } = renderRecipients(
      [FIRST_BOT, REMOTE_BOT, SECOND_BOT],
      HERE,
    );
    openInView(["bot-second"]);

    act(() => recordFocusedChat(EPIC_ID, "bot-remote"));

    expect(result.current.sendTo?.chatId).toBe("bot-second");
    expect(
      result.current.recipients.find((entry) => entry.chatId === "bot-remote")
        ?.canReceive,
    ).toBe(false);
  });

  it("names the first bot that can receive when the first bot cannot", () => {
    const { result } = renderRecipients([REMOTE_BOT, FIRST_BOT], HERE);

    expect(result.current.sendTo?.chatId).toBe("bot-first");
  });

  it("names nobody when no bot can receive", () => {
    const { result } = renderRecipients([REMOTE_BOT], HERE);

    expect(result.current.sendTo).toBeNull();
    expect(result.current.recipients).toHaveLength(1);
  });

  it("lets the same last used chat receive an artifact on any computer", () => {
    const { result } = renderRecipients([FIRST_BOT, REMOTE_BOT], null);

    act(() => recordFocusedChat(EPIC_ID, "bot-remote"));

    expect(result.current.sendTo?.chatId).toBe("bot-remote");
  });

  it("never lists a teammate's bot, nor names it though it was used last or is open in the view", () => {
    const { result } = renderRecipients(
      [TEAMMATES_BOT, FIRST_BOT, SECOND_BOT],
      null,
    );
    openInView(["bot-teammates"]);

    act(() => recordFocusedChat(EPIC_ID, "bot-teammates"));

    expect(result.current.recipients.map((entry) => entry.chatId)).toEqual([
      "bot-first",
      "bot-second",
    ]);
    expect(result.current.sendTo?.chatId).toBe("bot-first");
  });

  it("drops a bot while another owner's tab holds its address in the task", () => {
    const mine = bot("bot-mine", { hostId: HERE, userId: "me" });
    const { result } = renderRecipients([mine, SECOND_BOT], null);
    const listed = (): string[] =>
      result.current.recipients.map((entry) => entry.chatId);
    const canvas = useEpicCanvasStore.getState();
    let tabId = "";
    act(() => {
      tabId = canvas.openEpicTab(EPIC_ID, "Task");
    });
    expect(listed()).toContain("bot-mine");

    act(() => {
      canvas.openBotsPaneTileInTab(tabId, {
        id: "bot-mine",
        instanceId: "their-tab",
        type: "chat",
        name: "Another owner's",
        hostId: HERE,
        ownerUserId: "someone-else",
      });
    });
    expect(listed()).toEqual(["bot-second"]);

    act(() => {
      const [pane] = collectPanes(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null,
      );
      canvas.closeCanvasTab(tabId, pane.id, "their-tab");
    });
    expect(listed()).toContain("bot-mine");
  });

  it("drops a bot while a tab that names nobody shows another owner's chat at its address", () => {
    onTestFinished(() => {
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    const mine = bot("bot-mine", { hostId: HERE, userId: "me" });
    const { result } = renderRecipients([mine, SECOND_BOT], null);
    const listed = (): string[] =>
      result.current.recipients.map((entry) => entry.chatId);
    const unnamed: EpicCanvasTileRef = {
      id: "bot-mine",
      instanceId: "unnamed",
      type: "chat",
      name: "Another owner's",
      hostId: HERE,
    };
    act(() => {
      const canvas = useEpicCanvasStore.getState();
      canvas.openBotsPaneTileInTab(
        canvas.openEpicTab(EPIC_ID, "Task"),
        unnamed,
      );
    });
    expect(listed()).toContain("bot-mine");

    const shown = showChatTabAs(EPIC_ID, unnamed, "someone-else");
    expect(listed()).toEqual(["bot-second"]);

    act(() => shown.unmount());
    expect(listed()).toContain("bot-mine");
  });
});
