/**
 * A bot's session, readable whole: the REAL `BotSessionView`
 * over the REAL `BotChatTranscript` and `ChatMessages`, reading a scripted
 * session store the way the tab's session registry hands it one. What a
 * reader sees is asserted as they see it: the session's rows in time order,
 * the bot's sends as cards whose links say where they landed, a question with
 * nothing to press but the way to the channel, and no box to write in. Only
 * the session registry (scripted sessions by chat id) and the host reads the
 * transcript makes beside its rows are replaced.
 */
import { StrictMode, type ReactNode } from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managedCommandSchema } from "@traycer/protocol/host/managed-command/unary-schemas";
import { installManagedCommandChatSession } from "@/stores/managed-commands/test-support/managed-command-chat-session";
import type { BotThreadSummary } from "@traycer/protocol/host/bot/conversation-schemas";
import type {
  BotQuestionSettlement,
  ContentBlock,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { BotSendReceipt } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

const mocks = vi.hoisted(() => ({
  sessions: {} as Record<string, ChatSessionStoreHandle>,
  /** The chats a card or row asked the session registry to open, in order. */
  sessionReads: [] as string[],
}));

vi.mock("@/lib/soundtrack/manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundtrack/manifest")>()),
  soundtrackOffered: () => true,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useChatSessionHandleForContainer: (
    _botId: string,
    chatId: string,
  ): ChatSessionStoreHandle | null => {
    mocks.sessionReads.push(chatId);
    return Object.hasOwn(mocks.sessions, chatId)
      ? mocks.sessions[chatId]
      : null;
  },
}));
// The fallback announcer has no host reads to make in this transcript fixture.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessCatalogForClient: () => ({ harnesses: [] }),
  useGuiHarnessesQueryForClient: () => ({ data: undefined, isPending: false }),
}));
// A bot's own session draws no receipts: the transcript asks for none.
vi.mock("@/hooks/bots/use-bot-turn-locate-query", () => ({
  useBotTurnLocateQuery: () => ({ data: undefined }),
}));
vi.mock("@/hooks/chats/use-chat-locate-row", () => ({
  useChatLocateRow: () => null,
  useChatLocateRowAnswer: () => ({ status: "waiting" }),
}));

import { BotSessionView } from "@/components/bots/bot-session-view";
import { TracyPlaybackScope } from "@/components/bots/tracy-playback-slot";
import {
  BotIdentityContext,
  type BotIdentity,
} from "@/components/bots/bot-identity-context";
import {
  BOT_ID,
  CHANNEL_ID,
  HOST_ID,
  botReply,
  POST_FIRST_LINE,
  POST_ID,
  REPLY_PROMPT_ID,
  THREAD_ID,
  THREAD_SESSION_ID,
  TRUNK_ID,
  buildScene,
  postThread,
  scriptedSession,
  sessionPrompt,
} from "@/components/bots/__tests__/bot-turn-test-support";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BotTranscriptLanding } from "@/components/bots/bot-chat-transcript";
import {
  UNRESOLVED_BOT_MEMBERS,
  type BotMemberResolver,
} from "@/lib/bots/bot-member-names";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useTileFindStore } from "@/stores/tile-find";
import { useSettingsStore } from "@/stores/settings/settings-store";

const IDENTITY: BotIdentity = {
  botId: BOT_ID,
  title: "Release Bot",
  owner: null,
};

const CHECKIN_PROMPT_ID = "prompt-checkin";
const CHECKIN_TEXT = "Check-in from nightly-audit: 2 findings";
const REPLY_TEXT = "Nightly audit: two findings, both in the pool image build.";
const QUESTION_TEXT = "Keep the old base image until the pool bump lands?";

const BOT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude-sonnet-4",
  displayName: "Claude Sonnet 4",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

type ToolCallBlock = Extract<ContentBlock, { readonly type: "tool_call" }>;

function sendCall(input: {
  readonly blockId: string;
  readonly toolName: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly error: string | null;
  readonly at: number;
}): ToolCallBlock {
  return {
    type: "tool_call",
    blockId: input.blockId,
    toolName: input.toolName,
    inputSummary: input.toolName,
    inputDetail: {
      kind: "fields",
      entries: Object.entries(input.fields).map(([key, value]) => ({
        key,
        label: key,
        value,
      })),
    },
    taskTodoItems: null,
    error: input.error,
    agentMessageSend: null,
    managedCommand: null,
    sandbox: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    stopped: false,
    status: input.error === null ? "completed" : "errored",
    timestamp: input.at,
    startedAt: input.at,
    endedAt: input.at,
    imageResults: [],
  };
}

/** A block as persisted before the receipt had a `slack` member: the key is absent. */
function withoutSlackKey(block: ToolCallBlock): ContentBlock {
  const older = structuredClone(block);
  if (older.botSendReceipt !== null) {
    Reflect.deleteProperty(older.botSendReceipt, "slack");
  }
  return older;
}

const READ_PATH = "reports/nightly-audit.md";

/** The check-in turn reading its report: activity the agent chat groups. */
function readCall(at: number): ContentBlock {
  return {
    ...sendCall({
      blockId: "read-report",
      toolName: "Read",
      fields: { file_path: READ_PATH },
      error: null,
      at,
    }),
    inputSummary: READ_PATH,
  };
}

/** A model fallback between turns, as the routing engine writes it. */
function fallbackNotice(at: number): ContentBlock {
  return {
    type: "text",
    blockId: "notice-fallback",
    status: "completed",
    timestamp: at,
    text: "Switched providers.",
    providerNotice: {
      harnessId: "claude",
      noticeKind: "fallback_applied",
      tone: "info",
      title: "Switched providers",
      message: "Moved to Codex after a rate limit.",
      details: [],
      metadata: null,
    },
  };
}

function botTurn(input: {
  readonly messageId: string;
  readonly turnId: string;
  readonly at: number;
  readonly blocks: ReadonlyArray<ContentBlock>;
}): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: input.messageId,
    sender: BOT_SENDER,
    blocks: [...input.blocks],
    startedAt: input.at,
    timestamp: input.at,
    turnId: input.turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function checkinPrompt(): Extract<Message, { role: "user" }> {
  const prompt = sessionPrompt(CHECKIN_PROMPT_ID, 1_000);
  return {
    ...prompt,
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: CHECKIN_TEXT }],
          },
        ],
      },
      browserAnnotations: [],
    },
  };
}

/**
 * The trunk's session: a check-in and the reply it posted under a member's
 * post, a model fallback, then a member's question and the bot's question
 * back, which follows that same post.
 */
function trunkMessages(): ReadonlyArray<Message> {
  return [
    checkinPrompt(),
    botTurn({
      messageId: "turn-checkin-record",
      turnId: "turn-checkin",
      at: 2_000,
      blocks: [
        readCall(1_500),
        sendCall({
          blockId: "send-reply",
          toolName: "mcp__traycer_a2a__traycer_reply",
          fields: {
            conversationId: CHANNEL_ID,
            text: REPLY_TEXT,
            resolvesRequestIds: "[]",
            options: JSON.stringify(["Keep it", "Bump now"]),
            repliesTo: POST_ID,
          },
          error: null,
          at: 2_000,
        }),
        fallbackNotice(2_500),
      ],
    }),
    sessionPrompt(REPLY_PROMPT_ID, 3_000),
    botTurn({
      messageId: "turn-ask-record",
      turnId: "turn-ask",
      at: 4_000,
      blocks: [
        sendCall({
          blockId: "send-ask",
          toolName: "mcp__traycer_a2a__traycer_ask",
          fields: {
            conversationId: CHANNEL_ID,
            questions: JSON.stringify([
              {
                text: QUESTION_TEXT,
                options: ["Keep it", "Bump now"],
                allowFreeText: false,
              },
            ]),
            repliesTo: POST_ID,
          },
          error: null,
          at: 4_000,
        }),
      ],
    }),
  ];
}

const opened = {
  channel: vi.fn<(messageId: string | null) => void>(),
  thread: vi.fn<(threadId: string, messageId: string | null) => void>(),
  close: vi.fn<() => void>(),
};

interface MountedSession {
  /** Renders the session again under the bot's title `botTitle`. */
  readonly renameBot: (botTitle: string) => void;
}

function mountSession(input: {
  readonly chatId: string;
  readonly threadId: string | null;
  readonly landOn: BotTranscriptLanding | null;
  readonly threads: ReadonlyArray<BotThreadSummary>;
  readonly resolveMember: BotMemberResolver;
}): MountedSession {
  const tree = (botTitle: string): ReactNode => (
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <BotIdentityContext value={IDENTITY}>
            <TracyPlaybackScope>
              <BotSessionView
                botId={BOT_ID}
                hostId={HOST_ID}
                boundHostId={null}
                botTitle={botTitle}
                session={{
                  chatId: input.chatId,
                  threadId: input.threadId,
                  landOn: input.landOn,
                }}
                threads={input.threads}
                resolveMember={input.resolveMember}
                onClose={opened.close}
                onOpenChannel={opened.channel}
                onOpenThread={opened.thread}
              />
            </TracyPlaybackScope>
          </BotIdentityContext>
        </TooltipProvider>
      </QueryClientProvider>
    </StrictMode>
  );
  const view = render(tree("Release Bot"));
  return { renameBot: (botTitle) => view.rerender(tree(botTitle)) };
}

function mountTrunk(landOn: BotTranscriptLanding | null): void {
  mountSession({
    chatId: TRUNK_ID,
    threadId: null,
    landOn,
    threads: [],
    resolveMember: UNRESOLVED_BOT_MEMBERS,
  });
}

/** The trunk with one check-in turn whose only block is `send`. */
function mountOneSend(send: ContentBlock): void {
  mocks.sessions[TRUNK_ID] = scriptedSession(TRUNK_ID, [
    checkinPrompt(),
    botTurn({
      messageId: "turn-send-record",
      turnId: "turn-send",
      at: 2_000,
      blocks: [send],
    }),
  ]).handle;
  mountTrunk(null);
}

function view(): HTMLElement {
  return screen.getByTestId("bot-session-view");
}

function sendCards(): HTMLElement[] {
  return within(view()).getAllByTestId("bot-send-card");
}

beforeEach(() => {
  installLegendListTestClock();
  vi.clearAllMocks();
  mocks.sessionReads = [];
  installLegendListViewportMetrics();
  const scene = buildScene();
  const trunk = scriptedSession(TRUNK_ID, trunkMessages());
  mocks.sessions = { ...scene.sessions, [TRUNK_ID]: trunk.handle };
});

afterEach(() => {
  cleanup();
  mocks.sessions = {};
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
});

describe("a bot's trunk session, read whole", () => {
  it("renders a managed shell started in the bot transcript", async () => {
    const call = sendCall({
      blockId: "start-shell",
      toolName: "mcp__traycer_a2a__traycer_run_shell",
      fields: { command: "tail -f deploy.log", relaunchOnHostRestart: "true" },
      error: null,
      at: 2_000,
    });
    mocks.sessions[TRUNK_ID] = scriptedSession(TRUNK_ID, [
      checkinPrompt(),
      botTurn({
        messageId: "turn-shell-record",
        turnId: "turn-shell",
        at: 2_000,
        blocks: [
          {
            ...call,
            managedCommand: {
              event: "started",
              commandId: "shell-deploy",
              description: "deploy watcher",
              monitoring: true,
              cwd: null,
            },
          },
        ],
      }),
    ]).handle;
    const session = installManagedCommandChatSession({
      epicId: BOT_ID,
      chatId: TRUNK_ID,
      hostId: HOST_ID,
    });
    const command = managedCommandSchema.parse({
      id: "shell-deploy",
      monitoring: true,
      description: "deploy watcher",
      command: "tail -f deploy.log",
      cwd: "/work/repo",
      cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
      status: { state: "running", pid: 42, startedAtMs: 2_000 },
      chatId: TRUNK_ID,
      relaunchOnHostRestart: false,
      createdAtMs: 2_000,
      updatedAtMs: 2_000,
    });
    try {
      session.setCommands([command]);
      session.setConnectionStatus("open");
      mountTrunk(null);
      await settleLegendList();
      expect(within(view()).getByText("Monitor · deploy watcher")).toBeTruthy();
      expect(within(view()).getByText("Running")).toBeTruthy();
      expect(within(view()).getByLabelText("Shell running")).toBeTruthy();
      act(() => session.setConnectionStatus("reconnecting"));
      expect(within(view()).queryByText("Running")).toBeNull();
      expect(within(view()).getByText("Status unavailable")).toBeTruthy();
      expect(within(view()).queryByLabelText("Shell running")).toBeNull();
      expect(within(view()).getByText("Monitor · deploy watcher")).toBeTruthy();
      act(() => session.setConnectionStatus("closed"));
      expect(within(view()).queryByText("Running")).toBeNull();
      expect(within(view()).getByText("Status unavailable")).toBeTruthy();
      expect(within(view()).queryByLabelText("Shell running")).toBeNull();
      act(() => session.setConnectionStatus("open"));
      expect(within(view()).getByText("Status unavailable")).toBeTruthy();
      expect(within(view()).queryByText("Running")).toBeNull();
      expect(within(view()).queryByLabelText("Shell running")).toBeNull();
      act(() => session.sendSnapshot([command]));
      expect(within(view()).getByText("Running")).toBeTruthy();
      expect(within(view()).getByLabelText("Shell running")).toBeTruthy();
      expect(within(view()).queryByText("Status unavailable")).toBeNull();
      act(() =>
        session.setCommands([
          {
            ...command,
            monitoring: false,
            status: {
              state: "exited",
              exitCode: 1,
              signal: null,
              exitedAtMs: 3_000,
            },
          },
        ]),
      );
      expect(within(view()).getByText("Shell · deploy watcher")).toBeTruthy();
      expect(within(view()).getByText("Exited · code 1")).toBeTruthy();
      expect(within(view()).queryByText("Running")).toBeNull();
    } finally {
      cleanup();
      session.dispose();
    }
  });

  it("reads every turn and what happened between them in time order: the check-in, the reply it posted as a send, the fallback, the next prompt and the question back", async () => {
    mountTrunk(null);
    await settleLegendList();

    const text = view().textContent;
    const order = [
      CHECKIN_TEXT,
      REPLY_TEXT,
      "Switched providers",
      "A prompt the host wrote for the bot",
      QUESTION_TEXT,
    ].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(within(view()).getByTestId("bot-session-title").textContent).toBe(
      "Release Bot · trunk session",
    );
  });

  it("draws the bot's reply as a send naming the channel, with its choices as they read and a link to the post it answered", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountTrunk(null);
    await settleLegendList();

    const reply = sendCards().find((card) => card.dataset.kind === "reply");
    if (reply === undefined) throw new Error("no reply card");
    expect(within(reply).getByTestId("bot-send-place").textContent).toBe(
      "Replied in the channel",
    );
    expect(within(reply).getByTestId("bot-send-text").textContent).toBe(
      REPLY_TEXT,
    );
    expect(
      within(reply)
        .getAllByTestId("bot-send-option")
        .map((option) => option.textContent),
    ).toEqual(["Keep it", "Bump now"]);
    expect(within(reply).queryByRole("button", { name: "Keep it" })).toBeNull();

    await user.click(within(reply).getByRole("button", { name: "Open post" }));

    expect(opened.channel).toHaveBeenCalledWith(POST_ID);
  });

  it("draws the bot's question as it asked it, claiming no state, with nothing to press but Open in the channel, which shows the channel at the post it follows", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountTrunk(null);
    await settleLegendList();

    const ask = sendCards().find((card) => card.dataset.kind === "ask");
    if (ask === undefined) throw new Error("no question card");
    expect(within(ask).getByTestId("bot-send-question").textContent).toContain(
      QUESTION_TEXT,
    );
    expect(
      within(ask)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Open in the channel"]);
    expect(
      within(ask)
        .getAllByTestId("bot-send-option")
        .map((option) => option.textContent),
    ).toEqual(["Keep it", "Bump now"]);
    expect(ask.textContent).not.toMatch(/answer|open question|settled/i);

    await user.click(
      within(ask).getByRole("button", { name: "Open in the channel" }),
    );

    expect(opened.channel).toHaveBeenCalledWith(POST_ID);
  });

  it("offers no box to write in, says the bot is spoken to in its channel and links there, and goes back from its header", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountTrunk(null);
    await settleLegendList();

    expect(within(view()).queryByRole("textbox")).toBeNull();
    const footer = within(view()).getByTestId("bot-session-footer");
    expect(footer.textContent).toBe(
      "Read-only. Release Bot is spoken to inits channel",
    );

    await user.click(
      within(footer).getByRole("button", { name: "its channel" }),
    );
    expect(opened.channel).toHaveBeenCalledWith(null);
    await user.click(within(view()).getByRole("button", { name: "Back" }));
    expect(opened.close).toHaveBeenCalledOnce();
  });

  it("draws the tab's one music group inside the session's header, and no row of its own", () => {
    useSettingsStore.setState({
      soundtrackEnabled: true,
      soundtrackPlaybackControls: true,
    });
    mountTrunk(null);

    const groups = screen.getAllByRole("group", { name: "Music playback" });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.closest("header")?.parentElement).toBe(view());
  });

  it("finds text in the check-in turn's activity and in what the bot posted, as the agent chat's find does", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountTrunk(null);
    await settleLegendList();

    act(() => {
      useTileFindStore.getState().openForTile(`bot-session:${TRUNK_ID}`);
    });
    const bar = await within(view()).findByTestId("tile-find-bar");
    const input = within(bar).getByRole("textbox", { name: "Find in tile" });

    await user.type(input, "nightly-audit.md");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));

    await user.clear(input);
    await user.type(input, "pool image build");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
  });

  it("lands on the turn it was opened on", async () => {
    mountTrunk({ messageId: REPLY_PROMPT_ID, sendPostId: null, visit: 1 });
    await settleLegendList();

    await waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[data-message-id="${REPLY_PROMPT_ID}"]`,
      );
      expect(row?.dataset.navigationHighlighted).toBe("true");
    });
  });

  it("leaves a send that failed as the agent chat's row, since nothing was posted", async () => {
    mocks.sessions[TRUNK_ID] = scriptedSession(TRUNK_ID, [
      checkinPrompt(),
      botTurn({
        messageId: "turn-failed-record",
        turnId: "turn-failed",
        at: 2_000,
        blocks: [
          sendCall({
            blockId: "send-refused",
            toolName: "mcp__traycer_a2a__traycer_reply",
            fields: { conversationId: CHANNEL_ID, text: REPLY_TEXT },
            error: "The conversation takes no replies.",
            at: 2_000,
          }),
        ],
      }),
    ]).handle;
    mountTrunk(null);
    await settleLegendList();

    expect(within(view()).queryByTestId("bot-send-card")).toBeNull();
    expect(view().textContent).toContain("traycer_reply");
  });

  it("names an agent's question the bot pointed at, with nothing to press but the link to the post it follows", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mocks.sessions[TRUNK_ID] = scriptedSession(TRUNK_ID, [
      checkinPrompt(),
      botTurn({
        messageId: "turn-surface-record",
        turnId: "turn-surface",
        at: 2_000,
        blocks: [
          sendCall({
            blockId: "send-surface",
            toolName: "mcp__traycer_a2a__traycer_reply",
            fields: {
              conversationId: CHANNEL_ID,
              text: REPLY_TEXT,
              repliesTo: POST_ID,
              surface: JSON.stringify({
                kind: "question",
                taskId: "epic-1",
                hostId: HOST_ID,
                chatId: "agent-chat",
                blockId: "question-block",
              }),
            },
            error: null,
            at: 2_000,
          }),
        ],
      }),
    ]).handle;
    mountTrunk(null);
    await settleLegendList();

    const [reply] = sendCards();
    expect(within(reply).getByTestId("bot-send-surface").textContent).toBe(
      "An agent's question",
    );
    expect(
      within(reply)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Open post"]);
    expect(reply.textContent).not.toMatch(/answer/i);

    await user.click(within(reply).getByRole("button", { name: "Open post" }));

    expect(opened.channel).toHaveBeenCalledWith(POST_ID);
  });

  it("leaves a send a stop cut off as the agent chat's row, since it may not have posted", async () => {
    mountOneSend({
      ...sendCall({
        blockId: "send-interrupted",
        toolName: "mcp__traycer_a2a__traycer_reply",
        fields: { conversationId: CHANNEL_ID, text: REPLY_TEXT },
        error: null,
        at: 2_000,
      }),
      status: "interrupted",
      endedAt: null,
    });
    await settleLegendList();

    expect(within(view()).queryByTestId("bot-send-card")).toBeNull();
    expect(view().textContent).toContain("traycer_reply");
  });

  it("renders a reply's Markdown as the channel does, and finds its link and its choices as they read", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountOneSend(
      sendCall({
        blockId: "send-markdown",
        toolName: "mcp__traycer_a2a__traycer_reply",
        fields: {
          conversationId: CHANNEL_ID,
          text: "Details in [the audit report](https://example.com/audit).",
          options: JSON.stringify(["Ship tonight"]),
          repliesTo: POST_ID,
        },
        error: null,
        at: 2_000,
      }),
    );
    await settleLegendList();

    const [reply] = sendCards();
    const text = within(reply).getByTestId("bot-send-text");
    expect(text.textContent).toBe("Details in the audit report.");
    expect(
      within(text).getByRole("link", { name: "the audit report" }),
    ).toBeDefined();

    act(() => {
      useTileFindStore.getState().openForTile(`bot-session:${TRUNK_ID}`);
    });
    const bar = await within(view()).findByTestId("tile-find-bar");
    const input = within(bar).getByRole("textbox", { name: "Find in tile" });
    await user.type(input, "the audit report");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
    await user.clear(input);
    await user.type(input, "Ship tonight");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
  });

  it("finds a reply's next-steps prose as the card paints it", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountOneSend(
      sendCall({
        blockId: "send-next-steps",
        toolName: "mcp__traycer_a2a__traycer_reply",
        fields: {
          conversationId: CHANNEL_ID,
          text: "<TRAYCER_NEXT_STEPS>\nChoose the release window.\n\n- [] Ship tonight\n</TRAYCER_NEXT_STEPS>",
          repliesTo: POST_ID,
        },
        error: null,
        at: 2_000,
      }),
    );
    await settleLegendList();

    const [reply] = sendCards();
    expect(within(reply).getByTestId("bot-send-text").textContent).toContain(
      "Choose the release window.",
    );

    act(() => {
      useTileFindStore.getState().openForTile(`bot-session:${TRUNK_ID}`);
    });
    const bar = await within(view()).findByTestId("tile-find-bar");
    const input = within(bar).getByRole("textbox", { name: "Find in tile" });
    await user.type(input, "release window");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
  });
});

describe("a thread's session, read whole", () => {
  it("names the thread its reply went to by the thread's post, and links to the thread", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mocks.sessions[THREAD_SESSION_ID] = scriptedSession(THREAD_SESSION_ID, [
      sessionPrompt("prompt-thread", 1_000),
      botTurn({
        messageId: "turn-thread-record",
        turnId: "turn-thread",
        at: 2_000,
        blocks: [
          sendCall({
            blockId: "send-thread-reply",
            toolName: "mcp__traycer_a2a__traycer_reply",
            fields: {
              conversationId: THREAD_ID,
              text: REPLY_TEXT,
              resolvesRequestIds: "[]",
              options: "null",
            },
            error: null,
            at: 2_000,
          }),
        ],
      }),
    ]).handle;
    mountSession({
      chatId: THREAD_SESSION_ID,
      threadId: THREAD_ID,
      landOn: null,
      threads: [postThread()],
      resolveMember: UNRESOLVED_BOT_MEMBERS,
    });
    await settleLegendList();

    const [reply] = sendCards();
    expect(within(view()).getByTestId("bot-session-title").textContent).toBe(
      "Release Bot · thread session",
    );
    expect(within(reply).getByTestId("bot-send-place").textContent).toBe(
      `Replied in the thread · ${POST_FIRST_LINE}`,
    );
    expect(within(reply).queryAllByTestId("bot-send-option")).toEqual([]);

    await user.click(
      within(reply).getByRole("button", { name: "Open thread" }),
    );

    expect(opened.thread).toHaveBeenCalledWith(THREAD_ID, null);
  });
});

describe("a send stamped with the post it wrote", () => {
  const ASK_POST_ID = "bot-question-req-ask";
  const ASK_REQUEST_ID = "req-ask";
  const REPLY_POST_ID = "reply-stamped";
  const TEAMMATE_ID = "teammate-1";
  const TEAMMATE: BotMemberResolver = (userId) =>
    userId === TEAMMATE_ID ? { displayName: "Dana", avatarUrl: null } : null;
  const ASK_RECEIPT: BotSendReceipt = {
    conversationId: CHANNEL_ID,
    messageId: ASK_POST_ID,
    requestId: ASK_REQUEST_ID,
    kind: "ask",
    slack: null,
  };
  let releaseChannel: (() => void) | null = null;

  afterEach(() => {
    releaseChannel?.();
    releaseChannel = null;
    // A released session stays in the registry: the next case's channel
    // must be its own.
    __getChatSessionRegistryForTests().disposeAll();
    useTileFindStore.getState().resetForTests();
  });

  /** The bot's question post in the channel, each question settled as given. */
  function questionPost(
    settlements: ReadonlyArray<BotQuestionSettlement | null>,
  ): Message {
    return {
      ...botReply({
        messageId: ASK_POST_ID,
        text: QUESTION_TEXT,
        timestamp: 4_000,
      }),
      question: {
        requestId: ASK_REQUEST_ID,
        questions: settlements.map((settlement, index) => ({
          text: `${QUESTION_TEXT} (${index + 1})`,
          options: ["Keep it", "Bump now"],
          allowFreeText: false,
          settlement,
        })),
      },
    };
  }

  /**
   * The channel holding the bot's question as `settlements` leave it, open
   * in the tab's session registry as the card's post read holds it, and the
   * trunk whose session asked it with the post stamped on the call.
   */
  function mountStampedAsk(
    settlements: ReadonlyArray<BotQuestionSettlement | null>,
    resolveMember: BotMemberResolver,
  ): MountedSession {
    return mountAskStampedAs(settlements, resolveMember, (call) => ({
      ...call,
      botSendReceipt: ASK_RECEIPT,
    }));
  }

  /** `mountStampedAsk` with the question's block as `stamped` leaves it. */
  function mountAskStampedAs(
    settlements: ReadonlyArray<BotQuestionSettlement | null>,
    resolveMember: BotMemberResolver,
    stamped: (call: ToolCallBlock) => ContentBlock,
  ): MountedSession {
    const channel = scriptedSession(CHANNEL_ID, [questionPost(settlements)]);
    mocks.sessions[CHANNEL_ID] = channel.handle;
    const registry = __getChatSessionRegistryForTests();
    registry.acquire(
      { epicId: BOT_ID, chatId: CHANNEL_ID, hostId: HOST_ID, scopeKey: "test" },
      () => channel.handle,
    );
    releaseChannel = () => registry.release(BOT_ID, CHANNEL_ID, HOST_ID);
    mocks.sessions[TRUNK_ID] = scriptedSession(TRUNK_ID, [
      checkinPrompt(),
      botTurn({
        messageId: "turn-stamped-ask-record",
        turnId: "turn-stamped-ask",
        at: 4_000,
        blocks: [
          stamped(
            sendCall({
              blockId: "send-stamped-ask",
              toolName: "mcp__traycer_a2a__traycer_ask",
              fields: {
                conversationId: CHANNEL_ID,
                questions: JSON.stringify(
                  settlements.map((_, index) => ({
                    text: `${QUESTION_TEXT} (${index + 1})`,
                    options: ["Keep it", "Bump now"],
                    allowFreeText: false,
                  })),
                ),
                repliesTo: POST_ID,
              },
              error: null,
              at: 4_000,
            }),
          ),
        ],
      }),
    ]).handle;
    return mountSession({
      chatId: TRUNK_ID,
      threadId: null,
      landOn: null,
      threads: [],
      resolveMember,
    });
  }

  function askCard(): HTMLElement {
    const card = sendCards().find((each) => each.dataset.kind === "ask");
    if (card === undefined) throw new Error("no question card");
    return card;
  }

  it("shows a question a member answered in the channel as answered by them, with nothing to press but the link to the post, which Find matches", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountStampedAsk(
      [
        {
          answer: "Bump now",
          skipped: false,
          by: { kind: "person", userId: TEAMMATE_ID },
          at: 5_000,
        },
      ],
      TEAMMATE,
    );
    await settleLegendList();

    const card = askCard();
    await waitFor(() =>
      expect(
        within(card)
          .getAllByTestId("bot-send-question-state")
          .map((state) => state.textContent),
      ).toEqual(["Answered by Dana: Bump now"]),
    );
    expect(
      within(card)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Open in the channel"]);

    await user.click(
      within(card).getByRole("button", { name: "Open in the channel" }),
    );
    expect(opened.channel).toHaveBeenCalledWith(ASK_POST_ID);

    act(() => {
      useTileFindStore.getState().openForTile(`bot-session:${TRUNK_ID}`);
    });
    const bar = await within(view()).findByTestId("tile-find-bar");
    const input = within(bar).getByRole("textbox", { name: "Find in tile" });
    await user.type(input, "Answered by Dana");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
  });

  it("finds a question as the channel settles it while Find is open, with no new search", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountStampedAsk([null], TEAMMATE);
    await settleLegendList();

    act(() => {
      useTileFindStore.getState().openForTile(`bot-session:${TRUNK_ID}`);
    });
    const bar = await within(view()).findByTestId("tile-find-bar");
    await user.type(
      within(bar).getByRole("textbox", { name: "Find in tile" }),
      "Answered by Dana",
    );
    await waitFor(() => expect(bar.textContent).toContain("No matches"));

    act(() => {
      mocks.sessions[CHANNEL_ID]?.store.setState({
        messages: [
          questionPost([
            {
              answer: "Bump now",
              skipped: false,
              by: { kind: "person", userId: TEAMMATE_ID },
              at: 5_000,
            },
          ]),
        ],
      });
    });

    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
  });

  it("finds a question the bot settled by the bot's name as it reads now, once the bot is renamed while Find is open", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const session = mountStampedAsk(
      [{ answer: "Keep it", skipped: false, by: { kind: "bot" }, at: 6_000 }],
      TEAMMATE,
    );
    await settleLegendList();
    act(() => {
      useTileFindStore.getState().openForTile(`bot-session:${TRUNK_ID}`);
    });
    const bar = await within(view()).findByTestId("tile-find-bar");
    await user.type(
      within(bar).getByRole("textbox", { name: "Find in tile" }),
      "Settled by Ship Bot",
    );
    await waitFor(() => expect(bar.textContent).toContain("No matches"));

    session.renameBot("Ship Bot");

    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
  });

  it("shows a skipped question, one the bot settled with its default, and one still open, each as the channel's card does", async () => {
    mountStampedAsk(
      [
        {
          answer: null,
          skipped: true,
          by: { kind: "person", userId: TEAMMATE_ID },
          at: 5_000,
        },
        { answer: "Keep it", skipped: false, by: { kind: "bot" }, at: 6_000 },
        null,
      ],
      TEAMMATE,
    );
    await settleLegendList();

    const card = askCard();
    await waitFor(() =>
      expect(
        within(card)
          .getAllByTestId("bot-send-question-state")
          .map((state) => state.textContent),
      ).toEqual(["Skipped", "Settled by Release Bot: Keep it"]),
    );
    const [, , open] = within(card).getAllByTestId("bot-send-question");
    expect(within(open).queryByTestId("bot-send-question-state")).toBeNull();
    expect(
      within(card)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Open in the channel"]);
  });

  it("draws a question stamped before the receipt had a slack member as a Traycer question: its state read from the post, with the link to it", async () => {
    mountAskStampedAs(
      [{ answer: "Keep it", skipped: false, by: { kind: "bot" }, at: 6_000 }],
      TEAMMATE,
      (call) => withoutSlackKey({ ...call, botSendReceipt: ASK_RECEIPT }),
    );
    await settleLegendList();

    const card = askCard();
    await waitFor(() =>
      expect(
        within(card)
          .getAllByTestId("bot-send-question-state")
          .map((state) => state.textContent),
      ).toEqual(["Settled by Release Bot: Keep it"]),
    );
    expect(
      within(card)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Open in the channel"]);
    expect(mocks.sessionReads).toContain(CHANNEL_ID);
  });

  it("links a reply to the post it wrote, not the post it follows", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountOneSend({
      ...sendCall({
        blockId: "send-stamped-reply",
        toolName: "mcp__traycer_a2a__traycer_reply",
        fields: {
          conversationId: CHANNEL_ID,
          text: REPLY_TEXT,
          repliesTo: POST_ID,
        },
        error: null,
        at: 2_000,
      }),
      botSendReceipt: {
        conversationId: CHANNEL_ID,
        messageId: REPLY_POST_ID,
        requestId: null,
        kind: "reply",
        slack: null,
      },
    });
    await settleLegendList();

    const [reply] = sendCards();
    await user.click(within(reply).getByRole("button", { name: "Open post" }));

    expect(opened.channel).toHaveBeenCalledWith(REPLY_POST_ID);
  });

  it("links a thread's reply to its thread, opened on the post it wrote", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mocks.sessions[THREAD_SESSION_ID] = scriptedSession(THREAD_SESSION_ID, [
      sessionPrompt("prompt-thread", 1_000),
      botTurn({
        messageId: "turn-thread-record",
        turnId: "turn-thread",
        at: 2_000,
        blocks: [
          {
            ...sendCall({
              blockId: "send-thread-reply",
              toolName: "mcp__traycer_a2a__traycer_reply",
              fields: {
                conversationId: THREAD_ID,
                text: REPLY_TEXT,
                resolvesRequestIds: "[]",
                options: "null",
              },
              error: null,
              at: 2_000,
            }),
            botSendReceipt: {
              conversationId: THREAD_ID,
              messageId: REPLY_POST_ID,
              requestId: null,
              kind: "reply",
              slack: null,
            },
          },
        ],
      }),
    ]).handle;
    mountSession({
      chatId: THREAD_SESSION_ID,
      threadId: THREAD_ID,
      landOn: null,
      threads: [postThread()],
      resolveMember: UNRESOLVED_BOT_MEMBERS,
    });
    await settleLegendList();

    const [reply] = sendCards();
    await user.click(
      within(reply).getByRole("button", { name: "Open thread" }),
    );

    expect(opened.thread).toHaveBeenCalledWith(THREAD_ID, REPLY_POST_ID);
  });

  it("lands on the card of the send that wrote the post it was opened from", async () => {
    mocks.sessions[TRUNK_ID] = scriptedSession(TRUNK_ID, [
      checkinPrompt(),
      botTurn({
        messageId: "turn-landing-record",
        turnId: "turn-landing",
        at: 2_000,
        blocks: [
          readCall(1_500),
          {
            ...sendCall({
              blockId: "send-landed",
              toolName: "mcp__traycer_a2a__traycer_reply",
              fields: { conversationId: CHANNEL_ID, text: REPLY_TEXT },
              error: null,
              at: 2_000,
            }),
            botSendReceipt: {
              conversationId: CHANNEL_ID,
              messageId: REPLY_POST_ID,
              requestId: null,
              kind: "reply",
              slack: null,
            },
          },
        ],
      }),
    ]).handle;
    mountTrunk({
      messageId: CHECKIN_PROMPT_ID,
      sendPostId: REPLY_POST_ID,
      visit: 1,
    });
    await settleLegendList();

    await waitFor(() => {
      const anchor = document.querySelector<HTMLElement>(
        '[data-block-id="send-landed"][data-navigation-highlighted="true"]',
      );
      expect(anchor).not.toBeNull();
    });
    expect(
      document.querySelector<HTMLElement>(
        `[data-message-id="${CHECKIN_PROMPT_ID}"]`,
      )?.dataset.navigationHighlighted,
    ).toBeUndefined();
  });
});

describe("a send posted in Slack", () => {
  const SLACK_CHANNEL = "C0CHAN001";
  const SLACK_THREAD_TS = "1760000000.000100";
  const RELAY_ITEM_ID = "00000000-0000-4000-8000-0000000000c1";

  afterEach(() => {
    useTileFindStore.getState().resetForTests();
  });

  function slackReceipt(input: {
    readonly kind: BotSendReceipt["kind"];
    readonly conversationId: string;
    readonly threadTs: string | null;
  }): BotSendReceipt {
    return {
      conversationId: input.conversationId,
      messageId: RELAY_ITEM_ID,
      requestId: null,
      kind: input.kind,
      slack: { channelId: SLACK_CHANNEL, threadTs: input.threadTs },
    };
  }

  /** The thread's session with one turn whose only block is `send`. */
  function mountSlackThread(send: ContentBlock): void {
    mocks.sessions[THREAD_SESSION_ID] = scriptedSession(THREAD_SESSION_ID, [
      sessionPrompt("prompt-thread", 1_000),
      botTurn({
        messageId: "turn-slack-record",
        turnId: "turn-slack",
        at: 2_000,
        blocks: [send],
      }),
    ]).handle;
    mountSession({
      chatId: THREAD_SESSION_ID,
      threadId: THREAD_ID,
      landOn: null,
      threads: [postThread()],
      resolveMember: UNRESOLVED_BOT_MEMBERS,
    });
  }

  function slackReply(): ContentBlock {
    return {
      ...sendCall({
        blockId: "send-slack-reply",
        toolName: "mcp__traycer_a2a__traycer_reply",
        fields: {
          conversationId: THREAD_ID,
          text: REPLY_TEXT,
          resolvesRequestIds: "[]",
          options: "null",
        },
        error: null,
        at: 2_000,
      }),
      botSendReceipt: slackReceipt({
        kind: "reply",
        conversationId: THREAD_ID,
        threadTs: SLACK_THREAD_TS,
      }),
    };
  }

  it("says where a thread's reply went in Slack, and links to no Traycer post", async () => {
    mountSlackThread(slackReply());
    await settleLegendList();

    const [reply] = sendCards();
    expect(within(reply).getByTestId("bot-send-place").textContent).toBe(
      `Posted in Slack · in the thread · ${SLACK_CHANNEL}`,
    );
    expect(within(reply).getByTestId("bot-send-text").textContent).toBe(
      REPLY_TEXT,
    );
    expect(within(reply).queryByTestId("bot-send-open")).toBeNull();
    expect(within(reply).queryAllByRole("button")).toEqual([]);
  });

  it("says where an announcement went in Slack, with no thread", async () => {
    mountOneSend({
      ...sendCall({
        blockId: "send-slack-announce",
        toolName: "mcp__traycer_a2a__traycer_announce",
        fields: { kind: "policy", text: "Weekly roster" },
        error: null,
        at: 2_000,
      }),
      botSendReceipt: slackReceipt({
        kind: "announce",
        conversationId: SLACK_CHANNEL,
        threadTs: null,
      }),
    });
    await settleLegendList();

    const [announcement] = sendCards();
    expect(within(announcement).getByTestId("bot-send-place").textContent).toBe(
      `Posted in Slack · ${SLACK_CHANNEL}`,
    );
    expect(within(announcement).queryByTestId("bot-send-open")).toBeNull();
  });

  it("draws a question asked in Slack as its text, claiming no state, and reads no channel post for it", async () => {
    mountSlackThread({
      ...sendCall({
        blockId: "send-slack-ask",
        toolName: "mcp__traycer_a2a__traycer_ask",
        fields: {
          conversationId: THREAD_ID,
          questions: JSON.stringify([
            { text: QUESTION_TEXT, options: ["Keep it"], allowFreeText: false },
          ]),
        },
        error: null,
        at: 2_000,
      }),
      botSendReceipt: slackReceipt({
        kind: "ask",
        conversationId: THREAD_ID,
        threadTs: SLACK_THREAD_TS,
      }),
    });
    await settleLegendList();

    const [ask] = sendCards();
    expect(within(ask).getByTestId("bot-send-question").textContent).toContain(
      QUESTION_TEXT,
    );
    expect(within(ask).queryByTestId("bot-send-question-state")).toBeNull();
    expect(within(ask).queryAllByRole("button")).toEqual([]);
    expect(mocks.sessionReads).not.toContain(THREAD_ID);
  });

  it("draws a send with no slack key, as persisted before the member, as a Traycer post with its link", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountOneSend(
      withoutSlackKey({
        ...sendCall({
          blockId: "send-older-reply",
          toolName: "mcp__traycer_a2a__traycer_reply",
          fields: { conversationId: CHANNEL_ID, text: REPLY_TEXT },
          error: null,
          at: 2_000,
        }),
        botSendReceipt: {
          conversationId: CHANNEL_ID,
          messageId: "reply-older",
          requestId: null,
          kind: "reply",
          slack: null,
        },
      }),
    );
    await settleLegendList();

    const [reply] = sendCards();
    expect(within(reply).getByTestId("bot-send-place").textContent).toBe(
      "Replied in the channel",
    );
    await user.click(within(reply).getByRole("button", { name: "Open post" }));
    expect(opened.channel).toHaveBeenCalledWith("reply-older");
  });

  it("finds the place a send went and the text it posted, as the card paints them", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mountSlackThread(slackReply());
    await settleLegendList();

    // Find paints inside the card's unit, so the unit holds the place line too.
    const [reply] = sendCards();
    const unit = reply.closest("[data-chat-find-unit]");
    expect(unit?.contains(within(reply).getByTestId("bot-send-place"))).toBe(
      true,
    );
    expect(unit?.contains(within(reply).getByTestId("bot-send-text"))).toBe(
      true,
    );

    act(() => {
      useTileFindStore
        .getState()
        .openForTile(`bot-session:${THREAD_SESSION_ID}`);
    });
    const bar = await within(view()).findByTestId("tile-find-bar");
    const input = within(bar).getByRole("textbox", { name: "Find in tile" });
    await user.type(input, "Posted in Slack");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));

    await user.clear(input);
    await user.type(input, "pool image build");
    await waitFor(() => expect(bar.textContent).toContain("1 of 1"));
  });
});
