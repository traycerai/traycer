import { describe, expect, it } from "vitest";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import {
  buildChatFindRows,
  chatFindConnectorLineUnitId,
} from "@/components/chat/chat-find";
// Decodes any persisted block through the live schema and the real mapper.
import {
  renderCompactionBlock as renderBlock,
  renderedCompactionMessages as renderedBlockMessages,
} from "@/stores/chats/__tests__/rendered-compaction-fixture";
import type { ChatMessage } from "@/stores/composer/chat-store";

const LINE: ConnectorLine = {
  kind: "changed",
  provider: "sentry",
  outcome: "done",
  line: "Resolved CHECKOUT-42 in Sentry",
  url: "https://sentry.io/issues/42",
  always: null,
};

function toolCall(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "tool-resolve",
    status: "completed",
    timestamp: 3000,
    startedAt: 2000,
    endedAt: 3000,
    toolName: "mcp__sentry__update_issue",
    inputSummary: null,
    inputDetail: null,
    error: null,
    ...fields,
  };
}

function approval(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "approval",
    blockId: "approval-resolve",
    status: "completed",
    timestamp: 3000,
    toolName: "mcp__sentry__update_issue",
    description: "Resolve the issue",
    inputSummary: "CHECKOUT-42",
    inputDetail: null,
    decision: null,
    ...fields,
  };
}

function linesOf(messages: ReadonlyArray<ChatMessage>) {
  return messages
    .flatMap((message) => message.segments)
    .map((segment) =>
      segment.kind === "tool" || segment.kind === "approval"
        ? segment.connectorLine
        : undefined,
    );
}

function activityKinds(messages: ReadonlyArray<ChatMessage>) {
  return buildChatActivityTimeline(messages[0].segments, {
    turnState: "complete",
    promotedToolBlockIds: new Set(),
    hideReasoning: false,
  }).map((item) => item.kind);
}

describe("a connector's line, projected from the host's block", () => {
  it.each([
    { on: "a tool call", block: toolCall, kind: "tool" },
    { on: "an approval", block: approval, kind: "approval" },
  ])("lands on $on", ({ block, kind }) => {
    const messages = renderedBlockMessages(block({ connectorLine: LINE }));

    expect(messages[0].segments).toMatchObject([{ kind, connectorLine: LINE }]);
  });

  it.each([
    { on: "a tool call", block: toolCall },
    { on: "an approval", block: approval },
  ])("shows up on $on already projected without one", ({ block }) => {
    const view = renderBlock(block({}));
    expect(linesOf(view.result.current)).toEqual([undefined]);

    view.rerender(block({ connectorLine: LINE }));

    expect(linesOf(view.result.current)).toEqual([LINE]);
  });

  it("keeps the call out of the activity group", () => {
    expect(activityKinds(renderedBlockMessages(toolCall({})))).not.toEqual([
      "segment",
    ]);
    expect(
      activityKinds(renderedBlockMessages(toolCall({ connectorLine: LINE }))),
    ).toEqual(["segment"]);
  });

  it("is found in the Detailed view's chat find", () => {
    const messages = renderedBlockMessages(toolCall({ connectorLine: LINE }));

    const units = buildChatFindRows(
      messages,
      "connector-find-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    ).flatMap((row) => row.units);

    expect(units).toContainEqual(
      expect.objectContaining({
        unitId: chatFindConnectorLineUnitId(messages[0].segments[0].id),
        text: LINE.line,
      }),
    );
  });
});
