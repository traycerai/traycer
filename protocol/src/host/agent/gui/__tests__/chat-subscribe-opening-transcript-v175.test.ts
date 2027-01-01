import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeV174,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeV177,
  chatSubscribeV178,
  chatSubscribeV179,
  chatSubscribeV180,
  chatSubscribeV181,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_SANDBOX_SETUP_PROPOSAL_MINOR,
  projectChatServerFrameForVersion,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { assistantRow, toolCallBlock } from "./chat-subscribe-frame-fixtures";

/**
 * `chat.subscribe@1.75`: the chat before its first snapshot, with the task's
 * chats beside it, and the frame that ends it early. `1.74` and below cannot
 * ask for it and are never sent either.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];

const open = {
  epicId: "epic-1",
  chatId: "chat-1",
  resume: null,
  expected: null,
};

const taskChat = {
  chatId: "chat-1",
  ownerUserId: "user-1",
  originHostId: "host-1",
  title: "First open",
  isTitleEditedByUser: false,
  parentChatId: null,
  parentKind: "none",
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  runSettingsSummary: "claude",
  revision: 7,
  visibility: "private",
  origin: "own",
  head: null,
  docResident: false,
  evicted: false,
  pendingMove: false,
  publicId: null,
  ownerEpoch: 0,
} as const;

const openingFrame = {
  kind: "openingTranscript",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
  chat: {
    id: "chat-1",
    parentId: null,
    userId: "user-1",
    hostId: "host-1",
    title: "First open",
    isTitleEditedByUser: false,
    createdAt: 1,
    updatedAt: 2,
    archivedAt: null,
    settings: {
      harnessId: "claude",
      model: "sonnet",
      permissionMode: "full_access",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    },
    activeSessionChain: null,
    claudePendingWakes: [],
    pinnedUserProviderHandle: null,
  },
  access: { role: "owner", ownerUserId: "user-1", canAct: true },
  chatKind: "thread",
  personWriteRefusal: null,
  chatRole: { kind: "thread" },
  accessVerdict: { kind: "allowed" },
  publication: { kind: "published" },
  messageDelivery: null,
  worktreeBinding: { entries: [] },
  missingWorktreePaths: ["/work/gone"],
  transcriptEpoch: 4,
  rowCount: 9,
  indexRevision: null,
  tail: {
    fromOrdinal: 8,
    messages: [assistantRow([toolCallBlock("block-1", {})])],
    events: [],
  },
  derived: {
    latestAssistantUsage: null,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  },
  history: { value: { version: 1, state: "unfolded" }, revision: 3 },
  focusedIndex: { ruleVersion: 12 },
  taskChats: [taskChat],
} as const;

const stateFrame = (state: string) => ({
  kind: "openingTranscriptState",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
  state,
});

const SCHEMAS = [
  ["1.75", chatSubscribeV175.serverFrameSchema],
  ["1.76", chatSubscribeV176.serverFrameSchema],
  ["1.77", chatSubscribeV177.serverFrameSchema],
  ["1.78", chatSubscribeV178.serverFrameSchema],
  ["1.79", chatSubscribeV179.serverFrameSchema],
  ["1.80", chatSubscribeV180.serverFrameSchema],
  ["1.81", chatSubscribeV181.serverFrameSchema],
  ["live open", openChatSubscribeWindowedServerFrameSchema],
  ["live windowed", chatSubscribeWindowedServerFrameSchema],
] as const;

describe("chat.subscribe@1.75", () => {
  it("keeps the 1.76 wire contract for the owner's other computers at 1.77", () => {
    expect(CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR).toBe(75);
    expect(line.latestMinor).toBe(84);
    const elsewhere = line.versions[77].contract;
    expect(elsewhere.openRequestSchema).toBe(
      chatSubscribeV176.openRequestSchema,
    );
    expect(elsewhere.clientFrameSchema).toBe(
      chatSubscribeV176.clientFrameSchema,
    );
    expect(elsewhere.serverFrameSchema).toBe(
      chatSubscribeV176.serverFrameSchema,
    );
    expect(line.versions[75].contract).toBe(chatSubscribeV175);
    expect(chatSubscribeV175.clientFrameSchema).toBe(
      chatSubscribeV174.clientFrameSchema,
    );
  });

  it("an open may ask for it, and 1.74's open has no field to", () => {
    const asked = { ...open, openingTranscript: true };

    expect(chatSubscribeV175.openRequestSchema.parse(asked)).toEqual(asked);
    expect(chatSubscribeV175.openRequestSchema.parse(open)).toEqual(open);
    expect(chatSubscribeV174.openRequestSchema.parse(asked)).toEqual(open);
  });

  it.each(SCHEMAS)("%s carries the chat", (_, schema) => {
    expect(schema.parse(openingFrame)).toMatchObject(openingFrame);
  });

  it.each(SCHEMAS)(
    "%s refuses the chat without the task's chats",
    (_, schema) => {
      const { taskChats: _taskChats, ...without } = openingFrame;

      expect(schema.safeParse(without).success).toBe(false);
    },
  );

  it.each(SCHEMAS)(
    "%s says what became of it, and nothing else",
    (_, schema) => {
      for (const state of [
        "frozen",
        "questioned",
        "ended",
        "refused",
        "deleted",
      ])
        expect(schema.parse(stateFrame(state))).toEqual(stateFrame(state));
      expect(schema.safeParse(stateFrame("open")).success).toBe(false);
    },
  );

  it.each([openingFrame, stateFrame("ended")])(
    "1.74 refuses $kind",
    (frame) => {
      expect(chatSubscribeV174.serverFrameSchema.safeParse(frame).success).toBe(
        false,
      );
    },
  );

  it.each(SCHEMAS)(
    "%s reads nothing of the chat's work or its open questions from it",
    (_, schema) => {
      const parsed = schema.parse({
        ...openingFrame,
        queue: { status: "idle", items: [] },
        pendingInterviews: [],
        pendingRequests: [],
        pendingApprovals: [],
        activeTurn: null,
        derived: { ...openingFrame.derived, interviewAnswerability: [] },
      });

      expect(Object.keys(parsed).sort()).toEqual(
        Object.keys(openingFrame).sort(),
      );
      expect(parsed).not.toHaveProperty("derived.interviewAnswerability");
    },
  );

  it("takes a block out of the text for a line that cannot draw it, as in a snapshot", () => {
    const kept = { type: "text", blockId: "block-1", text: "hello" };
    const row = (blocks: readonly unknown[]) => ({ role: "assistant", blocks });
    const card = { type: "tool_call", sandboxSetupProposal: {} };
    const frame = { ...openingFrame, tail: { messages: [row([kept, card])] } };

    expect(
      projectChatServerFrameForVersion(frame, {
        major: 1,
        minor: CHAT_SUBSCRIBE_SANDBOX_SETUP_PROPOSAL_MINOR - 1,
      }).tail,
    ).toEqual({ messages: [row([kept])] });
  });
});
