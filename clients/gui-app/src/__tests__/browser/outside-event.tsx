import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ExternalUserMessage } from "@traycer/protocol/persistence/epic/messages";
import type { ListedIncident } from "@traycer/protocol/persistence/epic/outside-conversation";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { mountFixturePage } from "./chat-tree-fixture-session";
import { OutsideEventBot } from "./outside-event-bot";
import { SENTRY_ISSUES } from "./outside-service";
import { SavedConversation } from "./saved-conversation";
import {
  SAVED_CONVERSATION_VIEWER_ID,
  savedToolCall,
  savedTurn,
} from "./saved-conversation-messages";
import { SteppedConversation } from "./stepped-conversation";

/**
 * What a trigger brings into a chat, and what the bot says about it:
 * `?scene=worker` is a worker's chat, `?scene=incident` the bot's own,
 * `?scene=paused` that one with its trigger paused, `?scene=missed` several
 * events in one message, `?scene=busy-day` four issues answered one after
 * another, then a question of the person's. `?scene=reading` is a folded
 * issue and one with a long answer, and `window.__nextMessage()` brings each
 * message after it: an issue, its long answer, one more issue, then the
 * person's question. `?scene=asked` opens the same, and only the question comes.
 * `?scene=missed-incidents&open=1&resolved=2` is one message about so many of
 * PagerDuty's incidents.
 */

const BOT_NAME = "Incident triage";
const EVENT_ID = "event-1";
const TRIGGER_ID = "trigger-1";
const EVENT_TEXT =
  "Sentry issue CHECKOUT-42 was created in checkout-web. Read it before you answer.";

const ANSWER =
  "Carts with a removed coupon reach the summary page without a total. It started with today’s 14:20 release.";

const EVENT: ExternalUserMessage & {
  readonly event: NonNullable<ExternalUserMessage["event"]>;
} = {
  kind: "external",
  content: {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: EVENT_TEXT }] },
    ],
  },
  sender: { displayName: null, provider: "sentry" },
  replyable: false,
  late: false,
  event: {
    title: "TypeError: Cannot read properties of undefined (reading ‘total’)",
    url: "https://acme.sentry.io/issues/42",
    reference: "CHECKOUT-42",
    facts: ["Issue created", "Error", "checkout-web"],
    triggers: [
      {
        bindingId: TRIGGER_ID,
        line: "All projects · Issue created · All levels",
      },
    ],
    batch: null,
  },
};

function arrival(
  messageId: string,
  at: number,
  message: ExternalUserMessage,
): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "system" },
    message,
    timestamp: at,
    sessionAnchor: null,
  };
}

/** The bot's message to the person, on the issue `eventId` names or on none. */
function answer(
  turnId: string,
  at: number,
  eventId: string | null,
  message: string,
): Message {
  const turn = savedTurn(turnId, BOT_NAME, [
    savedToolCall(`reply-${turnId}`, "traycer_reply", at + 10, {
      detail: "Reply",
      stamps: {
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message,
          responseId: null,
          expectReply: false,
        },
        ...(eventId === null ? {} : { answersEvent: { messageId: eventId } }),
      },
    }),
  ]);
  return { ...turn, startedAt: at, timestamp: at };
}

const BUSY_DAY_ISSUES = [
  {
    reference: "API-118",
    title: "TimeoutError: The inventory service did not answer in 10 s",
    project: "api",
    answer: "The inventory service was restarting. It answers again.",
  },
  {
    reference: "CHECKOUT-42",
    title: EVENT.event.title,
    project: "checkout-web",
    answer: ANSWER,
  },
  {
    reference: "PAYMENTS-9",
    title: "CardError: The bank refused the card",
    project: "payments",
    answer: "Two cards were refused by their bank. Nothing to fix.",
  },
  {
    reference: "API-121",
    title: "RangeError: Invalid time value",
    project: "api",
    answer: "One old app version sends an empty date. The rest is unaffected.",
  },
];

const BUSY_DAY_AT = new Date(2026, 11, 25, 9, 10).getTime();

const PERSON_QUESTION: Message = {
  role: "user",
  messageId: "question",
  sender: { type: "user", userId: SAVED_CONVERSATION_VIEWER_ID },
  message: {
    kind: "user",
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Which of these is worst?" }],
        },
      ],
    },
    browserAnnotations: [],
  },
  timestamp: BUSY_DAY_AT + 3_600_000,
  sessionAnchor: null,
};

function issueArrival(index: number): Message {
  const { reference, title, project } = BUSY_DAY_ISSUES[index];
  return arrival(reference, BUSY_DAY_AT + index * 600_000, {
    ...EVENT,
    event: {
      ...EVENT.event,
      title,
      reference,
      facts: ["Issue created", "Error", project],
      triggers: [],
    },
  });
}

function issueAnswer(index: number, words: string): Message {
  const { reference } = BUSY_DAY_ISSUES[index];
  return answer(
    `turn-${reference}`,
    BUSY_DAY_AT + index * 600_000 + 60_000,
    reference,
    words,
  );
}

function longAnswer(index: number): Message {
  const { reference } = BUSY_DAY_ISSUES[index];
  return issueAnswer(
    index,
    Array.from(
      { length: 24 },
      (_, at) => `${reference}, paragraph ${String(at + 1)}. ${ANSWER}`,
    ).join("\n\n"),
  );
}

function busyDay(): Message[] {
  return [
    ...BUSY_DAY_ISSUES.flatMap(({ answer: words }, index) => [
      issueArrival(index),
      issueAnswer(index, words),
    ]),
    PERSON_QUESTION,
    answer(
      "turn-question",
      BUSY_DAY_AT + 3_660_000,
      null,
      "CHECKOUT-42. 96 people couldn’t pay today.",
    ),
  ];
}

const MISSED_ISSUES = [
  "CHECKOUT-42 · Fatal · TypeError: Cannot read properties of undefined https://acme.sentry.io/issues/42",
  "CHECKOUT-43 · Error · Payment was refused, see https://pay.example/help https://acme.sentry.io/issues/43",
  "CHECKOUT-44 · Error · Request timed out https://acme.sentry.io/issues/44",
  "CHECKOUT-45 · Warning · Slow query https://acme.sentry.io/issues/45",
];
const MISSED: ExternalUserMessage = {
  ...EVENT,
  content: {
    type: "doc",
    // One text with line breaks, as the computer writes it.
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: MISSED_ISSUES.join("\n") }],
      },
    ],
  },
  event: {
    title: "4 issues",
    url: null,
    reference: null,
    facts: [],
    triggers: [],
    batch: {
      count: 4,
      firstAt: new Date(2026, 11, 25, 9, 10).getTime(),
      lastAt: new Date(2026, 11, 25, 11, 40).getTime(),
    },
  },
};

const INCIDENT_ABOUT = [
  ["Payments webhook retries", "payments"],
  [
    "Checkout API error rate above 5% for more than ten minutes",
    "checkout-api",
  ],
  ["Session store connections refused", "session-store"],
  ["Search latency above 2 s", "search"],
  ["Mobile gateway timeouts", "mobile-gateway"],
] as const;

/** One message about incidents that began while PagerDuty's events didn't arrive. */
function missedIncidents(open: number, resolved: number): ExternalUserMessage {
  const firstAt = new Date().setHours(2, 31, 0, 0);
  const incidents = Array.from(
    { length: open + resolved },
    (_, index): ListedIncident => {
      const [title, place] = INCIDENT_ABOUT[index % INCIDENT_ABOUT.length];
      const at = firstAt + index * 47 * 60_000;
      const isResolved = index >= open;
      return {
        id: `Q${String(index)}`,
        title,
        at,
        level: "High",
        place,
        url: `https://acme.pagerduty.com/incidents/Q${String(index)}`,
        reference: `#${String(4211 + index)}`,
        priority: null,
        state: {
          resolved: isResolved,
          at: isResolved ? at + 19 * 60_000 : null,
        },
      };
    },
  );
  const count = String(incidents.length);
  return {
    ...EVENT,
    sender: { displayName: null, provider: "pagerduty" },
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: `${count} incidents that could not reach you earlier.`,
            },
          ],
        },
      ],
    },
    event: {
      title: `${count} incidents`,
      url: null,
      reference: null,
      facts: [],
      triggers: [],
      batch: {
        count: incidents.length,
        firstAt,
        lastAt: incidents[incidents.length - 1].at,
      },
      incidents,
    },
  };
}

function sceneMessages(scene: string | null): Message[] {
  switch (scene) {
    case "busy-day":
      return busyDay();
    case "missed":
      return [
        arrival(EVENT_ID, 1_000, MISSED),
        answer(
          "turn-1",
          1_010,
          EVENT_ID,
          "4 issues came in while Sentry was disconnected. 1 is fatal, so I’m starting with it.",
        ),
      ];
    case "missed-incidents":
      return [
        arrival(
          EVENT_ID,
          1_000,
          missedIncidents(
            Number(search.get("open")),
            Number(search.get("resolved")),
          ),
        ),
        answer(
          "turn-1",
          1_010,
          EVENT_ID,
          "PagerDuty is working again, and I read the incidents I missed.",
        ),
      ];
    default:
      return [
        arrival(EVENT_ID, 1_000, EVENT),
        answer(
          "turn-1",
          1_010,
          EVENT_ID,
          `${ANSWER}\n\nI can open a pull request that handles the empty total.`,
        ),
      ];
  }
}

/** What `?scene=reading` opens with, then each message still to come. */
const READING: ReadonlyArray<ReadonlyArray<Message>> = [
  [
    issueArrival(0),
    issueAnswer(0, BUSY_DAY_ISSUES[0].answer),
    issueArrival(1),
    longAnswer(1),
  ],
  [issueArrival(2)],
  [longAnswer(2)],
  [issueArrival(3)],
  [PERSON_QUESTION],
];

/** The scenes that open with their first step, the rest still to come. */
const STEPS: ReadonlyMap<
  string | null,
  ReadonlyArray<ReadonlyArray<Message>>
> = new Map([
  ["reading", READING],
  ["asked", [READING[0], [PERSON_QUESTION]]],
]);

const search = new URLSearchParams(window.location.search);
const scene = search.get("scene");
const steps = STEPS.get(scene);
const worker = scene === "worker";
mountFixturePage(() => (
  <OutsideEventBot
    service={SENTRY_ISSUES}
    bindingId={TRIGGER_ID}
    paused={scene === "paused"}
    added
  >
    {steps !== undefined ? (
      <SteppedConversation botName={BOT_NAME} steps={steps} />
    ) : (
      <SavedConversation
        botName={worker ? "Sentry triage" : BOT_NAME}
        kind={worker ? "agent" : "bot"}
        messages={sceneMessages(scene)}
        hidden={null}
      />
    )}
  </OutsideEventBot>
));
