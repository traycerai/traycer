import { describe, expect, it } from "vitest";
// Decodes any persisted block through the live schema and the real mapper.
import { renderedCompactionMessages as renderedBlockMessages } from "@/stores/chats/__tests__/rendered-compaction-fixture";

const HASH = "08b340fc1f5faf0c9820c2e6";

/** An agent's call of `toolName`, as the host persists it, holding one `id` field. */
function toolCallWithId(toolName: string, id: string): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "tool-skill",
    status: "completed",
    timestamp: 3000,
    startedAt: 2000,
    endedAt: 3000,
    toolName,
    inputSummary: null,
    inputDetail: {
      kind: "fields",
      entries: [{ key: "id", label: "Id", value: id }],
    },
    error: null,
  };
}

function segmentsOf(block: Record<string, unknown>) {
  return renderedBlockMessages(block).flatMap((message) => message.segments);
}

describe("an OpenCode skill call, projected from the host's block", () => {
  it.each([
    ["an environment skill", "traycer__env__env-only", "env-only"],
    ["a task's skill", `traycer__task__${HASH}__ship-it`, "ship-it"],
    [
      "a bot's skill",
      `traycer__bot__${HASH}__changelog-keeper`,
      "changelog-keeper",
    ],
  ])(
    "names %s by its plain name, as the row's line and in its field",
    (_title, id, name) => {
      expect(segmentsOf(toolCallWithId("skill", id))).toMatchObject([
        {
          kind: "tool",
          toolName: "skill",
          inputSummary: name,
          inputDetail: {
            kind: "fields",
            entries: [{ key: "id", label: "Id", value: name }],
          },
        },
      ]);
    },
  );

  it.each([
    ["a skill that is not Traycer's", "skill", "browser"],
    [
      "another tool holding a Traycer skill's id",
      "traycer_list_skills",
      "traycer__env__x",
    ],
    [
      "an id whose 24-character hash is not hex",
      "skill",
      `traycer__bot__${"Z".repeat(24)}__x`,
    ],
  ])("leaves %s as the host recorded it", (_title, toolName, id) => {
    expect(segmentsOf(toolCallWithId(toolName, id))).toMatchObject([
      {
        kind: "tool",
        toolName,
        inputSummary: null,
        inputDetail: {
          kind: "fields",
          entries: [{ key: "id", label: "Id", value: id }],
        },
      },
    ]);
  });
});
