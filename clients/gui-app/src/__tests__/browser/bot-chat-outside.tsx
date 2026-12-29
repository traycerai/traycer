import { useCallback, useLayoutEffect, useState, type ReactNode } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { JiraAppState } from "@traycer/protocol/environment/connector-jira-app";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  ChatRequestListening,
  ConnectorPostStamp,
  ExternalMessageNote,
  ExternalMessagePlace,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useHostBinding } from "@/lib/host";
import { OutsideActivityView } from "@/components/courier/outside-activity-view";
import { foldOutsideActivity } from "@/components/courier/courier-outside-folds";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import { ChatMessages } from "@/components/chat/chat-messages";
import {
  SplitContainer,
  type SplitPaneComponentProps,
} from "@/components/epic-canvas/canvas/split-container";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  INCIDENT,
  incidentMessage,
  offerSegment,
  waitedIncidents,
} from "@/components/chat/__tests__/incident-fixtures";
import {
  ProposalEditContext,
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SLACK_SERVICE } from "@/components/epic-canvas/__tests__/chat-service-fixture";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  openRequestSession,
  OWNER_ACCESS,
  permissionRequest,
  type PermissionRequest,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import type {
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import {
  setBotServiceNeeds,
  type BotServiceNeed,
} from "@/stores/task-bots/bot-service-needs-store";
import { BotDiscordWorld } from "./bot-discord-world";
import { TEAMS_PAGE_STATES } from "./bot-teams-app-states";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { jiraAppOf } from "./jira-app-world";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A BOT'S CONVERSATION WITH PEOPLE IN SLACK, in real Chrome: the real
 * `ChatMessages` under the bubble view's skin. `?view=` picks what it shows:
 * `rows`, `fold`, `m-mention` (GitLab's approved board), `ask-<state>` (`asked`, `waiting`, `approval`, `failed`,
 * `cant`, `added`, `dismissed`), `lines`, `lines-permissions`,
 * `lines-teams-<state>` (a key of `TEAMS_NEEDS`), `raise`, and Discord's `hears`
 * and, in the Detailed view, `allow` with `&service=discord`.
 * `incidents` is a card of five PagerDuty incidents with one of them resolved,
 * and `incidents-resolved` a day of resolved ones before an open one.
 * `notes` is what the bot added to them: a note on one, then on five at once.
 * `waited` is what came in while the bot's computer, a Mac, was off.
 * `github` shows people on GitHub instead. `&long=1` gives the channel, or the repository, a
 * 60-letter name and the writer a 40-letter one.
 */
const { epicId: EPIC_ID, chatId: CHAT_ID, userId: OWNER_ID } = REQUEST_IDS;
const HOST_ID = "host-a";
const VIEW_TAB_ID = "bot-chat-outside-tab";
const INSTANCE_ID = "bot-chat-outside-instance";
const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
const SLACK_PAGE = "https://slack.com/app_redirect?app=A1&team=T1";
const DISCORD_PAGE = "https://discord.com/channels/1001";

const PARAMS = new URLSearchParams(window.location.search);
const VIEW = PARAMS.get("view") ?? "rows";
const LONG = PARAMS.get("long") === "1";
const WORKER = VIEW === "activity" && LONG ? "invite-worker" : null;
/**
 * `&provider=jira`: the same conversation with people on a Jira issue.
 * `&service=discord`: in a Discord server.
 */
function pageService(): "discord" | "jira" | "slack" {
  if (PARAMS.get("provider") === "jira") return "jira";
  return PARAMS.get("service") === "discord" ? "discord" : "slack";
}
const SERVICE = pageService();
const JIRA = SERVICE === "jira";
const PLACE_KIND = JIRA ? "project" : "public";
/** Where the service of this page shows a message or a bot. */
const SERVICE_PAGE = SERVICE === "discord" ? DISCORD_PAGE : SLACK_PAGE;
const shortChannel = VIEW === "delivery" ? "#support" : "#eng";
const SLACK_CHANNEL = LONG
  ? "#eng-platform-reliability-and-incident-response-follow-ups-q4"
  : shortChannel;
const REPOSITORY = {
  id: "repo:1001",
  name: LONG
    ? "acme-platform/checkout-payments-and-invoicing-reliability-kit"
    : "acme/web",
  kind: "project",
} as const;
const CHANNEL = JIRA ? "KAN project" : SLACK_CHANNEL;
/** Jira's thread is the issue, which its rows name by its key. */
const ISSUE = JIRA ? { threadReference: "KAN-12" } : {};
const SLACK_WRITER = LONG
  ? "Priyadarshini Venkataraghavan-Shah Iyer"
  : "Priya Shah";
const WRITER = JIRA ? "Dana Lee" : SLACK_WRITER;
const START = new Date().setHours(10, 2, 0, 0);
const MINUTE = 60_000;

function toolSegment(id: string, toolName: string): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName,
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: START,
    durationMs: null,
    parentId: null,
  };
}

function place(message: string): ExternalMessagePlace {
  return {
    id: "C-eng",
    name: CHANNEL,
    kind: PLACE_KIND,
    shared: false,
    thread: null,
    threadTitle: null,
    ...ISSUE,
    message,
    asked: true,
    url: null,
    botsInARow: null,
  };
}

interface Said {
  readonly writer: string;
  readonly text: string;
  readonly note: ExternalMessageNote | null;
  readonly ended: boolean;
}

/** A message somebody wrote in Slack, or what happened there, as a row. */
function outside(index: number, said: Said): ChatMessage {
  const row: ChatMessage = {
    ...makeMessageAt(index, "user", START + index * MINUTE),
    content: said.text,
    senderLabel: said.writer,
    senderUserId: `outside:${said.writer}`,
    persistentMessageId: `message-${String(index)}`,
    externalMessage: {
      sender: { displayName: said.writer, provider: SERVICE },
      replyable: true,
      late: false,
      place: place(`vendor-${String(index)}`),
      ...(said.note === null ? {} : { note: said.note }),
      ...(said.ended ? { ended: true } : {}),
    },
  };
  return row;
}

function turn(
  index: number,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  const at = START + index * MINUTE;
  return {
    ...makeMessageAt(index, "assistant", at),
    id: `assistant:turn-${String(index)}`,
    completedAt: at + 10,
    persistentMessageId: `record-${String(index)}`,
    segments: [...segments],
  };
}

function post(
  id: string,
  text: string,
  outcome: Pick<ConnectorPostStamp, "status" | "cause" | "reason">,
): ToolSegment {
  return {
    ...toolSegment(id, "traycer_slack_post"),
    connectorPost: {
      sendId: `send-${id}`,
      provider: SERVICE,
      place: { id: "C-eng", name: CHANNEL, kind: PLACE_KIND },
      thread: null,
      ...ISSUE,
      text,
      files: [],
      url: outcome.status === "posted" ? SERVICE_PAGE : null,
      dismissed: false,
      ...outcome,
    },
  };
}

const POSTED = { status: "posted", cause: null, reason: null } as const;

function said(writer: string, text: string): Said {
  return { writer, text, note: null, ended: false };
}

function rowsTranscript(): ChatMessage[] {
  const notes: ReadonlyArray<readonly [string, ExternalMessageNote]> = [
    ["Is the build green? (the release one)", { kind: "edited" }],
    ["Reacted with 👍", { kind: "reaction", emoji: "👍", removed: false }],
    ["Now hearing everything", { kind: "level", level: "everything" }],
    [`Reviewer was told about a change in ${CHANNEL}.`, { kind: "told" }],
  ];
  return [
    outside(0, said(WRITER, "Is the build green?")),
    turn(1, [post("posted", "Yes, the last run on main passed.", POSTED)]),
    outside(2, said("Omar Farouk", "Can you post the failing test names?")),
    turn(3, [
      post("failed", "Two tests failed: the login and the export one.", {
        status: "failed",
        cause: "no_answer",
        reason: null,
      }),
    ]),
    outside(4, said(WRITER, "And the changelog?")),
    turn(5, [
      post("checking", "The changelog is in the release notes.", {
        status: "checking",
        cause: null,
        reason: null,
      }),
    ]),
    ...notes.map(([text, note], offset) =>
      outside(6 + offset, { writer: WRITER, text, note, ended: false }),
    ),
    turn(10, [
      {
        ...toolSegment("given", "traycer_listen"),
        connectorLine: {
          kind: "place",
          provider: SERVICE,
          place: { id: "C-alerts", name: "#sentry-alerts", kind: "public" },
          thread: null,
          threadTitle: null,
          level: "everything",
          receiver: { chatId: "chat-triage", name: "Sentry triage" },
        },
      },
    ]),
  ];
}

/** A comment on conversation #42, with what GitHub says of its writer's access. */
function comment(index: number, message: Said, access: string): ChatMessage {
  const row = outside(index, message);
  const { externalMessage } = row;
  if (externalMessage === undefined) throw new Error("not an outside message");
  return {
    ...row,
    externalMessage: {
      ...externalMessage,
      ...(WORKER && { workerAnswer: { chatId: WORKER, sendId: "response" } }),
      sender: {
        ...externalMessage.sender,
        provider: "github",
        detail: `${access} ${REPOSITORY.name}.`,
      },
      place: {
        ...place(`issuecomment-${String(index)}`),
        ...REPOSITORY,
        thread: "#42",
        threadTitle: "Empty cart crashes checkout",
      },
    },
  };
}

function githubAnswer(id: string, text: string, thread: string): ToolSegment {
  const segment = post(id, text, POSTED);
  const { connectorPost } = segment;
  if (connectorPost === undefined) throw new Error("not a post");
  return {
    ...segment,
    connectorPost: {
      ...connectorPost,
      provider: "github",
      place: REPOSITORY,
      thread,
    },
  };
}

function githubTranscript(): ChatMessage[] {
  return [
    comment(
      0,
      { ...said(WRITER, "Why does checkout crash?"), ended: true },
      "Admin access to",
    ),
    turn(1, [githubAnswer("first", "An empty cart has no first item.", "#42")]),
    comment(
      2,
      said(WRITER, "Can you open a pull request for that?"),
      "Admin access to",
    ),
    turn(3, [githubAnswer("line", "Done: #319.", "#42/discussion_r987")]),
    comment(
      4,
      said("dan-kim", "Can you merge my fix for this?"),
      "No write access to",
    ),
    turn(5, [githubAnswer("asked", "I’ll check with the team first.", "#42")]),
  ];
}

/** Two discussions of one GitLab project, told apart by their numbers. */
/** `finished` ones fold: one with an answer, then two of one issue without. */
function gitlabTranscript(finished: boolean): ChatMessage[] {
  const project = {
    id: "42",
    name: LONG
      ? "acme-platform-engineering/web-storefront-checkout"
      : "acme/web",
    kind: "project",
  } as const;
  const asked = (index: number, thread: string, text: string): ChatMessage => {
    const row = outside(index, said("Sam Rivera", text));
    return {
      ...row,
      // As the host stores it: an "@name" from outside is text, not a file.
      structuredContent: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      externalMessage: {
        sender: { displayName: "Sam Rivera", provider: "gitlab" },
        replyable: true,
        late: false,
        place: {
          ...place(`${thread}#note_${String(index)}`),
          ...project,
          thread,
        },
        ...(finished ? { ended: true as const } : {}),
      },
    };
  };
  const answer = (index: number, thread: string, text: string): ChatMessage => {
    const sent = post(`gitlab-${String(index)}`, text, POSTED);
    return turn(index, [
      {
        ...sent,
        toolName: "traycer_post",
        // Its turn holds the person's own message too, so the post names whose
        // answer it is.
        answersEvent: { messageId: `message-${String(index - 1)}` },
        connectorPost: {
          sendId: `send-gitlab-${String(index)}`,
          provider: "gitlab",
          place: project,
          thread: `${thread}#note_${String(index - 1)}`,
          text,
          files: [],
          url: "https://gitlab.com/acme/web",
          dismissed: false,
          ...POSTED,
        },
      },
    ]);
  };
  const silent = (index: number): ChatMessage =>
    turn(index, [
      {
        id: `silent-${String(index)}`,
        kind: "text",
        markdown: "Somebody is on it already.",
        isStreaming: false,
        answersEvent: { messageId: `message-${String(index - 1)}` },
      },
    ]);
  const asks = "@reviewer-acme can you reproduce this?";
  return [
    written(0, "Review the open merge requests in acme/web."),
    asked(
      1,
      "!42",
      "@reviewer-acme is the retry safe if the first charge went through?",
    ),
    answer(
      2,
      "!42",
      "Not yet. The retry sends a new request without the first one’s idempotency key, so a charge that went through but timed out is taken twice. Pass the same key on the retry.",
    ),
    asked(3, "#7", asks),
    ...(finished
      ? [silent(4), asked(5, "#7", asks), silent(6)]
      : [answer(4, "#7", "Yes, with an empty cart.")]),
  ];
}

/** What the bot's own person wrote in Traycer. */
function written(index: number, content: string): ChatMessage {
  return { ...makeMessageAt(index, "user", START + index * MINUTE), content };
}

function foldTranscript(): ChatMessage[] {
  return [
    outside(0, {
      writer: WRITER,
      text: "Is the mango build green?",
      note: null,
      ended: true,
    }),
    turn(1, [post("fold-post", "The papaya run passed.", POSTED)]),
    outside(2, {
      writer: "Omar Farouk",
      text: "Why did the nightly run stop?",
      note: null,
      ended: true,
    }),
    turn(3, [
      {
        id: "last-words",
        kind: "text",
        markdown: "The build box ran out of memory. I did not reply in Slack.",
        isStreaming: false,
        answersEvent: { messageId: "message-2" },
      },
    ]),
  ];
}

/** What broke, and the PagerDuty service it is of. */
type Broken = readonly [title: string, service: string];

const STORM: ReadonlyArray<Broken> = [
  ["Checkout API error rate above 5%", "checkout-api"],
  ["Payments webhook retries", "payments"],
  ["Search latency above 2 s", "search"],
  ["Checkout API slow responses", "checkout-api"],
  ["Payments queue is not draining", "payments"],
];

/** What PagerDuty tells `at` the minute given: `broken`, a minute apart, each by its number from `first` on. */
function incidents(
  at: number,
  first: number,
  broken: ReadonlyArray<Broken>,
  told: "triggered" | "resolved",
): ChatMessage[] {
  return broken.map(([title, service], offset) =>
    incidentMessage(at + offset, START + (at + offset) * MINUTE, {
      ...INCIDENT,
      title,
      url: `https://acme.pagerduty.com/incidents/Q${String(first + offset)}`,
      reference: `#${String(first + offset)}`,
      facts: [`Incident ${told}`, "High", service],
    }),
  );
}

/** The bot's message to the person about the event of message `about`. */
function wrote(index: number, about: number, text: string): ChatMessage {
  return turn(index, [
    {
      ...sendTool(`wrote-${String(index)}`, text),
      answersEvent: { messageId: `message-${String(about)}` },
    },
  ]);
}

function incidentsTranscript(): ChatMessage[] {
  return [
    ...incidents(0, 27, STORM, "triggered"),
    wrote(5, 0, "One database failover caused all five."),
    ...incidents(6, 27, STORM.slice(0, 1), "resolved"),
    wrote(7, 6, "The first one is over. Four are still open."),
  ];
}

function resolvedIncidentsTranscript(): ChatMessage[] {
  const checkout = STORM.map(([title]): Broken => [title, "checkout-api"]);
  const search: ReadonlyArray<Broken> = [
    ["Search latency above 2 s", "search"],
  ];
  return [
    ...incidents(0, 20, search, "triggered"),
    wrote(1, 0, "A slow query, gone since the cache filled."),
    ...incidents(2, 20, search, "resolved"),
    turn(3, []),
    ...incidents(4, 27, STORM, "triggered"),
    wrote(9, 4, "One database failover caused all five."),
    ...incidents(10, 27, STORM, "resolved"),
    turn(15, []),
    ...incidents(16, 40, checkout, "triggered"),
    wrote(21, 16, "The deploy was rolled back."),
    ...incidents(22, 40, checkout, "resolved"),
    turn(27, []),
    ...incidents(28, 50, STORM.slice(0, 1), "triggered"),
    wrote(29, 28, "Checkout errors started two minutes after the deploy."),
  ];
}

/** The row under the bot's words for the notes it added in PagerDuty. */
function noted(id: string, line: string, page: string): ToolSegment {
  return {
    ...toolSegment(id, "traycer_pagerduty_note"),
    connectorLine: {
      kind: "changed",
      provider: "pagerduty",
      outcome: "done",
      line,
      url: `https://acme.pagerduty.com/${page}`,
      always: null,
    },
  };
}

function notesTranscript(): ChatMessage[] {
  return [
    ...incidents(0, 27, STORM.slice(0, 1), "triggered"),
    turn(1, [
      sendTool(
        "cause",
        "Checkout errors started two minutes after the 14:20 deploy.",
      ),
      noted("note", "Added a note on the incident", "incidents/Q27"),
      post("told-slack", "Checkout is failing since the deploy.", POSTED),
    ]),
    ...incidents(2, 28, STORM, "triggered"),
    turn(7, [
      sendTool("failover", "One database failover caused all five."),
      noted("notes", "Added a note on 5 incidents", "incidents"),
    ]),
  ];
}

function waitedTranscript(): ChatMessage[] {
  return [
    turn(0, [
      sendTool(
        "was-off",
        "Sam’s Mac was off from 02:10 to 08:05. 3 incidents came in, and I’ve looked at all of them.",
      ),
      offerSegment("waited", waitedIncidents(START)),
      sendTool(
        "still-open",
        "The payments one still needs someone. I only answer while Sam’s Mac is on.",
      ),
    ]),
  ];
}

const ASK_STATE = VIEW.startsWith("ask-") ? VIEW.slice("ask-".length) : null;

function askTranscript(state: string): ChatMessage[] {
  const channel: NonNullable<ConnectorProposalStamp["channel"]> =
    state === "added"
      ? { state: "added", name: "Reviewer", url: SERVICE_PAGE }
      : {
          state: "asked",
          name: null,
          url: null,
          ...(SERVICE === "discord"
            ? { server: { id: "1001", name: "Acme HQ" } }
            : {}),
        };
  return [
    {
      ...makeMessageAt(0, "user", START),
      content:
        SERVICE === "discord"
          ? "Answer people in our Discord too."
          : `Can you answer the team in ${JIRA ? "Jira" : "Slack"}?`,
    },
    turn(1, [
      {
        ...toolSegment("ask", "traycer_propose_connector"),
        connectorProposal: {
          catalogueId: SERVICE === "jira" ? "atlassian" : SERVICE,
          reason: "Answer the team there.",
          dismissed: state === "dismissed",
          channel,
        },
      },
    ]),
  ];
}

/** Why the bot needs somebody in each state its row in Teams is drawn in. */
const TEAMS_NEEDS: Readonly<Record<string, BotServiceNeed["reason"]>> = {
  removed: "removed",
  pick: "approved",
  approved: "approved",
  "each-approved": "approved",
  declined: "turned_down",
  "submitted-refused": "turned_down",
};
const TEAMS_STATE = VIEW.startsWith("lines-teams-")
  ? VIEW.slice("lines-teams-".length)
  : null;

/** The service the bot says it will answer in. */
function answeredIn(): string {
  if (JIRA) return "Jira";
  return TEAMS_STATE === null ? "Slack" : "Teams";
}

function linesTranscript(): ChatMessage[] {
  return [
    { ...makeMessageAt(0, "user", START), content: "Are you there?" },
    turn(1, [
      {
        id: "here",
        kind: "text",
        markdown: `Yes. Some things need you before I can answer in ${answeredIn()}.`,
        isStreaming: false,
      },
    ]),
  ];
}

function listening(): ChatRequestListening {
  return {
    provider: SERVICE,
    place: { id: "C-eng", name: CHANNEL, kind: "public" },
    thread: null,
    threadTitle: null,
    level: "everything",
    posts: { count: 240, more: false },
    receiver: null,
  };
}

/** An open request, asked when the conversation was. */
function openRequest(
  id: string,
  listeningTo: ChatRequestListening | undefined,
): PermissionRequest {
  const request = permissionRequest(id, {});
  const { approval } = request.payload;
  if (approval.kind !== "tool") throw new Error("not a tool request");
  return {
    ...request,
    payload: {
      ...request.payload,
      approval: {
        ...approval,
        card: { ...approval.card, requestedAt: START },
      },
      ...(listeningTo === undefined ? {} : { listening: listeningTo }),
    },
  };
}

const OPEN_RAISE = openRequest("raise-open", listening());
const OPEN_ALLOW = openRequest("merge-open", undefined);

function raise(id: string, settled: boolean): ToolSegment {
  return {
    ...toolSegment(id, "traycer_listen"),
    status: settled ? "completed" : "streaming",
    request: {
      ...stampOf(
        id,
        null,
        settled ? settlement({ outcome: "allowedOnce", at: START }) : null,
      ),
      listening: listening(),
    },
  };
}

function raiseTranscript(): ChatMessage[] {
  return [
    { ...makeMessageAt(0, "user", START), content: "Follow that channel." },
    turn(1, [raise("raise-answered", true)]),
    { ...makeMessageAt(2, "user", START + 2 * MINUTE), content: "This too." },
    turn(3, [raise(OPEN_RAISE.id, false)]),
  ];
}

/** Discord: the bot reads all of a channel from now on. */
function hearsTranscript(): ChatMessage[] {
  return [
    { ...makeMessageAt(0, "user", START), content: "Read #alerts too." },
    turn(1, [
      personSend("done", "Done. I hear every message in #alerts now.", START),
      {
        ...toolSegment("hears", "traycer_listen"),
        connectorLine: {
          kind: "place",
          provider: SERVICE,
          place: { id: "C-alerts", name: "#alerts", kind: "public" },
          thread: null,
          threadTitle: null,
          level: "everything",
          receiver: null,
        },
      },
    ]),
  ];
}

const ASKER = said("Priya K", "Can you merge it?");

/** What somebody outside asked for waits for the bot's owner. */
function allowTranscript(): ChatMessage[] {
  return [
    outside(0, ASKER),
    turn(1, [
      {
        id: OPEN_ALLOW.id,
        kind: "approval",
        toolName: "github_merge_pull_request",
        description: "Merge acme/web#1284",
        inputSummary: "acme/web#1284",
        inputDetail: null,
        decision: null,
        request: {
          ...stampOf(OPEN_ALLOW.id, null, null),
          answersEvent: { messageId: "message-0" },
        },
      },
    ]),
  ];
}

function linksTranscript(): ChatMessage[] {
  const text =
    "رابط https://example.org/ar שלום https://example.org/he\n\u202ehttps://example.org/chat";
  return [
    {
      ...outside(0, said(WRITER, text)),
      structuredContent: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    },
    turn(1, [
      {
        id: "reply",
        kind: "text",
        markdown: "\u202e<https://example.org/reply>",
        isStreaming: false,
      },
    ]),
  ];
}

function deliveryTranscript(): ChatMessage[] {
  const delayed = PARAMS.has("delayed");
  const actionRoom = PARAMS.has("action-room");
  return [
    outside(0, {
      ...said(
        "Omar Farouk",
        actionRoom
          ? "Does the export include archived projects from every folder, including older releases and their saved attachments?"
          : "Does the export include archived projects?",
      ),
      ended: true,
    }),
    ...(delayed ? [written(1, "I checked the export settings.")] : []),
    turn(delayed ? 2 : 1, [
      {
        ...post("reply", "Yes, archived projects are in the export.", POSTED),
        answersEvent: { messageId: "message-0" },
      },
    ]),
    ...(delayed ? [outside(3, said("Priya Shah", "Can I import it?"))] : []),
  ];
}

function transcript(): ChatMessage[] {
  if (VIEW === "links") return linksTranscript();
  if (VIEW === "lists")
    return Array.from({ length: 46 }, (_, i) => {
      const row = outside(i, said(WRITER, "Is the build green?"));
      const name = i === 45 ? "#support" : `#team-${String(i % 5)}`;
      if (!row.externalMessage) throw new Error("Missing outside message");
      return {
        ...row,
        externalMessage: {
          ...row.externalMessage,
          place: { ...place(`vendor-${String(i)}`), id: name, name },
        },
      };
    });
  if (VIEW === "hears") return hearsTranscript();
  if (VIEW === "allow") return allowTranscript();
  if (ASK_STATE !== null) return askTranscript(ASK_STATE);
  if (VIEW === "delivery") return deliveryTranscript();
  if (VIEW === "fold") return foldTranscript();
  if (VIEW === "github") return githubTranscript();
  if (["m-mention", "m-mention-fold"].includes(VIEW))
    return gitlabTranscript(VIEW === "m-mention-fold");
  if (VIEW === "incidents") return incidentsTranscript();
  if (VIEW === "incidents-resolved") return resolvedIncidentsTranscript();
  if (VIEW === "notes") return notesTranscript();
  if (VIEW === "waited") return waitedTranscript();
  if (VIEW === "raise") return raiseTranscript();
  if (VIEW.startsWith("lines")) return linesTranscript();
  return rowsTranscript();
}

function slackApp(): SlackAppState {
  if (ASK_STATE === "approval") {
    return { state: "waiting", installKey: INSTALL_KEY };
  }
  // A bot removed in Slack is not in it any more.
  if (ASK_STATE !== null || VIEW === "lines") {
    return { state: "none", refusal: null };
  }
  return {
    state: "connected",
    installKey: INSTALL_KEY,
    name: "Reviewer",
    openUrl: SLACK_PAGE,
  };
}

function jiraApp(): JiraAppState {
  if (VIEW === "lines") return jiraAppOf("removed_in_jira", "Reviewer");
  if (ASK_STATE === "added") return jiraAppOf("connected", "Reviewer");
  return jiraAppOf(ASK_STATE === "waiting" ? "install" : "none", "Reviewer");
}

function service(): ChatService {
  const base: ChatService = {
    ...SLACK_SERVICE,
    provider: SERVICE,
    channels: 0,
  };
  if (ASK_STATE === "approval") {
    return {
      ...base,
      waiting: { for: "bot", turnedDown: false },
      requestText: "Please approve Reviewer.",
    };
  }
  if (ASK_STATE === "cant") {
    return {
      ...base,
      whoCanConnect: "Dana Reed",
      requestText: "Please connect Slack.",
    };
  }
  if (ASK_STATE === "let") {
    return {
      ...base,
      canEdit: false,
      whoCanConnect: "Dana Reed",
      requestText: "Please let me change the connectors of Acme Team.",
    };
  }
  if (VIEW === "lines") return { ...base, removed: true };
  if (VIEW === "lines-permissions") {
    return { ...base, permissions: "needs_request" };
  }
  return base;
}

class FixtureConnectorClient implements BotConnectorSettingsClient {
  signIn(): BotConnectorSignIn {
    return { identity: OWNER_ID, session: 1, credential: 0 };
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    // `ask-waiting`: Add to Slack is pressed and the server has not answered.
    if (ASK_STATE === "waiting" && request.op === "slack-app.connect") {
      return new Promise(() => undefined);
    }
    const discord = SERVICE === "discord" ? DISCORD.answer(request) : null;
    return Promise.resolve(discord ?? answer(request));
  }
}

const DISCORD = new BotDiscordWorld(
  PARAMS.get("scene") ?? "known",
  { taskId: EPIC_ID, botOwnerKey: OWNER_ID, botChatId: CHAT_ID },
  "Reviewer",
);

function answer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  switch (request.op) {
    case "chat-services.list":
      return {
        kind: "ok",
        answer: { op: request.op, services: [service()] },
      };
    case "channels.list":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          channels: [
            {
              provider: "slack",
              state: "connected",
              installKey: "T1",
              enabled: false,
              handle: null,
              groupId: null,
              refusal: null,
            },
          ],
        },
      };
    case "jira-app.get":
      return {
        kind: "ok",
        answer: { op: request.op, jiraApp: jiraApp() },
      };
    case "slack-app.get":
      return {
        kind: "ok",
        answer: { op: request.op, slackApp: slackApp() },
      };
    case "standing.list":
      return { kind: "ok", answer: { op: request.op, standing: [] } };
    case "standing.allow": {
      const { action, provider } = request.write;
      return {
        kind: "ok",
        answer: {
          op: request.op,
          row: {
            provider,
            action,
            label: "Set up in Discord",
            allowedBy: OWNER_ID,
          },
        },
      };
    }
    case "teams-app.get":
      return TEAMS_STATE === null
        ? { kind: "unavailable" }
        : {
            kind: "ok",
            answer: {
              op: request.op,
              teamsApp: TEAMS_PAGE_STATES[TEAMS_STATE].app,
              environmentId: "env-1",
              botAddress: "bot-address-1",
            },
          };
    default:
      return { kind: "unavailable" };
  }
}

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Vera Viewer",
    email: "viewer@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Vera Viewer" },
  subscriptionStatus: "FREE",
});
recordNegotiatedHostMethods(HOST_ID, [
  "chat.connectorPost",
  "chat.connectorProposal",
]);

const SESSION = openFixtureSessionAtHost(
  { epicId: EPIC_ID, userId: OWNER_ID, context: makeMeta() },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({
  chats: {
    allIds: WORKER ? [CHAT_ID, WORKER] : [CHAT_ID],
    byId: {
      ...(WORKER && {
        [WORKER]: chatProjection(WORKER, {
          title: "CheckoutReliabilityAndInternationalBillingEscalationsWorker",
          hostId: HOST_ID,
          chatKind: "agent",
        }),
      }),
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: "Reviewer",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "bot",
        createdAt: 1,
        updatedAt: 1,
      }),
    },
  },
});

if (VIEW === "raise" || VIEW === "allow") {
  const requestSession = openRequestSession(true);
  getChatSessionRegistry().acquire(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
      scopeKey: "bot-chat-outside-fixture",
    },
    () => requestSession.handle,
  );
  seatRequests(requestSession, OWNER_ACCESS, [
    VIEW === "raise" ? OPEN_RAISE : OPEN_ALLOW,
  ]);
  const { externalMessage } = outside(0, ASKER);
  if (VIEW === "allow" && externalMessage !== undefined) {
    requestSession.handle.store.setState({
      messages: [
        {
          role: "user",
          messageId: "message-0",
          sender: { type: "user", userId: OWNER_ID },
          message: {
            ...externalMessage,
            place: { ...place("vendor-0"), url: SERVICE_PAGE },
            kind: "external",
            content: { type: "doc", content: [] },
          },
          timestamp: START,
          sessionAnchor: null,
        },
      ],
    });
  }
}

if (VIEW === "lines") {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: {
      entries: [
        botServiceEntry({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          updatedAt: 10,
          stop: { cause: "credits", account: null },
        }),
        botServiceEntry({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          updatedAt: 11,
          stop: { cause: "sign_in", account: "Priya’s Account" },
        }),
      ],
      nextCursor: null,
    },
    summary: { unreadCount: 2, attentionCount: 0 },
  });
}
if (TEAMS_STATE !== null) {
  setBotServiceNeeds(EPIC_ID, [
    {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      provider: "teams",
      reason: TEAMS_NEEDS[TEAMS_STATE],
    },
  ]);
} else if (VIEW.startsWith("lines")) {
  setBotServiceNeeds(EPIC_ID, [
    {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      provider: SERVICE === "jira" ? "atlassian" : SERVICE,
      reason: VIEW === "lines" ? "removed" : "permissions",
    },
  ]);
}

/** The computer the bot is on, and the bot as its chat's cards act for it. */
const BOT_COMPUTER: HostDirectoryEntry = {
  hostId: HOST_ID,
  label: "Sam’s Mac",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:9/bot-chat-outside",
  version: "0.0.0-fixture",
  transportDialability: "dialable",
};
const COMPUTERS = { entries: [BOT_COMPUTER], loading: false };
const BOT_SESSION: TriggerProposalSession = {
  bot: { taskId: EPIC_ID, botOwnerKey: OWNER_ID, botChatId: CHAT_ID },
  hostId: HOST_ID,
  tabId: VIEW_TAB_ID,
  canEdit: true,
  publishedCopy: false,
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};

const MESSAGES = transcript();
const connectorClient = new FixtureConnectorClient();
const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
if (VIEW === "activity")
  runnerHost.setLocalHost({
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/local",
    version: "2.0.0",
    pid: 1,
    systemHostName: "workstation",
    displayName: "workstation",
    availability: "available",
  });
const SCOPE = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hostId: HOST_ID,
  servingHostId: HOST_ID,
  computerOutOfReach: false,
  hostVersion: null,
  client: null,
  imageWaitsFor: null,
};

if (VIEW === "lists") {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(VIEW_TAB_ID, EPIC_ID, "Reviewer");
  store.openTileInTab(VIEW_TAB_ID, {
    id: CHAT_ID,
    instanceId: INSTANCE_ID,
    type: "chat",
    name: "Reviewer",
    hostId: HOST_ID,
  });
}

function ActivityPane({ pane }: SplitPaneComponentProps): ReactNode {
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  if (pane.activeTabId === INSTANCE_ID)
    return (
      <div className="flex h-full flex-col" data-testid="source-chat">
        <Conversation />
      </div>
    );
  return pane.tabInstanceIds.map((id) => {
    const tile = canvas?.tilesByInstanceId[id];
    if (tile?.type !== "outside-activity") return null;
    return (
      <button
        key={id}
        type="button"
        aria-pressed={pane.activeTabId === id}
        onClick={() =>
          useEpicCanvasStore.getState().closeCanvasTab(VIEW_TAB_ID, pane.id, id)
        }
      >
        Close {tile.place === null ? "all" : tile.name}
      </button>
    );
  });
}

function ActivityColumns(): ReactNode {
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  if (!canvas) return null;
  return (
    <SplitContainer
      root={canvas.root}
      sizesByGroupId={canvas.sizesByGroupId}
      PaneComponent={ActivityPane}
      onResizeGroup={() => undefined}
    />
  );
}

function Conversation(): ReactNode {
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  const noop = useCallback(() => undefined, []);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-chat-keyboard-scroll-scope=""
      data-active="true"
    >
      <TileMinimapScope tileInstanceId={INSTANCE_ID}>
        <CourierConversationScope
          taskId={EPIC_ID}
          chatId={CHAT_ID}
          sessionHostId={HOST_ID}
          messageInput
          loaded
          messages={MESSAGES}
          transcriptWindow={null}
        >
          <ChatMessages
            taskTitle="Reviewer"
            taskId={CHAT_ID}
            epicId={EPIC_ID}
            hostId={VIEW === "lists" ? HOST_ID : null}
            payerHostId={null}
            messages={MESSAGES}
            transcriptWindow={null}
            onVisibleOrdinalRangeChange={noop}
            onFindReadOrdinalChange={noop}
            baselineEpoch={0}
            hydrationSequence={0}
            coldRewrittenMessageIds={new Set()}
            backgroundItems={undefined}
            getMessageActions={() => null}
            nextStepActions={null}
            instanceId={INSTANCE_ID}
            visible
            systemOverlayActive={false}
            scrollRequest={null}
            onScrollRequestSettled={null}
            onReaderMoved={null}
            layoutHandleRef={null}
            composerOverlayHeight={0}
            subagentDrillIn={subagentDrillIn}
          />
        </CourierConversationScope>
      </TileMinimapScope>
    </div>
  );
}

function failedReply(refused: boolean) {
  const reply = post(
    "retry",
    "Yes, the invite is on its way.",
    refused
      ? {
          status: "failed",
          cause: "refused",
          reason: "The app can’t post in this channel.",
        }
      : { status: "failed", cause: "no_answer", reason: null },
  );
  return { ...reply, answersEvent: { messageId: "message-2" } };
}

function ActivityTab({ refused }: { readonly refused: boolean }): ReactNode {
  const binding = useHostBinding();
  useLayoutEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
  }, [binding]);
  const rendered = [
    comment(
      0,
      { ...said("Omar Farouk", "Why does checkout crash?"), ended: true },
      "Admin access to",
    ),
    outside(2, {
      ...said(
        "Mia Chen",
        PARAMS.has("action-room")
          ? "Can you invite me to the channel and add me to the project updates before the next release?"
          : "Can you invite me to the channel?",
      ),
      ended: true,
    }),
    turn(3, [failedReply(refused)]),
  ];
  const { lines } = foldOutsideActivity({
    rows: transcriptListRows({
      window: null,
      rendered,
      splitLongTurns: false,
      oldHistory: null,
    }),
    turnEvents: outsideTurnEvents(rendered),
    opened: new Set(),
    skeleton: [],
  });
  const [line] = lines.values();
  const [node, setNode] = useState(() =>
    makeOutsideActivityTileRef({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
      ownerUserId: undefined,
      courier: true,
      filter: "all",
      name: line.name,
      lineId: line.id,
      day: line.day,
      place: null,
    }),
  );
  return (
    <ActivityGroupOpenStoreProvider store={null}>
      <CourierChatScopeContext value={SCOPE}>
        <OutsideActivityView
          node={node}
          line={line}
          onFilter={(filter) => setNode({ ...node, filter })}
          onDemand={() => () => undefined}
        />
      </CourierChatScopeContext>
    </ActivityGroupOpenStoreProvider>
  );
}

export function BotChatOutsideFixture(): ReactNode {
  const [refused, setRefused] = useState(false);
  const [messengerFactory] = useState(() =>
    createFixtureMessengerFactory({
      requestIdPrefix: "bot-chat-outside",
      extra: {
        "chat.connectorPost": ({ action }) => {
          if (action !== "retry") return { kind: "error", code: "not-post" };
          const stamp = failedReply(true).connectorPost;
          if (!stamp) throw new Error("Missing failed post");
          setRefused(true);
          return { kind: "post", post: stamp };
        },
      },
    }),
  );
  let content: ReactNode = <Conversation />;
  if (VIEW === "activity") content = <ActivityTab refused={refused} />;
  if (VIEW === "lists") content = <ActivityColumns />;
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <BotConnectorSettingsClientContext value={connectorClient}>
        <EpicSessionContext value={SESSION}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <ChatTileSessionContext
                value={{ epicId: EPIC_ID, address: CHAT_ID, hostId: HOST_ID }}
              >
                <ChatAttachmentScopeContext.Provider value={SCOPE}>
                  <ProposalEditContext value>
                    <CourierSkinContext
                      value={VIEW !== "allow" && !PARAMS.has("detailed")}
                    >
                      <div className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
                        {VIEW === "waited" ? (
                          <HostDirectoryReadingContext value={COMPUTERS}>
                            <TriggerProposalContext value={BOT_SESSION}>
                              <Conversation />
                            </TriggerProposalContext>
                          </HostDirectoryReadingContext>
                        ) : (
                          content
                        )}
                      </div>
                    </CourierSkinContext>
                  </ProposalEditContext>
                </ChatAttachmentScopeContext.Provider>
              </ChatTileSessionContext>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionContext>
      </BotConnectorSettingsClientContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <BotChatOutsideFixture />);
