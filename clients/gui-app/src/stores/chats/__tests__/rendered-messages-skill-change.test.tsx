import { describe, expect, it } from "vitest";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import { buildChatFindRows } from "@/components/chat/chat-find";
// Decodes any persisted block through the live schema and the real mapper.
import { renderedCompactionMessages as renderedBlockMessages } from "@/stores/chats/__tests__/rendered-compaction-fixture";

const STAMP: ToolCallSkillChange = {
  operation: "update",
  environmentId: "env-1",
  skillId: "skill-1",
  version: "v2",
  name: "release-notes",
  waiting: false,
};

const SKILL_TOOLS = [
  "traycer_save_skill",
  "traycer_delete_skill",
  "traycer_restore_skill",
  "traycer_reconcile_skill",
];

const SPELLINGS: ReadonlyArray<(tool: string) => string> = [
  (tool) => tool,
  (tool) => `mcp__traycer_a2a__${tool}`,
  (tool) => `traycer_a2a/${tool}`,
  (tool) => `traycer_a2a.${tool}`,
  (tool) => `traycer_a2a_${tool}`,
  (tool) => `traycer_a2a__${tool}`,
];

function toolCall(
  toolName: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "tool-skill",
    status: "completed",
    timestamp: 3000,
    startedAt: 2000,
    endedAt: 3000,
    toolName,
    inputSummary: null,
    inputDetail: null,
    error: null,
    ...fields,
  };
}

function segmentsOf(block: Record<string, unknown>) {
  return renderedBlockMessages(block).flatMap((message) => message.segments);
}

describe("a skill change, projected from the host's block", () => {
  it("is a tool segment carrying the stamp that stands out of the activity group", () => {
    const messages = renderedBlockMessages(
      toolCall("traycer_save_skill", { skillChange: STAMP }),
    );

    expect(messages[0].segments).toMatchObject([
      { kind: "tool", skillChange: STAMP },
    ]);
    expect(
      buildChatActivityTimeline(messages[0].segments, {
        turnState: "complete",
        promotedToolBlockIds: new Set(),
        hideReasoning: false,
      }).map((item) => item.kind),
    ).toEqual(["segment"]);
  });

  it("draws nothing for an agent's own call of a skill tool, however the harness spells it or it ended, and still draws any other tool", () => {
    const endings = [
      { ending: "completed", fields: {} },
      {
        ending: "errored",
        fields: { status: "errored", error: "This skill is frozen." },
      },
    ];
    for (const tool of SKILL_TOOLS) {
      for (const spell of SPELLINGS) {
        for (const { ending, fields } of endings) {
          const toolName = spell(tool);
          expect(
            segmentsOf(toolCall(toolName, fields)),
            `${toolName} ${ending}`,
          ).toEqual([]);
        }
      }
    }

    expect(segmentsOf(toolCall("traycer_list_skills", {}))).toMatchObject([
      { kind: "tool", toolName: "traycer_list_skills" },
    ]);
  });

  it("is found in chat find by the skill's name", () => {
    const messages = renderedBlockMessages(
      toolCall("traycer_save_skill", { skillChange: STAMP }),
    );

    const findText = buildChatFindRows(messages, "skill-find-tile", new Set(), {
      hideReasoning: false,
      queuePauseReasonProtocolSupported: null,
      splitLongTurns: true,
      drawnReplyQuote: null,
      isBotConversationRow: () => false,
    }).flatMap((row) => row.units.map((unit) => unit.text));

    expect(findText.join("\n")).toContain("release-notes");
  });
});
