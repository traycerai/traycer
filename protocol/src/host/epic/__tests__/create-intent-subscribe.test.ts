import { describe, expect, it } from "vitest";
import {
  epicCreateAbandonedReasonSchema,
  epicCreateIntentClientFrameSchema,
  epicCreateIntentOpenRequestSchema,
  epicCreateIntentServerFrameSchema,
  epicCreateIntentStepSchema,
  epicCreateIntentSubscribeV10,
  epicCreateIntentSummarySchema,
  epicCreateTaskRefusedCodeSchema,
  isEpicCreateIntentChatCommitted,
  isEpicCreateIntentPreChatPending,
  type EpicCreateIntentDraftRecovery,
  type EpicCreateIntentStep,
} from "@traycer/protocol/host/epic/create-intent-subscribe";
import {
  createEpicResponseSchemaV12,
  createEpicResponseSchemaV16,
  createEpicResponseSchemaV17,
} from "@traycer/protocol/host/epic/unary-schemas";

const taskFixture: Extract<
  EpicCreateIntentStep,
  { kind: "delivered" }
>["task"] = {
  epic: {
    light: {
      id: "epic-1",
      title: "Task",
      initialUserPrompt: "Ship T11b",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "todo",
      createdAt: 1000,
      updatedAt: 1000,
      createdBy: "user-1",
      version: "2.0.0",
    },
    permission: null,
    repos: [],
    workspaces: [],
    roomInfo: null,
  },
};

const draftRecoveryFixture: EpicCreateIntentDraftRecovery = {
  content: {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
    ],
  },
  browserAnnotations: [],
  settings: {
    harnessId: "claude",
    model: "claude-sonnet-4-5",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    permissionMode: "supervised",
    profileId: null,
    ultracode: false,
  },
  accountContext: { type: "PERSONAL" as const },
  worktreeIntent: null,
  workspaces: [{ workspacePath: "/work/repo" }],
  repoIdentifiers: [],
  owner: null,
  missingHashes: [],
};

const allIntentSteps: readonly EpicCreateIntentStep[] = [
  {
    kind: "creating-task",
    backend: "records",
    retry: {
      reason: "service-unavailable",
      message: "Records is temporarily unavailable.",
    },
  },
  {
    kind: "committing-chat",
    backend: "legacy-team",
    task: taskFixture,
    retry: null,
  },
  {
    kind: "awaiting-sign-in",
    chatKind: "bot",
  },
  {
    kind: "task-refused",
    code: "conflict",
    message: "This task ID is bound to another backend.",
    remedy: null,
    reportable: true,
    draftRecovery: draftRecoveryFixture,
  },
  {
    kind: "chat-committed",
    chatKind: "bot",
    task: taskFixture,
    permissionState: "verified",
    retry: null,
  },
  {
    kind: "delivered",
    chatKind: "bot",
    turnId: "turn-1",
    assistantMessageId: "assistant-1",
    task: taskFixture,
  },
  {
    kind: "stopped",
    chatKind: "bot",
    reason: "user-stopped",
    message: "Stopped before sending.",
    draftRecovery: draftRecoveryFixture,
  },
  {
    kind: "refused",
    chatKind: "bot",
    code: "PERMISSION_DENIED",
    reason: "Write access was revoked.",
    draftRecovery: draftRecoveryFixture,
  },
  {
    kind: "preparation-failed",
    chatKind: "bot",
    code: "WORKTREE_CREATE_FAILED",
    reason: "Could not create worktree.",
    draftRecovery: draftRecoveryFixture,
  },
  {
    kind: "abandoned",
    reason: "epoch-replaced",
    message: "The Records store epoch was replaced before the task committed.",
    draftRecovery: draftRecoveryFixture,
  },
];

describe("epic.create@1.7 and epic.create.subscribe@1.0 contracts", () => {
  it("parses @1.7 responses carrying durable intent steps and rejects retired refusal kinds", () => {
    const committedResponse = {
      roomInfo: null,
      task: taskFixture,
      initialTurnStarted: false,
      intent: {
        intentId: "intent-1",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: "msg-1",
        revision: 2,
        step: {
          kind: "chat-committed" as const,
          chatKind: "bot" as const,
          task: taskFixture,
          permissionState: "pending" as const,
          retry: null,
        },
      },
    };
    expect(createEpicResponseSchemaV17.parse(committedResponse)).toEqual(
      committedResponse,
    );

    const taskRefusedResponse = {
      roomInfo: null,
      intent: {
        intentId: "intent-2",
        epicId: "epic-2",
        chatId: "chat-2",
        messageId: "msg-2",
        revision: 2,
        step: {
          kind: "task-refused" as const,
          code: "denied" as const,
          message: "You do not have access to create a task in this team.",
          remedy: "Ask a team admin for editor access.",
          reportable: false,
          draftRecovery: draftRecoveryFixture,
        },
      },
    };
    expect(createEpicResponseSchemaV17.parse(taskRefusedResponse)).toEqual(
      taskRefusedResponse,
    );

    for (const retiredKind of ["task-refused", "intent-pending"]) {
      expect(
        createEpicResponseSchemaV17.safeParse({
          roomInfo: null,
          refusal: {
            kind: retiredKind,
            message: "Retired refusal kind.",
            remedy: "Retry.",
          },
        }).success,
      ).toBe(false);
    }
  });

  it("strips intent on V16 and V12 response schemas while preserving V16 and V12 fields", () => {
    const responseWithIntent = {
      roomInfo: null,
      task: taskFixture,
      initialTurnStarted: false,
      intent: {
        intentId: "intent-1",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: "msg-1",
        revision: 2,
        step: allIntentSteps[4],
      },
    };
    const expectedBase = {
      roomInfo: null,
      task: taskFixture,
      initialTurnStarted: false,
    };
    expect(createEpicResponseSchemaV16.parse(responseWithIntent)).toEqual(
      expectedBase,
    );
    expect(createEpicResponseSchemaV12.parse(responseWithIntent)).toEqual(
      expectedBase,
    );

    const mismatchRefusal = {
      roomInfo: null,
      refusal: {
        kind: "mismatch" as const,
        message: "Different request already holds these ids.",
        remedy: "Open the existing task.",
        destination: { epicId: "epic-1", chatId: "chat-1" },
      },
    };
    expect(
      createEpicResponseSchemaV16.parse({
        ...mismatchRefusal,
        intent: responseWithIntent.intent,
      }),
    ).toEqual(mismatchRefusal);

    const localStoreRefusal = {
      roomInfo: null,
      refusal: {
        kind: "local-store-unavailable" as const,
        message: "Another Traycer host holds this store.",
        remedy: "Stop the other host and retry.",
      },
    };
    expect(
      createEpicResponseSchemaV12.parse({
        ...localStoreRefusal,
        intent: responseWithIntent.intent,
      }),
    ).toEqual(localStoreRefusal);
  });

  it("parses open, client retry/ping, pong, and revisioned server frames across all 10 intent steps", () => {
    expect(
      epicCreateIntentSubscribeV10.openRequestSchema.parse({
        intentId: "intent-1",
      }),
    ).toEqual({ intentId: "intent-1" });
    expect(
      epicCreateIntentOpenRequestSchema.safeParse({
        intentId: "intent-1",
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      epicCreateIntentSubscribeV10.clientFrameSchema.parse({
        kind: "retry",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "retry", hasBinaryPayload: false });
    expect(
      epicCreateIntentClientFrameSchema.parse({
        kind: "ping",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "ping", hasBinaryPayload: false });

    expect(
      epicCreateIntentServerFrameSchema.parse({
        kind: "pong",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "pong", hasBinaryPayload: false });

    allIntentSteps.forEach((step, index) => {
      const frameInput = {
        kind: index === 0 ? ("snapshot" as const) : ("transition" as const),
        hasBinaryPayload: false as const,
        intent: {
          intentId: "intent-1",
          epicId: "epic-1",
          chatId: "chat-1",
          messageId: "msg-1",
          revision: index + 1,
          step,
        },
      };
      expect(
        epicCreateIntentSubscribeV10.serverFrameSchema.parse(frameInput),
      ).toEqual(frameInput);
    });

    const awaitingWithNullChatKind = {
      kind: "transition" as const,
      hasBinaryPayload: false as const,
      intent: {
        intentId: "intent-1",
        epicId: "epic-1",
        chatId: "chat-1",
        messageId: "msg-1",
        revision: 11,
        step: {
          kind: "awaiting-sign-in" as const,
          chatKind: null,
        },
      },
    };
    expect(
      epicCreateIntentServerFrameSchema.parse(awaitingWithNullChatKind),
    ).toEqual(awaitingWithNullChatKind);
  });

  it("rejects non-positive revisions, unknown step kinds, and unknown closed-enum values", () => {
    const baseIntent = {
      intentId: "intent-1",
      epicId: "epic-1",
      chatId: "chat-1",
      messageId: "msg-1",
      step: allIntentSteps[0],
    };

    for (const badRevision of [0, -1]) {
      expect(
        epicCreateIntentSummarySchema.safeParse({
          ...baseIntent,
          revision: badRevision,
        }).success,
      ).toBe(false);
    }

    expect(
      epicCreateIntentStepSchema.safeParse({
        kind: "unknown-step",
      }).success,
    ).toBe(false);

    expect(
      epicCreateIntentStepSchema.safeParse({
        kind: "refused",
        chatKind: "bot",
        code: "UNKNOWN_REFUSAL_CODE",
        reason: "Denied.",
        draftRecovery: null,
      }).success,
    ).toBe(false);

    expect(
      epicCreateIntentStepSchema.safeParse({
        kind: "preparation-failed",
        chatKind: "bot",
        code: "UNKNOWN_PREP_CODE",
        reason: "Prep failed.",
        draftRecovery: null,
      }).success,
    ).toBe(false);

    expect(
      epicCreateIntentStepSchema.safeParse({
        kind: "stopped",
        chatKind: "bot",
        reason: "timeout",
        message: "Stopped.",
        draftRecovery: null,
      }).success,
    ).toBe(false);

    expect(
      epicCreateTaskRefusedCodeSchema.safeParse("missing-attachment-bytes")
        .success,
    ).toBe(false);
    expect(epicCreateAbandonedReasonSchema.parse("create-failed")).toBe(
      "create-failed",
    );
    expect(
      epicCreateAbandonedReasonSchema.safeParse("unknown-reason").success,
    ).toBe(false);
  });

  it("classifies chat-committed vs pre-chat pending steps, distinguishing post-chat and pre-chat awaiting-sign-in", () => {
    const preChatAwaiting: EpicCreateIntentStep = {
      kind: "awaiting-sign-in",
      chatKind: null,
    };
    const postChatAwaiting: EpicCreateIntentStep = {
      kind: "awaiting-sign-in",
      chatKind: "bot",
    };
    const createFailedAbandoned: EpicCreateIntentStep = {
      kind: "abandoned",
      reason: "create-failed",
      message: "Couldn't save the conversation locally.",
      draftRecovery: draftRecoveryFixture,
    };

    expect(isEpicCreateIntentChatCommitted(preChatAwaiting)).toBe(false);
    expect(isEpicCreateIntentPreChatPending(preChatAwaiting)).toBe(true);

    expect(isEpicCreateIntentChatCommitted(postChatAwaiting)).toBe(true);
    expect(isEpicCreateIntentPreChatPending(postChatAwaiting)).toBe(false);

    expect(isEpicCreateIntentChatCommitted(createFailedAbandoned)).toBe(false);
    expect(isEpicCreateIntentPreChatPending(createFailedAbandoned)).toBe(false);

    for (const step of allIntentSteps) {
      switch (step.kind) {
        case "creating-task":
        case "committing-chat":
          expect(isEpicCreateIntentChatCommitted(step)).toBe(false);
          expect(isEpicCreateIntentPreChatPending(step)).toBe(true);
          break;
        case "task-refused":
        case "abandoned":
          expect(isEpicCreateIntentChatCommitted(step)).toBe(false);
          expect(isEpicCreateIntentPreChatPending(step)).toBe(false);
          break;
        case "awaiting-sign-in":
        case "chat-committed":
        case "delivered":
        case "stopped":
        case "refused":
        case "preparation-failed":
          expect(isEpicCreateIntentChatCommitted(step)).toBe(true);
          expect(isEpicCreateIntentPreChatPending(step)).toBe(false);
          break;
      }
    }
  });
});
