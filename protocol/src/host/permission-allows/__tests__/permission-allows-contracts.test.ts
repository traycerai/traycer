import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  PERMISSION_ALLOW_TEXT_MAX_CHARS,
  permissionAllowsListUpgradeV11ToV12,
  permissionAllowsListV10,
  permissionAllowsListV11,
  permissionAllowsListV12,
  permissionAllowsRemoveRuleV10,
  permissionAllowsRemoveV10,
  projectPermissionAllowsListResponseToV10,
} from "@traycer/protocol/host/permission-allows/contracts";

/**
 * `permissionAllows.list` / `permissionAllows.remove` /
 * `permissionAllows.removeRule` are optional capabilities: none may enter the
 * released floor, which is fail-closed on the method-name union.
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

const RULE_ALLOW = {
  kind: "rule" as const,
  ruleId: "rule-1",
  repo: "/repos/app",
  subject: { kind: "command" as const, command: "git push" },
  allowedAt: "2026-12-14T10:00:00.000Z",
};

function listResponseWith(subject: unknown) {
  return permissionAllowsListV11.responseSchema.safeParse({
    allows: [{ ...CHAT_ALLOW, subject }],
    complete: true,
  });
}

describe("permission-allows protocol contracts", () => {
  it("registers list at 1.2 over 1.1 and 1.0, and remove and removeRule at 1.0, all off the released floor with unsupported degrade", () => {
    expect(() =>
      validateVersionedRpcRegistry({
        "permissionAllows.list": hostRpcRegistry["permissionAllows.list"],
        "permissionAllows.remove": hostRpcRegistry["permissionAllows.remove"],
        "permissionAllows.removeRule":
          hostRpcRegistry["permissionAllows.removeRule"],
      }),
    ).not.toThrow();

    const list = hostRpcRegistry["permissionAllows.list"];
    expect(list[1].latestMinor).toBe(2);
    expect(list[1].versions[0].contract).toBe(permissionAllowsListV10);
    expect(list[1].versions[1].contract).toBe(permissionAllowsListV11);
    expect(list[1].versions[2].contract).toBe(permissionAllowsListV12);

    for (const [method, contract] of [
      ["permissionAllows.list", permissionAllowsListV12],
      ["permissionAllows.remove", permissionAllowsRemoveV10],
      ["permissionAllows.removeRule", permissionAllowsRemoveRuleV10],
    ] as const) {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      expect(hostRpcRegistry[method].degrade).toEqual({
        kind: "unsupported",
      });
      expect(contract.method).toBe(method);
    }
    expect(hostRpcRegistry["permissionAllows.removeRule"][1].latestMinor).toBe(
      0,
    );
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

  it("parses a rule row at 1.1 with each place, and a 1.0 reader refuses it", () => {
    for (const place of [
      { kind: "folder", rel: "" },
      { kind: "folder", rel: "src" },
      { kind: "path", path: "/tmp/elsewhere" },
      { kind: "anywhere" },
    ]) {
      expect(
        permissionAllowsListV11.responseSchema.safeParse({
          allows: [{ ...RULE_ALLOW, place }],
          complete: true,
        }).success,
      ).toBe(true);
    }
    expect(
      permissionAllowsListV10.responseSchema.safeParse({
        allows: [RULE_ALLOW],
        complete: true,
      }).success,
    ).toBe(false);
  });

  it("parses a 1.2 rule row that is synced, not synced, or says nothing", () => {
    const synced = {
      ...RULE_ALLOW,
      repo: "github.com/traycerai/traycer",
      synced: true,
    };
    const local = { ...RULE_ALLOW, synced: false };
    for (const row of [synced, local, RULE_ALLOW]) {
      const parsed = permissionAllowsListV12.responseSchema.safeParse({
        allows: [row],
        complete: true,
      });
      expect(parsed.success).toBe(true);
      expect(parsed.data?.allows).toEqual([row]);
    }
  });

  it("reads a 1.1 answer as 1.2 with no synced on its rules, and a 1.1 reader drops the key", () => {
    const upgraded = permissionAllowsListUpgradeV11ToV12.upgradeResponse({
      allows: [CHAT_ALLOW, RULE_ALLOW],
      complete: true,
    });
    expect(upgraded.allows[1]).toEqual(RULE_ALLOW);
    expect(upgraded.allows[1]).not.toHaveProperty("synced");

    const v11Read = permissionAllowsListV11.responseSchema.safeParse({
      allows: [{ ...RULE_ALLOW, synced: true }],
      complete: true,
    });
    expect(v11Read.success).toBe(true);
    expect(v11Read.data?.allows[0]).not.toHaveProperty("synced");
  });

  it("serves a 1.0 caller the chat passes only, without their place", () => {
    const projected = projectPermissionAllowsListResponseToV10({
      allows: [
        { ...CHAT_ALLOW, place: { kind: "folder", rel: "src" } },
        RULE_ALLOW,
      ],
      complete: false,
    });

    expect(projected).toEqual({ allows: [CHAT_ALLOW], complete: false });
    expect(
      permissionAllowsListV10.responseSchema.safeParse(projected).success,
    ).toBe(true);
  });

  it("rejects a removeRule request with no rule id", () => {
    expect(
      permissionAllowsRemoveRuleV10.requestSchema.safeParse({ ruleId: "r-1" })
        .success,
    ).toBe(true);
    expect(
      permissionAllowsRemoveRuleV10.requestSchema.safeParse({ ruleId: "" })
        .success,
    ).toBe(false);
  });
});
