import { describe, expect, it } from "vitest";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "../chat-frame-compat";
import {
  chatCodexGoalRequestSchema,
  chatCodexGoalResponseSchema,
  chatSubscribeSupportsCodexGoal,
  codexGoalSchema,
  type CodexGoal,
} from "../codex-goal";
import { chatSubscribeV166, chatSubscribeV167 } from "../subscribe";
import {
  assistantRow,
  snapshotFrame,
  toolCallBlock,
} from "./chat-subscribe-frame-fixtures";

const GOAL: CodexGoal = {
  objective: "Make every parser test pass",
  status: "active",
  tokenBudget: 50_000,
  tokensUsed: 1_200,
  timeUsedSeconds: 30,
  updatedAt: 1_766_000_000,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A 1.66-valid snapshot that also carries `codexGoal`. */
function snapshotWithGoal(
  codexGoal: CodexGoal | null,
): ProjectedChatSubscribeServerFrame {
  const base = snapshotFrame(assistantRow([toolCallBlock("b1", {})]));
  if (!isPlainRecord(base.snapshot)) {
    throw new Error("Expected snapshot fixture to contain a snapshot record");
  }
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: { value: { version: 1, state: "new" }, revision: 0 },
      codexGoal,
    },
  };
}

function snapshotRecord(
  frame: ProjectedChatSubscribeServerFrame,
): Record<string, unknown> {
  if (!isPlainRecord(frame.snapshot)) {
    throw new Error("Expected projected frame to carry a snapshot record");
  }
  return frame.snapshot;
}

function codexGoalChangedFrame(
  codexGoal: CodexGoal | null,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "codexGoalChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    codexGoal,
  };
}

describe("chat.subscribe@1.67: a Codex chat's goal", () => {
  it("strips the snapshot's codexGoal below 1.67, where the frozen line still parses it, and keeps it at 1.67", () => {
    const frame = snapshotWithGoal(GOAL);

    const older = projectChatServerFrameForVersion(frame, {
      major: 1,
      minor: 66,
    });
    const current = projectChatServerFrameForVersion(frame, {
      major: 1,
      minor: 67,
    });

    expect(Object.hasOwn(snapshotRecord(older), "codexGoal")).toBe(false);
    expect(chatSubscribeV166.serverFrameSchema.safeParse(older).success).toBe(
      true,
    );
    expect(snapshotRecord(current).codexGoal).toEqual(GOAL);
    const parsed = chatSubscribeV167.serverFrameSchema.parse(current);
    if (parsed.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(parsed.snapshot.codexGoal).toEqual(GOAL);
  });

  it("strips codexGoal for a peer that negotiated no line", () => {
    const projected = projectChatServerFrameForVersion(
      snapshotWithGoal(null),
      null,
    );

    expect(Object.hasOwn(snapshotRecord(projected), "codexGoal")).toBe(false);
  });

  it("reports codex goal support only on major 1 from minor 67 upward", () => {
    expect(chatSubscribeSupportsCodexGoal(null)).toBe(false);
    expect(chatSubscribeSupportsCodexGoal({ major: 1, minor: 66 })).toBe(false);
    expect(chatSubscribeSupportsCodexGoal({ major: 2, minor: 67 })).toBe(false);
    expect(chatSubscribeSupportsCodexGoal({ major: 1, minor: 67 })).toBe(true);
    expect(chatSubscribeSupportsCodexGoal({ major: 1, minor: 68 })).toBe(true);
  });

  it("withholds codexGoalChanged below 1.67 and passes it unchanged from 1.67 upward", () => {
    for (const codexGoal of [GOAL, null]) {
      const frame = codexGoalChangedFrame(codexGoal);
      for (const supported of [
        { major: 1, minor: 67 },
        { major: 1, minor: 68 },
      ]) {
        expect(projectChatServerFrameForVersion(frame, supported)).toBe(frame);
        expect(chatSubscribeV167.serverFrameSchema.parse(frame)).toEqual(frame);
      }
      for (const unsupported of [
        { major: 1, minor: 66 },
        { major: 1, minor: 65 },
        { major: 1, minor: 64 },
        { major: 1, minor: 7 },
        null,
      ]) {
        expect(() =>
          projectChatServerFrameForVersion(frame, unsupported),
        ).toThrow("codexGoalChanged requires chat.subscribe@1.67 or newer");
      }
      expect(chatSubscribeV166.serverFrameSchema.safeParse(frame).success).toBe(
        false,
      );
    }
  });

  it("reads a goal status this build does not know as unknown", () => {
    expect(codexGoalSchema.parse({ ...GOAL, status: "snoozed" }).status).toBe(
      "unknown",
    );
  });
});

describe("chat.codexGoal@1.0", () => {
  const request = (action: unknown) =>
    chatCodexGoalRequestSchema.safeParse({
      epicId: "epic-1",
      chatId: "chat-1",
      action,
    });

  it("takes a set's objective trimmed, and refuses one that trims to nothing", () => {
    const parsed = request({
      kind: "set",
      objective: "  Ship it  ",
      tokenBudget: null,
    });

    expect(parsed.success && parsed.data.action).toEqual({
      kind: "set",
      objective: "Ship it",
      tokenBudget: null,
    });
    expect(
      request({ kind: "set", objective: "   ", tokenBudget: null }).success,
    ).toBe(false);
  });

  it.each([
    { tokenBudget: 0, accepted: false },
    { tokenBudget: -5, accepted: false },
    { tokenBudget: 1.5, accepted: false },
    { tokenBudget: 1, accepted: true },
    { tokenBudget: null, accepted: true },
  ])(
    "a set's tokenBudget $tokenBudget is accepted: $accepted",
    ({ tokenBudget, accepted }) => {
      expect(
        request({ kind: "set", objective: "Ship it", tokenBudget }).success,
      ).toBe(accepted);
    },
  );

  it("refuses a request carrying a field the contract does not name", () => {
    expect(
      chatCodexGoalRequestSchema.safeParse({
        epicId: "epic-1",
        chatId: "chat-1",
        action: { kind: "pause" },
        sessionId: "thread-1",
      }).success,
    ).toBe(false);
  });

  it("answers applied with the goal Codex holds, or null after a clear", () => {
    for (const codexGoal of [GOAL, null]) {
      const response = { outcome: "applied", codexGoal };
      expect(chatCodexGoalResponseSchema.parse(response)).toEqual(response);
    }
  });

  it("refuses with a bounded reason only", () => {
    for (const reason of [
      "not_codex",
      "no_session",
      "no_goal",
      "session_closing",
      "provider_error",
    ]) {
      expect(
        chatCodexGoalResponseSchema.safeParse({ outcome: "refused", reason })
          .success,
      ).toBe(true);
    }
    expect(
      chatCodexGoalResponseSchema.safeParse({
        outcome: "refused",
        reason: "thread not found: thread-1",
      }).success,
    ).toBe(false);
  });
});
