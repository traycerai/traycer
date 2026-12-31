import { beforeEach, describe, expect, it } from "vitest";
import { RETRY_IN_PROGRESS_ERROR_CODE } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { placeArtifactCards } from "@traycer/protocol/persistence/chat-transcript/focused-placement";
import { focusedTurnSlices } from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  artifactOperation,
  errorBlock,
  eventOf,
  INPUT_REQUEST_STAMP,
  parseBlock,
  resetBlockSeq,
  sendToPerson,
  text,
  subagent,
  toolCall,
} from "./support/focused-records";

beforeEach(() => {
  resetBlockSeq();
});

describe("placeArtifactCards", () => {
  it("moves a late HTML create and canvas update after the tool that wrote them, and leaves a delete unmoved", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "tool-1", startedAt: 1, timestamp: 1 })),
      parseBlock(
        sendToPerson({ blockId: "send-1", startedAt: 10, timestamp: 10 }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "html-create",
          kind: "html",
          operation: "create",
          timestamp: 4,
        }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "canvas-update",
          kind: "canvas",
          operation: "update",
          timestamp: 5,
        }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "html-delete",
          kind: "html",
          operation: "delete",
          timestamp: 2,
        }),
      ),
    ];

    expect(
      placeArtifactCards(blocks).ordered.map((block) => block.blockId),
    ).toEqual([
      "tool-1",
      "html-create",
      "canvas-update",
      "send-1",
      "html-delete",
    ]);
  });

  it("anchors on a tool's startedAt rather than its completion timestamp", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "tool-1", startedAt: 1, timestamp: 20 })),
      parseBlock(
        sendToPerson({ blockId: "send-1", startedAt: 10, timestamp: 10 }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "html-create",
          kind: "html",
          operation: "create",
          timestamp: 4,
        }),
      ),
    ];

    expect(
      placeArtifactCards(blocks).ordered.map((block) => block.blockId),
    ).toEqual(["tool-1", "html-create", "send-1"]);
  });

  it("anchors on a subagent's startedAt rather than its completion timestamp", () => {
    const blocks = [
      parseBlock(subagent({ blockId: "sub-1", startedAt: 1, timestamp: 20 })),
      parseBlock(
        sendToPerson({ blockId: "send-1", startedAt: 10, timestamp: 10 }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "html-create",
          kind: "html",
          operation: "create",
          timestamp: 4,
        }),
      ),
    ];

    expect(
      placeArtifactCards(blocks).ordered.map((block) => block.blockId),
    ).toEqual(["sub-1", "html-create", "send-1"]);
  });

  it("keeps two consecutive legacy sweep cards in their original order after closing text", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "tool-1", startedAt: 2, timestamp: 2 })),
      parseBlock(
        text({ blockId: "closing-text", text: "done", timestamp: 10 }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "artifact-create-sweep:1",
          kind: "html",
          operation: "create",
          timestamp: 15,
        }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "artifact-create-sweep:2",
          kind: "html",
          operation: "create",
          timestamp: 16,
        }),
      ),
    ];

    expect(
      placeArtifactCards(blocks).ordered.map((block) => block.blockId),
    ).toEqual([
      "tool-1",
      "artifact-create-sweep:1",
      "artifact-create-sweep:2",
      "closing-text",
    ]);
  });

  it("places a legacy artifact-create-sweep card after the last activity rather than after closing text", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "tool-1", startedAt: 2, timestamp: 2 })),
      parseBlock(
        text({ blockId: "closing-text", text: "done", timestamp: 10 }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "artifact-create-sweep:1",
          kind: "html",
          operation: "create",
          timestamp: 15,
        }),
      ),
    ];

    expect(
      placeArtifactCards(blocks).ordered.map((block) => block.blockId),
    ).toEqual(["tool-1", "artifact-create-sweep:1", "closing-text"]);
  });

  it("places an unanchored card before the closing text, or at the end when there is no text", () => {
    const withClosingText = [
      parseBlock(toolCall({ blockId: "tool-1", startedAt: 5, timestamp: 5 })),
      parseBlock(text({ blockId: "closing", text: "done", timestamp: 10 })),
      parseBlock(
        artifactOperation({
          blockId: "early-card",
          kind: "html",
          operation: "create",
          timestamp: 1,
        }),
      ),
    ];
    expect(
      placeArtifactCards(withClosingText).ordered.map((block) => block.blockId),
    ).toEqual(["tool-1", "early-card", "closing"]);

    const withoutText = [
      parseBlock(toolCall({ blockId: "tool-1", startedAt: 5, timestamp: 5 })),
      parseBlock(
        artifactOperation({
          blockId: "early-card",
          kind: "html",
          operation: "create",
          timestamp: 1,
        }),
      ),
    ];
    expect(
      placeArtifactCards(withoutText).ordered.map((block) => block.blockId),
    ).toEqual(["tool-1", "early-card"]);
  });

  it("names the blocks its cards were placed by, and none for a card placed at the end", () => {
    const tool = parseBlock(
      toolCall({ blockId: "tool-1", startedAt: 5, timestamp: 5 }),
    );
    const closing = parseBlock(
      text({ blockId: "closing", text: "done", timestamp: 10 }),
    );
    const card = (blockId: string, timestamp: number): OpenContentBlock =>
      parseBlock(
        artifactOperation({
          blockId,
          kind: "html",
          operation: "create",
          timestamp,
        }),
      );

    expect(
      placeArtifactCards([tool, closing, card("after-tool", 6)]).anchorIds,
    ).toEqual(["tool-1"]);
    expect(
      placeArtifactCards([tool, closing, card("before-text", 1)]).anchorIds,
    ).toEqual(["closing"]);
    expect(placeArtifactCards([tool, card("at-end", 1)]).anchorIds).toEqual([]);
  });
});

describe("focusedTurnSlices artifact placement", () => {
  it("orders top-level segments as A, artifact, Q for send A(1), answered request Q(10), and late HTML create(4)", () => {
    const blocks = [
      parseBlock(sendToPerson({ blockId: "A", startedAt: 1, timestamp: 1 })),
      parseBlock(
        toolCall({
          blockId: "Q",
          toolName: "Ask",
          startedAt: 10,
          timestamp: 10,
          request: {
            ...INPUT_REQUEST_STAMP,
            settlement: {
              outcome: "answered",
              at: 11,
              by: "owner",
              answers: [],
              note: null,
            },
          },
        }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "artifact",
          kind: "html",
          operation: "create",
          timestamp: 4,
        }),
      ),
    ];
    const blocksById = new Map<string, OpenContentBlock>(
      blocks.map((block) => [block.blockId, block]),
    );
    const models = focusedTurnSlices({
      slices: [
        {
          chunkIndex: 0,
          split: false,
          blockIds: blocks.map((block) => block.blockId),
        },
      ],
      blocksById,
      harnessId: "claude",
      events: [],
    });
    if (models === "unknown") throw new Error("expected slice models");
    expect(models.get(0)?.segments.map((segment) => segment.id)).toEqual([
      "A",
      "artifact",
      "Q",
    ]);
  });

  it("ignores a hidden Codex retry error when placing an artifact card in a finished turn", () => {
    const blocks = [
      parseBlock(sendToPerson({ blockId: "A", startedAt: 1, timestamp: 1 })),
      parseBlock(
        errorBlock({
          blockId: "retry-hidden",
          code: RETRY_IN_PROGRESS_ERROR_CODE,
          message: "Reconnecting 1/3",
          timestamp: 3,
        }),
      ),
      parseBlock(
        toolCall({
          blockId: "Q",
          toolName: "Ask",
          startedAt: 10,
          timestamp: 10,
          request: {
            ...INPUT_REQUEST_STAMP,
            settlement: {
              outcome: "answered",
              at: 11,
              by: "owner",
              answers: [],
              note: null,
            },
          },
        }),
      ),
      parseBlock(
        artifactOperation({
          blockId: "artifact",
          kind: "html",
          operation: "create",
          timestamp: 4,
        }),
      ),
    ];
    const blocksById = new Map<string, OpenContentBlock>(
      blocks.map((block) => [block.blockId, block]),
    );
    const completed = eventOf("turn.completed", {
      eventId: "e-done",
      turnId: "t-1",
      timestamp: 20,
    });
    const models = focusedTurnSlices({
      slices: [
        {
          chunkIndex: 0,
          split: false,
          blockIds: blocks.map((block) => block.blockId),
        },
      ],
      blocksById,
      harnessId: "codex",
      events: [completed],
    });
    if (models === "unknown") throw new Error("expected slice models");
    expect(models.get(0)?.segments.map((segment) => segment.id)).toEqual([
      "A",
      "artifact",
      "Q",
    ]);
  });
});
