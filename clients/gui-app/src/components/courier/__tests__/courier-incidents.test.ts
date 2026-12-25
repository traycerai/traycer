import { describe, expect, it } from "vitest";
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
import { courierClockLabel } from "@/components/courier/courier-time-label";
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

  it("says which of the incidents it names is resolved", () => {
    const at = STORM_AT + 18 * MINUTE;
    const [row] = joinIncidentsAcrossRows(
      [0, 1, 2, 3].map((index) =>
        incidentMessage(index, STORM_AT, {
          ...INCIDENT,
          ...(index === 1 ? { state: { resolved: true, at } } : {}),
        }),
      ),
      whole,
    );

    const open = `${courierClockLabel(STORM_AT)} · High · checkout-api`;
    expect(courierIncidentsOf(row)?.shown.map(({ facts }) => facts)).toEqual([
      open,
      `${courierClockLabel(STORM_AT)} · Resolved at ${courierClockLabel(at)} · High · checkout-api`,
      open,
    ]);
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
