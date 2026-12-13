import { beforeEach, describe, expect, it } from "vitest";
import { RETRY_IN_PROGRESS_ERROR_CODE } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { sliceSegmentsOf } from "@traycer/protocol/persistence/chat-transcript/focused-segments";
import {
  errorBlock,
  fileChange,
  parseBlock,
  PERMISSION_REQUEST_STAMP,
  planBlock,
  reasoning,
  RECEIPT_PROVIDER_NOTICE,
  resetBlockSeq,
  steer,
  subagent,
  text,
  toolCall,
} from "./support/focused-records";

beforeEach(() => {
  resetBlockSeq();
});

describe("sliceSegmentsOf", () => {
  it("drops empty text, empty reasoning, non-renderable subagent, content-less plan, and steer blocks", () => {
    const blocks = [
      parseBlock(text({ blockId: "empty-text", text: "" })),
      parseBlock(reasoning({ blockId: "empty-reasoning", content: "" })),
      parseBlock(
        subagent({ blockId: "pseudo-sub", task: null, progressUpdates: [] }),
      ),
      parseBlock(planBlock({ blockId: "empty-plan" })),
      parseBlock(steer({ blockId: "steer-1" })),
    ];
    expect(sliceSegmentsOf(blocks, "claude", true)).toEqual([]);
  });

  it("maps a text block carrying providerNotice to provider_notice even when text is empty", () => {
    const blocks = [
      parseBlock(
        text({
          blockId: "notice-1",
          text: "",
          providerNotice: RECEIPT_PROVIDER_NOTICE,
        }),
      ),
    ];
    const segments = sliceSegmentsOf(blocks, "claude", true);
    expect(segments.map((segment) => [segment.id, segment.kind])).toEqual([
      ["notice-1", "provider_notice"],
    ]);
  });

  it("renders a codex retry-in-progress error as provider_notice while running and drops it once ended", () => {
    const blocks = [
      parseBlock(
        errorBlock({
          blockId: "retry-1",
          code: RETRY_IN_PROGRESS_ERROR_CODE,
          message: "Reconnecting 1/3",
        }),
      ),
    ];
    const running = sliceSegmentsOf(blocks, "codex", false);
    expect(running.map((segment) => [segment.id, segment.kind])).toEqual([
      ["retry-1", "provider_notice"],
    ]);
    expect(sliceSegmentsOf(blocks, "codex", true)).toEqual([]);
  });

  it("folds sibling file_change blocks without a request into the approval-prefixed sibling that has one", () => {
    const blocks = [
      parseBlock(
        fileChange({
          blockId: "ap:file-change:0",
          request: PERMISSION_REQUEST_STAMP,
        }),
      ),
      parseBlock(fileChange({ blockId: "ap:file-change:1", request: null })),
      parseBlock(fileChange({ blockId: "other:file-change:0", request: null })),
    ];
    const segments = sliceSegmentsOf(blocks, "claude", true);
    expect(segments.map((segment) => segment.id)).toEqual([
      "ap:file-change:0",
      "other:file-change:0",
    ]);
  });

  it("promotes a tool_call named as parent into a card and keeps children of non-cards top-level", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "tool-parent" })),
      parseBlock(
        text({ blockId: "nested-text", parentBlockId: "tool-parent" }),
      ),
      parseBlock(text({ blockId: "plain-text" })),
      parseBlock(
        text({ blockId: "orphan-child", parentBlockId: "plain-text" }),
      ),
    ];
    const segments = sliceSegmentsOf(blocks, "claude", true);
    expect(segments.map((segment) => [segment.id, segment.kind])).toEqual([
      ["tool-parent", "card"],
      ["plain-text", "text"],
      ["orphan-child", "text"],
    ]);
    expect(
      segments[0]?.children.map((child) => [child.id, child.kind]),
    ).toEqual([["nested-text", "text"]]);
  });

  it("never nests image_generation tool calls inside a card", () => {
    const blocks = [
      parseBlock(subagent({ blockId: "card-1" })),
      parseBlock(
        toolCall({
          blockId: "img-1",
          toolName: "image_generation",
          parentBlockId: "card-1",
        }),
      ),
    ];
    const segments = sliceSegmentsOf(blocks, "claude", true);
    expect(segments.map((segment) => [segment.id, segment.kind])).toEqual([
      ["card-1", "card"],
      ["img-1", "tool"],
    ]);
    expect(segments[0]?.children).toEqual([]);
  });

  it("drops a subagent's spawnToolCallId at both top level and nested depth", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "spawn-outer", toolName: "Agent" })),
      parseBlock(
        subagent({ blockId: "outer-card", spawnToolCallId: "spawn-outer" }),
      ),
      parseBlock(
        toolCall({
          blockId: "spawn-inner",
          toolName: "Agent",
          parentBlockId: "outer-card",
        }),
      ),
      parseBlock(
        subagent({
          blockId: "inner-card",
          parentBlockId: "outer-card",
          spawnToolCallId: "spawn-inner",
        }),
      ),
      parseBlock(
        toolCall({
          blockId: "kept-nested-tool",
          toolName: "Read",
          parentBlockId: "outer-card",
        }),
      ),
    ];
    const segments = sliceSegmentsOf(blocks, "claude", true);
    expect(segments.map((segment) => segment.id)).toEqual(["outer-card"]);
    expect(segments[0]?.children.map((child) => child.id)).toEqual([
      "inner-card",
      "kept-nested-tool",
    ]);
  });

  it("drops an edit tool call when a top-level file_change id starts with '<toolId>:'", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "edit-1", toolName: "Edit" })),
      parseBlock(fileChange({ blockId: "edit-1:file-change:0" })),
      parseBlock(toolCall({ blockId: "edit-2", toolName: "Edit" })),
    ];
    const segments = sliceSegmentsOf(blocks, "claude", true);
    expect(segments.map((segment) => [segment.id, segment.kind])).toEqual([
      ["edit-1:file-change:0", "file_change"],
      ["edit-2", "tool"],
    ]);
  });
});
