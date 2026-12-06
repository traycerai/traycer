import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  contentBlockSchema,
  toolCallBlockSchemaPreSandbox,
  toolCallSandboxCreatedSchema,
} from "@traycer/protocol/persistence/epic/content-blocks";

const STAMP = {
  sandboxId: "sandbox-1",
  hostId: "host-1",
  name: "Build machine",
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
} as const;

const TOOL_CALL = {
  type: "tool_call",
  blockId: "block-1",
  status: "completed",
  timestamp: 5,
  toolName: "traycer_sandbox_create",
  inputSummary: null,
  inputDetail: null,
  taskTodoItems: null,
  error: null,
  agentMessageSend: null,
  agentMessageReceipt: null,
  managedCommand: null,
  progress: null,
  backgroundOutput: null,
  startedAt: 4,
  endedAt: 5,
  backgroundTask: false,
  stopped: false,
  imageResults: [],
};

describe("sandbox-created transcript stamp", () => {
  it("defaults old persisted blocks to no stamp and validates the durable identity", () => {
    expect(contentBlockSchema.parse(TOOL_CALL)).toMatchObject({
      sandbox: null,
    });
    expect(
      toolCallBlockSchemaPreSandbox.parse({ ...TOOL_CALL, sandbox: STAMP }),
    ).not.toHaveProperty("sandbox");
    expect(toolCallSandboxCreatedSchema.parse(STAMP)).toEqual(STAMP);
    expect(
      toolCallSandboxCreatedSchema.safeParse({ ...STAMP, cpus: 0 }).success,
    ).toBe(false);
  });

  it("preserves a first completion stamp when the same block is completed again without one", () => {
    const started = accumulateEvent([], {
      type: "tool_call.started",
      blockId: "block-1",
      toolName: "traycer_sandbox_create",
      input: {},
      timestamp: 4,
      agentMessageSend: null,
    });
    const completed = accumulateEvent(started, {
      type: "tool_call.completed",
      blockId: "block-1",
      toolName: "traycer_sandbox_create",
      timestamp: 5,
      sandbox: STAMP,
      imageResults: [],
      agentMessageSend: null,
    });
    const recompleted = accumulateEvent(completed, {
      type: "tool_call.completed",
      blockId: "block-1",
      toolName: "traycer_sandbox_create",
      timestamp: 6,
      imageResults: [],
      agentMessageSend: null,
    });

    expect(recompleted).toHaveLength(1);
    expect(recompleted[0]).toMatchObject({ sandbox: STAMP, timestamp: 6 });
  });
});
