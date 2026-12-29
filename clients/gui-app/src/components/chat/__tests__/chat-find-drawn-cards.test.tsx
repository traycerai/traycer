import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type {
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatRequestListening } from "@traycer/protocol/persistence/epic/outside-conversation";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { deriveInterviewCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import {
  buildChatFindRows,
  chatFindA2ASendBodyUnitId,
  chatFindMessageContentUnitId,
  chatFindSegmentUnitId,
  type ChatFindUnit,
  chatFindConnectorLineUnitId,
} from "@/components/chat/chat-find";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { proposalFindUnitId } from "@/components/chat/segments/proposal-card-text";
import {
  approvalReasonFindUnitId,
  requestCardFindUnitId,
} from "@/components/chat/segments/request-card-text";
import {
  questionBodyFindUnitId,
  questionLabelFindUnitId,
  questionTitleFindUnitId,
} from "@/components/chat/segments/question-find-units";
import { TriggerProposalContext } from "@/components/chat/segments/trigger-proposal-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { DetailedBotContext } from "@/components/courier/detailed-bot-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import {
  choiceField,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  permissionRequest,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";
import { ChatExpansionTestProviders } from "./chat-expansion-test-providers";
import { makeMessage } from "./chat-message-fixtures";
import { sendTool } from "./chat-messages-old-history-helpers";
import { PLAIN_FIND_RENDERING } from "./chat-find-rendering-fixture";
import { answerRow } from "./request-answer-fixtures";
import {
  expectUnits,
  ForceOpenHandle,
  type ForceOpen,
} from "./chat-find-drawn-units";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({
    canOpenJudge: false,
    canDraftRule: false,
  }),
}));
// A trigger's card the person can act on asks its computer where it lives;
// no computer is connected here, so it asks nothing.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/environment/use-window-host-is-team-computer", () => ({
  useWindowHostOwnership: () => "not-team",
}));
// An open secret card asks where the secret will be saved.
vi.mock("@/hooks/environment/team/use-requested-secret", () => ({
  useRequestedSecretPlace: () => ({
    place: { kind: "this_machine" },
    retry: () => undefined,
    reread: () => undefined,
  }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

const TILE_INSTANCE_ID = "drawn-cards-tile";
const WORKSPACE = "/home/me/project";

let session: RequestSession;
let forceOpen: ForceOpen;

beforeEach(() => {
  session = openRequestSession(true);
  mockSession.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
});

function holdForceOpen(next: ForceOpen): void {
  forceOpen = next;
}

function draw(body: ReactNode, isBotConversation: boolean): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatExpansionTestProviders tileInstanceId={TILE_INSTANCE_ID}>
        <TabHostProvider hostId="host-a">
          <TooltipProvider>
            <ChatAttachmentScopeContext
              value={{
                epicId: REQUEST_IDS.epicId,
                chatId: REQUEST_IDS.chatId,
                hostId: "host-a",
                servingHostId: "host-a",
                computerOutOfReach: false,
                imageWaitsFor: null,
                hostVersion: null,
                client: null,
              }}
            >
              <CourierSkinContext value={isBotConversation}>
                <ForceOpenHandle onReady={holdForceOpen} />
                {body}
              </CourierSkinContext>
            </ChatAttachmentScopeContext>
          </TooltipProvider>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    </QueryClientProvider>,
  );
}

function assistant(segments: MessageSegment[]): ChatMessageModel {
  return { ...makeMessage(2, "assistant"), segments };
}

function assistantBody(message: ChatMessageModel): ReactNode {
  return (
    <AssistantMessageBody
      turnId={null}
      segments={message.segments}
      backgroundToolBlockIds={new Set<string>()}
      runState={null}
      messageId={message.id}
      elapsedStartedAt={0}
      turnHasOnlyAutonomousResumeSegments={false}
      autonomousResumeOwed={false}
      foldedBackgroundEvents={undefined}
      showCompletionFooter={false}
      pausedDurationMs={0}
      pausedSinceMs={null}
      completedAt={5_000}
      stopped={null}
      meta={null}
      manualRungAnchorId={null}
      nextStepActions={null}
      forkAction={null}
      interviewDeliveryRetry={null}
      routingSettledNoticeId={null}
    />
  );
}

function drawAssistant(
  message: ChatMessageModel,
  isBotConversation: boolean,
): void {
  draw(assistantBody(message), isBotConversation);
}

function unitsOf(
  messages: ReadonlyArray<ChatMessageModel>,
  isBotConversation: boolean,
): ReadonlyArray<ChatFindUnit> {
  return buildChatFindRows(messages, TILE_INSTANCE_ID, new Set(), {
    ...PLAIN_FIND_RENDERING,
    isBotConversationRow: () => isBotConversation,
    shownPath: (path) => path.replace(`${WORKSPACE}/`, ""),
  }).flatMap((row) => row.units);
}

/** Opens what a match in any of `units` would open. */
function openForMatches(units: ReadonlyArray<ChatFindUnit>): void {
  act(() => {
    for (const unit of units) {
      for (const key of unit.owningChain) forceOpen(key, true);
    }
  });
}

const ALLOWED = settlement({ outcome: "allowedOnce" });

function approval(
  stamp: ChatRequestStamp,
  call: {
    readonly toolName: string | null;
    readonly description: string | null;
    readonly inputSummary: string | null;
    readonly command: string | null;
  },
): MessageSegment {
  return {
    id: "approval-1",
    kind: "approval",
    toolName: call.toolName,
    description: call.description,
    inputSummary: call.inputSummary,
    inputDetail:
      call.command === null ? null : { kind: "command", command: call.command },
    decision: null,
    request: stamp,
  };
}

function fileEdit(stamp: ChatRequestStamp): MessageSegment {
  const paths = [`${WORKSPACE}/src/app.ts`, `${WORKSPACE}/docs/notes.md`];
  return {
    id: "edit-1",
    kind: "file_change",
    filePath: paths[0],
    operation: "edit",
    diffSource: "snapshot",
    beforeHash: null,
    afterHash: null,
    additions: 1,
    deletions: 0,
    sourceBlockIds: ["edit-1"],
    reason: "snapshot",
    isStreaming: false,
    endState: null,
    parentId: null,
    request: { stamp, paths },
  };
}

function tool(fields: Partial<ToolSegment>): ToolSegment {
  return { ...sendTool("tool-1", ""), agentMessageSend: null, ...fields };
}

const asked = requestCardFindUnitId("request-1", "asked");
const details = requestCardFindUnitId("request-1", "details");
const note = requestCardFindUnitId("request-1", "note");

interface CardCase {
  readonly name: string;
  readonly segment: (stamp: ChatRequestStamp) => MessageSegment;
  readonly settled: ChatRequestSettlement | null;
  readonly expected: Readonly<Record<string, string>>;
  readonly left: ReadonlyArray<string>;
}

const HEAR_ALERTS: ChatRequestListening = {
  provider: "discord",
  place: { id: "1", name: "#alerts", kind: "public" },
  thread: null,
  threadTitle: null,
  level: "everything",
  posts: null,
  receiver: null,
};

const PERMISSION_CARDS: ReadonlyArray<CardCase> = [
  ...[null, ALLOWED].flatMap((settled): ReadonlyArray<CardCase> => {
    const state = settled === null ? "open" : "settled";
    return [
      {
        name: `${state}: a shell command of two lines`,
        segment: (stamp) =>
          approval(stamp, {
            toolName: "bash",
            description: "Apply it",
            inputSummary: "psql",
            command: "cd db\npsql -f up.sql",
          }),
        settled,
        expected: { [asked]: "cd db\npsql -f up.sql" },
        left: ["Run this command?", "Allowed once", "Allow once"],
      },
      {
        name: `${state}: a named tool with a summary and a description`,
        segment: (stamp) =>
          approval(stamp, {
            toolName: "mcp__deploy__release",
            description: "Ship the build",
            inputSummary: "release v2 to canary",
            command: null,
          }),
        settled,
        expected: {
          [asked]: "release",
          [details]: "release v2 to canary\nShip the build",
        },
        left: ["Use release?", "Allowed once"],
      },
      {
        name: `${state}: only a description`,
        segment: (stamp) =>
          approval(stamp, {
            toolName: null,
            description: "Open the pod bay doors",
            inputSummary: null,
            command: null,
          }),
        settled,
        expected: { [asked]: "Open the pod bay doors" },
        left: ["Allow this?", "Allowed once"],
      },
      {
        name: `${state}: a file edit of two paths in the workspace`,
        segment: fileEdit,
        settled,
        expected: { [details]: "src/app.ts\ndocs/notes.md" },
        left: ["/home/me/project", "Allowed once"],
      },
      {
        name: `${state}: a bot post with its question and text`,
        segment: (stamp) =>
          approval(stamp, {
            toolName: "mcp__traycer_a2a__traycer_post",
            description: "Post in #run-4?\n\nDeployed.",
            inputSummary: null,
            command: null,
          }),
        settled,
        expected: {
          [asked]: "Post in #run-4?",
          [details]: "Deployed.",
        },
        left: ["Use traycer_post?", "Allowed once"],
      },
    ];
  }),
  {
    name: "more to hear in a place",
    segment: (stamp) =>
      approval(
        { ...stamp, listening: HEAR_ALERTS },
        {
          toolName: "mcp__traycer_a2a__traycer_watch",
          description: "#alerts: Everything",
          inputSummary: "discord",
          command: null,
        },
      ),
    settled: ALLOWED,
    expected: { [asked]: "#alerts: Everything" },
    left: ["Use traycer_watch?"],
  },
  {
    name: "denied with a note",
    segment: (stamp) =>
      approval(stamp, {
        toolName: "bash",
        description: null,
        inputSummary: null,
        command: "drop table users",
      }),
    settled: settlement({ outcome: "denied", note: "far too risky" }),
    expected: { [asked]: "drop table users", [note]: "far too risky" },
    left: ["Your note", "Denied", "It did not run."],
  },
];

/** A file edit's card shows its paths under the chat's folder. */
function bindWorkspace(): void {
  session.handle.store.setState({
    worktreeBinding: {
      entries: [
        {
          workspacePath: WORKSPACE,
          worktreePath: null,
          mode: "local",
          repoIdentifier: null,
          isPrimary: true,
          branch: "main",
          isImported: false,
          setupState: "not_required",
          setupTerminalSessionId: null,
          setupExitCode: null,
          setupFailedAt: null,
          createdAt: 1,
        },
      ],
    },
  });
}

describe("a permission card's counted words and its drawn ones", () => {
  it.each(PERMISSION_CARDS)(
    "agree on $name",
    ({ segment, settled, expected, left }) => {
      seatRequests(session, OWNER_ACCESS, []);
      bindWorkspace();
      const message = assistant([segment(stampOf("request-1", null, settled))]);
      drawAssistant(message, false);
      const units = unitsOf([message], false);
      openForMatches(units);

      expectUnits(units, expected, left);
    },
  );

  it("asks to hear more on its own card at the approval block", () => {
    seatRequests(session, OWNER_ACCESS, [permissionRequest("request-1", {})]);
    const open = {
      ...stampOf("request-1", null, null),
      listening: HEAR_ALERTS,
    };
    drawAssistant(
      assistant([
        approval(open, {
          toolName: "mcp__traycer_a2a__traycer_watch",
          description: "#alerts: Everything",
          inputSummary: "discord",
          command: null,
        }),
      ]),
      false,
    );

    expect(screen.getByRole("button", { name: "Allow" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Not now" })).toBeDefined();
    expect(screen.queryByText("Use traycer_watch?")).toBeNull();
  });

  it("is opened by a match once settled", () => {
    seatRequests(session, OWNER_ACCESS, []);
    const message = assistant([
      approval(stampOf("request-1", null, ALLOWED), {
        toolName: "bash",
        description: null,
        inputSummary: null,
        command: "make release",
      }),
    ]);
    drawAssistant(message, false);
    const toggle = () =>
      document.querySelector("section[data-settled] [aria-expanded]");

    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      forceOpen(
        deriveInterviewCollapsibleKey(TILE_INSTANCE_ID, "request-1"),
        true,
      );
    });
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
  });
});

describe("a secret card's counted words and its drawn ones", () => {
  const live: ChatRequest = {
    id: "request-1",
    blockId: "tool-1",
    kind: "secret",
    responders: "owner",
    settlement: null,
    payload: { name: "STRIPE_KEY" },
  };

  it.each([
    ["open", null, "Saved to Settings › Secrets."],
    ["saved", settlement({ outcome: "provided" }), "Saved"],
  ])("agree on the name and the reason, %s", (_state, settled, said) => {
    seatRequests(session, OWNER_ACCESS, settled === null ? [live] : []);
    const message = assistant([
      tool({
        request: {
          requestId: "request-1",
          input: null,
          secret: { name: "STRIPE_KEY", reason: "to read invoices" },
          settlement: settled,
        },
      }),
    ]);
    drawAssistant(message, false);
    const units = unitsOf([message], false);
    openForMatches(units);

    expectUnits(
      units,
      { [asked]: "STRIPE_KEY", [details]: "to read invoices" },
      ["The agent needs", said],
    );
    expect(screen.queryAllByText(said)).not.toHaveLength(0);
  });
});

describe("a proposal card's counted words and its drawn ones", () => {
  const rule = {
    catalogueId: "sentry",
    scopeKey: "acme/web",
    eventKind: "sentry.issue.created",
    filters: { level: ["error", "fatal"] },
    reason: "watch the errors",
  };
  const trigger = (dismissed: boolean): Partial<ToolSegment> => ({
    triggerProposal: {
      ...rule,
      scopeLabel: "Acme web",
      installSnapshot: { state: "disconnected" },
      dismissed,
    },
  });
  const deferredTrigger = (dismissed: boolean): Partial<ToolSegment> => ({
    deferredTriggerProposal: {
      ...rule,
      state: dismissed ? "dismissed" : "waiting",
    },
  });
  const connector = (dismissed: boolean): Partial<ToolSegment> => ({
    connectorProposal: {
      catalogueId: "slack",
      reason: "to post updates",
      dismissed,
    },
  });
  const repositoryConnector = (
    state: "asked" | "added",
    dismissed: boolean,
  ): Partial<ToolSegment> => ({
    connectorProposal: {
      catalogueId: "github",
      reason: "to read billing",
      dismissed,
      repository: { state, owner: "acme", name: "billing" },
    },
  });
  const unitId = proposalFindUnitId("tool-1");

  const triggerWords = (scope: string) =>
    `Sentry\n${scope}\nSentry issue created\nLevel: error, fatal`;

  it.each([
    [
      "a waiting trigger",
      deferredTrigger(false),
      false,
      triggerWords("acme/web"),
    ],
    [
      "a waiting trigger",
      deferredTrigger(false),
      true,
      triggerWords("acme/web"),
    ],
    ["a connector", connector(false), false, "Slack"],
    ["a connector", connector(false), true, "Slack"],
    [
      "an open repository connector",
      repositoryConnector("asked", false),
      false,
      "Add billing to acme",
    ],
    [
      "an added repository connector",
      repositoryConnector("added", false),
      true,
      "Add billing to acme",
    ],
    ["a dismissed trigger", trigger(true), true, triggerWords("Acme web")],
    ["a dismissed connector", connector(true), true, "Slack"],
    [
      "a dismissed repository connector",
      repositoryConnector("asked", true),
      true,
      "Add billing to acme",
    ],
  ])("agree on %s (bot conversation: %o)", (_name, fields, isBot, counted) => {
    const message = assistant([tool(fields)]);
    drawAssistant(message, isBot);
    const units = unitsOf([message], isBot);
    openForMatches(units);

    expectUnits(units, { [unitId]: counted }, [
      "Add trigger",
      "Added",
      "Dismissed",
      "Connect",
    ]);
  });

  it.each([
    {
      dismissed: false,
      isBot: false,
      counted: "Sentry\nAcme web\nError, Fatal",
    },
    {
      dismissed: false,
      isBot: true,
      counted: "Sentry\nAcme web\nError, Fatal",
    },
    {
      dismissed: true,
      isBot: true,
      counted: "Sentry\nAcme web · Sentry issue created\nError, Fatal",
    },
  ])(
    "agree on a trigger to resume (dismissed: $dismissed, bot conversation: $isBot)",
    ({ dismissed, isBot, counted }) => {
      const message = assistant([
        tool({
          triggerProposal: {
            ...rule,
            filters: { levels: ["error", "fatal"] },
            heldBecause: "paused",
            scopeLabel: "Acme web",
            installSnapshot: { state: "disconnected" },
            dismissed,
          },
        }),
      ]);
      drawAssistant(message, isBot);
      const units = unitsOf([message], isBot);
      openForMatches(units);

      expectUnits(units, { [unitId]: counted }, [
        "Resume trigger",
        "Dismissed",
        "Level",
      ]);
    },
  );

  // Only its provider knows what such a card calls the event.
  it.each([false, true])(
    "leave out the event of a trigger the person can act on (bot conversation: %o)",
    (isBot) => {
      const message = assistant([tool(trigger(false))]);
      drawAssistant(message, isBot);
      const units = unitsOf([message], isBot);
      openForMatches(units);

      expectUnits(
        units,
        { [unitId]: "Sentry\nAcme web\nLevel: error, fatal" },
        ["Sentry issue created"],
      );
    },
  );

  it.each([
    ["trigger", trigger(true)],
    ["waiting trigger", deferredTrigger(true)],
    ["connector", connector(true)],
    ["repository connector", repositoryConnector("asked", true)],
  ])(
    "counts the dismissed %s summary drawn in the Detailed view",
    (_name, fields) => {
      const message = assistant([tool(fields)]);
      drawAssistant(message, false);
      const units = unitsOf([message], false);
      openForMatches(units);

      expect(units).toHaveLength(1);
      expect(queryMountedChatFindUnit(document.body, unitId)).not.toBeNull();
    },
  );
});

describe("a trigger line's counted words and its drawn ones", () => {
  it.each(
    [false, true].flatMap((isBot) => [
      {
        isBot,
        onReply: false,
        line: {
          kind: "watching" as const,
          provider: "sentry",
          bindingId: "binding-1",
          line: "Watching new issues in Sentry",
        },
        counted: "Watching new issues in Sentry",
      },
      {
        isBot,
        onReply: false,
        line: {
          kind: "receiver" as const,
          provider: "sentry",
          receiver: { chatId: "worker-1", name: "Sentry triage" },
        },
        counted: "Sentry › Sentry triage",
      },
      {
        isBot,
        onReply: false,
        line: {
          kind: "receiver" as const,
          provider: "pagerduty",
          receiver: { chatId: "worker-1", name: "PagerDuty triage" },
          gets: "all" as const,
        },
        counted: "PagerDuty triage",
      },
      {
        isBot,
        onReply: true,
        line: {
          kind: "receiver" as const,
          provider: "sentry",
          receiver: null,
        },
        counted: "Sentry › Incident triage",
      },
    ]),
  )("agree on “$counted” (bot conversation: $isBot)", (input) => {
    // A line stands under its reply; a hand-back line rides on the reply itself.
    const message = assistant(
      input.onReply
        ? [{ ...personSend("reply", "Done", 1), connectorLine: input.line }]
        : [
            personSend("reply", "Done", 1),
            tool({
              toolName: "traycer_propose_trigger",
              connectorLine: input.line,
            }),
          ],
    );
    const shown = input.isBot
      ? projectCourierTranscript({
          messages: [message],
          judgingApprovalIds: new Set(),
          exchangePeers: new Map(),
        })
      : [message];
    // With a bot to open, the line is the button a bot's conversation draws.
    draw(
      <DetailedBotContext.Provider
        value={{
          chatId: REQUEST_IDS.chatId,
          botChatId: REQUEST_IDS.chatId,
          botName: "Incident triage",
        }}
      >
        <TriggerProposalContext.Provider
          value={{
            bot: {
              taskId: REQUEST_IDS.epicId,
              botOwnerKey: "owner-1",
              botChatId: REQUEST_IDS.chatId,
            },
            hostId: "host-a",
            canEdit: true,
            publishedCopy: false,
            connecting: false,
            connect: () => undefined,
            confirmation: () => null,
          }}
        >
          {assistantBody(shown[0])}
        </TriggerProposalContext.Provider>
      </DetailedBotContext.Provider>,
      input.isBot,
    );
    const replyUnitId = input.isBot
      ? chatFindSegmentUnitId("reply")
      : chatFindA2ASendBodyUnitId("reply");
    const replyLineSegmentId = input.isBot ? "reply:line" : "reply";
    const lineUnitId = chatFindConnectorLineUnitId(
      input.onReply ? replyLineSegmentId : "tool-1",
    );
    const units = buildChatFindRows(shown, TILE_INSTANCE_ID, new Set(), {
      ...PLAIN_FIND_RENDERING,
      isBotConversationRow: () => input.isBot,
      shownPath: (path) => path.replace(`${WORKSPACE}/`, ""),
      courierNames: {
        ...PLAIN_FIND_RENDERING.courierNames,
        botName: "Incident triage",
      },
    }).flatMap((row) => row.units);
    openForMatches(units);

    expectUnits(
      units,
      { [replyUnitId]: "Done", [lineUnitId]: input.counted },
      [],
    );
    if (!input.isBot && !input.onReply) {
      expect(
        queryMountedChatFindUnit(
          document.body,
          chatFindSegmentUnitId("tool-1"),
        ),
      ).toBeNull();
    }
  });
});

describe("a decided approval's counted words and its drawn ones", () => {
  const decided: MessageSegment = {
    id: "approval-1",
    kind: "approval",
    toolName: "bash",
    description: null,
    inputSummary: null,
    inputDetail: { kind: "command", command: "make deploy" },
    decision: { approved: false, reason: "not on a Friday" },
  };

  it("agree on the call and the reason, which a match opens", () => {
    const message = assistant([decided]);
    drawAssistant(message, false);
    const [line, reason] = unitsOf([message], false);
    const isLineOpen = () =>
      queryMountedChatFindUnit(document.body, line.unitId)?.getAttribute(
        "aria-expanded",
      );
    openForMatches([line]);
    expect(isLineOpen()).toBe("false");

    openForMatches([reason]);

    expect(isLineOpen()).toBe("true");
    const lineToggle = queryMountedChatFindUnit(document.body, line.unitId);
    if (lineToggle === null) throw new Error("the line was not drawn");
    fireEvent.click(lineToggle);
    expect(isLineOpen()).toBe("false");
    openForMatches([reason]);
    expect(isLineOpen()).toBe("true");
    expectUnits(
      [line, reason],
      {
        [line.unitId]: "bash",
        [approvalReasonFindUnitId(line.unitId)]: "not on a Friday",
      },
      ["Denied", "Allowed once", "It did not run."],
    );
  });
});

describe("an answer bubble's counted words and its drawn ones", () => {
  /** The session's transcript holds the request the bubble answers. */
  function seatAsked(stamp: ChatRequestStamp): void {
    const asking: OpenMessage = {
      role: "assistant",
      messageId: "turn-1",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Agent",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          type: "approval",
          blockId: "ask-block",
          status: "completed",
          timestamp: 1,
          toolName: "bash",
          description: null,
          inputSummary: null,
          inputDetail: { kind: "command", command: "make release" },
          decision: null,
          request: stamp,
        },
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
    session.handle.store.setState({ messages: [asking] });
  }

  const denied = settlement({ outcome: "denied", note: "after lunch" });
  const permission = stampOf("request-1", null, denied);
  const secret: ChatRequestStamp = {
    ...stampOf("request-1", null, settlement({ outcome: "provided" })),
    secret: { name: "STRIPE_KEY", reason: "to read invoices" },
  };

  const heard: ChatRequestStamp = { ...permission, listening: HEAR_ALERTS };

  it.each([
    {
      name: "a denied request to hear more",
      stamp: heard,
      segment: approval(heard, {
        toolName: "mcp__traycer_a2a__traycer_watch",
        description: "#alerts: Everything",
        inputSummary: "discord",
        command: null,
      }),
      text: "#alerts: Everything\nafter lunch",
      left: ["Denied"],
    },
    {
      name: "a denied permission with a note",
      stamp: permission,
      segment: approval(permission, {
        toolName: "bash",
        description: null,
        inputSummary: null,
        command: "make release",
      }),
      text: "make release\nafter lunch",
      left: ["Denied"],
    },
    {
      name: "a secret",
      stamp: secret,
      segment: tool({ request: secret }),
      text: "STRIPE_KEY",
      left: ["Saved", "to read invoices"],
    },
  ])("agree on $name", ({ stamp, segment, text, left }) => {
    seatAsked(stamp);
    const answer = answerRow("request-1", 5_000);
    draw(<UserMessageBody actions={null} message={answer} />, false);
    const unitId = chatFindMessageContentUnitId(answer.id);
    const units = unitsOf([assistant([segment]), answer], false).filter(
      (unit) => unit.unitId === unitId,
    );

    expectUnits(units, { [unitId]: text }, left);
  });
});

describe("a question's recommendation", () => {
  it("is counted and lit without its label", () => {
    const input = questionInput("Name it", [
      choiceField("name", {
        label: "Project name",
        type: "text",
        options: [],
        pick: { optionIds: [], text: "Apollo" },
      }),
    ]);
    const request: ChatRequest = inputRequest("request-1", input, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    const message = assistant([
      tool({ request: stampOf("request-1", input, null) }),
    ]);
    drawAssistant(message, false);

    const label = questionLabelFindUnitId("request-1", 0);
    const body = questionBodyFindUnitId("request-1", 0);
    const units = unitsOf([message], false);
    const title = questionTitleFindUnitId("request-1");
    expectUnits(
      units,
      { [title]: "Name it", [label]: "Project name", [body]: "Apollo" },
      ["Recommended"],
    );
  });
});

describe("an error row's counted words and its drawn ones", () => {
  const unitId = chatFindSegmentUnitId("error-1");

  it.each([
    {
      name: "a named heading",
      code: "PROVIDER_ERROR",
      message: "Try again at noon",
      reason: "rate_limit",
      text: "Rate limit reached\nTry again at noon",
      left: ["PROVIDER_ERROR", "Error"],
    },
    {
      name: "a code",
      code: "RUNTIME_THROWN",
      message: "the adapter fell over",
      reason: null,
      text: "RUNTIME_THROWN\nthe adapter fell over",
      left: ["Error", "Report issue"],
    },
    {
      name: "a sandbox refusal with a host detail",
      code: null,
      message: "SANDBOX_GUEST_NOT_CONFIGURED: guest setup is queued",
      reason: null,
      text: null,
      left: ["Last setup status", "Report issue"],
    },
  ] as const)("agree on $name", ({ code, message, reason, text, left }) => {
    const row = assistant([
      {
        id: "error-1",
        kind: "error",
        code,
        message,
        recoverable: false,
        hostTimestamp: null,
        failure: reason === null ? null : { reason },
      },
    ]);
    drawAssistant(row, false);
    const units = unitsOf([row], false);
    const counted = units[0]?.text ?? "";
    if (text === null) {
      expect(counted).toContain("Waiting for this sandbox's setup to finish\n");
      expect(counted).toContain("guest setup is queued");
    } else {
      expect(counted).toBe(text);
    }

    expectUnits(units, { [unitId]: counted }, left);
  });
});
