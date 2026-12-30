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
import type { ExternalMessageNote } from "@traycer/protocol/persistence/epic/outside-conversation";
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
  imageWaitsFor: null,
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

/** `timestamp` is when it reached the turn. The approval goes up at 2. */
function fromDiscord(
  messageId: string,
  name: string,
  timestamp: number,
): Message {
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
    timestamp,
    sessionAnchor: null,
  };
}

/** A line of the turn that is not a message somebody wrote. */
function line(
  messageId: string,
  note: ExternalMessageNote,
  displayName: string | null,
): Message {
  const message = fromDiscord(messageId, "Event", 1);
  if (message.role !== "user" || message.message.kind !== "external") {
    throw new Error("an outside message is a user row");
  }
  return {
    ...message,
    message: {
      ...message.message,
      sender: { ...message.message.sender, displayName },
      note,
    },
  };
}

/** The line that says somebody there deleted a message. */
function deletion(messageId: string): Message {
  return line(messageId, { kind: "deleted" }, "Dan Kim");
}

type Block = NonNullable<
  ChatSessionState["liveAssistantMessage"]
>["blocks"][number];

const AGENT = {
  type: "agent",
  agentId: "agent-1",
  displayName: "Checkout Reviewer",
  reply: { expectsReply: false },
  inReplyTo: null,
  harnessId: "opencode",
} as const;

/**
 * A turn that started on `started` and waits on `approval-1`, which the host
 * recorded under `askedBy` (`null`: no record). The call has no block yet, as
 * on OpenCode.
 */
function runTurn(
  messages: ReadonlyArray<Message>,
  started: string,
  askedBy: string | null,
): void {
  session.handle.store.setState({
    messages,
    events:
      askedBy === null
        ? []
        : [
            {
              eventId: "event-1",
              type: "approval.requested",
              timestamp: 2,
              clientActionId: null,
              actor: null,
              message: "Run a shell command",
              messageId: started,
              queueItemId: null,
              approvalId: "approval-1",
              blockId: null,
              turnId: askedBy,
              severity: "warning",
              metadata: null,
            },
          ],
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
      sender: AGENT,
      blocks: [helperBlock("launched-now", "completed")],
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

function helperBlock(
  blockId: string,
  status: "streaming" | "completed",
): Block {
  return {
    type: "subagent",
    blockId,
    status,
    name: "Audit",
    agentType: null,
    task: null,
    progressUpdates: [],
    result: null,
    startedAt: 1,
    spawnToolCallId: null,
    stopped: false,
    workflowMeta: null,
    timestamp: 1,
  };
}

/** The reply row of an earlier turn whose sub-agent is still running. */
function earlierReply(): Message {
  return {
    role: "assistant",
    messageId: "reply-0",
    sender: AGENT,
    blocks: [helperBlock("launched-earlier", "streaming")],
    startedAt: 1,
    timestamp: 1,
    turnId: "turn-0",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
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
  it("uses the live approval time while the turn's events are still loading", () => {
    runTurn(
      [fromDiscord("m-1", "Priya K", 1), fromDiscord("m-2", "Dan Kim", 3)],
      "m-1",
      null,
    );
    session.handle.store.setState({
      approvalTimes: new Map([
        ["approval-1", { turnId: "turn-1", timestamp: 2 }],
      ]),
    });
    showCommandCard();
    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names who asked for the command", () => {
    runTurn([fromDiscord("m-1", "Priya K", 1)], "m-1", "turn-1");
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names who asked for the file edit", () => {
    runTurn([fromDiscord("m-1", "Priya K", 1)], "m-1", "turn-1");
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
      [fromDiscord("m-1", "Priya K", 1), fromDiscord("m-2", "Dan Kim", 1)],
      "m-1",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBeNull();
  });

  it("names who asked where their message joined a deletion's turn", () => {
    runTurn(
      [deletion("m-0"), fromDiscord("m-1", "Priya K", 1)],
      "m-0",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names who asked where their message joined the turn a line of Traycer's own started", () => {
    runTurn(
      [line("m-0", { kind: "told" }, null), fromDiscord("m-1", "Priya K", 1)],
      "m-0",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names nobody where a message joined a vote's turn", () => {
    runTurn(
      [
        line("m-0", { kind: "told" }, "Dan Kim"),
        fromDiscord("m-1", "Priya K", 1),
      ],
      "m-0",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBeNull();
  });

  it.each<ExternalMessageNote>([
    { kind: "events_ended", reason: "access_ended", at: 1 },
    { kind: "account_changed", from: "Acme", to: "Globex" },
  ])("still names who asked when an $kind note joined the turn", (note) => {
    runTurn(
      [fromDiscord("m-1", "Priya K", 1), line("m-2", note, "Event")],
      "m-1",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it("names nobody where two messages joined a deletion's turn", () => {
    runTurn(
      [
        deletion("m-0"),
        fromDiscord("m-1", "Priya K", 1),
        fromDiscord("m-2", "Dan Kim", 1),
      ],
      "m-0",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBeNull();
  });

  it("does not name who wrote after the approval went up", () => {
    runTurn(
      [deletion("m-0"), fromDiscord("m-1", "Priya K", 3)],
      "m-0",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBeNull();
  });

  it("still names who asked when another wrote after the approval", () => {
    runTurn(
      [fromDiscord("m-1", "Priya K", 1), fromDiscord("m-2", "Dan Kim", 3)],
      "m-1",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });

  it.each([
    ["recorded under an earlier turn", "turn-0"],
    ["with no record yet", null],
  ])("names nobody for an approval %s", (_case, askedBy) => {
    runTurn([fromDiscord("m-1", "Priya K", 1)], "m-1", askedBy);
    showCommandCard();

    expect(asker()).toBeNull();
  });

  it("names nobody while an earlier turn's sub-agent card is open", () => {
    runTurn(
      [earlierReply(), fromDiscord("m-1", "Priya K", 1)],
      "m-1",
      "turn-1",
    );
    showCommandCard();

    expect(asker()).toBeNull();
  });

  it.each(["subagent", "workflow"] as const)(
    "names nobody while a %s of an earlier turn is running",
    (kind) => {
      runTurn([fromDiscord("m-1", "Priya K", 1)], "m-1", "turn-1");
      session.handle.store.setState({
        backgroundItems: [runningHelper(kind, "launched-earlier")],
      });
      showCommandCard();

      expect(asker()).toBeNull();
    },
  );

  it("still names who asked while a sub-agent of this turn is running", () => {
    runTurn([fromDiscord("m-1", "Priya K", 1)], "m-1", "turn-1");
    session.handle.store.setState({
      backgroundItems: [runningHelper("subagent", "launched-now")],
    });
    showCommandCard();

    expect(asker()).toBe("Priya K asked for it in #web");
  });
});
