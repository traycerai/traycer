import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  PERMISSION_ALLOW_TEXT_MAX_CHARS,
  permissionAllowsListV10,
  permissionAllowsRemoveV10,
} from "@traycer/protocol/host/permission-allows/contracts";

/**
 * `permissionAllows.list` / `permissionAllows.remove` are optional
 * capabilities: neither may enter the released floor, which is fail-closed on
 * the method-name union.
 */

const CHAT_ALLOW = {
  kind: "chat" as const,
  requestId: "request-1",
  taskId: "task-1",
  chatId: "chat-1",
  chatTitle: "",
  subject: { kind: "command" as const, command: "git push" },
  allowedAt: "2026-12-13T10:00:00.000Z",
  always: false,
  alsoCovers: 0,
  fromAgentChat: false,
};

function listResponseWith(subject: unknown) {
  return permissionAllowsListV10.responseSchema.safeParse({
    allows: [{ ...CHAT_ALLOW, subject }],
    complete: true,
  });
}

describe("permission-allows protocol contracts", () => {
  it("registers both methods at 1.0, off the released floor, with unsupported degrade", () => {
    expect(() =>
      validateVersionedRpcRegistry({
        "permissionAllows.list": hostRpcRegistry["permissionAllows.list"],
        "permissionAllows.remove": hostRpcRegistry["permissionAllows.remove"],
      }),
    ).not.toThrow();

    for (const [method, contract] of [
      ["permissionAllows.list", permissionAllowsListV10],
      ["permissionAllows.remove", permissionAllowsRemoveV10],
    ] as const) {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      const entry = hostRpcRegistry[method];
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(entry[1].latestMinor).toBe(0);
      expect(entry[1].versions[0].contract).toBe(contract);
      expect(contract.schemaVersion).toEqual({ major: 1, minor: 0 });
    }
  });

  it("parses a list response carrying each subject kind", () => {
    for (const subject of [
      { kind: "command", command: "git push" },
      { kind: "edit", paths: ["/work/a.ts", "/work/b.ts"] },
      { kind: "tool", toolName: "WebFetch", inputSummary: "example.com" },
    ]) {
      expect(listResponseWith(subject).success).toBe(true);
    }
  });

  it("holds a command and a tool input summary to the wire bound", () => {
    const atBound = "x".repeat(PERMISSION_ALLOW_TEXT_MAX_CHARS);
    const overBound = `${atBound}x`;

    expect(
      listResponseWith({ kind: "command", command: atBound }).success,
    ).toBe(true);
    expect(
      listResponseWith({ kind: "command", command: overBound }).success,
    ).toBe(false);
    expect(
      listResponseWith({
        kind: "tool",
        toolName: "WebFetch",
        inputSummary: overBound,
      }).success,
    ).toBe(false);
  });

  it("rejects a tool allow with no tool name", () => {
    expect(
      listResponseWith({ kind: "tool", toolName: "", inputSummary: "" })
        .success,
    ).toBe(false);
  });

  it("rejects a remove request with an empty task, chat or request id", () => {
    const valid = {
      taskId: "task-1",
      chatId: "chat-1",
      requestId: "request-1",
    };
    expect(
      permissionAllowsRemoveV10.requestSchema.safeParse(valid).success,
    ).toBe(true);
    for (const field of ["taskId", "chatId", "requestId"] as const) {
      expect(
        permissionAllowsRemoveV10.requestSchema.safeParse({
          ...valid,
          [field]: "",
        }).success,
      ).toBe(false);
    }
  });
});
