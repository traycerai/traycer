import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentSender,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  choiceField,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  plainOption,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  stampOf,
  VIEWER_ACCESS,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const NOW = 1_700_000_000_000;

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));

import { RequestQuestionCard } from "@/components/chat/segments/request-question-card";

const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  hostVersion: null,
  client: null,
};

const CURRENCY = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: { optionIds: ["orig"], text: null },
    options: [
      plainOption("orig", "Original currency"),
      plainOption("usd", "US dollars"),
    ],
  }),
]);

const AGENT: AgentSender = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude-sonnet-4",
  displayName: "Claude Sonnet 4",
  reply: { expectsReply: false },
  inReplyTo: null,
};

/** What the agent did after asking: two edits to one file, one to another, and two commands. */
function workAfter(blockId: string, didWork: boolean): Message {
  const edit = (id: string, filePath: string, reason: "snapshot" | "denied") =>
    ({
      type: "file_change",
      blockId: id,
      filePath,
      operation: "edit",
      diffSource: "snapshot",
      beforeHash: "a".repeat(64),
      afterHash: "b".repeat(64),
      additions: 1,
      deletions: 1,
      reason,
      request: null,
      status: "completed",
      timestamp: 2,
    }) as const;
  const command = (id: string) =>
    ({
      type: "command",
      blockId: id,
      command: "bun test",
      cwd: "/repo",
      exitCode: 0,
      status: "completed",
      timestamp: 2,
      backgroundTask: null,
      stopped: false,
    }) as const;
  return {
    role: "assistant",
    messageId: "turn-1",
    sender: AGENT,
    blocks: [
      edit("before-ask", "/repo/src/before.ts", "snapshot"),
      {
        type: "text",
        blockId,
        status: "completed",
        timestamp: 1,
        text: "asking",
        providerNotice: null,
      },
      ...(didWork
        ? [
            edit("edit-1", "/repo/src/a.ts", "snapshot"),
            edit("edit-2", "/repo/src/a.ts", "snapshot"),
            edit("edit-3", "/repo/src/b.ts", "snapshot"),
            edit("edit-4", "/elsewhere/c.ts", "snapshot"),
            edit("edit-denied", "/repo/src/denied.ts", "denied"),
            command("command-1"),
            command("command-2"),
          ]
        : []),
    ],
    startedAt: 1,
    timestamp: 1,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  session = openRequestSession(true);
  mockSession.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  vi.useRealTimers();
});

/** An open card; each case names its own request, as a draft outlives the card. */
function renderOpenCard(
  id: string,
  access: typeof OWNER_ACCESS | typeof VIEWER_ACCESS,
  didWork: boolean,
): void {
  const request = inputRequest(id, CURRENCY, {
    responders: "members",
  });
  seatRequests(session, access, [request]);
  session.handle.store.setState({
    messages: [workAfter(request.blockId, didWork)],
    worktreeBinding: {
      entries: [
        {
          workspacePath: "/repo",
          mode: "local",
          repoIdentifier: null,
          worktreePath: null,
          branch: null,
          isPrimary: true,
          isImported: false,
          setupState: "not_required",
          setupTerminalSessionId: null,
          setupExitCode: null,
          setupFailedAt: null,
          createdAt: 0,
        },
      ],
    },
  });
  render(
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, CURRENCY, null)}
        />
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>,
  );
}

function answers() {
  return session.sent.filter((frame) => frame.kind === "requestAnswer");
}

describe("RequestQuestionCard late correction", () => {
  it("confirms an owner's different answer, listing what the agent did since asking", () => {
    renderOpenCard("late-owner", OWNER_ACCESS, true);

    fireEvent.click(screen.getByRole("button", { name: "US dollars" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(
      screen.getByRole("dialog", {
        name: 'The agent already went with "Original currency"',
      }),
    ).toBeDefined();
    expect(screen.getByText("Edited src/a.ts")).toBeDefined();
    expect(screen.getByText("Edited src/b.ts")).toBeDefined();
    expect(screen.getByText("Edited c.ts")).toBeDefined();
    expect(screen.queryByText("Edited src/before.ts")).toBeNull();
    expect(screen.queryByText("Edited src/denied.ts")).toBeNull();
    expect(screen.getByText("Ran 2 commands")).toBeDefined();
    expect(answers()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(answers()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    fireEvent.click(screen.getByRole("button", { name: "Send correction" }));
    expect(answers()).toEqual([
      expect.objectContaining({
        answers: [
          { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
        ],
      }),
    ]);
  });

  it("lists two edited files that read the same under their folders as two edits", () => {
    renderOpenCard("late-twins", OWNER_ACCESS, true);
    const [turn] = session.handle.store.getState().messages;
    if (turn.role !== "assistant") throw new Error("no agent turn");
    const twin = (id: string, filePath: string) =>
      ({
        type: "file_change",
        blockId: id,
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 1,
        deletions: 1,
        reason: "snapshot",
        request: null,
        status: "completed",
        timestamp: 2,
      }) as const;
    session.handle.store.setState({
      messages: [
        {
          ...turn,
          blocks: [
            ...turn.blocks,
            twin("twin-1", "/elsewhere/x/index.ts"),
            twin("twin-2", "/elsewhere/y/index.ts"),
          ],
        },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "US dollars" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(screen.getAllByText("Edited index.ts")).toHaveLength(2);
  });

  it("leaves out what the agent did after its next question", () => {
    renderOpenCard("late-next", OWNER_ACCESS, true);
    const [turn] = session.handle.store.getState().messages;
    if (turn.role !== "assistant") throw new Error("no agent turn");
    const nextQuestion = toolCallBlockSchema.parse({
      type: "tool_call",
      blockId: "next-question",
      status: "completed",
      timestamp: 2,
      startedAt: 2,
      endedAt: 2,
      parentBlockId: null,
      toolName: "traycer_request_input",
      inputSummary: null,
      inputDetail: null,
      taskTodoItems: null,
      error: null,
      agentMessageSend: null,
      managedCommand: null,
      agentMessageReceipt: null,
      agentMessageDelivery: null,
      botSendReceipt: null,
      progress: null,
      backgroundOutput: null,
      backgroundTask: false,
      stopped: false,
      imageResults: [],
      request: stampOf("later", CURRENCY, null),
    });
    const blocks = [...turn.blocks];
    // After the first two edits, before the rest.
    blocks.splice(4, 0, nextQuestion);
    session.handle.store.setState({ messages: [{ ...turn, blocks }] });

    fireEvent.click(screen.getByRole("button", { name: "US dollars" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(screen.getByText("Edited src/a.ts")).toBeDefined();
    expect(screen.queryByText("Edited src/b.ts")).toBeNull();
    expect(screen.queryByText(/^Ran /)).toBeNull();
  });

  it("sends a different answer straight away when the agent did nothing after asking", () => {
    renderOpenCard("late-idle", OWNER_ACCESS, false);

    fireEvent.click(screen.getByRole("button", { name: "US dollars" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(answers()).toHaveLength(1);
  });

  it("sends the agent's own pick straight away, however late", () => {
    renderOpenCard("late-pick", OWNER_ACCESS, true);

    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(answers()).toHaveLength(1);
  });

  it("never confirms for a teammate answering a question opened to them", () => {
    renderOpenCard("late-member", VIEWER_ACCESS, true);

    fireEvent.click(screen.getByRole("button", { name: "US dollars" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(answers()).toHaveLength(1);
  });
});
