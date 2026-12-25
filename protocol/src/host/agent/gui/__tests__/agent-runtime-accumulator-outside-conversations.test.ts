import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type { ContentBlock } from "@traycer/protocol/persistence/epic/schemas";
import { STAMPS } from "./outside-conversations-fixtures";

const STARTED = runtimeEventSchema.parse({
  type: "tool_call.started",
  blockId: "post-1",
  timestamp: 1,
  toolName: "traycer_post",
});

function complete(
  blocks: ContentBlock[],
  stamps: Record<string, unknown>,
): ContentBlock {
  const [block] = accumulateEvent(
    blocks,
    runtimeEventSchema.parse({
      type: "tool_call.completed",
      blockId: "post-1",
      timestamp: 2,
      toolName: "traycer_post",
      agentMessageSend: null,
      imageResults: [],
      ...stamps,
    }),
  );
  return block;
}

describe.each([
  { seen: "from its start", prior: () => accumulateEvent([], STARTED) },
  { seen: "first at its completion", prior: (): ContentBlock[] => [] },
])("accumulating a call seen $seen", ({ prior }) => {
  it("leaves the three stamps of its completion on the block", () => {
    expect(complete(prior(), STAMPS)).toMatchObject(STAMPS);
  });

  it("adds none of the keys without them", () => {
    const block = complete(prior(), {});

    for (const key of Object.keys(STAMPS)) {
      expect(Object.hasOwn(block, key)).toBe(false);
    }
  });
});
