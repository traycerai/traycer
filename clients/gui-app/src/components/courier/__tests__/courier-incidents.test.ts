import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  INCIDENT,
  incidentMessage,
} from "@/components/chat/__tests__/incident-fixtures";
import { drawnChatBlock } from "@/components/chat/chat-messages-scroll-helpers";
import { externalEventName } from "@/components/chat/external-sender-label";
import {
  courierIncidentsOf,
  joinIncidentsAcrossRows,
} from "@/components/courier/courier-incidents";
import { foldOutsideExchanges } from "@/components/courier/courier-outside-folds";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

const MINUTE = 60_000;
const STORM_AT = new Date(2026, 11, 25, 14, 22).getTime();

/** New incidents `minutes` after the first, numbered from `from`. */
function incidentsAt(
  from: number,
  minutes: ReadonlyArray<number>,
): ReadonlyArray<ChatMessage> {
  return minutes.map((minute, index) =>
    incidentMessage(from + index, STORM_AT + minute * MINUTE, {
      ...INCIDENT,
      title: `Incident ${String(from + index)}`,
    }),
  );
}

const whole = () => true;

describe("joinIncidentsAcrossRows", () => {
  it("draws twelve incidents of a few minutes as one card, on the first one's row", () => {
    const rows = joinIncidentsAcrossRows(
      incidentsAt(1, [0, 0, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4]),
      whole,
    );

    expect(rows.map((row) => row.id)).toEqual(["message-1"]);
    const card = courierIncidentsOf(rows[0]);
    expect(card?.shown.map(({ title, facts }) => [title, facts])).toEqual([
      ["Incident 1", `${courierClockLabel(STORM_AT)} · High · checkout-api`],
      ["Incident 2", `${courierClockLabel(STORM_AT)} · High · checkout-api`],
      [
        "Incident 3",
        `${courierClockLabel(STORM_AT + MINUTE)} · High · checkout-api`,
      ],
    ]);
    expect(card?.more).toBe(
      `9 more incidents, ${courierClockLabel(STORM_AT + MINUTE)} to ${courierClockLabel(STORM_AT + 4 * MINUTE)}`,
    );
  });

  it("takes a jump to an incident it only counts to the card", () => {
    const rows = joinIncidentsAcrossRows(
      incidentsAt(1, [0, 1, 2, 3, 4]),
      whole,
    );

    expect(
      drawnChatBlock(rows, { messageId: "message-5", blockId: null }),
    ).toEqual({ messageId: "message-1", blockId: null });
  });

  it("counts a fourth one on its own", () => {
    const [row] = joinIncidentsAcrossRows(incidentsAt(1, [0, 0, 1, 2]), whole);

    expect(courierIncidentsOf(row)?.more).toBe(
      `1 more incident, ${courierClockLabel(STORM_AT + 2 * MINUTE)}`,
    );
  });

  it.each([
    { services: ["search", "search", "search", "search"], service: "search" },
    { services: ["search", "payments", "search", "search"], service: null },
  ])(
    "is of the service $service when they are of $services",
    ({ services, service }) => {
      const [row] = joinIncidentsAcrossRows(
        services.map((name, index) =>
          incidentMessage(index + 1, STORM_AT + index * MINUTE, {
            ...INCIDENT,
            facts: ["Incident triggered", "High", name],
          }),
        ),
        whole,
      );

      expect(courierIncidentsOf(row)?.service).toBe(service);
    },
  );

  it("leaves three as three cards", () => {
    const rows = incidentsAt(1, [0, 0, 1]);

    expect(joinIncidentsAcrossRows(rows, whole)).toBe(rows);
  });

  const early = incidentsAt(1, [0, 1]);
  const late = incidentsAt(3, [2, 3]);
  const resolved = incidentMessage(9, STORM_AT + 2 * MINUTE, {
    ...INCIDENT,
    facts: ["Incident resolved", "High", "checkout-api"],
  });

  it.each([
    {
      name: "a longer pause",
      rows: [...early, ...incidentsAt(3, [20, 21])],
      adjacent: whole,
    },
    {
      name: "midnight",
      // 23:58 to 00:01.
      rows: incidentsAt(1, [576, 577, 578, 579]),
      adjacent: whole,
    },
    {
      name: "another event",
      rows: [...early, resolved, ...late],
      adjacent: whole,
    },
    {
      name: "rows that are not loaded",
      rows: [...early, ...late],
      adjacent: (earlier: ChatMessage) => earlier !== early[1],
    },
  ])("joins nothing across $name", ({ rows, adjacent }) => {
    expect(joinIncidentsAcrossRows(rows, adjacent)).toBe(rows);
  });

  it("holds the card's row while the same incidents make it, and draws it anew for one more", () => {
    const rows = incidentsAt(1, [0, 1, 2, 3, 4]);
    const [held] = joinIncidentsAcrossRows(rows, whole);

    expect(joinIncidentsAcrossRows([...rows], whole)[0]).toBe(held);
    const [grown] = joinIncidentsAcrossRows(
      [...rows, ...incidentsAt(6, [5])],
      whole,
    );
    expect(grown.segments).not.toBe(held.segments);
    expect(courierIncidentsOf(grown)?.more).toMatch(/^3 more incidents, /);
  });
});

/** `messages`, the first `ended` of them done with. */
function endedFirst(
  messages: ReadonlyArray<ChatMessage>,
  ended: number,
): ReadonlyArray<ChatMessage> {
  return messages.map((message, index) =>
    index < ended && message.externalMessage !== undefined
      ? {
          ...message,
          externalMessage: { ...message.externalMessage, ended: true },
        }
      : message,
  );
}

/** The incidents and the bot's work on the second, as the list folds them. */
function folded(ended: number) {
  const work: ChatMessage = {
    ...makeMessageAt(9, "assistant", STORM_AT + 5 * MINUTE),
    id: "assistant:work",
    segments: [
      {
        ...sendTool("look", "Looking."),
        answersEvent: { messageId: "message-2" },
      },
    ],
  };
  return foldedRows([...endedFirst(incidentsAt(1, [0, 1, 2, 3]), ended), work]);
}

function foldedRows(messages: ReadonlyArray<ChatMessage>) {
  const joined = joinIncidentsAcrossRows(messages, whole);
  return foldOutsideExchanges({
    rows: transcriptListRows({
      window: null,
      rendered: joined,
      projected: joined,
      splitLongTurns: false,
      oldHistory: null,
    }),
    turnEvents: outsideTurnEvents(messages),
    waitingEvents: new Set(),
    openEvents: new Set(),
    closedEvents: new Set(),
    before: null,
    isOnScreen: () => false,
    followsEnd: true,
  }).rows;
}

describe("what an incident is called", () => {
  it.each([
    { facts: ["Incident resolved", "Low", "search"], name: "search" },
    { facts: ["Incident resolved", "search"], name: "search" },
    { facts: ["Incident resolved", "High"], name: "#27" },
    { facts: ["Incident resolved"], name: "#27" },
  ])("is $name with the facts $facts", ({ facts, name }) => {
    expect(
      externalEventName(
        { displayName: null, provider: "pagerduty" },
        { ...INCIDENT, facts },
      ),
    ).toBe(`PagerDuty · ${name}`);
  });
});

describe("an incident the bot answered, with a newer one after it", () => {
  const answer: ChatMessage = {
    ...makeMessageAt(8, "assistant", STORM_AT + MINUTE),
    id: "assistant:answer",
    segments: [
      {
        ...sendTool("answer", "On it."),
        answersEvent: { messageId: "message-1" },
      },
    ],
  };
  const newer = incidentsAt(2, [30]);

  it("stays in full while it is open", () => {
    expect(
      foldedRows([...incidentsAt(1, [0]), answer, ...newer]).map(
        (row) => row.kind === "hydrated" && row.outsideFold,
      ),
    ).toEqual([undefined, undefined, undefined]);
  });

  it("folds once it is finished, named by the service", () => {
    const rows = foldedRows([
      ...endedFirst(incidentsAt(1, [0]), 1),
      answer,
      ...newer,
    ]);

    expect(rows).toHaveLength(2);
    expect(
      rows[0].kind === "hydrated" && rows[0].outsideFold?.head?.label,
    ).toBe("PagerDuty · checkout-api");
  });
});

describe("a card of many incidents and its fold", () => {
  it("stays in full while only the first of four has ended", () => {
    const [card] = joinIncidentsAcrossRows(
      endedFirst(incidentsAt(1, [0, 1, 2, 3]), 1),
      whole,
    );

    expect(card.externalMessage?.ended).toBeUndefined();
    expect(
      folded(1).map((row) => row.kind === "hydrated" && row.outsideFold),
    ).toEqual([undefined, undefined]);
  });

  it("folds once all four have ended, with the bot's work, and counts four", () => {
    const rows = folded(4);

    expect(rows).toHaveLength(1);
    expect(
      rows[0].kind === "hydrated" && rows[0].outsideFold?.head?.count,
    ).toBe(4);
  });
});
