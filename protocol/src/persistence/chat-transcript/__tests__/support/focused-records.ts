import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/** Real records for the focused-view tests, built through the schemas. */

export type Block = Record<string, unknown>;

let blockSeq = 0;

export function resetBlockSeq(): void {
  blockSeq = 0;
}

function blockBase(type: string, extra: Block): Block {
  blockSeq += 1;
  return {
    blockId: `b-${blockSeq}`,
    status: "completed",
    timestamp: 1,
    type,
    ...extra,
  };
}

export function parseBlock(raw: Block): OpenContentBlock {
  return contentBlockSchema.parse(raw);
}

export const text = (extra: Block): Block =>
  blockBase("text", { text: "words", providerNotice: null, ...extra });

export const toolCall = (extra: Block): Block =>
  blockBase("tool_call", { toolName: "Read", error: null, ...extra });

export const subagent = (extra: Block): Block =>
  blockBase("subagent", {
    name: "helper",
    task: "look into it",
    progressUpdates: [],
    result: null,
    ...extra,
  });

export const steer = (extra: Block): Block =>
  blockBase("steer", {
    queueItemId: "q-1",
    messageId: "m-gone",
    content: { type: "doc" },
    mode: "safe_point",
    sender: null,
    ...extra,
  });
