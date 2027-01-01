import { describe, expect, it } from "vitest";
import { sandboxListResponseSchema } from "@traycer/protocol/host/sandbox-control";
import {
  contentBlockSchema,
  toolCallSandboxCreatedSchema,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  hostNotificationSetupImageFailedPayloadSchema,
  parseKnownHostNotificationPayload,
  parseKnownHostNotificationPayloadForKind,
} from "@traycer/protocol/host/notifications/payloads";
import { hostNotificationCloudEntrySchemaV214 } from "@traycer/protocol/host/notifications/host-notifications";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { SANDBOX_MACOS_LIST_WIRE } from "./__fixtures__/sandbox-macos-routes";

const STAMP = {
  sandboxId: "sandbox-1",
  hostId: "host-1",
  name: "Build machine",
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
} as const;

describe("macOS sandbox vocabulary", () => {
  it("reads a route list with a Mac beside Linux and Windows", () => {
    const parsed = sandboxListResponseSchema.parse(SANDBOX_MACOS_LIST_WIRE);
    expect(
      parsed.sandboxes.map((row) => [row.os, row.provider, row.priceMcPerHour]),
    ).toEqual([
      ["linux", "firecracker", expect.anything()],
      ["windows", "gce-windows", expect.anything()],
      ["macos", "daytona-mac", null],
    ]);
  });

  it("still refuses a list naming a system nobody has", () => {
    const [row] = SANDBOX_MACOS_LIST_WIRE.sandboxes;

    expect(
      sandboxListResponseSchema.safeParse({
        sandboxes: [{ ...row, os: "plan9" }],
      }).success,
    ).toBe(false);
  });
});

describe("persisted and pushed shapes stay two-valued", () => {
  it("refuses a Mac on the created stamp", () => {
    expect(toolCallSandboxCreatedSchema.safeParse(STAMP).success).toBe(true);
    expect(
      toolCallSandboxCreatedSchema.safeParse({ ...STAMP, os: "windows" })
        .success,
    ).toBe(true);
    expect(
      toolCallSandboxCreatedSchema.safeParse({ ...STAMP, os: "macos" }).success,
    ).toBe(false);
  });

  it("refuses a Mac stamp on a stored tool call block", () => {
    const block = {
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
    expect(
      contentBlockSchema.safeParse({ ...block, sandbox: STAMP }).success,
    ).toBe(true);
    expect(
      contentBlockSchema.safeParse({
        ...block,
        sandbox: { ...STAMP, os: "macos" },
      }).success,
    ).toBe(false);
  });

  it("refuses a Mac stamp on a live tool completion", () => {
    const completed = {
      type: "tool_call.completed",
      blockId: "block-1",
      toolName: "traycer_sandbox_create",
      timestamp: 5,
    };

    expect(
      runtimeEventSchema.safeParse({ ...completed, sandbox: STAMP }).success,
    ).toBe(true);
    expect(
      runtimeEventSchema.safeParse({
        ...completed,
        sandbox: { ...STAMP, os: "macos" },
      }).success,
    ).toBe(false);
  });

  it("degrades a setup image failure for a system outside the frozen pair", () => {
    const linux = {
      kind: "setup_image_failed",
      environmentId: "env_00000000000000000000000000",
      os: "linux",
      versionNumber: 4,
      origin: null,
    };
    const mac = { ...linux, os: "macos" };
    const bodyOf = (payload: unknown): string =>
      formatHostNotificationPresentation(
        hostNotificationCloudEntrySchemaV214.parse({
          id: "entry-1",
          updatedAt: 10,
          readAt: null,
          epicId: "task-1",
          chatId: "chat-1",
          kind: "setup.image.failed",
          sourceRef: null,
          severity: "failure",
          outcome: "errored",
          payload,
        }),
      ).body;

    expect(
      hostNotificationSetupImageFailedPayloadSchema.safeParse(mac).success,
    ).toBe(false);
    expect(parseKnownHostNotificationPayload(mac)).toBeNull();
    expect(
      parseKnownHostNotificationPayloadForKind("setup.image.failed", mac),
    ).toBeNull();
    expect(
      parseKnownHostNotificationPayloadForKind("setup.image.failed", linux),
    ).toEqual(linux);
    expect(bodyOf(linux)).toMatch(/^Setup v4 is saved/);
    expect(bodyOf(mac)).toMatch(/^Your setup is saved/);
  });
});
