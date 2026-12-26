import type { ListedIncident } from "@traycer/protocol/persistence/epic/outside-conversation";
import type { ExternalEvent } from "@/components/chat/external-sender-label";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import type {
  PastEvents,
  WaitedEvents,
} from "@/components/chat/segments/past-events";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

export const INCIDENT: ExternalEvent = {
  title: "Checkout API error rate above 5%",
  url: "https://acme.pagerduty.com/incidents/Q1CHECKOUT",
  reference: "#27",
  facts: ["Incident triggered", "High", "checkout-api"],
  triggers: [{ bindingId: "trigger-1", line: "checkout-api · High urgency" }],
  batch: null,
};

/** The message a computer sends for an incident that happened at `at`. */
export function incidentMessage(
  index: number,
  at: number,
  event: ExternalEvent,
): ChatMessage {
  return {
    ...makeMessageAt(index, "user", at),
    externalMessage: {
      sender: { displayName: null, provider: "pagerduty" },
      replyable: false,
      late: false,
      occurredAt: at,
      event,
    },
  };
}

/** "Incident 28" of payments, that began at `at` and was resolved then, or is open. */
export function listedIncident(
  number: number,
  at: number,
  resolvedAt: number | null,
): ListedIncident {
  return {
    id: `Q${String(number)}`,
    title: `Incident ${String(number)}`,
    at,
    level: "High",
    place: "payments",
    url: `https://acme.pagerduty.com/incidents/Q${String(number)}`,
    reference: `#${String(number)}`,
    priority: null,
    state: { resolved: resolvedAt !== null, at: resolvedAt },
  };
}

/** What the bot reads of the incidents below, and nobody else. */
export const MISSED_TEXT =
  "Stands for incidents that could not reach you earlier.";

/** The message a computer sends at `at` for `count` incidents it couldn't tell in time. */
export function missedMessage(
  index: number,
  at: number,
  incidents: ReadonlyArray<ListedIncident>,
  count: number,
): ChatMessage {
  const times = incidents.map((incident) => incident.at);
  return {
    ...incidentMessage(index, at, {
      title: `${String(count)} incidents`,
      url: null,
      reference: null,
      facts: [],
      triggers: [],
      batch: {
        count,
        firstAt: Math.min(...times),
        lastAt: Math.max(...times),
      },
      incidents: [...incidents],
    }),
    structuredContent: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: MISSED_TEXT }] },
      ],
    },
  };
}

/** Three incidents of the days before `now`, newest first. */
export function recentIncidents(now: number): PastEvents {
  const daysAgo = (days: number, hour: number, minute: number) => {
    const day = new Date(now);
    return new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate() - days,
      hour,
      minute,
    ).getTime();
  };
  const incident = (id: string, title: string) => ({
    id,
    title,
    url: `https://acme.pagerduty.com/incidents/${id}`,
  });
  return {
    kind: "recent",
    provider: "pagerduty",
    events: [
      {
        ...incident("Q1RETRY", "Payments webhook retries"),
        at: daysAgo(1, 9, 40),
        level: "High",
        place: "payments",
      },
      {
        ...incident("Q2SEARCH", "Search latency above 2 s"),
        at: daysAgo(3, 16, 5),
        level: "Low",
        place: "search",
      },
      {
        ...incident("Q3SLOW", "Checkout API slow responses"),
        at: daysAgo(4, 11, 0),
        level: "High",
        place: "checkout-api",
      },
    ],
  };
}

/** What came in between 02:10 and 08:05 of the day `now` is on. */
export function waitedIncidents(now: number): WaitedEvents {
  const at = (hour: number, minute: number) =>
    new Date(now).setHours(hour, minute, 0, 0);
  const incident = (id: string, title: string, place: string) => ({
    id,
    title,
    place,
    url: `https://acme.pagerduty.com/incidents/${id}`,
  });
  return {
    kind: "waited",
    provider: "pagerduty",
    events: [
      {
        ...incident("Q4GATE", "Mobile gateway timeouts", "mobile-gateway"),
        at: at(2, 31),
        resolvedAt: at(2, 50),
      },
      {
        ...incident("Q5SEARCH", "Search latency above 2 s", "search"),
        at: at(4, 12),
        resolvedAt: at(4, 40),
      },
      {
        ...incident("Q6RETRY", "Payments webhook retries", "payments"),
        at: at(7, 48),
        resolvedAt: null,
      },
    ],
  };
}

/** The bot's call that lists `past`, as its row holds it. */
export function offerSegment(
  id: string,
  past: PastEvents | WaitedEvents,
): MessageSegment {
  return {
    ...sendTool(id, ""),
    toolName: "mcp__traycer_a2a__traycer_pagerduty_read",
    agentMessageSend: null,
    connectorLine: past,
  };
}
