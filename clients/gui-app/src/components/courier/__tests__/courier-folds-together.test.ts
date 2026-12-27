import { describe, expect, it } from "vitest";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  DAY_ONE,
  agentRow,
  asListed,
  call,
  drawWorker,
  drawRun,
  eventRow,
  outsideRow,
  ownerRow,
  post,
  reply,
  priya,
  turn,
  type Drawn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  alert,
  steer,
  requestRow,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import { foldOutsideActivity } from "@/components/courier/courier-outside-folds";
import { outsideTurnEvents } from "@/components/courier/outside-events";

function drawWithEndFact(source: Drawn, entry: RowSkeletonEntry) {
  const rows = source.listed.map((row, ordinal) =>
    row.kind === "hydrated" ? { ...row, ordinal } : row,
  );
  return foldOutsideActivity({
    rows,
    turnEvents: outsideTurnEvents(source.rendered),
    skeleton: [{ ...entry, outside: { kind: "end" } }],
    opened: new Set(),
  });
}

describe("mixed connector activity intervals", () => {
  it("groups three services together while retaining a conversation per message identity", () => {
    const drawn = drawRun(
      [
        outsideRow(priya("slack-1", DAY_ONE)),
        outsideRow(priya("slack-2", DAY_ONE + 1)),
        eventRow("sentry-1", DAY_ONE + 2, {
          title: "Checkout",
          reference: "CHECKOUT-42",
        }),
        requestRow(alert("webhook-1", DAY_ONE + 3, "Disk")),
      ],
      { events: [], activeTurn: null },
      [],
      asListed,
    );
    const line = [...drawn.lines.values()][0];

    expect(line.count).toBe(4);
    expect(line.providers).toHaveLength(3);
    expect(line.conversations).toHaveLength(4);
  });

  it("starts a new interval at each person message and keeps repeated writer and title separate", () => {
    const drawn = drawRun(
      [
        outsideRow(priya("before-1", DAY_ONE)),
        outsideRow(priya("before-2", DAY_ONE + 1)),
        ownerRow("person-1", DAY_ONE + 2),
        outsideRow(priya("after-1", DAY_ONE + 3)),
        outsideRow(priya("after-2", DAY_ONE + 4)),
        ownerRow("person-2", DAY_ONE + 5),
      ],
      { events: [], activeTurn: null },
      [],
      asListed,
    );

    expect(
      [...drawn.lines.values()].map(({ count, conversations }) => ({
        count,
        conversations: conversations.length,
      })),
    ).toEqual([
      { count: 2, conversations: 2 },
      { count: 2, conversations: 2 },
    ]);
  });

  it("keeps quiet non-activity rows at their original position inside an interval", () => {
    const drawn = drawWorker(
      [
        outsideRow(priya("first", DAY_ONE)),
        turn("quiet-local-row", DAY_ONE + 1, [call("quiet-tool", DAY_ONE + 1)]),
        eventRow("sentry", DAY_ONE + 2, {
          title: "Checkout",
          reference: "CHECKOUT-42",
        }),
      ],
      [],
    );

    expect([...drawn.lines.values()]).toHaveLength(1);
    expect([...drawn.lines.values()][0].count).toBe(2);
    const quiet = drawn.listed.find(
      (row) =>
        row.kind === "hydrated" &&
        row.model.segments.some(
          (segment) => segment.kind === "tool" && segment.id === "quiet-tool",
        ),
    );
    if (!quiet || quiet.kind !== "hydrated")
      throw new Error("expected the quiet assistant row");
    expect(drawn.rows.some((row) => row.key === quiet.key)).toBe(true);
  });

  it("counts and targets each helper post without taking its other work out of the card", () => {
    const nested = {
      ...post("nested-post", DAY_ONE + 3, "ask", {
        status: "failed",
        cause: "no_answer",
        dismissed: false,
      }),
      parentBlockId: "helper",
    };
    const drawn = drawWorker(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("worker", DAY_ONE + 1, [
          call("helper", DAY_ONE + 1),
          { ...call("check", DAY_ONE + 2), parentBlockId: "helper" },
          nested,
        ]),
      ],
      [],
    );
    const [line] = drawn.lines.values();
    expect(line.counts).toEqual(["1 message", "1 not sent"]);
    expect(drawn.targets.get(nested.blockId)).toMatchObject({
      line: line.id,
      conversation: drawn.targets.get("ask")?.conversation,
    });
    const visible = drawn.rows.flatMap((row) =>
      row.kind === "hydrated" ? row.model.segments : [],
    );
    expect(visible).toMatchObject([
      { id: "helper", kind: "subagent", children: [{ id: "check" }] },
    ]);
  });

  it("keeps a helper send visible after a person steers while the original arrival is cold", () => {
    const drawn = drawWorker(
      [
        turn("worker", DAY_ONE, [
          call("helper", DAY_ONE),
          steer("redirect", DAY_ONE + 1),
          {
            ...reply("after-person", DAY_ONE + 2, null),
            reading: "skippable",
            parentBlockId: "helper",
          },
        ]),
        ownerRow("redirect", DAY_ONE + 1),
      ],
      [],
    );
    const rows = drawn.listed.map((row, ordinal) =>
      row.kind === "hydrated" ? { ...row, ordinal } : row,
    );
    const parent = rows.find(
      (row) =>
        row.kind === "hydrated" &&
        row.model.segments.some((segment) => segment.id === "helper"),
    );
    if (!parent || parent.kind !== "hydrated")
      throw new Error("expected a helper card");
    const [base] = buildRowSkeleton(
      {
        messages: [outsideRow(priya("cold", DAY_ONE - 1))],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      transcriptPreviewProjection,
      null,
    );
    const skeleton: RowSkeletonEntry[] = rows.map((row) => ({
      ...base,
      rowId: row.key,
      outside: { kind: "mixed", outsideOnly: row.key === parent.key },
    }));
    const folded = foldOutsideActivity({
      rows,
      skeleton,
      turnEvents: new Map(),
      opened: new Set(),
    });
    expect(folded.targets.has("helper")).toBe(true);
    expect(
      folded.rows.flatMap((row) =>
        row.kind === "hydrated"
          ? row.model.segments.map((segment) => segment.id)
          : [],
      ),
    ).toContain("after-person");
  });

  it("keeps a worker's parent message visible without ending outside activity", () => {
    const drawn = drawWorker(
      [
        outsideRow(priya("first", DAY_ONE)),
        agentRow("parent-message", DAY_ONE + 1),
        outsideRow(priya("second", DAY_ONE + 2)),
      ],
      [],
    );

    expect([...drawn.lines.values()]).toMatchObject([{ count: 2 }]);
    const parent = drawn.listed.find(
      (row) => row.kind === "hydrated" && row.model.agentSenderInfo !== null,
    );
    if (!parent || parent.kind !== "hydrated")
      throw new Error("expected the worker parent row");
    expect(drawn.rows.some((row) => row.key === parent.key)).toBe(true);
  });

  it("groups loaded rows on an older host and leaves counts out across a missing skeleton row", () => {
    const drawn = drawRun(
      [outsideRow(priya("known-arrival", DAY_ONE))],
      { events: [], activeTurn: null },
      [],
      (rows) => [
        ...rows,
        {
          kind: "placeholder",
          key: "not-in-skeleton",
          ordinal: 1,
          entry: null,
          provenance: "index",
        },
      ],
    );

    expect([...drawn.lines.values()]).toMatchObject([
      { complete: false, count: 1, counts: [] },
    ]);
  });

  it("honors an explicit end fact over a loaded event row", () => {
    const event = eventRow("explicit-end", DAY_ONE, {
      title: "Checkout",
      reference: "CHECKOUT-42",
    });
    const source = drawRun(
      [event],
      { events: [], activeTurn: null },
      [],
      asListed,
    );
    const [entry] = buildRowSkeleton(
      { messages: [event], events: [], activeTurnId: null, chatId: "chat-1" },
      transcriptPreviewProjection,
      null,
    );

    const folded = drawWithEndFact(source, entry);

    expect(folded.lines.size).toBe(0);
  });
});
