import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  epicMoveSourceFactsResponseSchema,
  epicMoveSourceFactsV10,
} from "@traycer/protocol/host/epic/task-move";
import {
  taskMovePreviewResponseSchema,
  taskMoveRequestRequestSchema,
  taskMoveResponseSchema,
  taskMoveStartRequestSchema,
} from "@traycer/protocol/host/epic/task-move-cloud";

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

const MOVE = {
  moveId: MOVE_ID,
  from: { kind: "personal", userId: "user-1" },
  to: { kind: "team", environmentId: "env-1" },
  targetHostId: "host-2",
  state: "preparing",
  endReason: null,
  chats: [],
  requestedByUserId: null,
  expiresAt: null,
  pausedThreads: [],
};

const PREVIEW = {
  refusals: [],
  losesAccess: [],
  blockingChats: [],
  stayingChats: 0,
  bindingImpacts: [],
};

function answer(move: object) {
  return { move, startsAllowed: true };
}

describe("task move host methods", () => {
  it("registers epic.move.sourceFacts as optional 1.0, off the released floor", () => {
    const entry = hostRpcRegistry["epic.move.sourceFacts"];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(0);
    expect(entry[1].versions[0].contract).toBe(epicMoveSourceFactsV10);
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain("epic.move.sourceFacts");
  });

  it("carries per-chat proven dependencies and local read-only Git diagnostics", () => {
    const facts = epicMoveSourceFactsResponseSchema.parse({
      chats: [
        {
          chatId: "chat-1",
          folderPaths: ["/worktrees/web/fix-login"],
          requestedSecrets: ["STRIPE_SECRET_KEY"],
          mcpServers: [
            {
              name: "Figma",
              catalogueId: "figma",
              endpointHash: null,
              hostname: null,
            },
            {
              name: "Internal Docs",
              catalogueId: null,
              endpointHash: "a".repeat(64),
              hostname: "mcp.acme.example",
            },
          ],
        },
      ],
      folders: [
        {
          folderPath: "/worktrees/web/fix-login",
          workspacePath: "/code/web",
          uncommittedFiles: 3,
          unpushedCommits: 1,
          checkFailed: false,
        },
        {
          folderPath: "/code/notes",
          workspacePath: "/code/notes",
          uncommittedFiles: 0,
          unpushedCommits: 0,
          checkFailed: true,
        },
      ],
    });
    expect(facts.chats[0]).toEqual({
      chatId: "chat-1",
      folderPaths: ["/worktrees/web/fix-login"],
      requestedSecrets: ["STRIPE_SECRET_KEY"],
      mcpServers: [
        {
          name: "Figma",
          catalogueId: "figma",
          endpointHash: null,
          hostname: null,
        },
        {
          name: "Internal Docs",
          catalogueId: null,
          endpointHash: "a".repeat(64),
          hostname: "mcp.acme.example",
        },
      ],
    });
    expect(facts.folders[1]).toMatchObject({
      folderPath: "/code/notes",
      checkFailed: true,
    });
    expect(facts.truncated).toBe(false);
    expect(
      epicMoveSourceFactsResponseSchema.parse({
        chats: [],
        folders: [],
        truncated: true,
      }).truncated,
    ).toBe(true);
  });
});

describe("task move cloud routes", () => {
  it("refuses a start whose move id is not a uuid, so a repeat cannot be a second move", () => {
    const start = {
      taskId: "task-1",
      plan: {
        to: { kind: "team", environmentId: "env-1" },
        targetHostId: "host-2",
        privateChatIds: [],
        leaveChatIds: [],
        cloudCopyChatIds: [],
      },
    };
    expect(
      taskMoveStartRequestSchema.safeParse({ ...start, moveId: MOVE_ID })
        .success,
    ).toBe(true);
    expect(
      taskMoveStartRequestSchema.safeParse({ ...start, moveId: "move-1" })
        .success,
    ).toBe(false);
  });

  it("requires the recipient user on a move request", () => {
    expect(
      taskMoveRequestRequestSchema.safeParse({
        taskId: "task-1",
        moveId: MOVE_ID,
        recipientUserId: "user-2",
      }).success,
    ).toBe(true);
    expect(
      taskMoveRequestRequestSchema.safeParse({
        taskId: "task-1",
        moveId: MOVE_ID,
      }).success,
    ).toBe(false);
  });

  it("reads a state and an end reason a newer server added as unknown", () => {
    const read = taskMoveResponseSchema.parse(
      answer({ ...MOVE, state: "paused", endReason: "superseded" }),
    );
    expect(read.move?.state).toBe("unknown");
    expect(read.move?.endReason).toBe("unknown");
  });

  it("reads a place and a lost access a newer server added as unknown", () => {
    const read = taskMoveResponseSchema.parse(
      answer({
        ...MOVE,
        from: { kind: "organization", organizationId: "org-1" },
        to: { kind: "personal", userId: "user-2" },
      }),
    );
    expect(read.move?.from).toEqual({ kind: "unknown" });
    expect(read.move?.to).toEqual({ kind: "personal", userId: "user-2" });
    const preview = taskMovePreviewResponseSchema.parse({
      ...PREVIEW,
      losesAccess: [{ kind: "link" }, { kind: "guest", guestId: "g-1" }],
    });
    expect(preview.losesAccess).toEqual([
      { kind: "link" },
      { kind: "unknown" },
    ]);
  });

  it("carries who asked and when a request lapses, and refuses an answer that leaves them out", () => {
    const request = {
      ...MOVE,
      state: "requested",
      requestedByUserId: "user-1",
      expiresAt: 1_767_225_600_000,
    };
    const read = taskMoveResponseSchema.parse(answer(request));
    expect(read.move?.requestedByUserId).toBe("user-1");
    expect(read.move?.expiresAt).toBe(1_767_225_600_000);
    const { expiresAt: _expiresAt, ...withoutExpiry } = request;
    expect(
      taskMoveResponseSchema.safeParse(answer(withoutExpiry)).success,
    ).toBe(false);
  });

  it("reads binding impacts on preview leniently and defaults absent impacts to empty", () => {
    const { bindingImpacts: _omitted, ...withoutImpacts } = PREVIEW;
    expect(
      taskMovePreviewResponseSchema.parse(withoutImpacts).bindingImpacts,
    ).toEqual([]);

    const preview = taskMovePreviewResponseSchema.parse({
      ...PREVIEW,
      bindingImpacts: [
        {
          chatId: "chat-1",
          provider: "slack",
          scopeLabel: "#checkout-alerts",
          outcome: "may_pause",
          canConnectToPrevent: true,
        },
        {
          chatId: "chat-2",
          provider: "linear",
          scopeLabel: "ENG",
          outcome: "will_pause",
          canConnectToPrevent: false,
        },
        {
          chatId: "chat-3",
          provider: "future-chat",
          scopeLabel: null,
          outcome: "deferred",
          canConnectToPrevent: false,
        },
        {
          chatId: "chat-4",
          provider: "jira",
          scopeLabel: "PAY",
          outcome: "may_pause",
          keepsRunning: true,
          canConnectToPrevent: false,
        },
      ],
    });
    expect(preview.bindingImpacts).toEqual([
      {
        chatId: "chat-1",
        provider: "slack",
        scopeLabel: "#checkout-alerts",
        outcome: "may_pause",
        canConnectToPrevent: true,
      },
      {
        chatId: "chat-2",
        provider: "linear",
        scopeLabel: "ENG",
        outcome: "will_pause",
        canConnectToPrevent: false,
      },
      {
        chatId: "chat-3",
        provider: "unknown",
        scopeLabel: null,
        outcome: "unknown",
        canConnectToPrevent: false,
      },
      {
        chatId: "chat-4",
        provider: "jira",
        scopeLabel: "PAY",
        outcome: "may_pause",
        keepsRunning: true,
        canConnectToPrevent: false,
      },
    ]);
    expect(preview.bindingImpacts[1]).not.toHaveProperty("keepsRunning");
  });

  it("names the agents whose connector binding or thread a move paused", () => {
    const read = taskMoveResponseSchema.parse(
      answer({
        ...MOVE,
        state: "done",
        endReason: "moved",
        pausedThreads: [
          { chatId: "chat-1", provider: "slack", scopeLabel: "#alerts" },
          { chatId: "chat-2", provider: "linear" },
          { chatId: "chat-3", provider: "future-service" },
        ],
      }),
    );
    expect(read.move?.pausedThreads).toEqual([
      { chatId: "chat-1", provider: "slack", scopeLabel: "#alerts" },
      { chatId: "chat-2", provider: "linear" },
      { chatId: "chat-3", provider: "unknown" },
    ]);
  });

  it("answers whether starting is allowed beside the move, and refuses an answer without it", () => {
    expect(
      taskMoveResponseSchema.parse({ move: null, startsAllowed: false }),
    ).toEqual({ move: null, startsAllowed: false });
    expect(taskMoveResponseSchema.safeParse({ move: null }).success).toBe(
      false,
    );
  });

  it("reads the newer blocking reasons and refusal as themselves, and a retired reason as unknown", () => {
    const preview = taskMovePreviewResponseSchema.parse({
      ...PREVIEW,
      refusals: ["CHAT_NOT_MOVABLE", "TOO_MANY_CHATS"],
      blockingChats: [
        { chatId: "chat-1", reason: "kept-copy-on-target" },
        { chatId: "chat-2", reason: "no-synced-copy" },
        { chatId: "chat-3", reason: "owner-clash" },
        { chatId: "chat-4", reason: "on-target-computer" },
      ],
    });
    expect(preview.refusals).toEqual(["CHAT_NOT_MOVABLE", "TOO_MANY_CHATS"]);
    expect(preview.blockingChats).toEqual([
      { chatId: "chat-1", reason: "unknown" },
      { chatId: "chat-2", reason: "no-synced-copy" },
      { chatId: "chat-3", reason: "owner-clash" },
      { chatId: "chat-4", reason: "on-target-computer" },
    ]);
  });
});
