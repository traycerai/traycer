import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import {
  useChatExchangePeers,
  useCourierExchangePeers,
} from "@/components/courier/use-courier-exchange-peers";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import type { ToolSegment } from "@/stores/composer/chat-store";
import type { TeammateTaskBot } from "@/components/task-bots/task-panel/teammate-task-chats";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { EMPTY_CHAT_RECORD_REFS } from "@/stores/epics/open-epic/chat-record-refs";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";

let teammateBots: ReadonlyArray<TeammateTaskBot> = [];
let chatRecordRefs: ChatRecordRefs = EMPTY_CHAT_RECORD_REFS;

afterEach(() => {
  cleanup();
  coolAllEpics();
  teammateBots = [];
  chatRecordRefs = EMPTY_CHAT_RECORD_REFS;
});
const TASK = "exchange-peer-hook-task";
const BOT = "own-bot";
const THREAD = "own-thread";
function setup(
  chatId: string,
  botChatId: string,
  extraChats: ReadonlyArray<ChatProjection>,
) {
  warmEpic(TASK, [
    chatProjection(BOT, {
      chatKind: "bot",
      title: "Own bot",
      userId: "owner-a",
    }),
    chatProjection(THREAD, {
      chatKind: "thread",
      threadOf: BOT,
      title: "Own thread",
      userId: "owner-a",
    }),
    chatProjection("other-bot", { chatKind: "bot", title: "Other bot" }),
    chatProjection("other-thread", {
      chatKind: "thread",
      threadOf: "other-bot",
      title: "Other thread",
    }),
    chatProjection("own-thread-sibling", {
      chatKind: "thread",
      threadOf: BOT,
      title: "Sibling",
    }),
    chatProjection("worker", {
      chatKind: "agent",
      parentId: BOT,
      title: "Worker",
    }),
    chatProjection("moved-thread", {
      chatKind: "thread",
      threadOf: BOT,
      title: "Wrong host",
      hostId: "host-b",
      userId: "owner-a",
    }),
    chatProjection("wrong-owner-thread", {
      chatKind: "thread",
      threadOf: BOT,
      title: "Wrong owner",
      hostId: "host-a",
      userId: "owner-b",
    }),
    ...extraChats,
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(TASK);
  if (handle === null) throw new Error("task missing");
  handle.store.setState({ chatRecordRefs });
  handleHostIds.set(handle, "host-a");
  const scope = {
    taskId: TASK,
    chatId,
    hostId: "host-a",
    botChatId,
    botName: "Own bot",
    botTitle: "Own bot",
    canCreateThread: true,
  };
  const { result } = renderHook(() => useCourierExchangePeers(), {
    wrapper: ({ children }) => (
      <EpicSessionContext value={handle}>
        <CourierChatScopeContext value={scope}>
          <TeammateTaskBotsContext value={teammateBots}>
            {children}
          </TeammateTaskBotsContext>
        </CourierChatScopeContext>
      </EpicSessionContext>
    ),
  });
  return { result, handle };
}

describe("useCourierExchangePeers", () => {
  it("adds and removes a missing-parent team bot when only host qualification changes", () => {
    const { handle, result } = setup(BOT, BOT, [
      chatProjection("team-orphan", {
        userId: "env_team",
        parentId: "missing-parent",
      }),
    ]);
    act(() => {
      handle.store.setState((state) => ({
        chatRecords: state.chats,
        chatRecordListAuthoritative: true,
        hostTransportStatus: "open",
        snapshotLoaded: true,
        accessLost: false,
        permissionRole: "editor",
        chatMigration: {
          ...state.chatMigration,
          result: {
            runId: 0,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            chatCreateReadiness: "ready",
            uncheckedChatIds: [],
            setAsideChatIds: [],
            counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
          },
        },
      }));
    });
    expect(result.current.has("team-orphan")).toBe(false);
    act(() => handle.store.setState({ ordinaryTeamCensusHostId: "host-a" }));
    expect(result.current.get("team-orphan")).toBe("team-orphan");
    act(() => handle.store.setState({ ordinaryTeamCensusHostId: null }));
    expect(result.current.has("team-orphan")).toBe(false);
  });

  it("maps other bots to themselves, their threads to the bot, own threads to themselves, and omits workers and self", () => {
    const peers = setup(BOT, BOT, []).result.current;
    expect(peers.get("other-bot")).toBe("other-bot");
    expect(peers.get("other-thread")).toBe("other-bot");
    expect(peers.get(THREAD)).toBe(THREAD);
    expect(peers.has("worker")).toBe(false);
    expect(peers.has(BOT)).toBe(false);
    expect(peers.get("moved-thread")).toBe("moved-thread");
    expect(peers.has("wrong-owner-thread")).toBe(false);
  });
  it("maps the bot and sibling thread from a thread, and omits the current thread", () => {
    const peers = setup(THREAD, BOT, []).result.current;
    expect(peers.get(BOT)).toBe(BOT);
    expect(peers.get("own-thread-sibling")).toBe("own-thread-sibling");
    expect(peers.has(THREAD)).toBe(false);
  });

  it("omits a bot id recorded under a different owner", () => {
    const shared = chatProjection("shared-bot", {
      chatKind: "bot",
      title: "Local copy",
      userId: "me",
    });
    const sharedThread = chatProjection("shared-thread", {
      chatKind: "thread",
      threadOf: "shared-bot",
      title: "Shared bot thread",
      userId: "me",
    });
    chatRecordRefs = {
      byKey: {
        foreign: {
          chatId: "shared-bot",
          ownerUserId: "other",
          hostId: "host-b",
          ownerEpoch: 0,
          title: "Other owner's bot",
          publicId: null,
          pendingMove: false,
          listedHarnessId: null,
          runSettingsSummary: null,
          deltaSeq: null,
        },
      },
      removedAt: {},
      seq: 0,
      viewerGeneration: 0,
    };
    const ambiguous = setup(BOT, BOT, [shared, sharedThread]).result.current;
    expect(ambiguous.has("shared-bot")).toBe(false);
    expect(ambiguous.has("shared-thread")).toBe(false);
  });

  it("keeps a bot id recorded under my owner", () => {
    const shared = chatProjection("shared-bot", {
      chatKind: "bot",
      title: "Local copy",
      userId: "me",
    });
    const sharedThread = chatProjection("shared-thread", {
      chatKind: "thread",
      threadOf: "shared-bot",
      title: "Shared bot thread",
      userId: "me",
    });
    chatRecordRefs = {
      ...EMPTY_CHAT_RECORD_REFS,
      byKey: {
        local: {
          chatId: "shared-bot",
          ownerUserId: "me",
          hostId: "host-a",
          ownerEpoch: 0,
          title: "Local copy",
          publicId: null,
          pendingMove: false,
          listedHarnessId: null,
          runSettingsSummary: null,
          deltaSeq: null,
        },
      },
    };
    const local = setup(BOT, BOT, [shared, sharedThread]).result.current;
    expect(local.get("shared-bot")).toBe("shared-bot");
    expect(local.get("shared-thread")).toBe("shared-bot");
  });

  it("does not name a local worker that shares an id with a teammate bot", () => {
    teammateBots = [teammateBot("worker-x")];
    const peers = setup(BOT, BOT, [
      chatProjection("worker-x", {
        chatKind: "agent",
        parentId: BOT,
        title: "Worker",
      }),
    ]).result.current;
    expect(peers.has("worker-x")).toBe(false);
    const send: ToolSegment = {
      id: "worker-send",
      kind: "tool",
      toolName: "mcp__traycer_a2a__traycer_send_message",
      inputSummary: null,
      inputDetail: null,
      taskTodoItems: null,
      error: null,
      agentMessageSend: {
        receiverAgentId: "worker-x",
        message: "hello",
        responseId: "worker-response",
        expectReply: false,
      },
      managedCommand: null,
      agentMessageReceipt: null,
      agentMessageDelivery: null,
      botSendReceipt: null,
      status: "completed",
      isStreaming: false,
      endState: null,
      stopped: false,
      progress: null,
      backgroundOutput: null,
      backgroundTask: false,
      imageResults: [],
      artifact: null,
      mcpApp: null,
      feedbackDraft: null,
      startedAt: 1,
      durationMs: null,
      parentId: null,
    };
    const projected = projectCourierTranscript({
      messages: [{ ...makeMessage(1, "assistant"), segments: [send] }],
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    expect(projected).toEqual([]);
  });
});

describe("useChatExchangePeers", () => {
  /** The peers of `chatId` with no conversation scope around the hook. */
  function unscoped(handle: OpenEpicStoreHandle, chatId: string) {
    return renderHook(() => useChatExchangePeers(chatId), {
      wrapper: ({ children }) => (
        <EpicSessionContext value={handle}>
          <TeammateTaskBotsContext value={teammateBots}>
            {children}
          </TeammateTaskBotsContext>
        </EpicSessionContext>
      ),
    }).result.current;
  }

  it.each([
    ["the bot's chat", BOT],
    ["its thread", THREAD],
  ])("answers for %s as the conversation's own hook does", (_case, chatId) => {
    const { result, handle } = setup(chatId, BOT, []);
    expect(result.current.size).toBeGreaterThan(0);
    expect(unscoped(handle, chatId)).toEqual(result.current);
  });

  it("names nobody for a chat the task does not hold", () => {
    const { handle } = setup(BOT, BOT, []);
    expect(unscoped(handle, "elsewhere").size).toBe(0);
  });
});

function teammateBot(chatId: string): TeammateTaskBot {
  const chat: CloudChatSummaryV13 = {
    identity: { taskId: TASK, chatId, ownerUserId: "teammate-owner" },
    ownerHostId: "teammate-host",
    createdAt: 1,
    visibility: "task",
    title: "Teammate title",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind: "bot",
  };
  return { key: `${TASK}:${chatId}`, chat, unlabelled: false, threads: [] };
}
