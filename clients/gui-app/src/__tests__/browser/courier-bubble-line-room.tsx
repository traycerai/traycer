import { useCallback, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ChatSessionAnchor } from "@traycer/protocol/persistence/epic/schemas";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import {
  ChatQuoteJumpContext,
  useChatQuoteJumpValue,
} from "@/components/chat/chat-quote-jump";
import type { ChatMessageActions } from "@/components/chat/chat-message";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import {
  courierSendKey,
  NO_COURIER_REACTIONS,
  VIEWER_REACTION_KEY,
  type CourierReactions,
} from "@/components/courier/courier-reaction-pairing";
import type { CourierReactionEmoji } from "@/components/courier/courier-reactions";
import {
  CourierReactionsContext,
  type CourierReactionsValue,
} from "@/components/courier/courier-reactions-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierTeamChatContext } from "@/components/courier/courier-thread-context";
import { DrawnGreetingAtContext } from "@/components/task-bots/drawn-greeting-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  TombstonedProfileContext,
  type TombstonedProfileVerdict,
} from "@/components/chat/use-tombstoned-profile-label";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { readCourierReply } from "@/stores/courier/courier-reply-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useChatDrafts } from "@/stores/task-bots/chat-draft-store";
import { WAITING_STATUS_LABEL } from "@/stores/composer/chat-store";
import {
  WaitingSendContext,
  type WaitingSend,
} from "@/components/chat/waiting-send-context";
import type {
  ApprovalSegment,
  ChatMessage,
  InterviewSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { Toaster } from "@/components/ui/sonner";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A BUBBLE'S ACTIONS AS A CORNER CAPSULE WITHOUT COVERING ANYTHING, in real Chrome.
 *
 * The real `ChatMessages` list under the bubble view's skin, in a bot's
 * conversation, over bubbles that end in each kind of content (one line, a
 * list, code, a table, an image, a quote strip, a person's long message) and
 * that are followed by each kind of item (an answered question or a decided
 * approval of the same turn, the next bubble, the next row, a day label). The
 * rows, by the opening words of their bubble: see `conversation()`.
 */

type OwnActions = "copy-only" | "four" | "five";

/** The record id the person's twelve-line message is stored under once the host has it. */
const OWN_TWELVE_RECORD = "own-twelve-record";

declare global {
  interface Window {
    __courierBubbleLineRoom?: {
      readonly ready: true;
      readonly setTheme: (mode: "light" | "dark") => void;
      readonly reactions: () => ReadonlyArray<{
        onMessageId: string;
        onBlockId: string;
        emoji: string | null;
      }>;
      /** Adds a send to the running turn, as the agent's next message would. */
      readonly appendSend: () => void;
      /** Replaces the running turn's latest send while its row stays mounted. */
      readonly setRunningText: (text: string) => void;
      /** Appends a bot row while the test keeps focus on a prior action. */
      readonly appendBotMessage: () => void;
      /** The text of the reply the message box holds, or `null`. */
      readonly replyText: () => string | null;
      /** Whether a person's messages offer Edit, as one the host may change does. */
      readonly setEditable: (editable: boolean) => void;
      /** Binds the bot's chat (`?scope=late` starts without it), which mounts the actions of every message drawn. */
      readonly bindScope: () => void;
      /** Removes the chat scope while leaving the transcript mounted. */
      readonly unbindScope: () => void;
      /**
       * What the person's twelve-line message ("Own twelve") offers: only to
       * copy (the host has not stored it), the four actions, or those and Edit.
       */
      readonly setOwnActions: (mode: OwnActions) => void;
      readonly setOwnText: (text: string) => void;
      /** The height the message box takes over the list's foot (`--transcript-end-inset`). */
      readonly setComposerInset: (px: number) => void;
      readonly hasThreadTab: () => boolean;
      readonly hasThreadDraftTab: () => boolean;
      readonly threadTabInstanceIds: () => ReadonlyArray<string>;
      readonly threadDraftAnchors: () => ReadonlyArray<string | null>;
    };
  }
}

const EPIC_ID = "courier-bubble-line-room-epic";
const CHAT_ID = "courier-bubble-line-room-chat";
const HOST_ID = "courier-bubble-line-room-host";
const VIEW_TAB_ID = "courier-bubble-line-room-tab";
const INSTANCE_ID = "courier-bubble-line-room-instance";
const VIEWER_ID = "courier-bubble-line-room-viewer";
const BOT_NAME = "Release helper";
/**
 * `?group=1`: a teammate also writes in the chat, so it is a group chat: the
 * bot's rows and the teammate's stand beside a face column, and the
 * teammate's first message under their name.
 */
const GROUP = new URLSearchParams(window.location.search).get("group") === "1";
/**
 * `?scene=side`: a short conversation for the strip beside a bubble (one line
 * and twelve lines of each author, a bubble with a thread chip) in a pane
 * with a header and a composer, `?width=<px>` wide when given.
 */
/**
 * `?mention=1`: the side scene also ends on two of the person's messages that
 * mention a task: a short one, and a long one clamped under "Show more" whose
 * mention is below the fold.
 */
const MENTION =
  new URLSearchParams(window.location.search).get("mention") === "1";
const SCENE = new URLSearchParams(window.location.search).get("scene");
const SIDE_SCENE = SCENE === "side";
/** `?scene=action-edges`: own bubbles with a reaction, thread chip, and Send now. */
const ACTION_EDGES_SCENE = SCENE === "action-edges";
/**
 * `?scene=reply`: a bot's bubble, a line for a message another bot sent, and
 * right under it the person's reply to that first bubble.
 */
const REPLY_SCENE = SCENE === "reply";
/** `?greeted=1`: the fixed greeting was drawn at the start of this conversation. */
const GREETED =
  new URLSearchParams(window.location.search).get("greeted") === "1";
/**
 * `?scene=capsule`: screenshot scene for the corner capsule design, with a
 * long bot reply, a reacted bot reply right under it, a short bot reply, an
 * own message and a bot follow-up.
 */
const CAPSULE_SCENE = SCENE === "capsule";
const CAPSULE_CURRENT_REACTION: CourierReactionEmoji =
  new URLSearchParams(window.location.search).get("current") === "party"
    ? "🎉"
    : "👍";
/**
 * `?scene=widths`: short, medium and long messages of each author, a table and
 * a code block, in a pane with a header and a composer, `?width=<px>` wide.
 */
const WIDTHS_SCENE = SCENE === "widths";
const HAS_PANE_CHROME =
  SIDE_SCENE || ACTION_EDGES_SCENE || CAPSULE_SCENE || WIDTHS_SCENE;
/** `?extra=1`: a one-word bot bubble and a bot bubble with a link after the first bot bubble, and a long bot bubble last. */
const EXTRA_ROWS =
  new URLSearchParams(window.location.search).get("extra") === "1";
const PANE_WIDTH = Number.parseInt(
  new URLSearchParams(window.location.search).get("width") ?? "",
  10,
);
const FIXTURE_FONT_SIZE_PARAM = new URLSearchParams(window.location.search).get(
  "font",
);
const FIXTURE_FONT_SIZE = Number(FIXTURE_FONT_SIZE_PARAM);
if (FIXTURE_FONT_SIZE_PARAM !== null && Number.isFinite(FIXTURE_FONT_SIZE)) {
  useSettingsStore.getState().setUiFontSize(FIXTURE_FONT_SIZE);
}
/**
 * `?scope=late`: the bot's chat is not known to the session until
 * `bindScope()`, so the bubbles stand drawn with no actions and gain them
 * all at once, as a conversation does when its chat is found.
 */
const SCOPE = new URLSearchParams(window.location.search).get("scope");
/**
 * `?blank=1`: a person's message with no text that the host has not stored,
 * which has nothing to copy and so no actions.
 */
const BLANK_UNSTORED =
  new URLSearchParams(window.location.search).get("blank") === "1";
/**
 * `?scope=none`: the list without a bot's conversation scope around it, as a
 * conversation whose messages draw no actions is.
 */
const NO_SCOPE = SCOPE === "none";
/** `?react=1`: the person may react to the bot's messages, as on a host that takes reactions. */
const REACT = new URLSearchParams(window.location.search).get("react") === "1";
const CAPSULE_REACTIONS: CourierReactions = {
  ...NO_COURIER_REACTIONS,
  personReactionsBySend: new Map([
    [
      courierSendKey("record-1", "capsule-reacted"),
      new Map([[VIEWER_REACTION_KEY, CAPSULE_CURRENT_REACTION]]),
    ],
  ]),
};
const WIDTHS_REACTIONS: CourierReactions = {
  ...NO_COURIER_REACTIONS,
  personReactionsBySend: new Map([
    [
      courierSendKey("record-4", "w-long-bot"),
      new Map([[VIEWER_REACTION_KEY, "👍" as CourierReactionEmoji]]),
    ],
    [
      courierSendKey("record-6", "w-code"),
      new Map([[VIEWER_REACTION_KEY, "👍" as CourierReactionEmoji]]),
    ],
  ]),
};
const ACTION_EDGES_REACTIONS: CourierReactions = {
  ...NO_COURIER_REACTIONS,
  botReactionByMessageId: new Map([
    ["message-21", "👍" as CourierReactionEmoji],
  ]),
};
const ACTION_EDGES_WAITING_SEND: WaitingSend = {
  open: () => undefined,
  offers: new Map([
    [
      "edge-own-waiting",
      {
        queueItemId: "edge-own-waiting",
        action: "send_now",
        pending: false,
      },
    ],
  ]),
};
function sceneReactions(): CourierReactions {
  if (ACTION_EDGES_SCENE) return ACTION_EDGES_REACTIONS;
  if (CAPSULE_SCENE) return CAPSULE_REACTIONS;
  if (WIDTHS_SCENE) return WIDTHS_REACTIONS;
  return NO_COURIER_REACTIONS;
}
const reactionCalls: Array<{
  onMessageId: string;
  onBlockId: string;
  emoji: string | null;
}> = [];
const REACTIONS_VALUE: CourierReactionsValue = {
  reactions: sceneReactions(),
  viewerUserId: VIEWER_ID,
  react:
    REACT || WIDTHS_SCENE
      ? (call) => {
          reactionCalls.push(call);
        }
      : null,
};
const TEAMMATE_ID = "courier-bubble-line-room-teammate";
const TEAMMATE_NAME = "Dana Okafor";
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Noon, so a few minutes either way stay on one local day. */
const START = Date.UTC(2026, 5, 10, 12, 0, 0);

function toolSegment(
  id: string,
  at: number,
  extra: Partial<ToolSegment>,
): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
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
    startedAt: at,
    durationMs: null,
    parentId: null,
    ...extra,
  };
}

function bubble(id: string, at: number, message: string): ToolSegment {
  return toolSegment(id, at, {
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
  });
}

const QUESTION_ANSWERED: InterviewSegment = {
  id: "answered-question",
  kind: "interview",
  status: "completed",
  toolName: null,
  questions: [
    {
      questionId: "q1",
      question: "Should I restart the host now?",
      header: null,
      options: [
        { label: "Restart now", description: null, preview: null },
        { label: "Wait", description: null, preview: null },
      ],
      multiSelect: false,
      allowsCustomAnswer: null,
    },
  ],
  answers: [
    {
      questionId: "q1",
      question: "Should I restart the host now?",
      values: ["Restart now"],
      notes: null,
      selection: {
        questionIndex: 0,
        optionIndices: [0],
        optionLabels: ["Restart now"],
        customText: null,
      },
    },
  ],
  draftAnswers: [],
  outcome: "answered",
  settlement: null,
  error: null,
  delivery: null,
  forkedWithoutAnswer: false,
};

function decidedApproval(id: string, command: string): ApprovalSegment {
  return {
    id,
    kind: "approval",
    toolName: "bash",
    description: command,
    inputSummary: command,
    inputDetail: deriveToolInputDetail("bash", { command }),
    decision: { approved: true, reason: null },
  };
}

/** The profile a person's message ran on, removed since: its footer shows. */
const REMOVED_PROFILE_ID = "office-profile";
const FOOTER_ANCHOR: ChatSessionAnchor = {
  harnessId: "claude",
  hostId: HOST_ID,
  sessionId: "session-1",
  sessionWorkspaceSnapshot: {
    workspaceKind: "session-snapshot",
    primaryWorkspace: "/repo",
    secondaryWorkspaces: [],
  },
  claudeMessageUuid: "uuid-1",
  turnTailUuid: null,
  createdAt: 100,
  coveredUntilMessageId: null,
  profileId: REMOVED_PROFILE_ID,
  labelSnapshot: "Office",
  accountUuid: null,
  accentColor: null,
};

function resolveRemovedProfile(
  anchor: ChatSessionAnchor,
): TombstonedProfileVerdict | null {
  return anchor.profileId === REMOVED_PROFILE_ID
    ? { label: "Office", removedOnThisHost: true }
    : null;
}

/** A message long enough to wrap, led by its own name so a spec can find it. */
function say(name: string): string {
  return `${name}: that is everything on the release so far, the notes match the changelog and the checks passed on the second run.`;
}

function personRow(index: number, at: number, text: string): ChatMessage {
  return { ...makeMessageAt(index, "user", at), content: text };
}

function botRow(
  index: number,
  at: number,
  segments: ChatMessage["segments"],
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", at),
    completedAt: at + 10,
    persistentMessageId: `record-${String(index)}`,
    segments,
  };
}

/** The agent's turn still running: not completed, and its row ends on its last send. */
const RUNNING_ROW_INDEX = 20;
const WAITING_ROW_INDEX = 21;
const TEAMMATE_ROW_INDEX = 22;
/** Rows set between the "Later" row and the link row, by their ids. */
const SHORT_BOT_ROW_INDEX = 24;
const SHORT_PERSON_ROW_INDEX = 25;

function runningRow(at: number, sends: number): ChatMessage {
  return {
    ...makeMessageAt(RUNNING_ROW_INDEX, "assistant", at),
    completedAt: null,
    runState: "running",
    persistentMessageId: `record-${String(RUNNING_ROW_INDEX)}`,
    segments: [
      ...RUNNING_SENDS.slice(0, sends).map((send) =>
        bubble(`running-${send.name}`, at, send.text),
      ),
      ...Array.from(
        { length: Math.max(0, sends - RUNNING_SENDS.length) },
        (_, index) => {
          const growthIndex = RUNNING_SENDS.length + index + 1;
          return bubble(
            `running-growth-${String(growthIndex)}`,
            at,
            `Growth ${String(growthIndex)}`,
          );
        },
      ),
    ],
  };
}

/** Short sends, whose time stands close under the text. */
const RUNNING_SENDS = [
  { name: "one", text: "OK" },
  { name: "two", text: "Yes" },
  { name: "three", text: "Hi" },
  { name: "four", text: "Done" },
] as const;

const SVG =
  "data:image/svg+xml;base64," +
  btoa(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="90"><rect width="240" height="90" fill="#88a"/></svg>',
  );
const IMAGE_ATTACHMENT = {
  kind: "image",
  hash: null,
  mediaType: "image/svg+xml",
  dataUrl: SVG,
  name: "chart",
  size: 100,
} as const;
const INTERACTIVE_IMAGE =
  new URLSearchParams(window.location.search).get("interactive-image") === "1";
const LONG = Array.from(
  { length: 30 },
  (_, i) => `Line ${String(i)} of a long message the person pasted in.`,
).join("\n\n");

function quoted(id: string, at: number, message: string): ToolSegment {
  return toolSegment(id, at, {
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-r`,
      expectReply: false,
    },
    quotedPersonMessage: {
      messageId: "message-0",
      text: "Earlier: can you check the release notes?",
      senderUserId: VIEWER_ID,
    },
  });
}

/** `count` short lines, each its own paragraph, led by `name`. */
function lines(name: string, count: number): string {
  return Array.from(
    { length: count },
    (_, i) => `${name} line ${String(i + 1)}`,
  ).join("\n\n");
}

/** A message of several lines' worth of words, led by its own name. */
function long(name: string): string {
  return `${name}: ${Array.from({ length: 6 }, () => say("again")).join(" ")}`;
}

/** The person's two messages that mention a task, by the words each opens with. */
function mentionRows(at: number): ChatMessage[] {
  const mention = mentionAttachmentFromAttrs({
    contextType: "epic",
    epicId: "task-2",
    id: "task-2",
    label: "Release task",
    description: "Release task",
  });
  if (mention === null) throw new Error("not a mention");
  return [
    {
      ...personRow(30, at, `Mention short: see @${mention.path}.`),
      attachments: [mention],
    },
    {
      ...personRow(
        31,
        at + MINUTE_MS,
        `${long("Mention long")} See @${mention.path}`,
      ),
      attachments: [mention],
    },
  ];
}

/** The bubbles of `?scene=side`, in the order the list draws them. */
function sideConversation(): ChatMessage[] {
  const at = (minutes: number): number => START + minutes * MINUTE_MS;
  return [
    personRow(0, at(0), "Own one: ok."),
    botRow(1, at(1), [bubble("bot-one", at(1), "Bot one: done.")]),
    ...(EXTRA_ROWS
      ? [
          botRow(8, at(1), [bubble("bot-hi", at(1), "Hi")]),
          botRow(9, at(1), [
            bubble(
              "bot-link",
              at(1),
              "Linked: read [the notes](https://example.com/notes) first.\n\nThen the next part of the answer.\n\nAnd the last part.",
            ),
          ]),
          // A link on the only line of a message.
          botRow(12, at(1), [
            bubble(
              "bot-linkline",
              at(1),
              "Linkline: see [the page](https://example.com/page)",
            ),
          ]),
          botRow(26, at(1), [
            bubble("side-image", at(1), `Image: the chart\n\n![chart](${SVG})`),
          ]),
          botRow(27, at(1), [
            quoted("side-quote", at(1), "Quote: yes, that one is checked."),
          ]),
        ]
      : []),
    {
      ...personRow(2, at(2), lines("Own twelve", 12)),
      persistentMessageId: OWN_TWELVE_RECORD,
    },
    botRow(3, at(3), [bubble("bot-twelve", at(3), lines("Bot twelve", 12))]),
    botRow(4, at(4), [
      bubble("threaded", at(4), "Threaded: the notes match the changelog."),
    ]),
    botRow(5, at(5), [bubble("wide", at(5), say("Wide"))]),
    // Long enough to reach the widest a bubble may be, in either author's.
    botRow(6, at(6), [bubble("cap-bot", at(6), long("Cap bot"))]),
    personRow(7, at(7), long("Cap own")),
    ...(MENTION ? mentionRows(at(9)) : []),
    ...(EXTRA_ROWS
      ? [
          // Plain text above the last bubble, so no control sits next to it.
          botRow(11, at(9), [bubble("plain", at(9), lines("Plain", 3))]),
          botRow(10, at(9), [bubble("tail", at(9), long("Tail"))]),
          runningRow(at(10), 3),
        ]
      : []),
    ...(GROUP ? groupRows(at(8)) : []),
    ...(BLANK_UNSTORED
      ? [{ ...personRow(13, at(10), ""), statusLabel: "Sent" }]
      : []),
  ];
}

/** The bubbles of `?scene=capsule`, in the order the list draws them. */
function capsuleConversation(): ChatMessage[] {
  const at = (minutes: number): number => START + minutes * MINUTE_MS;
  return [
    botRow(0, at(0), [
      bubble(
        "capsule-long",
        at(0),
        "I traced the missing rows to the nightly export. It skips a report when the person who created it has left the team. I changed the query to keep those reports and show \u201cFormer member\u201d in the owner column. The new test passes, and the totals now match the dashboard. I checked the CSV against last Friday\u2019s report too.",
      ),
    ]),
    botRow(1, at(1), [
      bubble(
        "capsule-reacted",
        at(1),
        "The export now includes reports from former teammates. I checked the weekly file too, and the totals match.",
      ),
    ]),
    botRow(2, at(2), [bubble("capsule-short", at(2), "All green.")]),
    personRow(3, at(3), "Please check the export again before we ship."),
    botRow(4, at(4), [
      bubble(
        "capsule-followup",
        at(4),
        "I\u2019ll check the weekly report too.",
      ),
    ]),
  ];
}

const PEER_CHAT_ID = "courier-bubble-line-room-peer";
/** Long, so the line reaches well past the reply bubble's left side. */
const PEER_BOT_NAME = "Changelog and release notes bot";

/** The rows of `?scene=reply`, in the order the list draws them. */
function replyConversation(): ChatMessage[] {
  const at = (minutes: number): number => START + minutes * MINUTE_MS;
  const answered = say("Reply quoted");
  return [
    botRow(0, at(0), [bubble("reply-quoted", at(0), answered)]),
    // A message another bot sent this chat, which the list draws as a line.
    {
      ...personRow(1, at(1), "Here is what you asked for."),
      persistentMessageId: "record-1",
      agentSenderInfo: {
        agentId: PEER_CHAT_ID,
        senderTitle: PEER_BOT_NAME,
        expectReply: false,
        responseId: null,
      },
    },
    {
      ...personRow(2, at(2), "Own reply: ship it."),
      structuredContent: {
        type: "doc",
        content: [
          courierReplyQuoteNode({
            author: BOT_NAME,
            text: answered,
            quoted: { kind: "block", blockId: "reply-quoted" },
          }),
          {
            type: "paragraph",
            content: [{ type: "text", text: "Own reply: ship it." }],
          },
        ],
      },
    },
  ];
}

/** The bubbles of `?scene=widths`: short, medium and long of each author, a table and a code block. */
function widthsConversation(): ChatMessage[] {
  const at = (minutes: number): number => START + minutes * MINUTE_MS;
  return [
    personRow(0, at(0), "Local and staging; ask again before production"),
    botRow(1, at(1), [bubble("w-short-bot", at(1), "All green.")]),
    personRow(2, at(2), "we will do the prod later after release"),
    personRow(
      3,
      at(3),
      'btw its better to have an input box whenever giving options. you usually add a "change something" button, thats 2 steps. and when there are longer messages the bubble should use the room it has instead of leaving a gap on both sides, it feels like wasted space when the pane is narrow',
    ),
    botRow(4, at(4), [
      bubble(
        "w-long-bot",
        at(4),
        'Done as a rule: every Slack question with options now comes with a text box, and no more "Change something" button; you type the change right there in one step. The cards are switched on for the team threads (your "Yes, use them"), and all of this is in the Slack skill (fourth change waiting under Settings, Skills). I also checked the two older threads that still used the button and moved them over, so nothing in flight asks you twice.',
      ),
    ]),
    botRow(5, at(5), [
      bubble(
        "w-table",
        at(5),
        "Here is where each check stands:\n\n| Check | Branch | Result | Time |\n| --- | --- | --- | --- |\n| Lint | focused-widths | passed | 1m 12s |\n| Host tests | focused-widths | passed | 8m 40s |\n| Browser | focused-widths | 2 failing | 11m 3s |",
      ),
    ]),
    botRow(6, at(6), [
      {
        ...bubble(
          "w-code",
          at(6),
          "Run this from the app folder:\n\n```sh\nbun run vitest run src/components/courier/__tests__/courier-strip-room.test.tsx\nbunx playwright test browser-tests/courier-bubble-side-actions.spec.ts\n```",
        ),
        nextSteps: ["Review the checks", "Open the release"],
      },
    ]),
    personRow(7, at(7), "ok"),
    botRow(8, at(8), [
      bubble(
        "w-medium-bot",
        at(8),
        "Merged. The staging train picks it up at 6 PM; I will tell you when it is live.",
      ),
    ]),
    ...(GROUP ? groupRows(at(9)) : []),
  ];
}

/** Own messages with each accessory that needs to keep its right edge. */
function actionEdgesConversation(): ChatMessage[] {
  const at = (minutes: number): number => START + minutes * MINUTE_MS;
  return [
    {
      ...personRow(21, at(0), "Own message with a reaction"),
      persistentMessageId: "edge-own-reaction",
    },
    {
      ...personRow(22, at(1), "Own message with a thread chip"),
      persistentMessageId: "edge-own-thread",
    },
    {
      ...personRow(23, at(2), "Own message waiting to send now"),
      persistentMessageId: "edge-own-waiting",
      statusLabel: WAITING_STATUS_LABEL,
      waitingForTurn: { queueItemId: "edge-own-waiting" },
    },
  ];
}

function conversation(): ChatMessage[] {
  if (ACTION_EDGES_SCENE) return actionEdgesConversation();
  if (WIDTHS_SCENE) return widthsConversation();
  if (SIDE_SCENE) return sideConversation();
  if (CAPSULE_SCENE) return capsuleConversation();
  if (REPLY_SCENE) return replyConversation();
  if (new URLSearchParams(window.location.search).get("scene") === "tables") {
    const report = [
      "| PR | Scope | Merge commit | Reviews and checks | Conflicts | Landing | Final state |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      "| [**`traycer-internal#14045`**](https://github.com/traycerai/traycer-internal/pull/14045) | Fix `node-pty` file descriptor leaks | `f9c537e7fbc` | [Darwin census and Linux smoke passed](https://github.com/traycerai/traycer/actions) | None | Squash via `pr_land.py` | Merged |",
      "| [**traycer-internal#14050**](https://github.com/traycerai/traycer-internal/pull/14050) | Fix host tests | `dece28fe0c6` | Host tests passed | None | Squash | Merged |",
      "",
      "| Check | Result |",
      "| --- | --- |",
      "| Lint | Passed |",
    ].join("\n");
    return [botRow(0, START, [bubble("report", START, report)])];
  }
  const at = (minutes: number): number => START + minutes * MINUTE_MS;
  const later = START + 2 * DAY_MS;
  return [
    personRow(0, at(0), "Person one: can you check the release notes?"),
    botRow(1, at(1), [
      bubble("oneline", at(1), "Oneline: done."),
      QUESTION_ANSWERED,
    ]),
    botRow(2, at(1), [
      bubble("wrapped", at(1), say("Answered")),
      decidedApproval("decided-approval", "bun run test"),
    ]),
    botRow(3, at(1), [
      bubble("pair-first", at(1), say("Pair first")),
      bubble("pair-second", at(1), say("Pair second")),
    ]),
    botRow(4, at(1), [bubble("next-bot", at(1), say("Next bot"))]),
    botRow(5, at(1), [
      bubble(
        "code",
        at(1),
        "Code: run this\n\n```sh\nbun run test --filter courier\nbun run lint\n```",
      ),
    ]),
    botRow(6, at(1), [
      bubble(
        "table",
        at(1),
        "Table: results\n\n| check | result |\n| --- | --- |\n| lint | passed |\n| tests | passed |",
      ),
    ]),
    botRow(7, at(1), [
      bubble("image", at(1), `Image: the chart\n\n![chart](${SVG})`),
    ]),
    botRow(8, at(1), [
      quoted("quote", at(1), "Quote: yes, that one is checked."),
    ]),
    botRow(9, at(1), [
      bubble(
        "list",
        at(1),
        "List: what changed\n\n- the notes\n- the changelog",
      ),
    ]),
    botRow(10, at(1), [bubble("last", at(1), say("Last bot"))]),
    personRow(11, at(2), "Person short: ok."),
    personRow(12, at(2), LONG),
    personRow(
      13,
      at(2),
      "Person wrapped: one more thing, is the changelog final, and did the second run of the checks pass on every platform?",
    ),
    botRow(14, at(3), [bubble("end", at(3), say("End"))]),
    personRow(15, at(4), "Person before day: thanks."),
    personRow(16, later, "Person after day: back again two days later."),
    botRow(17, later + MINUTE_MS, [
      bubble("later", later + MINUTE_MS, say("Later")),
    ]),
    // A short bot bubble and a short person bubble: their time stands right
    // under the text, in a bubble the pill is wider than.
    botRow(SHORT_BOT_ROW_INDEX, later + MINUTE_MS + 30_000, [
      bubble("short-bot", later + MINUTE_MS + 30_000, "Okay."),
    ]),
    personRow(SHORT_PERSON_ROW_INDEX, later + MINUTE_MS + 40_000, "Sure."),
    // A link in the bubble's last line, then a decided approval of the turn.
    botRow(18, later + 2 * MINUTE_MS, [
      bubble(
        "link",
        later + 2 * MINUTE_MS,
        "Link: the full notes are at [the release notes](https://example.com/release-notes)",
      ),
      decidedApproval("decided-approval-link", "bun run lint"),
    ]),
    // The message of a profile since removed, which shows "Ran on" under it.
    {
      ...personRow(19, later + 3 * MINUTE_MS, "Person footer: run it again."),
      sessionAnchor: FOOTER_ANCHOR,
    },
    // The agent still working: three sends so far.
    runningRow(later + 4 * MINUTE_MS, 3),
    // Sent, and waiting for the bot: its time is in the bubble's corner and the thin bar is on its edge.
    {
      ...personRow(
        WAITING_ROW_INDEX,
        later + 5 * MINUTE_MS,
        "Person waiting: is it done yet?",
      ),
      statusLabel: WAITING_STATUS_LABEL,
    },
    ...(GROUP ? groupRows(later + 6 * MINUTE_MS) : []),
    ...(INTERACTIVE_IMAGE
      ? [
          {
            ...personRow(29, later + 7 * MINUTE_MS, "Interactive image: chart"),
            attachments: [IMAGE_ATTACHMENT],
          },
        ]
      : []),
  ];
}

/** A teammate's message and the bot's answer to it, which opens with its mascot. */
function groupRows(at: number): ChatMessage[] {
  return [
    {
      ...personRow(
        TEAMMATE_ROW_INDEX,
        at,
        "Teammate one: can you also check that the changelog matches the release notes, and tell me which packages still need a follow-up?",
      ),
      senderUserId: TEAMMATE_ID,
      senderLabel: TEAMMATE_NAME,
    },
    botRow(TEAMMATE_ROW_INDEX + 1, at + MINUTE_MS, [
      {
        ...bubble(
          "group-reply",
          at + MINUTE_MS,
          "Reply to teammate: the changelog matches, and no package needs a follow-up.",
        ),
        nextSteps: ["Review the changelog", "Open release notes"],
      },
      decidedApproval("decided-approval-group", "bun run build"),
    ]),
  ];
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

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);
const THREAD_CHAT_ID = "courier-bubble-line-room-thread";
const BOT_CHATS = [
  chatProjection(CHAT_ID, {
    title: BOT_NAME,
    hostId: HOST_ID,
    userId: VIEWER_ID,
    chatKind: "bot",
    createdAt: 1,
    updatedAt: 1,
  }),
  // The viewer's thread from a bubble, which shows as its chip.
  ...(SIDE_SCENE || ACTION_EDGES_SCENE
    ? [
        chatProjection(THREAD_CHAT_ID, {
          title: "Check the notes",
          hostId: HOST_ID,
          userId: VIEWER_ID,
          chatKind: "thread",
          threadOf: CHAT_ID,
          anchorMessageId: ACTION_EDGES_SCENE ? "message-22" : "threaded",
          createdAt: 2,
          updatedAt: 2,
        }),
      ]
    : []),
  // The bot the reply scene's line names.
  ...(REPLY_SCENE
    ? [
        chatProjection(PEER_CHAT_ID, {
          title: PEER_BOT_NAME,
          hostId: HOST_ID,
          userId: VIEWER_ID,
          chatKind: "bot",
          createdAt: 3,
          updatedAt: 3,
        }),
      ]
    : []),
];
function bindChats(): void {
  SESSION.store.setState({
    chats: {
      allIds: BOT_CHATS.map((chat) => chat.id),
      byId: Object.fromEntries(BOT_CHATS.map((chat) => [chat.id, chat])),
    },
  });
}
if (SCOPE === "late" || SCOPE === "readonly" || SCOPE === "unlisted") {
  SESSION.store.setState({
    chatRecordListReaders: 1,
    chatRecordListAuthoritative: SCOPE === "unlisted",
  });
} else bindChats();

if (SIDE_SCENE) {
  const tabId = useEpicCanvasStore
    .getState()
    .resolveTargetTabForEpic(EPIC_ID, "Release task");
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, {
    id: CHAT_ID,
    instanceId: INSTANCE_ID,
    type: "chat",
    name: BOT_NAME,
    hostId: HOST_ID,
  });
}

// The side and capsule scenes' bot offers Create thread once its computer takes thread creation.
if (HAS_PANE_CHROME) {
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.createChat": { major: 1, minor: 6 },
  });
}

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-bubble-line-room",
  extra: {},
});

function threadTabInstanceIds(): ReadonlyArray<string> {
  return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    (canvas) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
        tile?.type === "chat" && tile.id === THREAD_CHAT_ID
          ? [tile.instanceId]
          : [],
      ),
  );
}

function threadDraftAnchors(): ReadonlyArray<string | null> {
  const drafts = useChatDrafts.getState();
  return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    (canvas) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) => {
        if (tile?.type !== "chat-draft") return [];
        const thread = drafts.get(tile.id)?.thread;
        return thread?.botChatId === CHAT_ID ? [thread.anchorMessageId] : [];
      }),
  );
}

function noMemberName(): string | null {
  return null;
}

function Conversation(): ReactNode {
  const [messages, setMessages] = useState<ChatMessage[]>(conversation);
  const [editable, setEditable] = useState(false);
  const [ownActions, setOwnActions] = useState<OwnActions>("four");
  const [inset, setInset] = useState(0);
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  useLayoutEffect(() => {
    window.__courierBubbleLineRoom = {
      ready: true,
      reactions: () => [...reactionCalls],
      setTheme: (mode) => {
        useSettingsStore.getState().setTheme(mode);
      },
      replyText: () =>
        readCourierReply({ hostId: HOST_ID, chatId: CHAT_ID })?.text ?? null,
      setEditable,
      bindScope: bindChats,
      unbindScope: () => {
        SESSION.store.setState({ chats: { allIds: [], byId: {} } });
      },
      setOwnActions: (mode) => {
        setOwnActions(mode);
        setMessages((before) =>
          before.map((message) =>
            message.persistentMessageId === OWN_TWELVE_RECORD
              ? {
                  ...message,
                  statusLabel: mode === "copy-only" ? "Sent" : null,
                }
              : message,
          ),
        );
      },
      setOwnText: (text) => {
        setMessages((before) =>
          before.map((message) =>
            message.persistentMessageId === OWN_TWELVE_RECORD
              ? {
                  ...message,
                  content: text,
                }
              : message,
          ),
        );
      },
      setComposerInset: setInset,
      appendBotMessage: () => {
        const at = START + 20 * MINUTE_MS;
        setMessages((before) => [
          ...before,
          botRow(20, at, [
            bubble("appended-focus", at, "Appended after focus."),
          ]),
        ]);
      },
      hasThreadTab: () => threadTabInstanceIds().length > 0,
      hasThreadDraftTab: () => threadDraftAnchors().length > 0,
      threadTabInstanceIds,
      threadDraftAnchors,
      appendSend: () => {
        setMessages((before) =>
          before.map((message) =>
            message.runState === null
              ? message
              : runningRow(message.createdAt, message.segments.length + 1),
          ),
        );
      },
      setRunningText: (text) => {
        setMessages((before) =>
          before.map((message) => {
            if (message.runState === null) return message;
            const last = message.segments.at(-1);
            if (
              last === undefined ||
              last.kind !== "tool" ||
              last.agentMessageSend === null
            ) {
              return message;
            }
            const updated: ToolSegment = {
              ...last,
              agentMessageSend: { ...last.agentMessageSend, message: text },
            };
            return {
              ...message,
              segments: [...message.segments.slice(0, -1), updated],
            };
          }),
        );
      },
    };
  }, []);
  const noop = useCallback(() => undefined, []);
  // Edit is offered on a message the host has stored and the person may edit.
  const getMessageActions = useCallback(
    (message: ChatMessage): ChatMessageActions | null =>
      (editable && message.role === "user") ||
      (ownActions === "five" &&
        message.persistentMessageId === OWN_TWELVE_RECORD)
        ? {
            type: "user",
            deliveryPhase: null,
            enabled: true,
            confirmingDelete: false,
            editing: null,
            onEdit: noop,
            onDeleteRequest: noop,
            onDeleteConfirm: noop,
            onDeleteCancel: noop,
          }
        : null,
    [editable, noop, ownActions],
  );
  // A bot chat's tile provides this, which makes a reply's quote a strip.
  const quoteJump = useChatQuoteJumpValue({
    enabled: REPLY_SCENE,
    jump: noop,
    messages,
    transcriptWindow: null,
    memberName: noMemberName,
  });
  const list = (
    <ChatMessages
      taskTitle={BOT_NAME}
      taskId={CHAT_ID}
      epicId={EPIC_ID}
      hostId={null}
      payerHostId={null}
      messages={messages}
      transcriptWindow={null}
      onVisibleOrdinalRangeChange={noop}
      onFindReadOrdinalChange={noop}
      baselineEpoch={0}
      hydrationSequence={0}
      coldRewrittenMessageIds={new Set()}
      backgroundItems={undefined}
      getMessageActions={getMessageActions}
      nextStepActions={null}
      instanceId={INSTANCE_ID}
      visible
      systemOverlayActive={false}
      scrollRequest={null}
      onScrollRequestSettled={null}
      onReaderMoved={null}
      layoutHandleRef={null}
      composerOverlayHeight={inset}
      subagentDrillIn={subagentDrillIn}
    />
  );
  const content = (
    <ChatQuoteJumpContext value={quoteJump}>{list}</ChatQuoteJumpContext>
  );
  const skinned = (
    <CourierTeamChatContext value={GROUP}>
      <CourierSkinContext value>
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-chat-keyboard-scroll-scope=""
          data-active="true"
        >
          <TileMinimapScope tileInstanceId={INSTANCE_ID}>
            {NO_SCOPE ? (
              content
            ) : (
              <CourierConversationScope
                taskId={EPIC_ID}
                chatId={CHAT_ID}
                sessionHostId={HOST_ID}
                messageInput={SCOPE !== "readonly"}
                loaded
                messages={messages}
                transcriptWindow={null}
              >
                {content}
              </CourierConversationScope>
            )}
          </TileMinimapScope>
        </div>
      </CourierSkinContext>
    </CourierTeamChatContext>
  );
  const withReactions =
    REACT || CAPSULE_SCENE || WIDTHS_SCENE || ACTION_EDGES_SCENE ? (
      <CourierReactionsContext value={REACTIONS_VALUE}>
        {skinned}
      </CourierReactionsContext>
    ) : (
      skinned
    );
  return ACTION_EDGES_SCENE ? (
    <WaitingSendContext value={ACTION_EDGES_WAITING_SEND}>
      {withReactions}
    </WaitingSendContext>
  ) : (
    withReactions
  );
}

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: VIEWER_ID,
    userName: "Vera Viewer",
    email: "viewer@example.com",
  },
});

export function CourierBubbleLineRoomFixture(): ReactNode {
  const content = (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <TombstonedProfileContext value={resolveRemovedProfile}>
              <div
                data-testid={HAS_PANE_CHROME ? "chat-tile" : undefined}
                style={
                  Number.isFinite(PANE_WIDTH)
                    ? { width: PANE_WIDTH }
                    : undefined
                }
                className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground"
              >
                {HAS_PANE_CHROME ? (
                  <div className="flex h-10 shrink-0 items-center border-b px-3">
                    <button type="button" data-testid="fixture-header-control">
                      Header
                    </button>
                  </div>
                ) : null}
                <Conversation />
                {HAS_PANE_CHROME ? (
                  <div className="shrink-0 border-t p-2">
                    <textarea
                      data-testid="fixture-composer"
                      aria-label="Message"
                      rows={2}
                      className="w-full"
                    />
                  </div>
                ) : null}
              </div>
              <Toaster />
            </TombstonedProfileContext>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
  return GREETED ? (
    <DrawnGreetingAtContext value={START}>{content}</DrawnGreetingAtContext>
  ) : (
    content
  );
}

mountFixturePage(() => <CourierBubbleLineRoomFixture />);
