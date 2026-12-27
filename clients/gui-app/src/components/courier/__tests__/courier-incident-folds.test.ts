import { describe, expect, it } from "vitest";
import type { ExternalMessageEvent } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  DAY_ONE,
  asListed,
  drawRun,
  eventRow,
  ownerRow,
  turn,
  words,
  type UserRow,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";

function incidentRow(
  id: string,
  at: number,
  batchCount: number,
  incidents: ExternalMessageEvent["incidents"],
): UserRow {
  const row = eventRow(id, at, {
    title: "Payment unavailable",
    reference: "INC-27",
  });
  if (row.message.kind !== "external" || row.message.event === undefined)
    throw new Error("expected an external event");
  return {
    ...row,
    message: {
      ...row.message,
      sender: { displayName: null, provider: "pagerduty" },
      event: {
        ...row.message.event,
        batch: { count: batchCount, open: 1, firstAt: at, lastAt: at },
        incidents,
      },
    },
  };
}

function listed(
  id: string,
  at: number,
  resolved: boolean,
): NonNullable<ExternalMessageEvent["incidents"]>[number] {
  return {
    id,
    title: `Incident ${id}`,
    at,
    level: null,
    place: null,
    url: null,
    reference: id,
    priority: null,
    state: { resolved, at },
  };
}

function draw(messages: ReadonlyArray<Message>) {
  return drawRun(messages, { events: [], activeTurn: null }, [], asListed);
}

describe("incident activity grouping", () => {
  it("deduplicates repeated incidents and takes the latest service-time state", () => {
    const first = incidentRow("batch-first", DAY_ONE, 2, [
      listed("Q27", DAY_ONE, false),
      listed("Q28", DAY_ONE + 1, false),
    ]);
    const repeat = incidentRow("batch-repeat", DAY_ONE + 5, 1, [
      listed("Q28", DAY_ONE + 5, true),
    ]);

    expect([...draw([first, repeat]).lines.values()]).toMatchObject([
      { count: 2, counts: ["2 incidents", "1 resolved"] },
    ]);
  });

  it("omits a resolution total when a batch has incidents outside the listed sample", () => {
    const batch = incidentRow("large-batch", DAY_ONE, 150, [
      listed("Q27", DAY_ONE, true),
    ]);

    expect([...draw([batch]).lines.values()]).toMatchObject([
      { count: 150, counts: ["150 incidents"] },
    ]);
  });

  it("keeps a person boundary between incident activity intervals", () => {
    const first = incidentRow("first", DAY_ONE, 1, [
      listed("Q27", DAY_ONE, false),
    ]);
    const second = incidentRow("second", DAY_ONE + 3, 1, [
      listed("Q27", DAY_ONE + 3, true),
    ]);
    const drawn = draw([first, ownerRow("person", DAY_ONE + 2), second]);

    expect(
      [...drawn.lines.values()].map(({ count, counts }) => ({ count, counts })),
    ).toEqual([
      { count: 1, counts: ["1 incident"] },
      { count: 1, counts: ["1 incident", "1 resolved"] },
    ]);
  });

  it("keeps a bot note in the same interval without adding an arrival", () => {
    const incident = incidentRow("one", DAY_ONE, 1, [
      listed("Q27", DAY_ONE, false),
    ]);
    const drawn = draw([
      incident,
      turn("note", DAY_ONE + 1, [words("status-note", DAY_ONE + 1, "one")]),
    ]);

    expect([...drawn.lines.values()].map(({ count }) => count)).toEqual([1]);
  });
});
