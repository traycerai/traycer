import { describe, expect, it } from "vitest";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "../build-skeleton";
import { focusedRowClasses } from "../focused-classes";
import {
  planAssistantTurnRows,
  projectTranscriptRows,
} from "../row-projection";
import { outsideBlockRows, outsideTurnInputs } from "../outside-activity";
import { messageSchema } from "../../epic/messages";
import {
  EXTERNAL_MESSAGE,
  externalRow,
  STAMPS,
} from "../../../host/agent/gui/__tests__/outside-conversations-fixtures";
import {
  RowFoldStore,
  type RowFoldChangeInput,
} from "./support/row-fold-store";
import {
  approval,
  assistantTurn,
  assistantTurnWith,
  eventOf,
  PERSON_SENDER,
  planBlock,
  sendToPerson,
  steer,
  text,
  toolCall,
  userMessage,
} from "./support/focused-records";

const { note: _note, event: _event, ...arrival } = EXTERNAL_MESSAGE;
const incoming = messageSchema.parse({ ...externalRow(arrival), timestamp: 0 });
const person = userMessage("human", PERSON_SENDER, { type: "doc" });
const started = eventOf("turn.started", {
  turnId: "turn",
  messageId: incoming.messageId,
});
const initial = {
  upserts: [incoming],
  events: [started],
  removes: [],
  activeTurnId: "turn",
};
const settled = { upserts: [], events: [], removes: [], activeTurnId: null };
const skippable = sendToPerson({ reading: "skippable" });
const humanSteer = steer({
  messageId: person.messageId,
  sender: PERSON_SENDER,
});

function post(
  blockId: string,
  status: "posted" | "checking",
  timestamp: number,
) {
  return toolCall({
    blockId,
    toolName: "traycer_post",
    startedAt: Math.min(timestamp, 86_399_999),
    timestamp,
    connectorPost: { ...STAMPS.connectorPost, status, cause: null },
  });
}

function apply(store: RowFoldStore, change: RowFoldChangeInput) {
  const result = store.apply(change);
  expect(store.declines).toEqual([]);
  const input = store.projectionInput();
  expect(store.skeletonSorted()).toEqual(
    buildRowSkeleton(input, transcriptPreviewProjection, null),
  );
  return result;
}

describe("outside activity through the production skeleton builder", () => {
  it("ends an outside run at a browser card before the body loads", () => {
    const store = new RowFoldStore("chat");
    apply(store, initial);
    const card = text({
      blockId: "browser",
      text: "Browser · Primary",
      browserSession: {
        hostId: "studio",
        sessionId: "trail",
        tabId: "map",
        profile: "primary",
      },
    });
    apply(store, {
      ...settled,
      upserts: [assistantTurn([card], "turn")],
      events: [eventOf("turn.completed", { eventId: "done", turnId: "turn" })],
    });
    expect(store.skeletonSorted().map((row) => row.outside?.kind)).toEqual([
      "arrival",
      "end",
    ]);
  });

  it.each(["running", "completed"])(
    "leaves an empty %s turn out of outside activity",
    (state) => {
      const store = new RowFoldStore("chat");
      apply(store, initial);
      apply(store, {
        ...settled,
        upserts: [assistantTurn([], "turn")],
        activeTurnId: state === "running" ? "turn" : null,
        events:
          state === "running"
            ? []
            : [eventOf("turn.completed", { eventId: "done", turnId: "turn" })],
      });
      const rows = store.skeletonSorted();
      expect(rows.map((row) => row.outside?.kind)).toEqual([
        "arrival",
        undefined,
      ]);
    },
  );

  it("keeps untimed prose on the turn's day when it completes after midnight", () => {
    const store = new RowFoldStore("chat");
    const midnight = 86_400_000;
    const startedAt = midnight - 5_000;
    const timestamp = midnight + 1_000;
    apply(store, {
      ...initial,
      upserts: [{ ...incoming, timestamp: midnight - 10_000 }],
      events: [{ ...started, timestamp: startedAt }],
    });
    const turn = assistantTurnWith([text({ timestamp })], "turn", {
      startedAt,
      timestamp,
    });
    apply(store, { ...settled, upserts: [turn] });
    expect(store.skeletonSorted()[1].outside).toMatchObject({
      kind: "work",
      at: startedAt,
    });
  });

  it("keeps a post when a later turn reuses its block id", () => {
    const store = new RowFoldStore("chat");
    const first = assistantTurn([post("block", "posted", 1)], "first");
    apply(store, { ...settled, upserts: [first] });
    const later = assistantTurnWith([text({ blockId: "block" })], "later", {
      startedAt: 21,
      timestamp: 30,
    });
    apply(store, { ...settled, upserts: [later] });
    expect(store.skeletonSorted()[0].outside).toMatchObject({
      kind: "work",
      posts: [{ blockId: "block", status: "posted" }],
    });
  });

  it.each([
    { starter: person, expected: "none" },
    { starter: incoming, expected: "pending" },
  ])(
    "lists a lone waiting approval as $expected for a $starter.message.kind starter",
    ({ starter, expected }) => {
      const store = new RowFoldStore("chat");
      apply(store, {
        ...initial,
        upserts: [starter],
        events: [{ ...started, messageId: starter.messageId }],
      });
      apply(store, {
        ...initial,
        upserts: [assistantTurn([approval({ status: "streaming" })], "turn")],
        events: [],
      });
      const input = store.projectionInput();
      const { classes } = focusedRowClasses(
        projectTranscriptRows(input),
        input.messages,
        input.events,
        null,
      );
      expect(classes).toEqual(["drawn", expected]);
    },
  );

  it("keeps a post, approval and another post in a mixed slice after separate arrival, start and response commits", () => {
    const store = new RowFoldStore("chat");
    apply(store, { ...settled, upserts: [incoming] });
    apply(store, { ...initial, upserts: [] });
    const turn = assistantTurn(
      [post("before", "posted", 1), approval({}), post("after", "posted", 2)],
      "turn",
    );
    const result = apply(store, { ...settled, upserts: [turn] });
    expect(result.continued).toBe(true);
    expect(store.skeletonSorted().map((row) => row.outside)).toEqual([
      expect.objectContaining({ kind: "arrival", activity: "ended" }),
      { kind: "mixed", outsideOnly: true, target: incoming.messageId },
    ]);
    const input = store.projectionInput();
    const focused = focusedRowClasses(
      projectTranscriptRows(input),
      input.messages,
      input.events,
      null,
    );
    expect(focused.checked.get("turn")).toMatchObject({ outside: true });
  });

  it("changes only the checking post on late confirmation and keeps its start date", () => {
    const store = new RowFoldStore("chat");
    apply(store, initial);
    const states: readonly ("checking" | "posted")[] = ["checking", "posted"];
    for (const status of states) {
      const block = post(
        "late",
        status,
        status === "checking" ? 86_399_999 : 86_400_002,
      );
      const result = apply(store, {
        ...settled,
        upserts: [assistantTurn([block], "turn")],
      });
      expect(result.touchedUnitKeys).toHaveLength(1);
      const rows = store.skeletonSorted();
      expect(rows.at(-1)?.outside).toMatchObject({
        kind: "work",
        posts: [
          {
            blockId: "late",
            status,
            at: 86_399_999,
            answers: incoming.messageId,
          },
        ],
      });
    }
  });

  it.each([true, false])(
    "requires the body only for a distinct stamped reply beside a post (reply first: %s)",
    (first) => {
      const store = new RowFoldStore("chat");
      apply(store, initial);
      const sent = {
        ...post("sent", "posted", 12),
        answersEvent: { messageId: "other" },
      };
      const note = sendToPerson({
        blockId: "note",
        reading: "skippable",
        timestamp: 12,
      });
      const update = (block: typeof note) => {
        apply(store, {
          ...settled,
          upserts: [
            assistantTurn(first ? [block, sent] : [sent, block], "turn"),
          ],
        });
        return store.skeletonSorted().at(-1)?.outside?.kind;
      };
      expect(update(note)).toBe("work");
      expect(
        update({ ...note, answersEvent: { messageId: incoming.messageId } }),
      ).toBe("mixed");
      expect(update(toolCall({ blockId: "tool", timestamp: 12 }))).toBe("work");
      expect(update(text({ blockId: "draft", timestamp: 12 }))).toBe("work");
    },
  );

  it("keeps a stopped turn's controls visible beside its folded work", () => {
    const store = new RowFoldStore("chat");
    apply(store, initial);
    apply(store, { ...settled, upserts: [assistantTurn([text({})], "turn")] });
    apply(store, {
      ...settled,
      events: [
        eventOf("turn.stopped", {
          eventId: "stop",
          turnId: "turn",
          messageId: incoming.messageId,
        }),
      ],
    });
    expect(store.skeletonSorted().at(-1)?.outside?.kind).toBe("mixed");
  });

  it("a person's steer changes the reading rule only for later replies", () => {
    const store = new RowFoldStore("chat");
    apply(store, initial);
    const turn = assistantTurn(
      [skippable, humanSteer, sendToPerson({ reading: "skippable" })],
      "turn",
    );
    apply(store, { ...settled, upserts: [person, turn] });
    expect(store.skeletonSorted().map((row) => row.outside?.kind)).toEqual([
      "arrival",
      "work",
      undefined,
      "end",
    ]);
  });

  it("needs no outside rows for a local child moved across a person's steer", () => {
    const store = new RowFoldStore("chat");
    const first = userMessage("first", PERSON_SENDER, { type: "doc" });
    apply(store, {
      ...initial,
      upserts: [first],
      events: [eventOf("turn.started", { turnId: "turn", messageId: "first" })],
    });
    const turn = assistantTurn(
      [
        toolCall({ blockId: "parent" }),
        humanSteer,
        text({ blockId: "child", parentBlockId: "parent" }),
      ],
      "turn",
    );
    apply(store, { ...settled, upserts: [person, turn] });
    const sends = Array.from({ length: 100 }, (_, i) =>
      assistantTurnWith(
        [sendToPerson({ blockId: `send-${i}` })],
        `local-${i}`,
        {
          startedAt: 20 + i,
          timestamp: 20 + i,
        },
      ),
    );
    apply(store, { ...settled, upserts: sends });
    const rows = store.skeletonSorted();
    expect(rows).toHaveLength(104);
    expect(rows.filter((row) => row.outside?.kind === "mixed")).toEqual([]);
  });

  it("leaves a reply homed under an earlier card on the person's side of the steer", () => {
    const store = new RowFoldStore("chat");
    apply(store, initial);
    const turn = assistantTurnWith(
      [
        post("parent", "posted", 1),
        humanSteer,
        sendToPerson({
          blockId: "child",
          parentBlockId: "parent",
          reading: "skippable",
        }),
      ],
      "turn",
      {},
    );
    apply(store, { ...settled, upserts: [person, turn] });
    const rows = store.skeletonSorted();
    expect(rows[1].outside).toMatchObject({ kind: "mixed", outsideOnly: true });
    expect(rows[3].outside).toMatchObject({
      kind: "mixed",
      outsideOnly: false,
    });
    const plan = planAssistantTurnRows(turn.blocks);
    const origins = outsideBlockRows("turn", turn.blocks, plan);
    expect(origins.get("child")).toBe(rows[3].rowId);
    expect(
      outsideTurnInputs(
        incoming.messageId,
        turn.blocks,
        new Map([
          [incoming.messageId, incoming],
          [person.messageId, person],
        ]),
        plan,
      ).get(1),
    ).toEqual({ outsideOnly: false });
  });

  it("keeps a ready plan visible and a service outage cannot qualify a reply for folding", () => {
    const store = new RowFoldStore("chat");
    apply(store, initial);
    apply(store, {
      ...settled,
      upserts: [assistantTurn([planBlock({})], "turn")],
    });
    expect(store.skeletonSorted().at(-1)?.outside).toEqual({ kind: "end" });
    const missed = messageSchema.parse({
      ...externalRow({ ...arrival, note: { kind: "missed", from: 1, to: 4 } }),
      timestamp: 0,
    });
    apply(store, {
      ...settled,
      upserts: [missed, assistantTurn([skippable], "turn")],
    });
    expect(store.skeletonSorted().map((row) => row.outside)).toEqual([
      { kind: "end" },
      { kind: "end" },
    ]);
  });
});
