import { describe, expect, it } from "vitest";
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import { buildChatFindRows } from "@/components/chat/chat-find";
// Decodes any persisted block through the live schema and the real mapper.
import { renderedCompactionMessages as renderedBlockMessages } from "@/stores/chats/__tests__/rendered-compaction-fixture";

const STAMP: ToolCallSandboxCreated = {
  sandboxId: "sbx-projected",
  hostId: "host-projected",
  name: "projected-box",
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
};

function createCall(
  sandbox: ToolCallSandboxCreated | null,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "tool-create",
    status: "completed",
    timestamp: 3000,
    startedAt: 2000,
    endedAt: 3000,
    toolName: "traycer_sandbox_create",
    inputSummary: "projected-box",
    inputDetail: null,
    error: null,
    sandbox,
  };
}

function projected(sandbox: ToolCallSandboxCreated | null) {
  const messages = renderedBlockMessages(createCall(sandbox));
  return {
    segment: messages[0].segments[0],
    timelineKinds: buildChatActivityTimeline(messages[0].segments, {
      turnState: "complete",
      promotedToolBlockIds: new Set(),
      hideReasoning: false,
    }).map((item) => item.kind),
    findText: buildChatFindRows(messages, "sandbox-find-tile", new Set(), {
      hideReasoning: false,
      queuePauseReasonProtocolSupported: null,
      splitLongTurns: true,
      drawnReplyQuote: null,
      isBotConversationRow: () => false,
    }).flatMap((row) => row.units.map((unit) => unit.text)),
  };
}

describe("a tool call that created a sandbox, projected from its block", () => {
  it("carries the stamp, leaves the activity group and gives find no text, unlike an unstamped call", () => {
    const stamped = projected(STAMP);
    const unstamped = projected(null);

    expect(stamped.segment).toMatchObject({ kind: "tool", sandbox: STAMP });
    expect(stamped.timelineKinds).toEqual(["sandbox_group"]);
    expect(stamped.findText).toEqual([]);
    expect(unstamped.segment).not.toHaveProperty("sandbox");
    expect(unstamped.timelineKinds).toEqual(["activity_group"]);
    expect(unstamped.findText.join("\n")).toContain("projected-box");
  });
});
