import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  accumulateEvent,
  accumulateTurnContent,
  createTurnContentState,
} from "../agent-runtime-accumulator";
import {
  interviewResolvedEventSchema,
  steerSubmittedEventSchema,
  toolCallCompletedEventSchema,
  toolCallErroredEventSchema,
  toolCallStartedEventSchema,
  type RuntimeEvent,
} from "../agent-runtime";
import type {
  ContentBlock,
  InterviewAnswer,
  ToolCallManagedCommandRestarted,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  contentBlockSchema,
  interviewBlockSchema,
  type ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { applyInterviewSettlement } from "../interview-settlement";

function makeBlocks(): ContentBlock[] {
  return [];
}

type TextBlock = Extract<ContentBlock, { type: "text" }>;
type ReasoningBlock = Extract<ContentBlock, { type: "reasoning" }>;
type ToolCallBlock = Extract<ContentBlock, { type: "tool_call" }>;
type FileChangeBlock = Extract<ContentBlock, { type: "file_change" }>;
type CommandBlock = Extract<ContentBlock, { type: "command" }>;
type SubAgentBlock = Extract<ContentBlock, { type: "subagent" }>;
type ApprovalBlock = Extract<ContentBlock, { type: "approval" }>;
type TodoBlock = Extract<ContentBlock, { type: "todo" }>;
type PlanBlock = Extract<ContentBlock, { type: "plan" }>;
type ErrorBlock = Extract<ContentBlock, { type: "error" }>;
type CompactionBlock = Extract<ContentBlock, { type: "compaction" }>;
type InterviewBlock = Extract<ContentBlock, { type: "interview" }>;
type SteerBlock = Extract<ContentBlock, { type: "steer" }>;

function expectPlanBlock(block: ContentBlock | undefined): PlanBlock {
  if (block?.type !== "plan") {
    throw new Error("Expected a plan block");
  }
  return block;
}

function expectInterviewBlock(block: ContentBlock | undefined): InterviewBlock {
  if (block?.type !== "interview") {
    throw new Error("Expected an interview block");
  }
  return block;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("accumulateEvent", () => {
  // ── text deltas ──────────────────────────────────────────────

  it("accumulates text deltas into a single TextBlock with concatenated text", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t1",
      timestamp: 1,
      delta: "Hello",
    });
    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t1",
      timestamp: 2,
      delta: " world",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as TextBlock).text).toBe("Hello world");
  });

  it("marks a text block completed without waiting for turn completion", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t1",
      timestamp: 1,
      delta: "Hello",
    });
    blocks = accumulateEvent(blocks, {
      type: "text.completed",
      blockId: "t1",
      timestamp: 2,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].status).toBe("completed");
    expect(blocks[0].timestamp).toBe(2);
  });

  // ── reasoning deltas ─────────────────────────────────────────

  it("accumulates reasoning deltas into a single ReasoningBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "r1",
      timestamp: 1,
      delta: "Think",
    });
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "r1",
      timestamp: 2,
      delta: "ing...",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("reasoning");
    expect((blocks[0] as ReasoningBlock).content).toBe("Thinking...");
  });

  it("marks a reasoning block completed without waiting for turn completion", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "r1",
      timestamp: 1,
      delta: "Thinking",
    });
    blocks = accumulateEvent(blocks, {
      type: "reasoning.completed",
      blockId: "r1",
      timestamp: 2,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("reasoning");
    expect(blocks[0].status).toBe("completed");
    expect(blocks[0].timestamp).toBe(2);
  });

  it("captures an immutable reasoning startedAt across deltas and completion", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "r1",
      timestamp: 5,
      delta: "Think",
    });
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "r1",
      timestamp: 9,
      delta: "ing",
    });
    blocks = accumulateEvent(blocks, {
      type: "reasoning.completed",
      blockId: "r1",
      timestamp: 12,
    });

    // `startedAt` stays the first-delta time while `timestamp` advances to the
    // completion time, so the GUI derives a stable 7ms (12 - 5) duration.
    expect((blocks[0] as ReasoningBlock).startedAt).toBe(5);
    expect(blocks[0].timestamp).toBe(12);
  });

  // ── tool call lifecycle ──────────────────────────────────────

  it("defaults omitted runtime tool-call agent message metadata to null", () => {
    expect(
      toolCallStartedEventSchema.parse({
        type: "tool_call.started",
        blockId: "tc1",
        timestamp: 1,
        toolName: "read_file",
      }).agentMessageSend,
    ).toBeNull();

    expect(
      toolCallCompletedEventSchema.parse({
        type: "tool_call.completed",
        blockId: "tc1",
        timestamp: 2,
        toolName: "read_file",
      }).agentMessageSend,
    ).toBeNull();

    expect(
      toolCallErroredEventSchema.parse({
        type: "tool_call.errored",
        blockId: "tc1",
        timestamp: 3,
        toolName: "read_file",
        error: "failed",
      }).agentMessageSend,
    ).toBeNull();
  });

  it("tool_call.started creates ToolCallBlock with streaming status", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "read_file",
      input: { path: "/foo" },
      agentMessageSend: null,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("tool_call");
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as ToolCallBlock).toolName).toBe("read_file");
    expect((blocks[0] as ToolCallBlock).startedAt).toBe(1);
    // Raw input is no longer persisted; the block carries precomputed display.
    expect((blocks[0] as ToolCallBlock).inputSummary).toBe("/foo");
    expect((blocks[0] as ToolCallBlock).inputDetail).toEqual({
      kind: "fields",
      entries: [{ key: "path", label: "Path", value: "/foo" }],
    });
  });

  it("tool_call.started with backgroundTask omitted creates the block with backgroundTask:null, not a committed false", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "Bash",
      input: { command: "sleep 60" },
      agentMessageSend: null,
      // backgroundTask omitted - the classifier hasn't seen run_in_background
      // yet (e.g. mid-stream, before that key has arrived).
    });

    expect((blocks[0] as ToolCallBlock).backgroundTask).toBeNull();
  });

  it("a non-confirming tool_call.started re-emit leaves backgroundTask:null unknown, not downgraded to false", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "Bash",
      input: { command: "sleep" },
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 2,
      toolName: "Bash",
      input: { command: "sleep 60" },
      agentMessageSend: null,
    });

    expect((blocks[0] as ToolCallBlock).backgroundTask).toBeNull();
  });

  it("backgroundTask:true confirmation upgrades an unknown marker and a later non-confirming event never downgrades it", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "Bash",
      input: { command: "sleep" },
      agentMessageSend: null,
    });
    expect((blocks[0] as ToolCallBlock).backgroundTask).toBeNull();

    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 2,
      toolName: "Bash",
      input: { command: "sleep 60", run_in_background: true },
      agentMessageSend: null,
      backgroundTask: true,
    });
    expect((blocks[0] as ToolCallBlock).backgroundTask).toBe(true);

    // task_started's retroactive re-stamp does not always re-send
    // backgroundTask:true on every subsequent event - the sticky merge must
    // hold the confirmed true regardless.
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 3,
      toolName: "Bash",
      agentMessageSend: null,
      imageResults: [],
    });
    expect((blocks[0] as ToolCallBlock).backgroundTask).toBe(true);
  });

  it("tool_call.started updates an existing ToolCallBlock instead of duplicating it", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "TaskUpdate",
      input: {},
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 2,
      toolName: "TaskUpdate",
      input: { taskId: "1", status: "completed" },
      agentMessageSend: null,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("tool_call");
    expect(blocks[0].status).toBe("streaming");
    expect(blocks[0].timestamp).toBe(2);
    expect((blocks[0] as ToolCallBlock).startedAt).toBe(1);
    // The update recomputes structured fields from the latest input. TaskUpdate
    // is a task-todo tool, so its item is parsed for the pinned-todo stack.
    expect((blocks[0] as ToolCallBlock).taskTodoItems).toEqual([
      {
        id: "1",
        text: null,
        status: "completed",
        priority: null,
        activeForm: null,
        action: "update",
      },
    ]);
  });

  it("tool_call.completed updates to completed with output", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "read_file",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 2,
      toolName: "read_file",
      agentMessageSend: null,
      imageResults: [],
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("completed");
    // Tool output is intentionally not persisted (chat-doc bloat); the block
    // keeps the input-derived identity for the card.
    expect((blocks[0] as ToolCallBlock).toolName).toBe("read_file");
    expect(blocks[0].timestamp).toBe(2);
    expect((blocks[0] as ToolCallBlock).startedAt).toBe(1);
    expect((blocks[0] as ToolCallBlock).endedAt).toBe(2);
  });

  it("tool_call.completed stamps a managedCommand payload onto the block, and a later re-completion without it keeps the identity", () => {
    // The shell id is minted once, inside the call, and only comes back on
    // the successful RESULT - so completion is the only place this can land.
    // A re-completion (e.g. a retried terminal event) that omits the field
    // must not erase what the first one established, exactly like
    // `agentMessageSend` beside it.
    const restarted: ToolCallManagedCommandRestarted = {
      event: "restarted",
      commandId: "cmd-1",
      description: "deploy watcher",
      monitoring: true,
      effectiveCommand: "tail -f deploy.log --since 1h",
      effectiveCwd: "/work/repo",
      commandChanged: true,
      cwdChanged: false,
      outcome: { state: "running", pid: 4410, startedAtMs: 10 },
    };
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "traycer_restart_shell",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 2,
      toolName: "traycer_restart_shell",
      agentMessageSend: null,
      managedCommand: restarted,
      imageResults: [],
    });

    expect((blocks[0] as ToolCallBlock).managedCommand).toEqual(restarted);

    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 3,
      toolName: "traycer_restart_shell",
      agentMessageSend: null,
      imageResults: [],
    });

    expect((blocks[0] as ToolCallBlock).managedCommand).toEqual(restarted);
  });

  it.each([
    { block: "a started block", started: true },
    { block: "a block with no start", started: false },
  ])(
    "tool_call.completed puts a webhook card on $block, and no key without one",
    ({ started }) => {
      const webhook = {
        kind: "added",
        bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
        name: "Deploys",
        instruction: "Say what shipped.",
        receiverChatId: null,
        state: "done",
        reason: null,
      } as const;
      const completed = {
        type: "tool_call.completed" as const,
        blockId: "tc1",
        timestamp: 2,
        toolName: "traycer_webhook",
        agentMessageSend: null,
        imageResults: [],
      };
      const before = started
        ? accumulateEvent(makeBlocks(), {
            type: "tool_call.started",
            blockId: "tc1",
            timestamp: 1,
            toolName: "traycer_webhook",
            agentMessageSend: null,
          })
        : makeBlocks();

      const [stamped] = accumulateEvent(before, { ...completed, webhook });
      const [plain] = accumulateEvent(before, completed);

      expect(stamped).toHaveProperty("webhook", webhook);
      expect(plain).not.toHaveProperty("webhook");
    },
  );

  it("tool_call.completed stamps an agentMessageReceipt onto the block, and a later re-completion without it keeps the identity", () => {
    // The receipt id is minted once, inside the call, and only comes back on
    // the successful RESULT - so completion is the only place this can land,
    // exactly like `managedCommand` above.
    const receipt = { receiverAgentId: "agent-2", messageId: "msg-1" };
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "traycer_send_message",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 2,
      toolName: "traycer_send_message",
      agentMessageSend: null,
      agentMessageReceipt: receipt,
      imageResults: [],
    });

    expect((blocks[0] as ToolCallBlock).agentMessageReceipt).toEqual(receipt);

    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 3,
      toolName: "traycer_send_message",
      agentMessageSend: null,
      imageResults: [],
    });

    expect((blocks[0] as ToolCallBlock).agentMessageReceipt).toEqual(receipt);
  });

  it("tool_call.completed stamps an agentMessageReceipt onto a block with no prior started event", () => {
    const receipt = { receiverAgentId: "agent-2", messageId: "msg-1" };
    const blocks = accumulateEvent(makeBlocks(), {
      type: "tool_call.completed",
      blockId: "tc-receipt-only",
      timestamp: 3,
      toolName: "traycer_send_message",
      agentMessageSend: null,
      agentMessageReceipt: receipt,
      imageResults: [],
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("tool_call");
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as ToolCallBlock).agentMessageReceipt).toEqual(receipt);
  });

  describe("agentMessageDelivery (cross-host send state)", () => {
    const queued = {
      targetHostId: "host-2",
      eventId: "evt-1",
      state: "queued" as const,
      targetHostOffline: false,
    };

    it("tool_call.completed stamps the delivery onto the started block", () => {
      let blocks = makeBlocks();
      blocks = accumulateEvent(blocks, {
        type: "tool_call.started",
        blockId: "tc1",
        timestamp: 1,
        toolName: "traycer_send_message",
        agentMessageSend: null,
      });
      blocks = accumulateEvent(blocks, {
        type: "tool_call.completed",
        blockId: "tc1",
        timestamp: 2,
        toolName: "traycer_send_message",
        agentMessageSend: null,
        agentMessageDelivery: queued,
        imageResults: [],
      });
      expect((blocks[0] as ToolCallBlock).agentMessageDelivery).toEqual(queued);
    });

    it("tool_call.completed stamps the delivery onto a block with no prior started event", () => {
      const blocks = accumulateEvent(makeBlocks(), {
        type: "tool_call.completed",
        blockId: "tc-delivery-only",
        timestamp: 3,
        toolName: "traycer_send_message",
        agentMessageSend: null,
        agentMessageDelivery: queued,
        imageResults: [],
      });
      expect(blocks).toHaveLength(1);
      expect((blocks[0] as ToolCallBlock).agentMessageDelivery).toEqual(queued);
    });

    it("a re-completion without it keeps the delivery, and a later one moves the state", () => {
      let blocks = accumulateEvent(makeBlocks(), {
        type: "tool_call.completed",
        blockId: "tc1",
        timestamp: 2,
        toolName: "traycer_send_message",
        agentMessageSend: null,
        agentMessageDelivery: queued,
        imageResults: [],
      });
      blocks = accumulateEvent(blocks, {
        type: "tool_call.completed",
        blockId: "tc1",
        timestamp: 3,
        toolName: "traycer_send_message",
        agentMessageSend: null,
        imageResults: [],
      });
      expect((blocks[0] as ToolCallBlock).agentMessageDelivery).toEqual(queued);

      blocks = accumulateEvent(blocks, {
        type: "tool_call.completed",
        blockId: "tc1",
        timestamp: 4,
        toolName: "traycer_send_message",
        agentMessageSend: null,
        agentMessageDelivery: { ...queued, state: "delivered" },
        imageResults: [],
      });
      expect((blocks[0] as ToolCallBlock).agentMessageDelivery).toEqual({
        ...queued,
        state: "delivered",
      });
    });

    it("started and errored blocks carry a null delivery", () => {
      let blocks = accumulateEvent(makeBlocks(), {
        type: "tool_call.started",
        blockId: "tc1",
        timestamp: 1,
        toolName: "traycer_send_message",
        agentMessageSend: null,
      });
      expect((blocks[0] as ToolCallBlock).agentMessageDelivery).toBeNull();

      blocks = accumulateEvent(makeBlocks(), {
        type: "tool_call.errored",
        blockId: "tc2",
        timestamp: 2,
        toolName: "traycer_send_message",
        error: "boom",
        terminationReason: "error",
        agentMessageSend: null,
      });
      expect((blocks[0] as ToolCallBlock).agentMessageDelivery).toBeNull();
    });
  });

  it("tool_call events preserve detached background task timing", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 5_010,
      toolName: "Bash",
      agentMessageSend: null,
      startedAt: 5_000,
      backgroundTask: true,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 70_010,
      toolName: "Bash",
      agentMessageSend: null,
      backgroundOutput: { stdout: "", stderr: "", truncated: false },
      backgroundStartedAt: 5_000,
      backgroundTask: true,
      imageResults: [],
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("completed");
    expect(blocks[0].timestamp).toBe(70_010);
    expect((blocks[0] as ToolCallBlock).startedAt).toBe(5_000);
    expect((blocks[0] as ToolCallBlock).endedAt).toBe(70_010);
  });

  it("turn.completed keeps a background tool_call streaming until detached completion", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 5_000,
      toolName: "Bash",
      agentMessageSend: null,
      startedAt: 5_000,
      backgroundTask: true,
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn1",
      timestamp: 6_000,
      turnId: "turn-123",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as ToolCallBlock).backgroundTask).toBe(true);

    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 70_000,
      toolName: "Bash",
      agentMessageSend: null,
      backgroundOutput: { stdout: "", stderr: "", truncated: false },
      backgroundStartedAt: 5_000,
      backgroundTask: true,
      imageResults: [],
    });

    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as ToolCallBlock).backgroundTask).toBe(true);
    expect((blocks[0] as ToolCallBlock).startedAt).toBe(5_000);
    expect((blocks[0] as ToolCallBlock).endedAt).toBe(70_000);
  });

  it("keeps backgroundTask sticky across duplicate tool_call.started events", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 5_000,
      toolName: "Bash",
      agentMessageSend: null,
      startedAt: 5_000,
      backgroundTask: true,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 5_100,
      toolName: "Bash",
      input: { command: "sleep 60" },
      agentMessageSend: null,
      backgroundTask: false,
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn1",
      timestamp: 6_000,
      turnId: "turn-123",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as ToolCallBlock).backgroundTask).toBe(true);
    expect((blocks[0] as ToolCallBlock).startedAt).toBe(5_000);
  });

  it("tool_call.errored updates to errored with error", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "read_file",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.errored",
      blockId: "tc1",
      timestamp: 2,
      toolName: "read_file",
      error: "File not found",
      terminationReason: "error",
      agentMessageSend: null,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("errored");
    expect((blocks[0] as ToolCallBlock).error).toBe("File not found");
    expect((blocks[0] as ToolCallBlock).stopped).toBe(false);
  });

  it("tool_call.errored with terminationReason 'stopped' sets stopped:true, status stays errored", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "Bash",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.errored",
      blockId: "tc1",
      timestamp: 2,
      toolName: "Bash",
      error: "stopped by deadline",
      terminationReason: "stopped",
      agentMessageSend: null,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("errored");
    expect((blocks[0] as ToolCallBlock).stopped).toBe(true);
  });

  it("clears an earlier tool_call.errored when the recorded 1.5.2 sibling-denial call later completes, while keeping the denied sibling errored", () => {
    const gitId = "4e0f562eec67406295026abd2a69d6a0";
    const deniedId = "b7d982df82c949178f05ad91fb729ecc";
    const events: RuntimeEvent[] = [
      {
        type: "tool_call.started",
        blockId: gitId,
        timestamp: 1,
        toolName: "run_command",
        input: {
          CommandLine: "git status",
          Cwd: "/work",
          WaitMsBeforeAsync: 5000,
        },
        agentMessageSend: null,
      },
      {
        type: "tool_call.started",
        blockId: deniedId,
        timestamp: 2,
        toolName: "mine/add_comment",
        input: { content: "b", path: "a" },
        agentMessageSend: null,
      },
      {
        type: "tool_call.errored",
        blockId: deniedId,
        timestamp: 3,
        toolName: "mine/add_comment",
        error: "Tool call failed.",
        terminationReason: "error",
        agentMessageSend: null,
      },
      {
        type: "tool_call.errored",
        blockId: gitId,
        timestamp: 4,
        toolName: "run_command",
        error: "Tool call failed.",
        terminationReason: "error",
        agentMessageSend: null,
      },
      {
        type: "tool_call.started",
        blockId: gitId,
        timestamp: 5,
        toolName: "run_command",
        input: {
          command_line: "git status",
          working_dir: "/work",
        },
        agentMessageSend: null,
      },
      {
        type: "tool_call.completed",
        blockId: gitId,
        timestamp: 6,
        toolName: "run_command",
        agentMessageSend: null,
        imageResults: [],
      },
    ];

    let state = createTurnContentState();
    for (const event of events) {
      state = accumulateTurnContent(state, event);
    }

    expect(state.blocks).toHaveLength(2);
    const gitBlock = state.blocks[0] as ToolCallBlock;
    const deniedBlock = state.blocks[1] as ToolCallBlock;
    expect(gitBlock).toMatchObject({
      type: "tool_call",
      blockId: gitId,
      toolName: "run_command",
      status: "completed",
      error: null,
      stopped: false,
    });
    expect(deniedBlock).toMatchObject({
      type: "tool_call",
      blockId: deniedId,
      toolName: "mine/add_comment",
      status: "errored",
      error: "Tool call failed.",
      stopped: false,
    });
  });

  it("clears both error and stopped when tool_call.completed follows tool_call.errored directly", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "Bash",
      input: { command: "git status" },
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.errored",
      blockId: "tc1",
      timestamp: 2,
      toolName: "Bash",
      error: "stopped: Tool call failed.",
      terminationReason: "stopped",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 3,
      toolName: "Bash",
      agentMessageSend: null,
      imageResults: [],
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "tool_call",
      blockId: "tc1",
      status: "completed",
      error: null,
      stopped: false,
    });
  });

  it("tool_call.progress replaces progress without advancing timestamp", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "fetch",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.progress",
      blockId: "tc1",
      timestamp: 5,
      update: "Fetched 1/10",
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.progress",
      blockId: "tc1",
      timestamp: 9,
      update: "Fetched 7/10",
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as ToolCallBlock;
    // replace-latest, not an append-log
    expect(block.progress).toBe("Fetched 7/10");
    expect(block.status).toBe("streaming");
    // timestamp stays anchored to the tool's start so the GUI elapsed heartbeat
    // (now − timestamp) keeps counting from when the tool began.
    expect(block.timestamp).toBe(1);
  });

  it("tool_call.progress for an unknown blockId is a no-op", () => {
    const blocks = makeBlocks();
    const next = accumulateEvent(blocks, {
      type: "tool_call.progress",
      blockId: "missing",
      timestamp: 5,
      update: "ignored",
    });

    expect(next).toBe(blocks);
    expect(next).toHaveLength(0);
  });

  // ── interleaved block types ──────────────────────────────────

  it("multiple interleaved block types produce correctly ordered blocks", () => {
    let blocks = makeBlocks();

    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t1",
      timestamp: 1,
      delta: "Let me read that file.",
    });

    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 2,
      toolName: "read_file",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 3,
      toolName: "read_file",
      agentMessageSend: null,
      imageResults: [],
    });

    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t2",
      timestamp: 4,
      delta: "Here is the result.",
    });

    expect(blocks).toHaveLength(3);
    expect(blocks[0].type).toBe("text");
    expect(blocks[1].type).toBe("tool_call");
    expect(blocks[2].type).toBe("text");
  });

  // ── lifecycle events are ignored ─────────────────────────────

  it("session.created is ignored by accumulator", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "session.created",
      blockId: "s1",
      timestamp: 1,
      session: { id: "sess-123", harnessId: "claude", createdAt: 1 },
    });
    expect(blocks).toHaveLength(0);
  });

  it("turn.completed finalizes open text blocks", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t1",
      timestamp: 1,
      delta: "Hello",
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn1",
      timestamp: 2,
      turnId: "turn-123",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as TextBlock).text).toBe("Hello");
  });
  it("turn.completed finalizes open content blocks but leaves a pending approval streaming", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t1",
      timestamp: 1,
      delta: "Open text",
    });
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "r1",
      timestamp: 2,
      delta: "Open reasoning",
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 3,
      toolName: "read_file",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 4,
      toolName: "read_file",
      agentMessageSend: null,
      imageResults: [],
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "a1",
      timestamp: 5,
      toolName: "write_file",
      description: "Write to /foo",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 6,
      name: "explorer",
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn1",
      timestamp: 7,
      turnId: "turn-123",
    });

    expect(blocks).toHaveLength(5);
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].status).toBe("completed");
    expect(blocks[1].type).toBe("reasoning");
    expect(blocks[1].status).toBe("completed");
    expect(blocks[2].type).toBe("tool_call");
    expect(blocks[2].status).toBe("completed");
    expect((blocks[2] as ToolCallBlock).toolName).toBe("read_file");
    expect(blocks[3].type).toBe("approval");
    // approval is resolved out-of-band (user decision / abandon-cleanup), so the
    // turn boundary must NOT force-complete it.
    expect(blocks[3].status).toBe("streaming");
    expect(blocks[4].type).toBe("subagent");
    // A subagent still streaming at a clean turn end is a backgrounded
    // subagent that outlives the turn - its card stays "running" until its own
    // completion finalizes it (unlike the turn-scoped tool_call above).
    expect(blocks.find((block) => block.blockId === "sa1")?.status).toBe(
      "streaming",
    );
  });

  it("turn.completed with a degraded reason (max_tokens) finalizes a streaming subagent (no lying 'running')", () => {
    // A degraded ending is a REAL termination: the host does not keep the query
    // alive for it, so a backgrounded subagent would never continue. Unlike a
    // CLEAN completion (which keeps the card "running" via the detached
    // execution), a degraded completion must finalize the card.
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "explorer",
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn1",
      timestamp: 2,
      turnId: "turn-123",
      reason: "max_tokens",
    });
    expect(blocks.find((block) => block.blockId === "sa1")?.status).toBe(
      "completed",
    );
  });

  it("turn.completed leaves a pending interview streaming (resolved out-of-band)", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "interview.requested",
      blockId: "iv1",
      timestamp: 1,
      toolName: "AskUserQuestion",
      title: "Question",
      questions: [],
      input: {},
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn1",
      timestamp: 2,
      turnId: "turn-123",
    });
    const interview = blocks.find((block) => block.blockId === "iv1");
    expect(interview?.type).toBe("interview");
    // Force-completing it here would flash "completed, 0 answered" before the
    // host's interview.errored cleanup lands.
    expect(interview?.status).toBe("streaming");
  });

  // ── error events ─────────────────────────────────────────────

  it("error events create ErrorBlock without corrupting existing blocks", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "t1",
      timestamp: 1,
      delta: "Hello",
    });
    blocks = accumulateEvent(blocks, {
      type: "error",
      blockId: "err1",
      timestamp: 2,
      message: "something went wrong",
      recoverable: false,
    });

    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe("text");
    expect((blocks[0] as TextBlock).text).toBe("Hello");
    expect(blocks[1].type).toBe("error");
    expect(blocks[1].status).toBe("errored");
    expect((blocks[1] as ErrorBlock).message).toBe("something went wrong");
    expect((blocks[1] as ErrorBlock).recoverable).toBe(false);
  });

  // ── approval events ──────────────────────────────────────────

  it("approval.requested creates ApprovalBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "a1",
      timestamp: 1,
      toolName: "write_file",
      description: "Write to /foo",
      input: { path: "/foo" },
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("approval");
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as ApprovalBlock).toolName).toBe("write_file");
    expect((blocks[0] as ApprovalBlock).description).toBe("Write to /foo");
  });

  it("approval.resolved updates ApprovalBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "a1",
      timestamp: 1,
      toolName: "write_file",
      description: "Write to /foo",
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "a1",
      timestamp: 2,
      decision: { approved: true, reason: "Looks good" },
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as ApprovalBlock).decision).toEqual({
      approved: true,
      reason: "Looks good",
    });
  });

  it("approval.resolved without approval.requested creates a completed ApprovalBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "a1",
      timestamp: 1,
      decision: { approved: false, reason: "Denied" },
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("approval");
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as ApprovalBlock).toolName).toBeNull();
    expect((blocks[0] as ApprovalBlock).description).toBeNull();
    expect((blocks[0] as ApprovalBlock).decision).toEqual({
      approved: false,
      reason: "Denied",
    });
  });

  it("approval deny pair (requested→resolved) yields one denied block carrying toolName", () => {
    // The interactive approval flow (canUseTool → user/policy deny) emits a
    // requested+resolved pair on the same blockId so the card renders
    // "Denied <tool>: <reason>" rather than a tool-less sparse card. (Auto-denies
    // surfaced only in the turn-final result take the separate `tool_call.errored`
    // path on the attempted tool's own block - see claude-converter.)
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "deny-1",
      timestamp: 1,
      toolName: "Bash",
      description: "Command blocked by policy",
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "deny-1",
      timestamp: 2,
      decision: { approved: false, reason: "Auto-denied by permission rules" },
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as ApprovalBlock;
    expect(block.type).toBe("approval");
    expect(block.status).toBe("completed");
    expect(block.toolName).toBe("Bash");
    expect(block.description).toBe("Command blocked by policy");
    expect(block.decision).toEqual({
      approved: false,
      reason: "Auto-denied by permission rules",
    });
  });

  // ── todo events ──────────────────────────────────────────────

  it("todo.updated creates and updates TodoBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "todo.updated",
      blockId: "todo1",
      timestamp: 1,
      items: [{ text: "Write tests", status: "pending" }],
    });
    blocks = accumulateEvent(blocks, {
      type: "todo.updated",
      blockId: "todo1",
      timestamp: 2,
      items: [{ text: "Write tests", status: "completed" }],
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("todo");
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as TodoBlock).items).toEqual([
      {
        id: null,
        text: "Write tests",
        status: "completed",
        priority: null,
        activeForm: null,
      },
    ]);
  });

  // ── plan events ──────────────────────────────────────────────

  it("plan.delta creates a drafting PlanBlock and appends later deltas", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.delta",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      delta: "1. Inspect protocol\n",
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.delta",
      blockId: "plan-block-1",
      timestamp: 2,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      delta: "2. Add schemas\n",
    });

    expect(blocks).toHaveLength(1);
    const block = expectPlanBlock(blocks[0]);
    expect(block.status).toBe("streaming");
    expect(block.planStatus).toBe("drafting");
    expect(block.markdownPreview).toBe("1. Inspect protocol\n2. Add schemas\n");
  });

  it("turn.completed promotes a still-drafting plan to ready (never stuck drafting)", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.delta",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      delta: "1. Inspect protocol\n",
    });
    // A plan left streaming when the turn ends never received an explicit
    // plan.completed. The finalizer must flip it to completed AND advance
    // planStatus out of "drafting" so the card stops showing a "Drafting"
    // spinner forever.
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn-1",
      timestamp: 99,
      turnId: "turn-1",
    });

    const block = expectPlanBlock(blocks[0]);
    expect(block.status).toBe("completed");
    expect(block.planStatus).toBe("ready");
    expect(block.markdownPreview).toBe("1. Inspect protocol\n");
  });

  it("plan.updated reuses an existing block by planId and replaces the structured snapshot", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.delta",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      delta: "draft",
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-reemitted",
      timestamp: 2,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "awaiting_approval",
      title: "Protocol plan",
      summary: "Add plan protocol support.",
      markdownPreview: "## Plan\n- Add schemas",
      fullContentRef: { kind: "plan_content", hash: "hash-1" },
      steps: [
        {
          id: "step-1",
          text: "Add schemas",
          status: "completed",
          activeForm: null,
        },
      ],
      actions: [
        {
          id: "implement",
          label: "Implement",
          decision: "approve",
          variant: "primary",
        },
      ],
      approvalId: "approval-1",
      supersededByPlanId: null,
      metadata: { providerEvent: "turn/plan/updated" },
    });

    expect(blocks).toHaveLength(1);
    const block = expectPlanBlock(blocks[0]);
    expect(block.blockId).toBe("plan-block-1");
    expect(block.status).toBe("completed");
    expect(block.planStatus).toBe("awaiting_approval");
    expect(block.title).toBe("Protocol plan");
    expect(block.markdownPreview).toBe("## Plan\n- Add schemas");
    expect(block.steps).toEqual([
      {
        id: "step-1",
        text: "Add schemas",
        status: "completed",
        activeForm: null,
      },
    ]);
    expect(block.approvalId).toBe("approval-1");
  });

  it("plan.completed finalizes a drafting plan without replacing its preview", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.delta",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      delta: "draft plan",
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.completed",
      blockId: "plan-block-1",
      timestamp: 2,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "ready",
      markdownPreview: null,
      fullContentRef: null,
      actions: [],
      approvalId: null,
    });

    const block = expectPlanBlock(blocks[0]);
    expect(block.status).toBe("completed");
    expect(block.planStatus).toBe("ready");
    expect(block.markdownPreview).toBe("draft plan");
  });

  it("plan.completed reuses an existing plan block by planId when provider block ids drift", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.delta",
      blockId: "plan-block-original",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      delta: "draft plan",
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.completed",
      blockId: "plan-block-reemitted",
      timestamp: 2,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "ready",
      markdownPreview: "completed plan",
      fullContentRef: null,
      actions: [],
      approvalId: null,
    });

    expect(blocks).toHaveLength(1);
    const block = expectPlanBlock(blocks[0]);
    expect(block.blockId).toBe("plan-block-original");
    expect(block.planId).toBe("plan-1");
    expect(block.planStatus).toBe("ready");
    expect(block.markdownPreview).toBe("completed plan");
  });

  it("keeps generic todo updates as todo blocks after a completed plan", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.completed",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "ready",
      markdownPreview: "completed plan",
      fullContentRef: null,
      actions: [],
      approvalId: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "todo.updated",
      blockId: "todo-generic",
      timestamp: 2,
      items: [
        {
          id: "todo-1",
          text: "Generic task outside explicit plan folding",
          status: "pending",
        },
      ],
    });

    expect(blocks.map((block) => block.type)).toEqual(["plan", "todo"]);
    expectPlanBlock(blocks[0]);
    const todo = blocks[1];
    if (todo?.type !== "todo") throw new Error("Expected todo block");
    expect(todo.items[0]).toMatchObject({
      id: "todo-1",
      text: "Generic task outside explicit plan folding",
    });
  });

  it("approval.resolved updates a matching plan block by approvalId", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "claude",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "approval-plan",
      },
      planStatus: "awaiting_approval",
      title: "Claude plan",
      summary: null,
      markdownPreview: "Plan body",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: "approval-1",
      supersededByPlanId: null,
      metadata: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "approval-1",
      timestamp: 2,
      decision: { approved: true, reason: "Implement it" },
    });

    expect(blocks).toHaveLength(2);
    const block = expectPlanBlock(blocks[0]);
    expect(block.status).toBe("completed");
    expect(block.planStatus).toBe("approved");
    expect(block.timestamp).toBe(2);
  });

  it("plan.updated applies an already-emitted approval.resolved event", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "approval-1",
      timestamp: 1,
      decision: { approved: false, reason: "Not yet" },
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-1",
      timestamp: 2,
      planId: "plan-1",
      source: {
        harnessId: "claude",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "approval-plan",
      },
      planStatus: "awaiting_approval",
      title: "Claude plan",
      summary: null,
      markdownPreview: "Plan body",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: "approval-1",
      supersededByPlanId: null,
      metadata: null,
    });

    expect(blocks).toHaveLength(2);
    const block = expectPlanBlock(blocks[1]);
    expect(block.planStatus).toBe("rejected");
    expect(block.status).toBe("completed");
  });

  it("a new completed peer plan supersedes an older active plan in the same turn", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "ready",
      title: "First plan",
      summary: null,
      markdownPreview: "First",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: null,
      supersededByPlanId: null,
      metadata: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-2",
      timestamp: 2,
      planId: "plan-2",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "ready",
      title: "Second plan",
      summary: null,
      markdownPreview: "Second",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: null,
      supersededByPlanId: null,
      metadata: null,
    });

    expect(blocks).toHaveLength(2);
    const first = expectPlanBlock(blocks[0]);
    const second = expectPlanBlock(blocks[1]);
    expect(first.planStatus).toBe("superseded");
    expect(first.supersededByPlanId).toBe("plan-2");
    expect(first.timestamp).toBe(2);
    expect(second.planStatus).toBe("ready");
  });

  it("a new completed peer plan supersedes an older active plan in the same session with a different turn", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "awaiting_approval",
      title: "First plan",
      summary: null,
      markdownPreview: "First",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: "approval-1",
      supersededByPlanId: null,
      metadata: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-2",
      timestamp: 2,
      planId: "plan-2",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-2",
        kind: "provider-plan",
      },
      planStatus: "ready",
      title: "Second plan",
      summary: null,
      markdownPreview: "Second",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: null,
      supersededByPlanId: null,
      metadata: null,
    });

    expect(blocks).toHaveLength(2);
    const first = expectPlanBlock(blocks[0]);
    const second = expectPlanBlock(blocks[1]);
    expect(first.planStatus).toBe("superseded");
    expect(first.supersededByPlanId).toBe("plan-2");
    expect(second.planStatus).toBe("ready");
  });

  it("does not supersede plans from different sessions or incompatible source kinds", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-1",
      timestamp: 1,
      planId: "plan-1",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-1",
        kind: "provider-plan",
      },
      planStatus: "ready",
      title: "First plan",
      summary: null,
      markdownPreview: "First",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: null,
      supersededByPlanId: null,
      metadata: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-2",
      timestamp: 2,
      planId: "plan-2",
      source: {
        harnessId: "codex",
        sessionId: "session-2",
        turnId: "turn-2",
        kind: "provider-plan",
      },
      planStatus: "ready",
      title: "Second plan",
      summary: null,
      markdownPreview: "Second",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: null,
      supersededByPlanId: null,
      metadata: null,
    });

    expect(expectPlanBlock(blocks[0]).planStatus).toBe("ready");
    expect(expectPlanBlock(blocks[1]).planStatus).toBe("ready");

    blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-3",
      timestamp: 3,
      planId: "plan-3",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-3",
        kind: "provider-plan",
      },
      planStatus: "ready",
      title: "Third plan",
      summary: null,
      markdownPreview: "Third",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: null,
      supersededByPlanId: null,
      metadata: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "plan.updated",
      blockId: "plan-block-4",
      timestamp: 4,
      planId: "plan-4",
      source: {
        harnessId: "codex",
        sessionId: "session-1",
        turnId: "turn-4",
        kind: "approval-plan",
      },
      planStatus: "ready",
      title: "Fourth plan",
      summary: null,
      markdownPreview: "Fourth",
      fullContentRef: null,
      steps: [],
      actions: [],
      approvalId: null,
      supersededByPlanId: null,
      metadata: null,
    });

    expect(expectPlanBlock(blocks[0]).planStatus).toBe("ready");
    expect(expectPlanBlock(blocks[1]).planStatus).toBe("ready");
  });

  // ── compaction events ────────────────────────────────────────

  it("compaction events create and complete CompactionBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "compaction.started",
      blockId: "compact1",
      timestamp: 1,
      trigger: "auto",
      preTokens: 1000,
    });
    blocks = accumulateEvent(blocks, {
      type: "compaction.completed",
      blockId: "compact1",
      timestamp: 2,
      postTokens: 400,
      durationMs: 50,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("compaction");
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as CompactionBlock).trigger).toBe("auto");
    expect((blocks[0] as CompactionBlock).preTokens).toBe(1000);
    expect((blocks[0] as CompactionBlock).postTokens).toBe(400);
  });

  // A compaction cut short (user hit Stop, harness died) never reports a
  // boundary, so it folded nothing. Finalizing it as "completed" would render
  // the success bar - "Compacted" with no error line to contradict it - and
  // persist that claim to the transcript, while the context chip still reads
  // full. It must finalize as a failure instead.
  it("turn.interrupted finalizes an in-flight compaction as errored, not completed", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "compaction.started",
      blockId: "compact-cut-short",
      timestamp: 1,
      trigger: "manual",
      preTokens: 120000,
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.interrupted",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
      reason: "Stopped by the user.",
      code: "USER_STOP",
      recoverable: true,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("errored");
    expect((blocks[0] as CompactionBlock).error).toBe(
      "Compaction did not finish",
    );
  });

  it("turn.completed finalizes an in-flight compaction as errored", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "compaction.started",
      blockId: "compact-orphaned",
      timestamp: 1,
      trigger: "auto",
      preTokens: 120000,
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
    });

    expect(blocks[0].status).toBe("errored");
  });

  // Only the in-flight case is a failure: a compaction that already reported its
  // boundary keeps the result it earned when the turn later ends.
  it("turn end leaves an already-completed compaction alone", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "compaction.started",
      blockId: "compact-done",
      timestamp: 1,
      trigger: "manual",
      preTokens: 1000,
    });
    blocks = accumulateEvent(blocks, {
      type: "compaction.completed",
      blockId: "compact-done",
      timestamp: 2,
      postTokens: 400,
      durationMs: 50,
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
    });

    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as CompactionBlock).error).toBeNull();
  });

  describe("compaction notApplied outcome", () => {
    function expectCompactionBlock(
      block: ContentBlock | undefined,
    ): CompactionBlock {
      if (block?.type !== "compaction") {
        throw new Error("Expected a compaction block");
      }
      return block;
    }

    it("inserts an errored compaction with an absent flag as a plain failure", () => {
      const blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.errored",
        blockId: "compact-plain",
        timestamp: 1,
        error: "boom",
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.status).toBe("errored");
      expect(block.error).toBe("boom");
      expect(block.notApplied).toBe(false);
    });

    it("inserts an errored compaction with an explicit false flag as a plain failure", () => {
      const blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.errored",
        blockId: "compact-false",
        timestamp: 1,
        error: "boom",
        notApplied: false,
      });

      expect(expectCompactionBlock(blocks[0]).notApplied).toBe(false);
    });

    it("inserts an errored compaction with the flag set as not applied", () => {
      const blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.errored",
        blockId: "compact-true",
        timestamp: 1,
        trigger: "auto",
        preTokens: 900,
        error: "Copilot did not apply this compaction.",
        notApplied: true,
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.status).toBe("errored");
      expect(block.notApplied).toBe(true);
      expect(block.trigger).toBe("auto");
      expect(block.preTokens).toBe(900);
      expect(block.error).toBe("Copilot did not apply this compaction.");
    });

    it("updates an existing streaming compaction to errored with each flag value", () => {
      const started = accumulateEvent(makeBlocks(), {
        type: "compaction.started",
        blockId: "compact-update",
        timestamp: 1,
        trigger: "manual",
        preTokens: 500,
      });

      const absent = accumulateEvent(started, {
        type: "compaction.errored",
        blockId: "compact-update",
        timestamp: 2,
        error: "boom",
      });
      const explicitFalse = accumulateEvent(started, {
        type: "compaction.errored",
        blockId: "compact-update",
        timestamp: 2,
        error: "boom",
        notApplied: false,
      });
      const flagged = accumulateEvent(started, {
        type: "compaction.errored",
        blockId: "compact-update",
        timestamp: 2,
        error: "not applied",
        notApplied: true,
      });

      expect(absent).toHaveLength(1);
      expect(expectCompactionBlock(absent[0]).notApplied).toBe(false);
      expect(explicitFalse).toHaveLength(1);
      const explicitFalseBlock = expectCompactionBlock(explicitFalse[0]);
      expect(explicitFalseBlock.status).toBe("errored");
      expect(explicitFalseBlock.notApplied).toBe(false);
      expect(flagged).toHaveLength(1);
      const flaggedBlock = expectCompactionBlock(flagged[0]);
      expect(flaggedBlock.status).toBe("errored");
      expect(flaggedBlock.notApplied).toBe(true);
      expect(flaggedBlock.trigger).toBe("manual");
      expect(flaggedBlock.preTokens).toBe(500);
    });

    it("a later errored event with no flag clears an earlier true", () => {
      let blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.errored",
        blockId: "compact-flip",
        timestamp: 1,
        error: "not applied",
        notApplied: true,
      });
      blocks = accumulateEvent(blocks, {
        type: "compaction.errored",
        blockId: "compact-flip",
        timestamp: 2,
        error: "real failure",
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.notApplied).toBe(false);
      expect(block.error).toBe("real failure");
    });

    it("a later errored event with an explicit false clears an earlier true", () => {
      let blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.errored",
        blockId: "compact-flip-false",
        timestamp: 1,
        error: "not applied",
        notApplied: true,
      });
      blocks = accumulateEvent(blocks, {
        type: "compaction.errored",
        blockId: "compact-flip-false",
        timestamp: 2,
        error: "real failure",
        notApplied: false,
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.notApplied).toBe(false);
      expect(block.error).toBe("real failure");
    });

    it("compaction.started clears a stale true flag on the existing block", () => {
      let blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.errored",
        blockId: "compact-retry",
        timestamp: 1,
        error: "not applied",
        notApplied: true,
      });
      blocks = accumulateEvent(blocks, {
        type: "compaction.started",
        blockId: "compact-retry",
        timestamp: 2,
        trigger: "manual",
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.status).toBe("streaming");
      expect(block.notApplied).toBe(false);
      expect(block.error).toBeNull();
    });

    it("compaction.completed clears a stale true flag and error on the existing block", () => {
      let blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.errored",
        blockId: "compact-recovered",
        timestamp: 1,
        error: "not applied",
        notApplied: true,
      });
      blocks = accumulateEvent(blocks, {
        type: "compaction.completed",
        blockId: "compact-recovered",
        timestamp: 2,
        postTokens: 100,
        durationMs: 10,
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.status).toBe("completed");
      expect(block.notApplied).toBe(false);
      expect(block.error).toBeNull();
    });

    it("started and completed inserts without a prior block carry a false flag", () => {
      const started = accumulateEvent(makeBlocks(), {
        type: "compaction.started",
        blockId: "compact-new-started",
        timestamp: 1,
        trigger: "auto",
      });
      const completed = accumulateEvent(makeBlocks(), {
        type: "compaction.completed",
        blockId: "compact-new-completed",
        timestamp: 1,
        postTokens: 1,
        durationMs: 1,
      });

      expect(expectCompactionBlock(started[0]).notApplied).toBe(false);
      expect(expectCompactionBlock(completed[0]).notApplied).toBe(false);
    });

    it("turn finalization of a streaming compaction preserves a true flag", () => {
      // A block adopted from persisted state can already be streaming with the
      // flag set; no event sequence builds that, so the input is seeded.
      const seeded: CompactionBlock = {
        blockId: "compact-finalize",
        timestamp: 1,
        parentBlockId: null,
        type: "compaction",
        status: "streaming",
        trigger: "manual",
        preTokens: 10,
        postTokens: null,
        durationMs: null,
        summary: null,
        error: null,
        notApplied: true,
      };

      const blocks = accumulateEvent([seeded], {
        type: "turn.completed",
        blockId: "turn",
        timestamp: 5,
        turnId: "turn",
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.status).toBe("errored");
      expect(block.error).toBe("Compaction did not finish");
      expect(block.notApplied).toBe(true);
    });

    it("turn finalization of a streaming compaction without the flag stays a failure", () => {
      let blocks = accumulateEvent(makeBlocks(), {
        type: "compaction.started",
        blockId: "compact-finalize-plain",
        timestamp: 1,
      });
      blocks = accumulateEvent(blocks, {
        type: "turn.completed",
        blockId: "turn",
        timestamp: 5,
        turnId: "turn",
      });

      const block = expectCompactionBlock(blocks[0]);
      expect(block.status).toBe("errored");
      expect(block.notApplied).toBe(false);
    });
  });

  it("backfills framing when interview.resolved arrives before interview.requested", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "interview.resolved",
      blockId: "interview1",
      timestamp: 2,
      answers: [
        {
          questionId: null,
          question: "Which library?",
          values: ["date-fns"],
          notes: null,
          selection: null,
        },
      ],
    });
    const terminal = blocks[0] as InterviewBlock;

    blocks = accumulateEvent(blocks, {
      type: "interview.requested",
      blockId: "interview1",
      timestamp: 1,
      toolName: "AskUserQuestion",
      title: "Library choice",
      description: "Choose the dependency",
      metadata: { provider: "test" },
      questions: [
        {
          questionId: null,
          question: "Which library?",
          header: "Library",
          options: [
            { label: "date-fns", description: "Small", preview: "Preview" },
          ],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
    });

    const enriched = blocks[0] as InterviewBlock;
    expect(enriched).toMatchObject({
      status: terminal.status,
      timestamp: terminal.timestamp,
      outcome: terminal.outcome,
      answers: terminal.answers,
      settlement: terminal.settlement,
      toolName: "AskUserQuestion",
      title: "Library choice",
      description: "Choose the dependency",
      metadata: { provider: "test" },
    });
    expect(enriched.questions).toHaveLength(1);
  });

  it("backfills framing when interview.errored arrives before interview.requested", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "interview.errored",
      blockId: "interview1",
      timestamp: 2,
      error: "Provider stopped",
    });
    const terminal = blocks[0] as InterviewBlock;

    blocks = accumulateEvent(blocks, {
      type: "interview.requested",
      blockId: "interview1",
      timestamp: 1,
      toolName: "AskUserQuestion",
      title: "Original prompt",
      questions: [
        {
          questionId: "q1",
          question: "Continue?",
          header: null,
          options: [{ label: "Yes", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
    });

    const enriched = blocks[0] as InterviewBlock;
    expect(enriched).toMatchObject({
      status: terminal.status,
      timestamp: terminal.timestamp,
      outcome: terminal.outcome,
      error: terminal.error,
      settlement: terminal.settlement,
      diagnostics: terminal.diagnostics,
      toolName: "AskUserQuestion",
      title: "Original prompt",
    });
    expect(enriched.questions).toHaveLength(1);
  });

  it("interview.requested while streaming still updates the pending card", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "interview.requested",
      blockId: "interview1",
      timestamp: 1,
      toolName: "AskUserQuestion",
      title: "First",
      questions: [],
    });
    blocks = accumulateEvent(blocks, {
      type: "interview.requested",
      blockId: "interview1",
      timestamp: 2,
      toolName: "AskUserQuestion",
      title: "Updated",
      questions: [
        {
          questionId: null,
          question: "Proceed?",
          header: "Approval",
          options: [{ label: "Yes", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
    });
    expect(blocks).toHaveLength(1);
    expect((blocks[0] as InterviewBlock).status).toBe("streaming");
    expect((blocks[0] as InterviewBlock).title).toBe("Updated");
    expect((blocks[0] as InterviewBlock).questions).toHaveLength(1);
  });
  it("keeps a schema-degraded skipped outcome payload-authoritative through later runtime events", () => {
    // A future/malformed settlement.source .catch(null)s while outcome
    // survives. Feeding that parsed block through the accumulator must not
    // treat the missing provenance as "unowned" and let a runtime event
    // replace the skip.
    const draft = {
      questionId: null,
      question: "Which library?",
      values: ["date-fns"],
      notes: "saved, not sent",
      selection: null,
    };
    const parsed = interviewBlockSchema.parse({
      blockId: "interview1",
      status: "errored",
      timestamp: 2,
      parentBlockId: null,
      type: "interview",
      toolName: "AskUserQuestion",
      title: "Question",
      description: "Pick one",
      questions: [
        {
          questionId: null,
          question: "Which library?",
          header: "Library",
          options: [{ label: "date-fns", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      answers: [],
      error: "Not now",
      metadata: null,
      outcome: "skipped",
      draftAnswers: [draft],
      settlement: { settlementId: "s", source: "orchestrator" },
      diagnostics: [],
      delivery: null,
      settlementExtensions: {},
    });
    expect(parsed.settlement).toBeNull();
    expect(parsed.outcome).toBe("skipped");
    expect(parsed.draftAnswers).toHaveLength(1);

    let blocks: ContentBlock[] = [parsed];
    blocks = accumulateEvent(blocks, {
      type: "interview.errored",
      blockId: "interview1",
      timestamp: 3,
      error: "adapter cleanup",
    });
    blocks = accumulateEvent(blocks, {
      type: "interview.resolved",
      blockId: "interview1",
      timestamp: 4,
      answers: [
        {
          questionId: null,
          question: "Which library?",
          values: ["lodash"],
          notes: null,
          selection: null,
        },
      ],
    });

    const skipped = expectInterviewBlock(blocks[0]);
    expect(skipped.outcome).toBe("skipped");
    expect(skipped.answers).toEqual([]);
    expect(skipped.draftAnswers).toEqual([draft]);
    expect(skipped.error).toBe("Not now");
    expect(skipped.settlement).toBeNull();
    expect(skipped.delivery).toBeNull();
    expect(skipped.diagnostics).toEqual([
      {
        diagnosticId: "runtime:interview.errored:interview1:3",
        code: "runtime.interview_errored",
        source: "runtime",
      },
    ]);
  });

  it("keeps a schema-degraded answered outcome payload-authoritative through later runtime events", () => {
    const submitted = {
      questionId: "q1",
      question: "Which library?",
      values: ["date-fns"],
      notes: null,
      selection: null,
    };
    const parsed = interviewBlockSchema.parse({
      blockId: "interview1",
      status: "completed",
      timestamp: 2,
      parentBlockId: null,
      type: "interview",
      toolName: "AskUserQuestion",
      title: "Question",
      description: "Pick one",
      questions: [
        {
          questionId: "q1",
          question: "Which library?",
          header: "Library",
          options: [{ label: "date-fns", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      answers: [submitted],
      error: null,
      metadata: null,
      outcome: "answered",
      draftAnswers: [],
      settlement: { settlementId: "s", source: "orchestrator" },
      diagnostics: [],
      delivery: null,
      settlementExtensions: {},
    });
    expect(parsed.settlement).toBeNull();
    expect(parsed.outcome).toBe("answered");

    let blocks: ContentBlock[] = [parsed];
    blocks = accumulateEvent(blocks, {
      type: "interview.errored",
      blockId: "interview1",
      timestamp: 3,
      error: "adapter cleanup",
    });
    blocks = accumulateEvent(blocks, {
      type: "interview.resolved",
      blockId: "interview1",
      timestamp: 4,
      answers: [
        {
          questionId: "q1",
          question: "Which library?",
          values: ["lodash"],
          notes: null,
          selection: null,
        },
      ],
    });

    const answered = expectInterviewBlock(blocks[0]);
    expect(answered.outcome).toBe("answered");
    expect(answered.answers).toEqual([submitted]);
    expect(answered.draftAnswers).toEqual([]);
    expect(answered.error).toBeNull();
    expect(answered.settlement).toBeNull();
    expect(answered.diagnostics).toEqual([
      {
        diagnosticId: "runtime:interview.errored:interview1:3",
        code: "runtime.interview_errored",
        source: "runtime",
      },
    ]);
  });

  it("lets a runtime settlement repair a genuinely ambiguous legacy terminal block", () => {
    // outcome null + settlement null + legacy terminal status is the
    // unowned reading: a crash before projection, or a pre-1.7 row.
    // A runtime resolution MUST be allowed to fill that hole.
    const parsed = interviewBlockSchema.parse({
      blockId: "interview1",
      status: "errored",
      timestamp: 2,
      parentBlockId: null,
      type: "interview",
      toolName: "AskUserQuestion",
      title: "Question",
      description: "Pick one",
      questions: [
        {
          questionId: null,
          question: "Which library?",
          header: "Library",
          options: [{ label: "date-fns", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      answers: [],
      error: "legacy error",
      metadata: null,
    });
    expect(parsed.outcome).toBeNull();
    expect(parsed.settlement).toBeNull();
    expect(parsed.status).toBe("errored");

    const answers = [
      {
        questionId: null,
        question: "Which library?",
        values: ["date-fns"],
        notes: null,
        selection: null,
      },
    ];
    const blocks = accumulateEvent([parsed], {
      type: "interview.resolved",
      blockId: "interview1",
      timestamp: 3,
      answers,
    });

    const repaired = expectInterviewBlock(blocks[0]);
    expect(repaired.outcome).toBe("answered");
    expect(repaired.answers).toEqual(answers);
    expect(repaired.settlement).toEqual({
      settlementId: "runtime:interview.resolved:interview1:3",
      source: "runtime",
    });
    expect(repaired.status).toBe("completed");
    expect(repaired.error).toBeNull();
  });

  it("treats two same-type runtime events at the same blockId and timestamp as a replay", () => {
    // Runtime events have no event id. The derived settlement id collides
    // when type, blockId and timestamp match, so the second reads as a
    // replay of the first. Containment: it cannot install its own
    // answers/outcome/drafts/delivery, and a colliding diagnostic does
    // not multiply.
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "interview.requested",
      blockId: "interview1",
      timestamp: 1,
      toolName: "AskUserQuestion",
      title: "Question",
      questions: [
        {
          questionId: null,
          question: "Which library?",
          header: "Library",
          options: [{ label: "date-fns", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
    });
    blocks = accumulateEvent(blocks, {
      type: "interview.resolved",
      blockId: "interview1",
      timestamp: 2,
      answers: [
        {
          questionId: null,
          question: "Which library?",
          values: ["date-fns"],
          notes: null,
          selection: null,
        },
      ],
    });
    const afterFirst = expectInterviewBlock(blocks[0]);
    const firstAnswers = afterFirst.answers;
    const firstOutcome = afterFirst.outcome;
    const firstDrafts = afterFirst.draftAnswers;
    const firstDelivery = afterFirst.delivery;
    const firstDiagnostics = afterFirst.diagnostics;

    blocks = accumulateEvent(blocks, {
      type: "interview.resolved",
      blockId: "interview1",
      timestamp: 2,
      answers: [
        {
          questionId: null,
          question: "Which library?",
          values: ["lodash"],
          notes: "different payload",
          selection: null,
        },
      ],
    });
    const afterCollision = expectInterviewBlock(blocks[0]);
    expect(afterCollision.answers).toEqual(firstAnswers);
    expect(afterCollision.outcome).toBe(firstOutcome);
    expect(afterCollision.draftAnswers).toEqual(firstDrafts);
    expect(afterCollision.delivery).toBe(firstDelivery);
    expect(afterCollision.diagnostics).toBe(firstDiagnostics);
    expect(afterCollision.answers[0]?.values).toEqual(["date-fns"]);
  });

  it("dedupes a colliding errored diagnostic and records one at a distinct timestamp", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "interview.requested",
      blockId: "interview1",
      timestamp: 1,
      toolName: "AskUserQuestion",
      title: "Question",
      questions: [],
    });
    blocks = accumulateEvent(blocks, {
      type: "interview.errored",
      blockId: "interview1",
      timestamp: 2,
      error: "first failure",
    });
    const afterFirst = expectInterviewBlock(blocks[0]);
    expect(afterFirst.outcome).toBe("failed");
    expect(afterFirst.error).toBe("first failure");
    expect(afterFirst.diagnostics).toEqual([
      {
        diagnosticId: "runtime:interview.errored:interview1:2",
        code: "runtime.interview_errored",
        source: "runtime",
      },
    ]);

    blocks = accumulateEvent(blocks, {
      type: "interview.errored",
      blockId: "interview1",
      timestamp: 2,
      error: "colliding different payload",
    });
    const afterCollision = expectInterviewBlock(blocks[0]);
    expect(afterCollision.error).toBe("first failure");
    expect(afterCollision.outcome).toBe("failed");
    expect(afterCollision.draftAnswers).toEqual([]);
    expect(afterCollision.delivery).toBeNull();
    expect(afterCollision.diagnostics).toHaveLength(1);
    expect(afterCollision.diagnostics).toEqual(afterFirst.diagnostics);

    blocks = accumulateEvent(blocks, {
      type: "interview.errored",
      blockId: "interview1",
      timestamp: 3,
      error: "later distinct failure",
    });
    const afterDistinct = expectInterviewBlock(blocks[0]);
    // Distinct identity, losing path: outcome/reason stay, the new
    // diagnostic is recorded because its id is not the colliding one.
    expect(afterDistinct.outcome).toBe("failed");
    expect(afterDistinct.error).toBe("first failure");
    expect(afterDistinct.diagnostics).toEqual([
      {
        diagnosticId: "runtime:interview.errored:interview1:2",
        code: "runtime.interview_errored",
        source: "runtime",
      },
      {
        diagnosticId: "runtime:interview.errored:interview1:3",
        code: "runtime.interview_errored",
        source: "runtime",
      },
    ]);
  });

  // ── file change events ───────────────────────────────────────

  it("file_change.started creates FileChangeBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "file_change.started",
      blockId: "fc1",
      timestamp: 1,
      filePath: "/src/index.ts",
      operation: "edit",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("file_change");
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as FileChangeBlock).filePath).toBe("/src/index.ts");
    expect((blocks[0] as FileChangeBlock).diffSource).toBe("none");
  });

  it("file_change.completed updates FileChangeBlock with snapshot content", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "file_change.started",
      blockId: "fc1",
      timestamp: 1,
      filePath: "/src/index.ts",
      operation: "edit",
    });
    blocks = accumulateEvent(blocks, {
      type: "file_change.completed",
      blockId: "fc1",
      timestamp: 2,
      filePath: "/src/index.ts",
      operation: "edit",
      diffSource: "snapshot",
      beforeHash: "a".repeat(64),
      afterHash: "b".repeat(64),
      additions: 1,
      deletions: 1,
      reason: "snapshot",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("completed");
    const block = blocks[0] as FileChangeBlock;
    expect(block.diffSource).toBe("snapshot");
    expect(block.beforeHash).toBe("a".repeat(64));
    expect(block.afterHash).toBe("b".repeat(64));
    expect(block.additions).toBe(1);
    expect(block.deletions).toBe(1);
    expect(block.reason).toBe("snapshot");
  });

  it("honors explicit null parentBlockId updates as top-level", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "file_change.started",
      blockId: "fc1",
      timestamp: 1,
      parentBlockId: "subagent-1",
      filePath: "/src/index.ts",
      operation: "edit",
    });
    blocks = accumulateEvent(blocks, {
      type: "file_change.completed",
      blockId: "fc1",
      timestamp: 2,
      parentBlockId: null,
      filePath: "/src/index.ts",
      operation: "edit",
      diffSource: "snapshot",
      beforeHash: "a".repeat(64),
      afterHash: "b".repeat(64),
      additions: 1,
      deletions: 1,
      reason: "snapshot",
    });

    expect(blocks[0]).toMatchObject({ parentBlockId: null });
  });

  it("file_change.completed with reason='binary' lands as a none-diff block", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "file_change.completed",
      blockId: "fc3",
      timestamp: 2,
      filePath: "/assets/logo.png",
      operation: "edit",
      diffSource: "none",
      beforeHash: null,
      afterHash: null,
      additions: 0,
      deletions: 0,
      reason: "binary",
    });

    const block = blocks[0] as FileChangeBlock;
    expect(block.diffSource).toBe("none");
    expect(block.beforeHash).toBeNull();
    expect(block.afterHash).toBeNull();
    expect(block.reason).toBe("binary");
  });

  // ── command events ───────────────────────────────────────────

  it("command.started creates CommandBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "cmd1",
      timestamp: 1,
      command: "npm test",
      cwd: "/workspace",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("command");
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as CommandBlock).command).toBe("npm test");
    expect((blocks[0] as CommandBlock).cwd).toBe("/workspace");
  });

  it("command.completed updates CommandBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "cmd1",
      timestamp: 1,
      command: "npm test",
      cwd: "/workspace",
    });
    blocks = accumulateEvent(blocks, {
      type: "command.completed",
      blockId: "cmd1",
      timestamp: 2,
      command: "npm test",
      exitCode: 0,
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as CommandBlock).exitCode).toBe(0);
    expect((blocks[0] as CommandBlock).stopped).toBe(false);
  });

  it("a promotion re-emit marks the open command block instead of duplicating it", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "cmd1",
      timestamp: 1,
      command: "npm test",
      cwd: "/workspace",
    });
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "cmd1",
      timestamp: 9,
      command: "npm test",
      cwd: "/workspace",
      backgroundTask: true,
    });

    expect(blocks).toHaveLength(1);
    expect((blocks[0] as CommandBlock).backgroundTask).toBe(true);
    // The elapsed anchor is the FIRST sighting - the promotion is bookkeeping,
    // not a restart.
    expect(blocks[0].timestamp).toBe(1);
    expect(blocks[0].status).toBe("streaming");
  });

  it("a host-initiated stop settles the command as stopped, not failed", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "cmd1",
      timestamp: 1,
      command: "sleep 600",
      cwd: "/workspace",
      backgroundTask: true,
    });
    blocks = accumulateEvent(blocks, {
      type: "command.completed",
      blockId: "cmd1",
      timestamp: 2,
      command: "sleep 600",
      exitCode: -1,
      terminationReason: "stopped",
    });

    expect((blocks[0] as CommandBlock).stopped).toBe(true);
    expect((blocks[0] as CommandBlock).backgroundTask).toBe(true);
  });

  it("turn.completed keeps a backgrounded command streaming", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "bg",
      timestamp: 1,
      command: "npm run dev",
      cwd: "/workspace",
      backgroundTask: true,
    });
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "fg",
      timestamp: 1,
      command: "npm test",
      cwd: "/workspace",
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn1",
      timestamp: 3,
      turnId: "turn1",
    });

    const byId = new Map(blocks.map((block) => [block.blockId, block]));
    expect(byId.get("bg")?.status).toBe("streaming");
    expect(byId.get("fg")?.status).toBe("completed");
  });

  // ── sub-agent events ─────────────────────────────────────────

  it("subagent.started creates SubAgentBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "explorer",
      task: "Find the file",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("subagent");
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as SubAgentBlock).name).toBe("explorer");
    expect((blocks[0] as SubAgentBlock).progressUpdates).toEqual([]);
    expect((blocks[0] as SubAgentBlock).startedAt).toBe(1);
    expect((blocks[0] as SubAgentBlock).spawnToolCallId).toBeNull();
  });

  it("keeps an immutable startedAt and the spawn tool id across progress/completion", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 5,
      name: "explorer",
      task: "Investigate",
      spawnToolCallId: "toolu_42",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa1",
      timestamp: 9,
      update: "working",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 12,
      outcome: "completed",
      result: "done",
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.startedAt).toBe(5);
    expect(block.timestamp).toBe(12);
    expect(block.spawnToolCallId).toBe("toolu_42");
  });

  it("re-emitted subagent.started updates the open card's name in place (no duplicate)", () => {
    let blocks = makeBlocks();
    // Card opens with the placeholder name while the async name fetch is in
    // flight...
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "Subagent",
      task: "Investigate the auth flow",
      spawnToolCallId: "toolu_9",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa1",
      timestamp: 2,
      update: "rg --files",
    });
    // ...then the fetched nickname re-emits subagent.started (carrying no spawn
    // tool id of its own).
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 3,
      name: "Godel (explorer)",
      task: "Investigate the auth flow",
    });

    expect(blocks).toHaveLength(1); // updated in place, not duplicated
    expect((blocks[0] as SubAgentBlock).name).toBe("Godel (explorer)");
    expect((blocks[0] as SubAgentBlock).progressUpdates).toEqual([
      "rg --files",
    ]);
    expect(blocks[0].status).toBe("streaming");
    // startedAt is the immutable spawn time, preserved across the re-emit.
    expect((blocks[0] as SubAgentBlock).startedAt).toBe(1);
    expect((blocks[0] as SubAgentBlock).spawnToolCallId).toBe("toolu_9");
  });

  it("subagent.progress appends to progressUpdates array", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "explorer",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa1",
      timestamp: 2,
      update: "Searching...",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa1",
      timestamp: 3,
      update: "Found 3 files",
    });

    expect(blocks).toHaveLength(1);
    expect((blocks[0] as SubAgentBlock).progressUpdates).toEqual([
      "Searching...",
      "Found 3 files",
    ]);
  });

  it("subagent.progress without subagent.started creates a streaming SubAgentBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa1",
      timestamp: 1,
      update: "Searching...",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("subagent");
    expect(blocks[0].status).toBe("streaming");
    expect((blocks[0] as SubAgentBlock).name).toBeNull();
    expect((blocks[0] as SubAgentBlock).progressUpdates).toEqual([
      "Searching...",
    ]);
  });

  it("subagent.completed with outcome 'failed' marks the block errored, not completed", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "explorer",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 2,
      outcome: "failed",
      result: "hit a permission error",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("errored");
    expect((blocks[0] as SubAgentBlock).stopped).toBe(false);
    expect((blocks[0] as SubAgentBlock).result).toBe("hit a permission error");
  });

  it("subagent.completed with outcome 'stopped' marks the block errored and stopped", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "explorer",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 2,
      outcome: "stopped",
      result: "stopped by deadline",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("errored");
    expect((blocks[0] as SubAgentBlock).stopped).toBe(true);
  });

  it("subagent.completed finalizes SubAgentBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "explorer",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 2,
      outcome: "completed",
      result: "Done exploring",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as SubAgentBlock).stopped).toBe(false);
    expect((blocks[0] as SubAgentBlock).result).toBe("Done exploring");
  });

  it("subagent.completed without subagent.started creates a completed SubAgentBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 1,
      outcome: "completed",
      result: "Done exploring",
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("subagent");
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as SubAgentBlock).name).toBeNull();
    expect((blocks[0] as SubAgentBlock).progressUpdates).toEqual([]);
    expect((blocks[0] as SubAgentBlock).result).toBe("Done exploring");
    // No `started` was seen, so the spawn time is unknown: startedAt stays null
    // (not the completion time) so the card shows no misleading "0s" duration.
    expect((blocks[0] as SubAgentBlock).startedAt).toBeNull();
  });

  it("a post-completion subagent.started re-emit does not advance the completion timestamp", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1000,
      name: "Subagent",
      task: "Investigate",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 2000,
      outcome: "completed",
      result: "done",
    });
    // Codex resolves the nickname a beat later and re-emits subagent.started
    // (with Date.now()) AFTER the sub-agent already completed.
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 6000,
      name: "Godel (explorer)",
      task: "Investigate",
    });

    const block = blocks[0] as SubAgentBlock;
    // The name still updates in place...
    expect(block.name).toBe("Godel (explorer)");
    // ...but the completion timestamp stays at 2000, not the 6000 re-emit, so
    // the derived duration (timestamp - startedAt) is not inflated.
    expect(block.status).toBe("completed");
    expect(block.timestamp).toBe(2000);
    expect(block.startedAt).toBe(1000);
  });

  // ── T8: new-run discriminator (differing non-null spawn ids) ──

  it("subagent.started with a differing non-null spawnToolCallId reopens a terminal card as a new run", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1000,
      name: "explorer",
      agentType: "explore",
      task: "Investigate the auth flow",
      spawnToolCallId: "toolu_run1",
      parentBlockId: "sa-parent",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa1",
      timestamp: 1500,
      update: "rg --files",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 2000,
      outcome: "stopped",
      result: "stopped by idle",
    });

    // Continuation restart: same blockId, new spawn tool id (SendMessage tool_use_id).
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 3000,
      name: "explorer-restarted",
      agentType: "explore",
      task: "Continue from where you left off",
      spawnToolCallId: "toolu_run2",
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as SubAgentBlock;
    expect(block.status).toBe("streaming");
    expect(block.stopped).toBe(false);
    expect(block.result).toBeNull();
    expect(block.progressUpdates).toEqual([]);
    expect(block.task).toBe("Continue from where you left off");
    expect(block.spawnToolCallId).toBe("toolu_run2");
    expect(block.timestamp).toBe(3000);
    expect(block.startedAt).toBe(3000);
    expect(block.workflowMeta).toBeNull();
    // Identity fields carry over from the prior generation; the restart event
    // does not rewrite them when the new-run discriminator fires.
    expect(block.name).toBe("explorer");
    expect(block.agentType).toBe("explore");
    expect(block.parentBlockId).toBe("sa-parent");
  });

  it("subagent.started with the same spawnToolCallId refreshes without reopening a terminal card", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1000,
      name: "Subagent",
      task: "Investigate",
      spawnToolCallId: "toolu_same",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 2000,
      outcome: "completed",
      result: "done",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 6000,
      name: "Godel (explorer)",
      task: "Investigate",
      spawnToolCallId: "toolu_same",
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.status).toBe("completed");
    expect(block.result).toBe("done");
    expect(block.spawnToolCallId).toBe("toolu_same");
    expect(block.timestamp).toBe(2000);
    expect(block.startedAt).toBe(1000);
    expect(block.name).toBe("Godel (explorer)");
  });

  it("subagent.started with no spawnToolCallId refreshes without reopening a terminal card", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1000,
      name: "Subagent",
      task: "Investigate",
      spawnToolCallId: "toolu_9",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa1",
      timestamp: 1500,
      update: "rg --files",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa1",
      timestamp: 2000,
      outcome: "completed",
      result: "done",
    });
    // Codex-style nickname re-emit after completion: no spawn tool id of its own.
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 6000,
      name: "Godel (explorer)",
      task: "Investigate",
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.status).toBe("completed");
    expect(block.result).toBe("done");
    expect(block.progressUpdates).toEqual(["rg --files"]);
    expect(block.spawnToolCallId).toBe("toolu_9");
    expect(block.timestamp).toBe(2000);
    expect(block.startedAt).toBe(1000);
    expect(block.name).toBe("Godel (explorer)");
  });

  it("subagent.started(parentBlockId=A) followed by progress/completed persists parentBlockId=A", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa-nested",
      timestamp: 1,
      name: "nested explorer",
      parentBlockId: "sa-parent",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa-nested",
      timestamp: 2,
      update: "rg --files",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa-nested",
      timestamp: 3,
      outcome: "completed",
      result: "done",
    });

    expect(blocks[0]).toMatchObject({ parentBlockId: "sa-parent" });
  });

  it("a subagent.started name re-emit without parentBlockId does not clear it", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa-nested",
      timestamp: 1,
      name: "Subagent",
      parentBlockId: "sa-parent",
    });
    // Codex-style async nickname re-emit, carrying no parentBlockId of its own.
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa-nested",
      timestamp: 2,
      name: "Godel (explorer)",
    });

    expect(blocks[0]).toMatchObject({
      name: "Godel (explorer)",
      parentBlockId: "sa-parent",
    });
  });

  it("an explicit null parentBlockId on subagent.started clears it to top-level", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 1,
      name: "Subagent",
      parentBlockId: "sa-parent",
    });
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa1",
      timestamp: 2,
      name: "Subagent",
      parentBlockId: null,
    });

    expect(blocks[0]).toMatchObject({ parentBlockId: null });
  });

  it("orphan subagent.progress/subagent.completed fallbacks carry parentBlockId", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.progress",
      blockId: "sa-nested",
      timestamp: 1,
      update: "rg --files",
      parentBlockId: "sa-parent",
    });
    expect(blocks[0]).toMatchObject({ parentBlockId: "sa-parent" });

    blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.completed",
      blockId: "sa-nested-2",
      timestamp: 1,
      outcome: "completed",
      result: "done",
      parentBlockId: "sa-parent",
    });
    expect(blocks[0]).toMatchObject({ parentBlockId: "sa-parent" });
  });

  // ── workflow events (dual-written onto a subagent block) ──────

  it("workflow.started creates a dual-written SubAgentBlock with workflowMeta", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1,
      name: "review",
      intent: "Review the diff",
      spawnToolCallId: "toolu_workflow_1",
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as SubAgentBlock;
    expect(block.type).toBe("subagent");
    expect(block.name).toBe("review");
    expect(block.task).toBe("Review the diff");
    expect(block.spawnToolCallId).toBe("toolu_workflow_1");
    expect(block.workflowMeta).toEqual({
      name: "review",
      intent: "Review the diff",
      activity: [],
      agentsStarted: null,
      agentsFinished: null,
      totalTokens: null,
    });
  });

  it("workflow.progress accumulates activity, counts, and tokens onto workflowMeta and progressUpdates", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1,
      name: "review",
      intent: "Review the diff",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.progress",
      blockId: "wf-1",
      timestamp: 2,
      activity: { kind: "phase", text: "Find" },
      agentsStarted: 16,
      agentsFinished: 0,
      totalTokens: 5000,
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.progress",
      blockId: "wf-1",
      timestamp: 3,
      activity: { kind: "label", text: "find:host-core" },
      agentsStarted: 16,
      agentsFinished: 3,
      totalTokens: 120000,
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.progressUpdates).toEqual(["Find", "find:host-core"]);
    expect(block.workflowMeta).toMatchObject({
      activity: [
        { kind: "phase", text: "Find" },
        { kind: "label", text: "find:host-core" },
      ],
      agentsStarted: 16,
      agentsFinished: 3,
      totalTokens: 120000,
    });
  });

  it("workflow.progress with no new activity preserves counts/tokens without re-appending", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1,
      name: "review",
      intent: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.progress",
      blockId: "wf-1",
      timestamp: 2,
      activity: { kind: "phase", text: "Find" },
      agentsStarted: 16,
      agentsFinished: 0,
      totalTokens: 1000,
    });
    // A later tick with no new milestone, just a token refresh.
    blocks = accumulateEvent(blocks, {
      type: "workflow.progress",
      blockId: "wf-1",
      timestamp: 3,
      activity: null,
      totalTokens: 2000,
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.progressUpdates).toEqual(["Find"]);
    expect(block.workflowMeta).toMatchObject({
      activity: [{ kind: "phase", text: "Find" }],
      agentsStarted: 16,
      agentsFinished: 0,
      totalTokens: 2000,
    });
  });

  it("workflow.progress with no existing block creates a dual-written SubAgentBlock with workflowMeta", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.progress",
      blockId: "wf-1",
      timestamp: 1,
      activity: { kind: "phase", text: "Find" },
      agentsStarted: 16,
      agentsFinished: 0,
      totalTokens: 5000,
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as SubAgentBlock;
    expect(block.type).toBe("subagent");
    expect(block.name).toBeNull();
    expect(block.task).toBeNull();
    expect(block.progressUpdates).toEqual(["Find"]);
    expect(block.workflowMeta).toEqual({
      name: "",
      intent: null,
      activity: [{ kind: "phase", text: "Find" }],
      agentsStarted: 16,
      agentsFinished: 0,
      totalTokens: 5000,
    });
  });

  it("workflow.completed finalizes the dual-written SubAgentBlock", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1,
      name: "review",
      intent: "Review the diff",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.completed",
      blockId: "wf-1",
      timestamp: 2,
      outcome: "completed",
      result: "3 findings",
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as SubAgentBlock;
    expect(block.status).toBe("completed");
    expect(block.result).toBe("3 findings");
    expect(block.workflowMeta).toMatchObject({ name: "review" });
  });

  it("workflow.completed without workflow.started creates a completed SubAgentBlock with workflowMeta", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.completed",
      blockId: "wf-1",
      timestamp: 1,
      outcome: "failed",
      result: "hit a permission error",
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as SubAgentBlock;
    expect(block.type).toBe("subagent");
    expect(block.status).toBe("errored");
    expect(block.result).toBe("hit a permission error");
    expect(block.workflowMeta).not.toBeNull();
  });

  it("a workflow.started re-emit without parentBlockId does not clear a nested parentBlockId", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1,
      name: "review",
      intent: "Review the diff",
      parentBlockId: "parent-block",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 2,
      name: "review",
      intent: null,
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.parentBlockId).toBe("parent-block");
    expect(block.task).toBe("Review the diff");
    expect(block.workflowMeta?.intent).toBe("Review the diff");
  });

  it("workflow.started with a differing non-null spawnToolCallId reopens a terminal workflow card as a new run", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1000,
      name: "review",
      intent: "Review the diff",
      spawnToolCallId: "toolu_wf_run1",
      parentBlockId: "parent-block",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.progress",
      blockId: "wf-1",
      timestamp: 1500,
      activity: { kind: "phase", text: "Find" },
      agentsStarted: 16,
      agentsFinished: 3,
      totalTokens: 120000,
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.completed",
      blockId: "wf-1",
      timestamp: 2000,
      outcome: "stopped",
      result: "stopped by idle",
    });

    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 3000,
      name: "review-restarted",
      intent: "Continue the review fleet",
      spawnToolCallId: "toolu_wf_run2",
    });

    expect(blocks).toHaveLength(1);
    const block = blocks[0] as SubAgentBlock;
    expect(block.status).toBe("streaming");
    expect(block.stopped).toBe(false);
    expect(block.result).toBeNull();
    expect(block.progressUpdates).toEqual([]);
    expect(block.task).toBe("Continue the review fleet");
    expect(block.spawnToolCallId).toBe("toolu_wf_run2");
    expect(block.timestamp).toBe(3000);
    expect(block.startedAt).toBe(3000);
    // Prior-generation identity carries; run-scoped workflow counters reset.
    expect(block.name).toBe("review");
    expect(block.parentBlockId).toBe("parent-block");
    expect(block.workflowMeta).toEqual({
      name: "review",
      intent: "Continue the review fleet",
      activity: [],
      agentsStarted: null,
      agentsFinished: null,
      totalTokens: null,
    });
  });

  it("workflow.started with the same spawnToolCallId refreshes without reopening a terminal card", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1000,
      name: "review",
      intent: "Review the diff",
      spawnToolCallId: "toolu_wf_same",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.completed",
      blockId: "wf-1",
      timestamp: 2000,
      outcome: "completed",
      result: "3 findings",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 6000,
      name: "review (refreshed)",
      intent: "Review the diff",
      spawnToolCallId: "toolu_wf_same",
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.status).toBe("completed");
    expect(block.result).toBe("3 findings");
    expect(block.spawnToolCallId).toBe("toolu_wf_same");
    expect(block.timestamp).toBe(2000);
    expect(block.startedAt).toBe(1000);
    expect(block.name).toBe("review (refreshed)");
  });

  it("workflow.started with no spawnToolCallId refreshes without reopening a terminal card", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 1000,
      name: "review",
      intent: "Review the diff",
      spawnToolCallId: "toolu_wf_9",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.progress",
      blockId: "wf-1",
      timestamp: 1500,
      activity: { kind: "phase", text: "Find" },
      agentsStarted: 16,
      agentsFinished: 0,
      totalTokens: 5000,
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.completed",
      blockId: "wf-1",
      timestamp: 2000,
      outcome: "completed",
      result: "3 findings",
    });
    blocks = accumulateEvent(blocks, {
      type: "workflow.started",
      blockId: "wf-1",
      timestamp: 6000,
      name: "review (named)",
      intent: null,
    });

    const block = blocks[0] as SubAgentBlock;
    expect(block.status).toBe("completed");
    expect(block.result).toBe("3 findings");
    expect(block.progressUpdates).toEqual(["Find"]);
    expect(block.spawnToolCallId).toBe("toolu_wf_9");
    expect(block.timestamp).toBe(2000);
    expect(block.startedAt).toBe(1000);
    expect(block.name).toBe("review (named)");
    expect(block.task).toBe("Review the diff");
    expect(block.workflowMeta?.intent).toBe("Review the diff");
    expect(block.workflowMeta?.agentsStarted).toBe(16);
  });
});

describe("accumulateTurnContent", () => {
  it("increments blocksVersion only when a runtime event changes blocks", () => {
    let state = createTurnContentState();
    state = accumulateTurnContent(state, {
      type: "turn.started",
      blockId: "turn-1",
      turnId: "turn-1",
      timestamp: 1,
    });
    expect(state.blocksVersion).toBe(0);

    state = accumulateTurnContent(state, {
      type: "text.delta",
      blockId: "text-1",
      timestamp: 2,
      delta: "Hello",
    });
    expect(state.blocksVersion).toBe(1);

    state = accumulateTurnContent(state, {
      type: "text.completed",
      blockId: "text-1",
      timestamp: 3,
    });
    expect(state.blocksVersion).toBe(2);

    const unchanged = accumulateTurnContent(state, {
      type: "text.completed",
      blockId: "text-1",
      timestamp: 4,
    });
    expect(unchanged).toBe(state);
    expect(unchanged.blocksVersion).toBe(2);
  });
});

describe("turn-end finalization of streaming blocks", () => {
  function startedActionBlocks(): ContentBlock[] {
    let blocks: ContentBlock[] = [];
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa",
      timestamp: 1,
      name: "explorer",
      task: "investigate",
    });
    blocks = accumulateEvent(blocks, {
      type: "file_change.started",
      blockId: "fc",
      timestamp: 2,
      filePath: "/repo/a.ts",
      operation: "modify",
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc",
      timestamp: 3,
      toolName: "read",
      input: {},
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "cmd",
      timestamp: 4,
      command: "ls",
      cwd: "/",
    });
    return blocks;
  }

  it("marks every in-flight action block 'interrupted' on turn.stopped (sub-agent, file edit, tool, command)", () => {
    let blocks = startedActionBlocks();
    expect(blocks.every((b) => b.status === "streaming")).toBe(true);

    // The user hits Stop - in-flight actions are interrupted, not a misleading
    // green "completed", and not a red "errored".
    blocks = accumulateEvent(blocks, {
      type: "turn.stopped",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
    });

    expect(blocks.map((b) => b.status)).toEqual([
      "interrupted",
      "interrupted",
      "interrupted",
      "interrupted",
    ]);
  });

  it("marks every in-flight action block 'superseded' on a steer-restart turn.interrupted", () => {
    let blocks = startedActionBlocks();

    blocks = accumulateEvent(blocks, {
      type: "turn.interrupted",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
      reason: "Turn interrupted to run a queued steering request.",
      code: "STEER_RESTART",
      recoverable: true,
    });

    expect(blocks.map((b) => b.status)).toEqual([
      "superseded",
      "superseded",
      "superseded",
      "superseded",
    ]);
  });

  it("completes turn-scoped action blocks but keeps a backgrounded subagent streaming on a clean turn.completed", () => {
    let blocks = startedActionBlocks();
    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
    });
    // At a clean turn end, the background subagent stays live. The other
    // three actions here are turn-scoped and finish with the turn.
    expect(blocks.map((b) => b.status)).toEqual([
      "streaming",
      "completed",
      "completed",
      "completed",
    ]);
  });

  it("keeps streaming descendants of detached roots open on a clean turn.completed", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa",
      timestamp: 1,
      name: "explorer",
      task: "investigate",
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "sa-tool",
      parentBlockId: "sa",
      timestamp: 2,
      toolName: "read",
      input: {},
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "file_change.started",
      blockId: "sa-file",
      parentBlockId: "sa-tool",
      timestamp: 3,
      filePath: "/repo/a.ts",
      operation: "modify",
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "bg-tool",
      timestamp: 4,
      toolName: "Bash",
      input: {},
      agentMessageSend: null,
      backgroundTask: true,
    });
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "bg-command",
      parentBlockId: "bg-tool",
      timestamp: 5,
      command: "sleep 60",
      cwd: "/repo",
    });

    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn",
      timestamp: 6,
      turnId: "turn",
    });

    expect(blocks.map((block) => [block.blockId, block.status])).toEqual([
      ["sa", "streaming"],
      ["sa-tool", "streaming"],
      ["sa-file", "streaming"],
      ["bg-tool", "streaming"],
      ["bg-command", "streaming"],
    ]);
  });

  it("keeps a running command and the approval that shares its id apart on a clean turn.completed", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "subagent.started",
      blockId: "sa",
      timestamp: 1,
      name: "explorer",
    });
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "call",
      parentBlockId: "sa",
      timestamp: 2,
      command: "git push",
      cwd: "/repo",
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "call",
      timestamp: 3,
      toolName: "command",
      description: "command",
    });
    const approval = blocks[2];

    blocks = accumulateEvent(blocks, {
      type: "turn.completed",
      blockId: "turn",
      timestamp: 4,
      turnId: "turn",
    });

    expect(blocks.map((block) => [block.type, block.status])).toEqual([
      ["subagent", "streaming"],
      ["command", "streaming"],
      ["approval", "streaming"],
    ]);
    expect(blocks[2]).toEqual(approval);
  });

  it("treats a non-steer turn.interrupted as 'interrupted'", () => {
    let blocks = startedActionBlocks();
    blocks = accumulateEvent(blocks, {
      type: "turn.interrupted",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
      reason: "Provider stream failed.",
      recoverable: false,
    });
    expect(blocks.map((b) => b.status)).toEqual([
      "interrupted",
      "interrupted",
      "interrupted",
      "interrupted",
    ]);
  });

  it("always completes text/reasoning content on Stop (a partial thought is not interrupted)", () => {
    let blocks: ContentBlock[] = [];
    blocks = accumulateEvent(blocks, {
      type: "text.delta",
      blockId: "tx",
      timestamp: 1,
      delta: "partial answer",
    });
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "rs",
      timestamp: 2,
      delta: "thinking",
    });
    blocks = accumulateEvent(blocks, {
      type: "turn.stopped",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
    });
    const byId = (id: string) => blocks.find((b) => b.blockId === id)!;
    expect(byId("tx").status).toBe("completed");
    expect(byId("rs").status).toBe("completed");
  });

  it("preserves the start timestamp of interrupted tool_call/command (the GUI elapsed anchor) but advances reasoning's", () => {
    let blocks: ContentBlock[] = [];
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc",
      timestamp: 10,
      toolName: "read",
      input: {},
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "cmd",
      timestamp: 11,
      command: "ls",
      cwd: "/",
    });
    blocks = accumulateEvent(blocks, {
      type: "reasoning.delta",
      blockId: "rs",
      timestamp: 12,
      delta: "thinking",
    });

    blocks = accumulateEvent(blocks, {
      type: "turn.stopped",
      blockId: "turn",
      timestamp: 99,
      turnId: "turn",
    });

    const byId = (id: string) => blocks.find((b) => b.blockId === id)!;
    // tool_call / command: interrupted, and timestamp (the start anchor) preserved.
    expect(byId("tc").status).toBe("interrupted");
    expect(byId("tc").timestamp).toBe(10);
    expect(byId("cmd").status).toBe("interrupted");
    expect(byId("cmd").timestamp).toBe(11);
    // reasoning: completed (content, not a failed action) and timestamp (the
    // completion time, drives "Thought for Xs") advanced to the turn-end instant.
    expect(byId("rs").status).toBe("completed");
    expect(byId("rs").timestamp).toBe(99);
  });
});

describe("accumulateEvent - artifact_operation", () => {
  function expectArtifactOpBlock(
    block: ContentBlock | undefined,
  ): Extract<ContentBlock, { type: "artifact_operation" }> {
    if (block?.type !== "artifact_operation") {
      throw new Error("Expected an artifact_operation block");
    }
    return block;
  }

  it("appends a completed artifact_operation block keyed by blockId", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "fc1:artifact-op:0",
      timestamp: 5,
      operation: "create",
      kind: "spec",
      artifactId: "spec-1",
      title: "Spec Title",
    });

    expect(blocks).toHaveLength(1);
    const block = expectArtifactOpBlock(blocks[0]);
    expect(block.status).toBe("completed");
    expect(block.operation).toBe("create");
    expect(block.kind).toBe("spec");
    expect(block.artifactId).toBe("spec-1");
    expect(block.title).toBe("Spec Title");
    expect(block.timestamp).toBe(5);
  });

  it("upserts in place on a re-emit with the same blockId (no duplicate)", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "fc1:artifact-op:0",
      timestamp: 5,
      operation: "create",
      kind: "spec",
      artifactId: "spec-1",
    });
    // A late re-resolution replaces the earlier emit for the same action+index.
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "fc1:artifact-op:0",
      timestamp: 7,
      operation: "update",
      kind: "spec",
      artifactId: "spec-1",
    });

    expect(blocks).toHaveLength(1);
    const block = expectArtifactOpBlock(blocks[0]);
    expect(block.operation).toBe("update");
    expect(block.timestamp).toBe(7);
  });

  it("preserves existing artifact diff hashes when a re-emit omits them", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "fc1:artifact-op:0",
      timestamp: 5,
      operation: "update",
      kind: "spec",
      artifactId: "spec-1",
      beforeHash: "before",
      afterHash: "after",
    });
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "fc1:artifact-op:0",
      timestamp: 7,
      operation: "update",
      kind: "spec",
      artifactId: "spec-1",
    });
    expect(expectArtifactOpBlock(blocks[0]).beforeHash).toBe("before");
    expect(expectArtifactOpBlock(blocks[0]).afterHash).toBe("after");

    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "fc1:artifact-op:0",
      timestamp: 8,
      operation: "update",
      kind: "spec",
      artifactId: "spec-1",
      beforeHash: null,
      afterHash: null,
    });

    expect(blocks).toHaveLength(1);
    const block = expectArtifactOpBlock(blocks[0]);
    expect(block.beforeHash).toBeNull();
    expect(block.afterHash).toBeNull();
  });

  it("keeps distinct indexed blockIds as separate cards (cascade delete)", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "bash1:artifact-op:0",
      timestamp: 5,
      operation: "delete",
      kind: "ticket",
      artifactId: "ticket-1",
    });
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "bash1:artifact-op:1",
      timestamp: 5,
      operation: "delete",
      kind: "ticket",
      artifactId: "ticket-2",
    });

    expect(blocks).toHaveLength(2);
    expect(expectArtifactOpBlock(blocks[0]).artifactId).toBe("ticket-1");
    expect(expectArtifactOpBlock(blocks[1]).artifactId).toBe("ticket-2");
  });

  it("nests under a parent block when parentBlockId is set", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "artifact_operation",
      blockId: "fc1:artifact-op:0",
      timestamp: 5,
      parentBlockId: "subagent-1",
      operation: "create",
      kind: "review",
      artifactId: "review-1",
    });

    expect(expectArtifactOpBlock(blocks[0]).parentBlockId).toBe("subagent-1");
  });
});

describe("accumulateEvent - provider_notice.upsert", () => {
  function expectProviderNoticeTextBlock(
    block: ContentBlock | undefined,
  ): TextBlock {
    if (block?.type !== "text") {
      throw new Error("Expected a text block");
    }
    return block;
  }

  it("creates a compatibility-safe text block carrying the fallback text and providerNotice enrichment", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "provider_notice.upsert",
      blockId: "provider-notice:codex:turn-1:model-rerouted",
      timestamp: 10,
      parentBlockId: null,
      harnessId: "codex",
      noticeKind: "model_rerouted",
      tone: "warning",
      status: "completed",
      title: "Model changed",
      message: "Codex switched from gpt-5 to gpt-5-safe.",
      details: [{ label: "Reason", value: "highRiskCyberActivity" }],
      fallbackText:
        "Codex switched from gpt-5 to gpt-5-safe (highRiskCyberActivity).",
      metadata: {
        type: "model_rerouted",
        fromModel: "gpt-5",
        toModel: "gpt-5-safe",
        reason: "highRiskCyberActivity",
      },
    });

    expect(blocks).toHaveLength(1);
    const block = expectProviderNoticeTextBlock(blocks[0]);
    expect(block.blockId).toBe("provider-notice:codex:turn-1:model-rerouted");
    expect(block.status).toBe("completed");
    expect(block.timestamp).toBe(10);
    expect(block.text).toBe(
      "Codex switched from gpt-5 to gpt-5-safe (highRiskCyberActivity).",
    );
    expect(block.providerNotice).toEqual({
      harnessId: "codex",
      noticeKind: "model_rerouted",
      tone: "warning",
      title: "Model changed",
      message: "Codex switched from gpt-5 to gpt-5-safe.",
      details: [{ label: "Reason", value: "highRiskCyberActivity" }],
      metadata: {
        type: "model_rerouted",
        fromModel: "gpt-5",
        toModel: "gpt-5-safe",
        reason: "highRiskCyberActivity",
      },
    });
  });

  it("replaces the rendered fields and fallback text in place on a repeat upsert for the same blockId (no duplicate row)", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "provider_notice.upsert",
      blockId: "provider-notice:codex:turn-2:safety-buffering",
      timestamp: 1,
      parentBlockId: null,
      harnessId: "codex",
      noticeKind: "safety_buffering",
      tone: "info",
      status: "streaming",
      title: "Safety check in progress",
      message: "Buffering with gpt-5.",
      details: [{ label: "Model", value: "gpt-5" }],
      fallbackText: "Codex is running a safety check.",
      metadata: {
        type: "safety_buffering",
        model: "gpt-5",
        fasterModel: null,
        useCases: ["cyber"],
        reasons: ["trustedAccessForCyber"],
        terminalReason: null,
      },
    });
    blocks = accumulateEvent(blocks, {
      type: "provider_notice.upsert",
      blockId: "provider-notice:codex:turn-2:safety-buffering",
      timestamp: 2,
      parentBlockId: null,
      harnessId: "codex",
      noticeKind: "safety_buffering",
      tone: "info",
      status: "completed",
      title: "Safety check complete",
      message: null,
      details: [{ label: "Model", value: "gpt-5" }],
      fallbackText: "Codex completed a safety check.",
      metadata: {
        type: "safety_buffering",
        model: "gpt-5",
        fasterModel: null,
        useCases: ["cyber"],
        reasons: ["trustedAccessForCyber"],
        terminalReason: "showBufferingUi=false",
      },
    });

    expect(blocks).toHaveLength(1);
    const block = expectProviderNoticeTextBlock(blocks[0]);
    expect(block.status).toBe("completed");
    expect(block.timestamp).toBe(2);
    expect(block.text).toBe("Codex completed a safety check.");
    expect(block.providerNotice?.title).toBe("Safety check complete");
    expect(block.providerNotice?.message).toBeNull();
    expect(block.providerNotice?.metadata).toEqual({
      type: "safety_buffering",
      model: "gpt-5",
      fasterModel: null,
      useCases: ["cyber"],
      reasons: ["trustedAccessForCyber"],
      terminalReason: "showBufferingUi=false",
    });
  });

  it("nests under a parent block when parentBlockId is set (sub-agent thread)", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "provider_notice.upsert",
      blockId: "provider-notice:codex:turn-3:model-verification",
      timestamp: 1,
      parentBlockId: "subagent-1",
      harnessId: "codex",
      noticeKind: "model_verification",
      tone: "info",
      status: "completed",
      title: "Model verification active",
      message: "Trusted access for cyber.",
      details: [{ label: "Verifications", value: "trustedAccessForCyber" }],
      fallbackText: "Model verification active: trustedAccessForCyber.",
      metadata: {
        type: "model_verification",
        verifications: ["trustedAccessForCyber"],
      },
    });

    expect(expectProviderNoticeTextBlock(blocks[0]).parentBlockId).toBe(
      "subagent-1",
    );
  });

  it("is not treated as an action block: a still-streaming provider notice completes (never interrupted/superseded) on turn end", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "provider_notice.upsert",
      blockId: "provider-notice:codex:turn-4:safety-buffering",
      timestamp: 1,
      parentBlockId: null,
      harnessId: "codex",
      noticeKind: "safety_buffering",
      tone: "info",
      status: "streaming",
      title: "Safety check in progress",
      message: null,
      details: [],
      fallbackText: "Codex is running a safety check.",
      metadata: null,
    });

    blocks = accumulateEvent(blocks, {
      type: "turn.interrupted",
      blockId: "turn",
      timestamp: 5,
      turnId: "turn",
      reason: "Turn interrupted to run a queued steering request.",
      code: "STEER_RESTART",
      recoverable: true,
    });

    const block = expectProviderNoticeTextBlock(blocks[0]);
    // text/reasoning content is always finalized "completed" regardless of the
    // terminal turn outcome - a provider notice must never surface as a
    // misleading "interrupted"/"superseded" action status.
    expect(block.status).toBe("completed");
    expect(block.timestamp).toBe(5);
    expect(block.providerNotice).not.toBeNull();
  });

  // ── steer provenance ────────────────────────────────────────
  //
  // The steered USER row is the primary record of who sent a steered message,
  // but it and this block are not equally durable (the block is rewritten on
  // every checkpoint; the row is written once). So the block carries the sender
  // too, and a renderer holding only the block can still tell an agent-to-agent
  // steer from a human one instead of rendering it as user-authored text.
  it("carries an agent sender from the steer.submitted event onto the steer block", () => {
    const blocks = accumulateEvent(makeBlocks(), {
      type: "steer.submitted",
      blockId: "steer:q1",
      timestamp: 7,
      queueItemId: "q1",
      messageId: "m1",
      content: { type: "doc", content: [] },
      mode: "safe_point",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-7",
        displayName: "Reviewer",
        reply: { expectsReply: true, responseId: "resp-1" },
        inReplyTo: null,
      },
    });

    const block = blocks[0] as SteerBlock;
    expect(block.type).toBe("steer");
    expect(block.sender).toEqual({
      type: "agent",
      harnessId: "claude",
      agentId: "agent-7",
      displayName: "Reviewer",
      reply: { expectsReply: true, responseId: "resp-1" },
      inReplyTo: null,
    });
  });

  it("carries a human sender through unchanged", () => {
    const blocks = accumulateEvent(makeBlocks(), {
      type: "steer.submitted",
      blockId: "steer:q2",
      timestamp: 7,
      queueItemId: "q2",
      messageId: "m2",
      content: { type: "doc", content: [] },
      mode: "safe_point",
      sender: { type: "user", userId: "owner-1" },
    });

    expect((blocks[0] as SteerBlock).sender).toEqual({
      type: "user",
      userId: "owner-1",
    });
  });

  it("leaves the block sender null for an event from a host that predates the field", () => {
    // `steerSubmittedEventSchema.sender` is nullable/.default(null), so an old
    // host's event parses to null - and the renderer's orphan fallback then
    // renders the plain user row it always did.
    const parsed = steerSubmittedEventSchema.parse({
      type: "steer.submitted",
      blockId: "steer:q3",
      timestamp: 7,
      queueItemId: "q3",
      messageId: "m3",
      content: { type: "doc", content: [] },
    });

    const blocks = accumulateEvent(makeBlocks(), parsed);

    expect(parsed.sender).toBeNull();
    expect((blocks[0] as SteerBlock).sender).toBeNull();
  });

  // ── image generation (chat.subscribe@1.6) ──────────────────

  it("tool_call.completed stamps imageResults onto an existing block", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc-img",
      timestamp: 1,
      toolName: "image_gen",
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc-img",
      timestamp: 2,
      toolName: "image_gen",
      agentMessageSend: null,
      imageResults: [
        {
          attachmentHash: "sha256-a",
          mediaType: "image/png",
          byteLength: 100,
          width: 10,
          height: 10,
          alt: null,
          revisedPrompt: null,
          filePath: null,
        },
      ],
    });

    expect(blocks).toHaveLength(1);
    expect((blocks[0] as ToolCallBlock).imageResults).toEqual([
      {
        attachmentHash: "sha256-a",
        mediaType: "image/png",
        byteLength: 100,
        width: 10,
        height: 10,
        alt: null,
        revisedPrompt: null,
        filePath: null,
      },
    ]);

    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc-img",
      timestamp: 3,
      toolName: "image_gen",
      agentMessageSend: null,
      imageResults: [],
    });
    expect((blocks[0] as ToolCallBlock).imageResults).toEqual([
      expect.objectContaining({ attachmentHash: "sha256-a" }),
    ]);
  });

  it("tool_call.completed creates a completed block with imageResults when no prior started event exists", () => {
    const blocks = accumulateEvent(makeBlocks(), {
      type: "tool_call.completed",
      blockId: "tc-img-only",
      timestamp: 3,
      toolName: "image_gen",
      agentMessageSend: null,
      imageResults: [
        {
          attachmentHash: "sha256-b",
          mediaType: "image/jpeg",
          byteLength: 200,
          width: null,
          height: null,
          alt: "photo",
          revisedPrompt: null,
          filePath: "/tmp/b.jpg",
        },
      ],
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("tool_call");
    expect(blocks[0].status).toBe("completed");
    expect((blocks[0] as ToolCallBlock).imageResults).toEqual([
      {
        attachmentHash: "sha256-b",
        mediaType: "image/jpeg",
        byteLength: 200,
        width: null,
        height: null,
        alt: "photo",
        revisedPrompt: null,
        filePath: "/tmp/b.jpg",
      },
    ]);
  });

  it("image_resolution.updated is a no-op on the block list", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "read_file",
      agentMessageSend: null,
    });
    const before = blocks;
    const after = accumulateEvent(blocks, {
      type: "image_resolution.updated",
      blockId: "assistant-1",
      timestamp: 2,
      turnId: "turn-1",
      messageId: "assistant-1",
      entry: {
        source: "https://example.com/a.png",
        canonicalSource: "https://example.com/a.png",
        attachmentHash: null,
        mediaType: null,
        width: null,
        height: null,
        state: "consent-required",
      },
    });

    expect(after).toBe(before);
    expect(after).toHaveLength(1);
    expect(after[0].type).toBe("tool_call");
  });
});

// A block id is unique per block TYPE, not per message: several harnesses emit
// an approval whose `blockId` equals the tool call's/command's `blockId`
// (confirmed from live data). `replaceBlock` replaces only the block of the
// same type as `updated`, matching how every caller looks its `existing` block
// up (`findBlockOfType`); when it matched the id alone, resolving one block
// overwrote the other. A failure below is a regression of that scoping.
describe("accumulateEvent - blocks of different types sharing one blockId", () => {
  function approvalBlocksIn(blocks: ContentBlock[]): ApprovalBlock[] {
    return blocks.filter(
      (block): block is ApprovalBlock => block.type === "approval",
    );
  }

  function toolCallBlocksIn(blocks: ContentBlock[]): ToolCallBlock[] {
    return blocks.filter(
      (block): block is ToolCallBlock => block.type === "tool_call",
    );
  }

  function commandBlocksIn(blocks: ContentBlock[]): CommandBlock[] {
    return blocks.filter(
      (block): block is CommandBlock => block.type === "command",
    );
  }

  it("ACP order (tool_call.started -> approval.requested -> approval.resolved -> tool_call.progress -> tool_call.completed) keeps one tool_call block and one approval block", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "X",
      timestamp: 1,
      toolName: "echo hi",
      input: { command: "echo hi" },
      agentMessageSend: null,
    });
    const startedInputSummary = (blocks[0] as ToolCallBlock).inputSummary;

    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "X",
      timestamp: 2,
      toolName: "echo hi",
      description: "echo hi",
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "X",
      timestamp: 3,
      decision: { approved: true },
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.progress",
      blockId: "X",
      timestamp: 4,
      update: "running",
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "X",
      timestamp: 5,
      toolName: "tool",
      agentMessageSend: null,
      imageResults: [],
    });

    const approvalBlocks = approvalBlocksIn(blocks);
    const toolCallBlocks = toolCallBlocksIn(blocks);

    expect(approvalBlocks).toHaveLength(1);
    expect(toolCallBlocks).toHaveLength(1);
    expect(approvalBlocks[0].status).toBe("completed");
    expect(approvalBlocks[0].decision).toEqual({
      approved: true,
      reason: null,
    });
    // The started name is kept: `tool_call.completed`'s existing-block branch
    // never re-stamps `toolName`, so "tool" (a deliberate distractor) must
    // lose to "echo hi" - but only if the real streaming tool_call block (not
    // a clobbered stand-in) is what gets updated.
    expect(toolCallBlocks[0].toolName).toBe("echo hi");
    expect(toolCallBlocks[0].status).toBe("completed");
    expect(toolCallBlocks[0].inputSummary).toBe(startedInputSummary);
    expect(toolCallBlocks[0].progress).toBe("running");
  });

  it("request.stamped puts the stamp on the block of its type only, and a later one replaces it", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "X",
      timestamp: 1,
      toolName: "Bash",
      input: { command: "git push" },
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "X",
      timestamp: 2,
      toolName: "Bash",
      description: "git push",
    });
    const opened = {
      requestId: "r-1",
      input: null,
      secret: null,
      settlement: null,
    };
    blocks = accumulateEvent(blocks, {
      type: "request.stamped",
      blockId: "X",
      timestamp: 3,
      blockType: "approval",
      request: opened,
    });
    expect(approvalBlocksIn(blocks)[0].request).toEqual(opened);
    expect(toolCallBlocksIn(blocks)[0].request).toBeNull();

    const settled = {
      ...opened,
      settlement: {
        outcome: "allowedOnce" as const,
        at: 4,
        by: "owner" as const,
        answers: [],
        note: null,
      },
    };
    blocks = accumulateEvent(blocks, {
      type: "request.stamped",
      blockId: "X",
      timestamp: 4,
      blockType: "approval",
      request: settled,
    });
    expect(approvalBlocksIn(blocks)[0].request).toEqual(settled);
  });

  it("request.stamped is idempotent and monotonic so replays and regressions leave blocks and blocksVersion unchanged", () => {
    const started = accumulateTurnContent(createTurnContentState(), {
      type: "tool_call.started",
      blockId: "req-tool-1",
      timestamp: 1,
      toolName: "traycer_request_input",
      input: { title: "Pick one" },
      agentMessageSend: null,
    });
    const opened = {
      requestId: "r-1",
      input: null,
      secret: null,
      settlement: null,
    };
    const withOpen = accumulateTurnContent(started, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 2,
      blockType: "tool_call",
      request: opened,
    });
    expect(withOpen.blocksVersion).toBe(started.blocksVersion + 1);
    expect(toolCallBlocksIn(withOpen.blocks)[0].request).toEqual(opened);

    // Replaying the open stamp is a no-op and does not inflate blocksVersion.
    const replayedOpen = accumulateTurnContent(withOpen, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 3,
      blockType: "tool_call",
      request: { ...opened },
    });
    expect(replayedOpen).toBe(withOpen);

    const foreignSettlementAgainstOpen = accumulateTurnContent(withOpen, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 3,
      blockType: "tool_call",
      request: {
        requestId: "r-2",
        input: null,
        secret: null,
        settlement: {
          outcome: "answered",
          at: 3,
          by: "owner",
          answers: [],
          note: null,
        },
      },
    });
    expect(foreignSettlementAgainstOpen).toBe(withOpen);

    const settled = {
      ...opened,
      settlement: {
        outcome: "answered" as const,
        at: 4,
        by: "owner" as const,
        answers: [],
        note: null,
      },
    };
    const withSettled = accumulateTurnContent(withOpen, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 4,
      blockType: "tool_call",
      request: settled,
    });
    expect(withSettled.blocksVersion).toBe(withOpen.blocksVersion + 1);
    expect(toolCallBlocksIn(withSettled.blocks)[0].request).toEqual(settled);

    // Neither a stale open stamp, a duplicate settlement, nor a foreign request
    // id may overwrite a settled stamp or bump blocksVersion.
    const regressed = accumulateTurnContent(withSettled, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 5,
      blockType: "tool_call",
      request: opened,
    });
    const replayedSettled = accumulateTurnContent(withSettled, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 6,
      blockType: "tool_call",
      request: { ...settled },
    });
    const foreign = accumulateTurnContent(withSettled, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 7,
      blockType: "tool_call",
      request: {
        requestId: "r-2",
        input: null,
        secret: null,
        settlement: settled.settlement,
      },
    });
    expect(regressed).toBe(withSettled);
    expect(replayedSettled).toBe(withSettled);
    expect(foreign).toBe(withSettled);
  });

  it("Codex order (approval.requested -> approval.resolved -> command.started -> command.completed) keeps one approval block and one command block", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "Y",
      timestamp: 1,
      toolName: "command",
      description: "Run a command",
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "Y",
      timestamp: 2,
      decision: { approved: true },
    });
    blocks = accumulateEvent(blocks, {
      type: "command.started",
      blockId: "Y",
      timestamp: 3,
      command: "ls",
      cwd: "/w",
    });
    blocks = accumulateEvent(blocks, {
      type: "command.completed",
      blockId: "Y",
      timestamp: 4,
      command: "ls",
      exitCode: 0,
    });

    const approvalBlocks = approvalBlocksIn(blocks);
    const commandBlocks = commandBlocksIn(blocks);

    expect(approvalBlocks).toHaveLength(1);
    expect(commandBlocks).toHaveLength(1);
    expect(approvalBlocks[0].status).toBe("completed");
    expect(approvalBlocks[0].decision).toEqual({
      approved: true,
      reason: null,
    });
    // The command completion must not overwrite the approval block sharing
    // its blockId.
    expect(commandBlocks[0].status).toBe("completed");
    expect(commandBlocks[0].exitCode).toBe(0);
  });

  it("errored variant: tool_call.errored after approval.resolved keeps one tool_call block and one approval block", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "X",
      timestamp: 1,
      toolName: "echo hi",
      input: { command: "echo hi" },
      agentMessageSend: null,
    });
    const startedInputSummary = (blocks[0] as ToolCallBlock).inputSummary;

    blocks = accumulateEvent(blocks, {
      type: "approval.requested",
      blockId: "X",
      timestamp: 2,
      toolName: "echo hi",
      description: "echo hi",
    });
    blocks = accumulateEvent(blocks, {
      type: "approval.resolved",
      blockId: "X",
      timestamp: 3,
      decision: { approved: true },
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.progress",
      blockId: "X",
      timestamp: 4,
      update: "running",
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.errored",
      blockId: "X",
      timestamp: 5,
      toolName: "tool",
      error: "boom",
      terminationReason: "error",
      agentMessageSend: null,
    });

    const approvalBlocks = approvalBlocksIn(blocks);
    const toolCallBlocks = toolCallBlocksIn(blocks);

    expect(approvalBlocks).toHaveLength(1);
    expect(toolCallBlocks).toHaveLength(1);
    // The approval, resolved earlier in the sequence, must be untouched by
    // the later tool_call error.
    expect(approvalBlocks[0].status).toBe("completed");
    expect(approvalBlocks[0].decision).toEqual({
      approved: true,
      reason: null,
    });
    expect(toolCallBlocks[0].status).toBe("errored");
    expect(toolCallBlocks[0].toolName).toBe("echo hi");
    expect(toolCallBlocks[0].error).toBe("boom");
    expect(toolCallBlocks[0].inputSummary).toBe(startedInputSummary);
  });

  it("sanity: a single-type update (tool_call.started -> tool_call.completed) still replaces the block in place", () => {
    let blocks = makeBlocks();
    blocks = accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "X",
      timestamp: 1,
      toolName: "echo hi",
      input: { command: "echo hi" },
      agentMessageSend: null,
    });
    blocks = accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "X",
      timestamp: 2,
      toolName: "echo hi",
      agentMessageSend: null,
      imageResults: [],
    });

    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("tool_call");
    expect(blocks[0].status).toBe("completed");
  });
});

// A row's digest is taken over its block's JSON encoding, so a live block and
// the copy parsed back from storage must encode identically, keys in the same
// order, or storing an unchanged block announces its row as rewritten.
describe("accumulateEvent block encoding", () => {
  const openedRequest: ChatRequestStamp = {
    requestId: "request-1",
    input: null,
    secret: null,
    settlement: null,
  };
  const planSource = {
    harnessId: "claude" as const,
    sessionId: null,
    turnId: null,
    kind: "plan_mode",
  };
  const question = {
    questionId: null,
    question: "Which library?",
    header: "Library",
    options: [{ label: "date-fns", description: "Small", preview: "Preview" }],
    multiSelect: false,
    allowsCustomAnswer: null,
  };
  const notice = {
    type: "provider_notice.upsert" as const,
    blockId: "b",
    harnessId: "codex" as const,
    noticeKind: "harness_message" as const,
    tone: "info" as const,
    title: "Notice",
    message: null,
    details: [{ label: "Label", value: "Value" }],
    metadata: null,
    fallbackText: "Notice",
  };

  interface Sequence {
    readonly name: string;
    readonly kind: ContentBlock["type"];
    readonly events: readonly RuntimeEvent[];
  }

  const sequences: readonly Sequence[] = [
    {
      name: "text whose first browser use arrives on a later delta",
      kind: "text",
      events: [
        { type: "text.delta", blockId: "b", timestamp: 1, delta: "Open" },
        {
          type: "text.delta",
          blockId: "b",
          timestamp: 2,
          delta: "ing",
          browserSession: {
            hostId: "host-1",
            sessionId: "session-1",
            tabId: "tab-1",
            profile: "primary",
          },
        },
        { type: "text.completed", blockId: "b", timestamp: 3 },
      ],
    },
    {
      name: "text holding a provider notice",
      kind: "text",
      events: [
        { ...notice, timestamp: 1, status: "streaming" },
        { ...notice, timestamp: 2, status: "completed" },
      ],
    },
    {
      name: "reasoning",
      kind: "reasoning",
      events: [
        { type: "reasoning.delta", blockId: "b", timestamp: 1, delta: "Th" },
        { type: "reasoning.delta", blockId: "b", timestamp: 2, delta: "ink" },
        { type: "reasoning.completed", blockId: "b", timestamp: 3 },
      ],
    },
    {
      name: "tool_call that completes",
      kind: "tool_call",
      events: [
        {
          type: "tool_call.started",
          blockId: "b",
          timestamp: 1,
          toolName: "Bash",
          input: { command: "echo hi" },
          agentMessageSend: null,
        },
        {
          type: "tool_call.progress",
          blockId: "b",
          timestamp: 2,
          update: "running",
        },
        {
          type: "request.stamped",
          blockId: "b",
          timestamp: 3,
          blockType: "tool_call",
          request: openedRequest,
        },
        {
          type: "tool_call.completed",
          blockId: "b",
          timestamp: 4,
          toolName: "Bash",
          agentMessageSend: null,
          imageResults: [],
          nextSteps: ["Ship it"],
          externalReply: { sendId: "send-1", status: "queued" },
        },
      ],
    },
    {
      name: "tool_call that errors",
      kind: "tool_call",
      events: [
        {
          type: "tool_call.errored",
          blockId: "b",
          timestamp: 1,
          toolName: "Bash",
          error: "boom",
          terminationReason: "error",
          agentMessageSend: null,
        },
        {
          type: "tool_call.completed",
          blockId: "b",
          timestamp: 2,
          toolName: "Bash",
          agentMessageSend: null,
          imageResults: [],
        },
      ],
    },
    {
      name: "file_change",
      kind: "file_change",
      events: [
        {
          type: "file_change.started",
          blockId: "b",
          timestamp: 1,
          filePath: "a.ts",
          operation: "edit",
        },
        {
          type: "request.stamped",
          blockId: "b",
          timestamp: 2,
          blockType: "file_change",
          request: openedRequest,
        },
        {
          type: "file_change.completed",
          blockId: "b",
          timestamp: 3,
          filePath: "a.ts",
          operation: "edit",
          diffSource: "snapshot",
          beforeHash: "before",
          afterHash: "after",
          additions: 1,
          deletions: 1,
          reason: "snapshot",
        },
      ],
    },
    {
      name: "command",
      kind: "command",
      events: [
        {
          type: "command.started",
          blockId: "b",
          timestamp: 1,
          command: "bun dev",
        },
        {
          type: "command.started",
          blockId: "b",
          timestamp: 2,
          command: "bun dev",
          backgroundTask: true,
        },
        {
          type: "command.completed",
          blockId: "b",
          timestamp: 3,
          command: "bun dev",
          exitCode: 0,
        },
      ],
    },
    {
      name: "subagent",
      kind: "subagent",
      events: [
        {
          type: "subagent.started",
          blockId: "b",
          timestamp: 1,
          name: "explorer",
          task: "Look around",
        },
        {
          type: "subagent.progress",
          blockId: "b",
          timestamp: 2,
          update: "Reading",
        },
        {
          type: "subagent.completed",
          blockId: "b",
          timestamp: 3,
          outcome: "completed",
          result: "Done",
        },
      ],
    },
    {
      name: "subagent from a workflow",
      kind: "subagent",
      events: [
        {
          type: "workflow.started",
          blockId: "b",
          timestamp: 1,
          name: "review",
          intent: "Review the diff",
        },
        {
          type: "workflow.progress",
          blockId: "b",
          timestamp: 2,
          activity: { kind: "phase", text: "Finding" },
          agentsStarted: 2,
          agentsFinished: 1,
          totalTokens: 100,
        },
        {
          type: "workflow.completed",
          blockId: "b",
          timestamp: 3,
          outcome: "completed",
          result: "Done",
        },
      ],
    },
    {
      name: "approval",
      kind: "approval",
      events: [
        {
          type: "approval.requested",
          blockId: "b",
          timestamp: 1,
          toolName: "Bash",
          description: "Run it",
          input: { command: "echo hi" },
        },
        {
          type: "request.stamped",
          blockId: "b",
          timestamp: 2,
          blockType: "approval",
          request: openedRequest,
        },
        {
          type: "approval.resolved",
          blockId: "b",
          timestamp: 3,
          decision: { approved: true },
        },
      ],
    },
    {
      name: "todo",
      kind: "todo",
      events: [
        {
          type: "todo.updated",
          blockId: "b",
          timestamp: 1,
          items: [{ text: "First", status: "pending" }],
        },
        {
          type: "todo.updated",
          blockId: "b",
          timestamp: 2,
          items: [
            {
              activeForm: "Doing first",
              priority: "high",
              status: "completed",
              text: "First",
              id: "1",
            },
          ],
        },
      ],
    },
    {
      name: "plan",
      kind: "plan",
      events: [
        {
          type: "plan.delta",
          blockId: "b",
          timestamp: 1,
          planId: "plan-1",
          source: planSource,
          delta: "# Plan",
        },
        {
          type: "plan.updated",
          blockId: "b",
          timestamp: 2,
          planId: "plan-1",
          source: planSource,
          planStatus: "awaiting_approval",
          title: "Plan",
          summary: null,
          markdownPreview: "# Plan",
          fullContentRef: null,
          steps: [
            { id: null, text: "Step", status: "pending", activeForm: null },
          ],
          actions: [],
          approvalId: null,
          supersededByPlanId: null,
          metadata: null,
        },
        {
          type: "plan.completed",
          blockId: "b",
          timestamp: 3,
          planId: "plan-1",
          source: planSource,
          planStatus: "ready",
          markdownPreview: null,
          fullContentRef: null,
          actions: [],
          approvalId: null,
        },
      ],
    },
    {
      name: "error",
      kind: "error",
      events: [
        {
          type: "error",
          blockId: "b",
          timestamp: 1,
          message: "boom",
          recoverable: true,
        },
        {
          type: "error",
          blockId: "b",
          timestamp: 2,
          message: "boom again",
          recoverable: false,
          code: "E1",
        },
      ],
    },
    {
      name: "compaction that completes",
      kind: "compaction",
      events: [
        { type: "compaction.started", blockId: "b", timestamp: 1 },
        {
          type: "compaction.completed",
          blockId: "b",
          timestamp: 2,
          trigger: "auto",
          postTokens: 10,
        },
      ],
    },
    {
      name: "compaction that errors",
      kind: "compaction",
      events: [
        {
          type: "compaction.errored",
          blockId: "b",
          timestamp: 1,
          error: "boom",
        },
        {
          type: "compaction.started",
          blockId: "b",
          timestamp: 2,
          preTokens: 100,
        },
      ],
    },
    {
      name: "steer",
      kind: "steer",
      events: [
        {
          type: "steer.submitted",
          blockId: "b",
          timestamp: 1,
          queueItemId: "queue-1",
          messageId: "message-1",
          content: { type: "doc", content: [] },
          mode: "safe_point",
          sender: null,
        },
      ],
    },
    {
      name: "interview",
      kind: "interview",
      events: [
        {
          type: "interview.requested",
          blockId: "b",
          timestamp: 1,
          toolName: "AskUserQuestion",
          questions: [question],
        },
        {
          type: "interview.resolved",
          blockId: "b",
          timestamp: 2,
          answers: [
            {
              questionId: null,
              question: "Which library?",
              values: ["date-fns"],
              notes: null,
              selection: null,
            },
          ],
        },
      ],
    },
    {
      name: "artifact_operation",
      kind: "artifact_operation",
      events: [
        {
          type: "artifact_operation",
          blockId: "b",
          timestamp: 1,
          operation: "create",
          kind: "spec",
          artifactId: "artifact-1",
        },
        {
          type: "artifact_operation",
          blockId: "b",
          timestamp: 2,
          operation: "update",
          kind: "spec",
          artifactId: "artifact-1",
          title: "Spec",
          afterHash: "after",
        },
      ],
    },
  ];

  it("has a sequence for every kind of block an event builds", () => {
    // The one member that is not an object is the resume divider, which no
    // event builds.
    const built = contentBlockSchema.options.flatMap((option) =>
      option instanceof z.ZodObject ? [option.shape.type.value] : [],
    );

    expect(new Set(sequences.map((sequence) => sequence.kind))).toEqual(
      new Set(built),
    );
  });

  it.each(sequences)(
    "keeps the stored copy's encoding after every event: $name",
    ({ kind, events }) => {
      let blocks = makeBlocks();
      for (const event of events) {
        const next = accumulateEvent(blocks, event);
        // An ignored event would leave its shape unchecked.
        expect(next).not.toBe(blocks);
        blocks = next;
        expect(JSON.stringify(blocks)).toBe(
          JSON.stringify(
            blocks.map((block) => contentBlockSchema.parse(block)),
          ),
        );
      }
      expect(blocks.map((block) => block.type)).toEqual([kind]);
    },
  );
});
