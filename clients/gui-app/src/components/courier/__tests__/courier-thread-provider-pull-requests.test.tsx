import { use, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  CourierPullRequestCardsContext,
  type CourierPullRequestCards,
} from "@/components/courier/courier-thread-context";
import { CourierThreadProvider } from "@/components/courier/courier-thread-provider";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type {
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/**
 * Where the real provider places a bot chat's pull request card, over rows
 * projected by the real bot-view projection: never only where the agent's own
 * prose was drawn.
 */

const PULL_REQUEST: PrLightItem = {
  githubHost: "github.com",
  base: { owner: "acme", repo: "app", prNumber: 42 },
  prUrl: "https://github.com/acme/app/pull/42",
  state: "open",
  liveness: "live",
  observedAt: 1_000,
  isDraft: false,
  title: "Add the thing",
  baseRefName: "main",
  headRefName: "feature/thing",
  additions: 10,
  deletions: 2,
  checksRollup: null,
  reviewDecision: null,
  commentCount: 0,
  updatedAt: null,
  repoIdentifier: { owner: "acme", repo: "app" },
  repoRole: "superproject",
  linkGroupKey: null,
  owners: [],
};

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [PULL_REQUEST],
}));

afterEach(() => {
  cleanup();
});

function tool(input: {
  readonly id: string;
  readonly toolName: string;
  readonly command: string | null;
  readonly send: string | null;
}): ToolSegment {
  return {
    id: input.id,
    kind: "tool",
    toolName: input.toolName,
    inputSummary: input.command,
    inputDetail:
      input.command === null
        ? null
        : { kind: "command", command: input.command },
    taskTodoItems: null,
    error: null,
    agentMessageSend:
      input.send === null
        ? null
        : {
            receiverAgentId: COURIER_PERSON_RECIPIENT,
            message: input.send,
            responseId: `${input.id}-response`,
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
}

const OPEN_PR = tool({
  id: "open-pr",
  toolName: "Bash",
  command: "gh pr create --fill",
  send: null,
});

const PROSE: MessageSegment = {
  id: "prose",
  kind: "text",
  markdown: "Opened the pull request.",
  isStreaming: false,
};

function turn(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<ChatMessage> {
  return [
    { ...makeMessage(0, "user"), content: "open a PR" },
    { ...makeMessage(1, "assistant"), segments: [...segments], completedAt: 2 },
  ];
}

/** The placement the provider hands the rows, for `sourceRows`. */
function placementFor(
  sourceRows: ReadonlyArray<ChatMessage>,
): CourierPullRequestCards | null {
  let seen: CourierPullRequestCards | null = null;
  function Probe(): ReactNode {
    seen = use(CourierPullRequestCardsContext);
    return null;
  }
  const projected = projectCourierTranscript({
    messages: sourceRows,
    judgingApprovalIds: new Set(),
  });
  render(
    <CourierThreadProvider
      rows={transcriptListRows({
        window: null,
        rendered: projected,
        splitLongTurns: true,
      })}
      sourceRows={sourceRows}
      epicId="task"
      hostId="host"
      chatId="bot"
    >
      <Probe />
    </CourierThreadProvider>,
  );
  return seen;
}

function cardsBy(
  cards: CourierPullRequestCards | null,
): ReadonlyArray<readonly [string, string, number]> {
  if (cards === null) return [];
  return [
    ...[...cards.byBubble].map(
      ([key, prs]) => ["bubble", key, prs.length] as const,
    ),
    ...[...cards.byMessageId].map(
      ([key, prs]) => ["row", key, prs.length] as const,
    ),
  ];
}

describe("a bot chat's pull request card", () => {
  it("still shows for a turn that opened it and ended on prose the bot view does not draw, after the person's message", () => {
    const rows = turn([OPEN_PR, PROSE]);
    expect(
      projectCourierTranscript({
        messages: rows,
        judgingApprovalIds: new Set(),
      }).map((row) => row.role),
    ).toEqual(["user"]);
    expect(cardsBy(placementFor(rows))).toEqual([["row", rows[0].id, 1]]);
  });

  it("still follows the bot's send that reports it", () => {
    const rows = turn([
      OPEN_PR,
      PROSE,
      tool({
        id: "send",
        toolName: "mcp__traycer_a2a__traycer_send_message",
        command: null,
        send: "The pull request is up.",
      }),
    ]);
    expect(cardsBy(placementFor(rows))).toEqual([
      ["bubble", `${rows[1].id}:send`, 1],
    ]);
  });
});
