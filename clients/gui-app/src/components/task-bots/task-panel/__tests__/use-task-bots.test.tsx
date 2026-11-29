/**
 * The panel's bot line, read through `useOpenTaskBots` over a real open-epic
 * session and the real host notification feed: a bot that stopped on an error
 * and later ran again on its own reads as Stopped only until that turn
 * completes.
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { HostNotificationEntryV23 } from "@traycer/protocol/host/notifications/contracts";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  holdChatSession,
  pendingApproval,
} from "@/stores/chats/test-support/held-chat-session";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { botStateLine } from "../task-thread-state";
import { useOpenTaskBots } from "../use-task-bots";

const EPIC_ID = "epic-bots";
const CHAT_ID = "c-bot";

function stoppedEntry(input: {
  readonly id: string;
  readonly updatedAt: number;
  readonly severity: "failure" | "done";
  readonly outcome: "errored" | "completed";
  readonly readAt: number | null;
  readonly automaticRecovery: boolean;
}): HostNotificationEntryV23 {
  return {
    id: input.id,
    updatedAt: input.updatedAt,
    readAt: input.readAt,
    kind: "agent.stopped",
    sourceRef: null,
    severity: input.severity,
    outcome: input.outcome,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    payload: {
      kind: "chat",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      agentName: "Builder",
      taskTitle: "Task",
      outcome: input.outcome,
      ...(input.automaticRecovery ? { automaticRecovery: true as const } : {}),
    },
  };
}

const FAILURE = stoppedEntry({
  id: `agent.failed:${CHAT_ID}:1`,
  updatedAt: 10,
  severity: "failure",
  outcome: "errored",
  readAt: null,
  automaticRecovery: false,
});

/** The row the host files for a completed turn the bot ran without the person. */
const RECOVERY = stoppedEntry({
  id: `agent.recovered:${CHAT_ID}`,
  updatedAt: 20,
  severity: "done",
  outcome: "completed",
  readAt: 20,
  automaticRecovery: true,
});

function approvalEntry(approvalId: string): HostNotificationEntryV23 {
  return {
    id: approvalId,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: approvalId,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    payload: {
      kind: "approval",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatTitle: "Builder",
      taskTitle: "Task",
      approvalId,
    },
  };
}

function seedFeed(entries: ReadonlyArray<HostNotificationEntryV23>): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [...entries], nextCursor: null },
      summary: {
        unreadCount: entries.filter((entry) => entry.readAt === null).length,
        attentionCount: 0,
      },
    });
  });
}

function renderBots(): { readonly panelLine: () => string } {
  warmEpic(EPIC_ID, [
    chatProjection(CHAT_ID, {
      title: "Builder",
      parentId: null,
      creatorOrigin: "person",
      updatedAt: 1,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  const { result } = renderHook(() => useOpenTaskBots(EPIC_ID), {
    wrapper: Session,
  });
  return {
    panelLine: () => {
      const bot = result.current.find(
        (candidate) => candidate.chat.id === CHAT_ID,
      );
      if (bot === undefined) throw new Error(`${CHAT_ID} is not a bot`);
      return botStateLine(
        bot.state,
        bot.chat,
        useThreadReadStore.getState(),
        Date.now(),
      );
    },
  };
}

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
});

describe("the panel's bot line", () => {
  it("a bot whose failed turn was followed by a completed turn it ran on its own no longer reads Stopped", () => {
    const { panelLine } = renderBots();

    seedFeed([FAILURE]);
    expect(panelLine()).toMatch(/^Stopped/);

    seedFeed([FAILURE, RECOVERY]);
    expect(panelLine()).not.toMatch(/^Stopped/);
  });

  it("a bot whose live session holds a pending approval reads Needs you with no notification", () => {
    const { panelLine } = renderBots();

    holdChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      connectionStatus: "open",
      pendingApprovals: [pendingApproval("approval-1")],
    });

    expect(panelLine()).toMatch(/^Needs you/);
  });

  it("a bot whose approval was answered elsewhere stops reading Needs you once its live session holds none", () => {
    const { panelLine } = renderBots();
    seedFeed([approvalEntry("approval-1")]);
    expect(panelLine()).toMatch(/^Needs you/);

    holdChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      connectionStatus: "open",
      pendingApprovals: [],
    });

    expect(panelLine()).not.toMatch(/^Needs you/);
  });
});
