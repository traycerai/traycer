import { chatApprovalStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import {
  choiceField,
  inputRequest,
  permissionRequest,
  plainOption,
  questionInput,
  stampOf,
  type InputRequest,
  type PermissionRequest,
} from "@/stores/chats/__tests__/request-test-support";

/**
 * The invented conversation of `need-you-window.tsx`: a person planning a
 * release with a bot, which asks as it goes and carries on, so its open
 * questions stand far apart in the transcript.
 */

interface Exchange {
  readonly person: string;
  readonly bot: string;
  readonly title: string;
  readonly details: string;
  readonly options: readonly [string, string, string];
}

const EXCHANGES: ReadonlyArray<Exchange> = [
  {
    person: "Can you get the autumn release ready? I want it out this week.",
    bot: "On it. The build is green and the change list has 14 entries. I'll start with the notes while you pick a day.",
    title: "Which day should the release go out?",
    details: "Support has more people in on Tuesday.",
    options: ["Tuesday morning", "Wednesday morning", "Thursday afternoon"],
  },
  {
    person: "What is still missing from the release notes?",
    bot: "Two things: a picture of the new export screen, and a line about older browsers. I drafted both and carried on with the banner.",
    title: "Where should the banner on the home page link to?",
    details: "The banner goes up with the release.",
    options: ["The release notes", "The new export screen", "No banner"],
  },
  {
    person: "Did the export numbers come back from the trial group?",
    bot: "Yes. 41 of 48 people finished an export on the first try. The other 7 all stopped at the file name step, so I made that field fill itself in.",
    title: "Keep the old export button for one more release?",
    details: "About one person in twenty still uses it.",
    options: ["Keep it", "Remove it now", "Hide it behind More"],
  },
  {
    person: "Good. Please also check the help pages.",
    bot: "I read all 32. Five still show the old export screen, and I have new pictures for four of them. The fifth needs a sample file.",
    title: "Which sample file may I show in the help page?",
    details: "It will be public.",
    options: ["Garden shop orders", "Book club list", "Make a new one"],
  },
  {
    person: "And the email to customers?",
    bot: "Drafted, 90 words, with one link. I kept the subject line plain.",
    title: "Who should get the release email first?",
    details: "The rest get it a day later.",
    options: ["The trial group", "Everyone at once", "Only our own team"],
  },
];

const MORE_TITLES: ReadonlyArray<string> = [
  "What should the new export file be called by default?",
  "Should exports keep hidden columns?",
  "Which time zone should the dates use?",
  "Show the tour to people who joined this month?",
  "How long should we keep finished exports?",
  "Which colour for the new badge?",
  "Should the weekly report include weekends?",
  "Turn on the dark theme for new accounts?",
  "Which three languages come first?",
  "Move the search box to the top bar?",
  "Send a reminder after two days?",
  "Which team looks after the status page?",
  "Limit uploads to 50 MB?",
  "Should the sample shop have reviews?",
  "Which photo for the About page?",
];

const MORE: ReadonlyArray<Exchange> = MORE_TITLES.map((title, index) => ({
  person: [
    "Anything else I should know?",
    "How far along are we?",
    "Please keep going with the rest.",
  ][index % 3],
  bot: [
    "Moving along. I finished one more item on the list and wrote down what changed, with a picture of before and after.",
    "Most of it is done. I left one choice for you and went on with the next item, so nothing is waiting on it today.",
    "Will do. This one has two good answers, so I picked neither and carried on with the part that is the same in both.",
  ][index % 3],
  title,
  details: "I can go on without this until Friday.",
  options: ["Yes", "No", "You decide"],
}));

export interface AskedQuestion {
  readonly request: InputRequest;
  readonly exchange: Exchange;
}

export function askedQuestions(count: number): ReadonlyArray<AskedQuestion> {
  const exchanges = [...EXCHANGES, ...MORE];
  return Array.from({ length: count }, (_unused, index) => {
    const exchange = exchanges[index % exchanges.length];
    const id = `question-${String(index + 1)}`;
    return {
      exchange,
      request: inputRequest(
        id,
        questionInput(null, [
          choiceField(`${id}-field`, {
            label: exchange.title,
            details: exchange.details,
            options: exchange.options.map((label, at) =>
              plainOption(`option-${String(at + 1)}`, label),
            ),
            pick: null,
          }),
        ]),
        {},
      ),
    };
  });
}

/** A worker's request to run `command`. */
export function commandRequest(
  id: string,
  description: string,
  command: string,
): PermissionRequest {
  const base = permissionRequest(id, {});
  return {
    ...base,
    payload: {
      ...base.payload,
      approval: {
        kind: "tool",
        card: chatApprovalStateSchema.parse({
          approvalId: `approval-${id}`,
          toolName: "bash",
          description,
          input: { command },
          requestedAt: Date.now() - 4 * MINUTE_MS,
          kind: "tool",
          planId: null,
          actions: [],
          reason: null,
          reviewing: null,
        }),
      },
    },
  };
}

type Row = Chat["messages"][number];

const MINUTE_MS = 60_000;
const STEP_MS = 3 * MINUTE_MS;

function personRow(id: string, text: string, at: number, userId: string): Row {
  return messageSchema.parse({
    role: "user",
    messageId: id,
    sender: { type: "user", userId },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp: at,
    sessionAnchor: null,
  });
}

/** A message of the bot's, with the question it asked under it, if any. */
export function botRow(
  id: string,
  at: number,
  text: string,
  asked: InputRequest | null,
): Row {
  const send = {
    type: "tool_call",
    blockId: `${id}-send`,
    status: "completed",
    timestamp: at,
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: text,
      responseId: null,
      expectReply: false,
    },
    agentMessageReceipt: null,
    error: null,
  };
  return messageSchema.parse({
    role: "assistant",
    messageId: id,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks:
      asked === null
        ? [send]
        : [
            send,
            {
              type: "tool_call",
              blockId: asked.blockId,
              status: "completed",
              timestamp: at + 1,
              toolName: "mcp__traycer_a2a__traycer_request_input",
              agentMessageReceipt: null,
              error: null,
              request: stampOf(asked.id, asked.payload, asked.settlement),
            },
          ],
    startedAt: at,
    timestamp: at + 1,
    turnId: `${id}-turn`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

const PLAIN: ReadonlyArray<readonly [string, string]> = [
  [
    "How long did the last release take, start to finish?",
    "Just under three hours. Most of that was waiting for the help pages, which are ready in advance this time.",
  ],
  [
    "Has anything changed in the way we announce it?",
    "One thing: the note in the app now goes out an hour after the release, not at the same moment, so nobody clicks it too early.",
  ],
  [
    "And if something goes wrong on the day?",
    "We put the old version back with one step. I tried it twice on the test shop this morning and it took 40 seconds each time.",
  ],
  [
    "Is the change list final?",
    "Yes. 14 entries, checked against what is in the build. I moved two small ones to the next release because they are not finished.",
  ],
];

/** The conversation, its questions far apart, ending just before `now`. */
export function transcriptOf(
  asked: ReadonlyArray<AskedQuestion>,
  ownerId: string,
  now: number,
): Chat["messages"] {
  const rows: Row[] = [];
  const exchanges = asked.length === 1 ? PLAIN.length + 1 : asked.length * 2;
  let at = now - exchanges * STEP_MS;
  const say = (
    id: string,
    person: string,
    bot: string,
    request: InputRequest | null,
  ): void => {
    rows.push(personRow(`${id}-person`, person, at, ownerId));
    rows.push(botRow(`${id}-bot`, at + MINUTE_MS, bot, request));
    at += STEP_MS;
  };
  asked.forEach(({ exchange, request }, index) => {
    say(`turn-${String(index)}`, exchange.person, exchange.bot, request);
    const [person, bot] = PLAIN[index % PLAIN.length];
    say(`talk-${String(index)}`, person, bot, null);
  });
  if (asked.length === 1)
    PLAIN.slice(1).forEach(([person, bot], index) => {
      say(`more-${String(index)}`, person, bot, null);
    });
  return rows;
}
