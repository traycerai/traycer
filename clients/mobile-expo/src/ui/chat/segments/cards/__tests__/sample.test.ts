import { expect, test } from "vitest";
import type { ContentBlock } from "@traycer/protocol/persistence/epic/content-blocks";
import { blockedSample, type CardSample, cardSample } from "../sample";

const now = Date.UTC(2026, 11, 1);

function blocksOf({ history }: CardSample): ReadonlyMap<string, ContentBlock> {
  return new Map(
    history.flatMap((message) =>
      message.role === "assistant"
        ? message.blocks.map((block) => [block.blockId, block] as const)
        : [],
    ),
  );
}

test("each open request is the unsettled stamp of its own block", () => {
  const sample = cardSample(now);
  const blocks = blocksOf(sample);
  const stamps = sample.open.requests.map(({ blockId }) => {
    const block = blocks.get(blockId);
    return block !== undefined && "request" in block ? block.request : null;
  });
  expect(stamps.map((stamp) => stamp?.requestId)).toEqual(
    sample.open.requests.map(({ id }) => id),
  );
  expect(stamps.every((stamp) => stamp?.settlement === null)).toBe(true);
});

test("everything that blocks the turn is a streaming block of its last message", () => {
  const sample = blockedSample(now);
  const last = sample.history.at(-1);
  if (last?.role !== "assistant") throw new Error("No running turn.");
  const { approvals, fileEdits, interviews } = sample.open;
  expect(
    last.blocks
      .filter(({ status }) => status === "streaming")
      .map(({ blockId }) => blockId),
  ).toEqual([
    ...[...approvals, ...fileEdits].map(({ approvalId }) => approvalId),
    ...interviews.map(({ blockId }) => blockId),
  ]);
});
