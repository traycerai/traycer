/**
 * The card that holds a turn says who asked for it in Discord. It carries no
 * message id of its own, so it reads the running turn.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatApprovalStateSchema,
  chatFileEditApprovalStateSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ComposerSlotApprovalQueue } from "@/components/chat/segments/composer-slot-approval-queue";
import { ComposerSlotFileEditApprovalQueue } from "@/components/chat/segments/composer-slot-file-edit-approval-queue";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  openRequestSession,
  OWNER_ACCESS,
  REQUEST_IDS,
  seatRequests,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  hostVersion: null,
  client: null,
};

const APPROVAL = chatApprovalStateSchema.parse({
  approvalId: "approval-1",
  toolName: "bash",
  description: "Run a shell command",
  input: { command: "echo merged acme/web#1284" },
  requestedAt: 1,
  kind: "tool",
  planId: null,
  actions: [],
  reason: null,
  reviewing: null,
});

const FILE_APPROVAL = chatFileEditApprovalStateSchema.parse({
  approvalId: "approval-1",
  toolName: "apply_patch",
  description: "Edit a file",
  requestedAt: 1,
  input: null,
  paths: ["a.ts"],
  operation: "edit",
});

type Message = ChatSessionState["messages"][number];

let session: RequestSession;

beforeEach(() => {
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  seatRequests(session, OWNER_ACCESS, []);
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
});

function fromDiscord(messageId: string, name: string): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: REQUEST_IDS.userId },
    message: {
      kind: "external",
      content: { type: "doc", content: [] },
      sender: { displayName: name, provider: "discord" },
      replyable: true,
      late: false,
      place: {
        id: "2",
        name: "#web",
        kind: "public",
        shared: false,
        thread: null,
        threadTitle: null,
        message: "3",
        asked: true,
        url: "https://discord.com/channels/1001/2/3",
        botsInARow: null,
      },
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

/** A turn that started on `started` and has made the call `blockId`. */
function runTurn(
  messages: ReadonlyArray<Message>,
  started: string,
  blockId: string,
): void {
  session.handle.store.setState({
    messages,
    activeTurn: {
      turnId: "turn-1",
      status: "running",
      harnessId: "opencode",
      model: "model",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
      userMessageId: started,
      startedAt: 1,
      updatedAt: 1,
      sameTurnSteeringSupported: false,
    },
    liveAssistantMessage: {
      turnId: "turn-1",
      sender: {
        type: "agent",
        agentId: "agent-1",
        displayName: "Checkout Reviewer",
        reply: { expectsReply: false },
        inReplyTo: null,
        harnessId: "opencode",
      },
      blocks: [
        {
          type: "approval",
          blockId,
          status: "streaming",
          toolName: "bash",
          description: "Run a shell command",
          inputSummary: null,
          inputDetail: null,
          decision: null,
          request: null,
          timestamp: 1,
        },
      ],
      startedAt: 1,
      blocksVersion: 1,
      imageResolutions: [],
      imageResolutionsVersion: 0,
      timestamp: 1,
      reasoningEffort: null,
      serviceTier: null,
    },
  });
}

/** A sub-agent or workflow still running, launched by the call `blockId`. */
function runningHelper(
  kind: "subagent" | "workflow",
  blockId: string,
): NonNullable<ChatSessionState["backgroundItems"]>[number] {
  const item = {
    taskId: "task-1",
    title: "Audit",
    blockId,
    parentTaskId: null,
  };
  return kind === "subagent"
    ? { ...item, kind, scheduledFor: null }
    : {
        ...item,
        kind,
        phase: null,
        activeLabel: null,
        agentsStarted: null,
        agentsFinished: null,
      };
}

function showCommandCard(): void {
  render(
    <ChatAttachmentScopeContext.Provider value={SCOPE}>
      <ComposerSlotApprovalQueue
        approvals={[APPROVAL]}
        canAct
        onDecision={vi.fn()}
        highlightedApprovalId={null}
        ruleDraftWorkspace={{ remote: null, branch: null }}
        onOpenSettings={vi.fn()}
      />
    </ChatAttachmentScopeContext.Provider>,
  );
}

function asker(): string | null {
  return screen.queryByText(/asked for it in/)?.textContent ?? null;
}

describe("the asker on a card that holds the turn", () => {
  it("names who asked for the command", () => {
    runTurn([fromDiscord("m-1", "Priya K")], "m-1", "approval-1");
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names who asked for the file edit", () => {
    runTurn([fromDiscord("m-1", "Priya K")], "m-1", "approval-1:file-change:0");
    render(
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        <ComposerSlotFileEditApprovalQueue
          approvals={[FILE_APPROVAL]}
          canAct
          onDecision={vi.fn()}
          highlightedApprovalId={null}
        />
      </ChatAttachmentScopeContext.Provider>,
    );

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names nobody once the turn was given another message", () => {
    runTurn(
      [fromDiscord("m-1", "Priya K"), fromDiscord("m-2", "Dan Kim")],
      "m-1",
      "approval-1",
    );
    showCommandCard();

    expect(asker()).toBeNull();
  });

  it.each(["subagent", "workflow"] as const)(
    "names nobody while a %s of an earlier turn is running",
    (kind) => {
      runTurn([fromDiscord("m-1", "Priya K")], "m-1", "approval-1");
      session.handle.store.setState({
        backgroundItems: [runningHelper(kind, "launched-earlier")],
      });
      showCommandCard();

      expect(asker()).toBeNull();
    },
  );

  it("still names who asked while a sub-agent of this turn is running", () => {
    runTurn([fromDiscord("m-1", "Priya K")], "m-1", "approval-1");
    session.handle.store.setState({
      backgroundItems: [runningHelper("subagent", "approval-1")],
    });
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names nobody for a call the running turn did not make", () => {
    runTurn([fromDiscord("m-1", "Priya K")], "m-1", "another-call");
    showCommandCard();

    expect(asker()).toBeNull();
  });
});
