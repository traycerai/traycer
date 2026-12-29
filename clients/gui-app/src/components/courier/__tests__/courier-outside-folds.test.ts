import { runningTurn } from "@/stores/chats/__tests__/windowed-session-fixtures";
import { unpostedOutsideTexts } from "../outside-events";
import { renderHook } from "@testing-library/react";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import { projectActivityTranscript } from "../courier-transcript-projection";
import { rowSkeletonEntrySchemaV172 } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  sliceTranscriptTail,
  buildTranscriptRecordLookup,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { openingScreenOrdinals } from "@/stores/chats/opening-screen";
import { describe, expect, it } from "vitest";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  createActivityProjection,
  foldOutsideActivity,
} from "../courier-outside-folds";
import {
  DAY_ONE,
  DAY_TWO,
  DISPLAY,
  renderedInput,
  asListed,
  call,
  drawRun,
  eventRow,
  outsideRow,
  ownerRow,
  post,
  posted,
  priya,
  reply,
  turn,
  words,
  type Drawn,
  type ContentBlock,
  type Outside,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  previewConversations,
  type ActivityLine,
} from "@/components/courier/outside-activity";
import {
  event,
  steer,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import { stampOf } from "@/stores/chats/__tests__/request-test-support";
import {
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { windowOf } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { courierRowView } from "@/components/chat/use-chat-drawing";
import { NO_WORKER_SKILL_CHANGES } from "@/components/chat/worker-skill-changes";
import { NO_EXCHANGE_PEERS } from "../courier-bot-exchanges";
import { createCourierOmittedRowMemory } from "../courier-omitted-row-memory";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { conversationId } from "@/components/courier/outside-fold-open";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { formatCount } from "@/lib/format-count";

function draw(messages: ReadonlyArray<Message>): Drawn {
  return drawRun(messages, { events: [], activeTurn: null }, [], asListed);
}

function drawOpened(
  messages: ReadonlyArray<Message>,
  opened: ReadonlyArray<string>,
): Drawn {
  return drawRun(messages, { events: [], activeTurn: null }, opened, asListed);
}

function drawInterrupted(
  messages: ReadonlyArray<Message>,
  turnId: string,
): Drawn {
  return drawRun(
    messages,
    {
      events: [
        event("turn.started", turnId, "ask", DAY_ONE + 1),
        event("turn.stopped", turnId, null, DAY_ONE + 2),
      ],
      activeTurn: null,
    },
    [],
    asListed,
  );
}

function lines(drawn: Drawn) {
  return [...drawn.lines.values()];
}

function lineAt(drawn: Drawn, index: number): ActivityLine {
  const line = lines(drawn).at(index);
  if (line === undefined) throw new Error("expected an activity line");
  return line;
}

function providerMessage(
  input: Outside,
  provider: string,
  placeId: string,
  name: string,
): Outside {
  return { ...input, provider, place: { ...input.place, id: placeId, name } };
}

function coldRows(skeleton: readonly RowSkeletonEntry[]) {
  return transcriptListRows({
    window: windowOf({
      rowCount: skeleton.length,
      skeleton,
      skeletonComplete: true,
      invalidated: false,
      spans: [],
    }),
    rendered: [],
    projected: [],
    splitLongTurns: true,
    oldHistory: null,
  });
}

function summaries(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyArray<string> {
  return rows.map((row) => (row.kind === "hydrated" ? row.model.id : row.kind));
}

describe("outside activity intervals", () => {
  const midnight = new Date(2026, 11, 12).getTime();
  const before = midnight - 5_000;
  const after = midnight + 500;
  const reasoning: ContentBlock = {
    type: "reasoning",
    blockId: "thought",
    content: "worked",
    status: "completed",
    startedAt: midnight + 600,
    timestamp: midnight + 700,
  };
  const read = call("read", midnight + 1_000);
  const postAfterMidnight = posted(
    "sent",
    midnight + 1_000,
    "another-question",
  );

  it.each([
    {
      part: "untimed words",
      start: before,
      blocks: [words("words", midnight + 1_000, null)],
      focused: 1,
      worker: 1,
    },
    {
      part: "unposted words",
      start: after,
      blocks: [words("words", midnight + 1_000, null)],
      focused: 2,
      worker: 2,
    },
    {
      part: "a private tool",
      start: before,
      blocks: [read],
      focused: 1,
      worker: 2,
    },
    {
      part: "reasoning",
      start: after,
      blocks: [reasoning],
      focused: 1,
      worker: 2,
    },
    {
      part: "reasoning and a private tool",
      start: after,
      blocks: [reasoning, read],
      focused: 1,
      worker: 2,
    },
    {
      part: "reasoning and an unrelated post",
      start: after,
      blocks: [reasoning, postAfterMidnight],
      focused: 2,
      worker: 2,
    },
  ])(
    "keeps the same lines across hydration for $part after midnight",
    ({ start, blocks, focused: focusedCount, worker }) => {
      const messages = [
        outsideRow(priya("ask", midnight - 10_000)),
        { ...turn("t", start, blocks), timestamp: midnight + 5_000 },
      ];
      const events = [
        event("turn.started", "t", "ask", start),
        event("turn.completed", "t", null, midnight + 6_000),
      ];
      const input = { messages, events, activeTurnId: null, chatId: "chat" };
      const skeleton = buildRowSkeleton(
        input,
        transcriptPreviewProjection,
        null,
      );
      const { classes } = focusedRowClasses(
        projectTranscriptRows(input),
        messages,
        events,
        null,
      );
      const cold = (view: "focused" | "ordinary" | "worker") => {
        const index =
          view === "focused"
            ? skeleton.map((entry, i) => ({
                ...entry,
                focusedClass: classes[i],
              }))
            : skeleton;
        const transcript = windowOf({
          rowCount: index.length,
          skeleton: index,
          skeletonComplete: true,
          invalidated: false,
          spans: [],
        });
        const rows = transcriptListRows({
          window: transcript,
          rendered: [],
          projected: [],
          splitLongTurns: true,
          oldHistory: null,
        });
        const focused = courierRowView({
          messages: [],
          drawn: [],
          cut: null,
          transcript,
          tailStart: index.length,
          fetchStart: index.length,
          saved: null,
          exchangePeers: NO_EXCHANGE_PEERS,
          workerChanges: NO_WORKER_SKILL_CHANGES,
          omittedRowMemory: createCourierOmittedRowMemory(),
        });
        return foldOutsideActivity({
          rows: transcriptRowsForView(rows, view === "worker" ? null : focused),
          skeleton: index,
          turnEvents: new Map(),
          opened: new Set(),
        });
      };
      const loaded = drawRun(
        messages,
        { events, activeTurn: null },
        [],
        asListed,
      );
      expect(loaded.lines.size).toBe(focusedCount);
      expect([...cold("ordinary").lines.keys()]).toEqual([
        ...loaded.lines.keys(),
      ]);
      expect([...cold("focused").lines.keys()]).toEqual([
        ...loaded.lines.keys(),
      ]);
      expect(cold("worker").lines.size).toBe(worker);
    },
  );

  it("folds an arrival and its confirmed post into one line with exact counts", () => {
    const drawn = draw([
      outsideRow(priya("ask", DAY_ONE)),
      turn("answer", DAY_ONE + 1, [posted("post-ask", DAY_ONE + 1, "ask")]),
    ]);

    expect(lines(drawn)).toMatchObject([
      {
        count: 1,
        answered: 1,
        unanswered: 0,
        active: 0,
        failed: 0,
        counts: ["1 message", "1 answered"],
      },
    ]);
    expect(summaries(drawn.rows)).toHaveLength(1);
  });

  it("shows late answers once with their questions and keeps the later arrivals", () => {
    const drawn = draw([
      outsideRow(priya("first", DAY_ONE)),
      outsideRow(priya("second", DAY_ONE + 1)),
      ownerRow("boundary", DAY_ONE + 2),
      turn("delayed", DAY_ONE + 3, [
        posted("reply-two", DAY_ONE + 3, "second"),
        posted("reply-one", DAY_ONE + 4, "first"),
      ]),
      outsideRow(priya("next", DAY_ONE + 5)),
    ]);

    expect(lines(drawn)).toMatchObject([
      { count: 2, answered: 2 },
      { count: 1, answered: 0 },
    ]);
    for (const [question, answer] of [
      ["first", "reply-one"],
      ["second", "reply-two"],
    ]) {
      const target = drawn.targets.get(question);
      expect(target?.line).toBe(lineAt(drawn, 0).id);
      expect(drawn.targets.get(answer)).toMatchObject({
        line: target?.line,
        conversation: target?.conversation,
      });
    }
    expect(
      lineAt(drawn, 1).conversations.flatMap((group) => group.parts),
    ).toHaveLength(1);
  });

  it("pairs each late answer with its own question in a shared thread", () => {
    const question = (id: string, at: number) => {
      const message = priya(id, at);
      return outsideRow({
        ...message,
        place: { ...message.place, thread: "shared" },
      });
    };
    const drawn = draw([
      question("one", DAY_ONE),
      question("two", DAY_ONE + 1),
      ownerRow("boundary", DAY_ONE + 2),
      turn("answers", DAY_ONE + 3, [
        posted("for-two", DAY_ONE + 3, "two"),
        posted("for-one", DAY_ONE + 4, "one"),
        posted("more", DAY_ONE + 5, "one"),
      ]),
    ]);
    expect(lines(drawn)).toHaveLength(1);
    expect(
      lineAt(drawn, 0).conversations[0].parts.map(
        (part) => part.arrival?.messageId ?? part.post?.blockId,
      ),
    ).toEqual(["one", "for-one", "more", "two", "for-two"]);
  });

  it("keeps failed, checking and unmatched posts where they were sent", () => {
    const drawn = draw([
      outsideRow(priya("ask", DAY_ONE)),
      ownerRow("boundary", DAY_ONE + 1),
      turn("later", DAY_ONE + 2, [
        post("failed", DAY_ONE + 2, "ask", {
          status: "failed",
          cause: "no_answer",
          dismissed: false,
        }),
        post("checking", DAY_ONE + 3, "ask", {
          status: "checking",
          cause: null,
          dismissed: false,
        }),
        posted("unmatched", DAY_ONE + 4, "missing"),
      ]),
    ]);

    for (const id of ["failed", "checking", "unmatched"])
      expect(drawn.targets.get(id)?.line).toBe(lineAt(drawn, 1).id);
  });

  it("keeps the Slack draft without a moved ending during the continuation", () => {
    const drawn = drawRun(
      [
        outsideRow(priya("m-1", DAY_ONE)),
        turn("cut", DAY_ONE + 1, [
          words("draft", DAY_ONE + 1, "m-1"),
          {
            type: "error",
            blockId: "cut-error",
            status: "errored",
            timestamp: DAY_ONE + 2,
            message:
              "This answer stopped when the chat moved to another computer.",
            code: "HOST_SHUTDOWN",
            failure: null,
            recoverable: true,
          },
        ]),
      ],
      {
        activeTurn: runningTurn("next"),
        events: [
          event("turn.started", "cut", "m-1", DAY_ONE + 1),
          event("turn.interrupted", "cut", "m-1", DAY_ONE + 2),
          event("turn.started", "next", "m-1", DAY_ONE + 3),
        ],
      },
      [],
      asListed,
    );
    expect([...unpostedOutsideTexts(drawn.rendered)]).toMatchObject([
      { id: "draft" },
    ]);
    expect(
      drawn.rendered.find((row) => row.turnId === "cut")?.segments,
    ).toMatchObject([{ id: "draft" }]);
  });

  it("folds an unposted assistant note only when outside-only provenance is proven", () => {
    const proven = drawRun(
      [
        outsideRow(priya("outside-start", DAY_ONE)),
        turn("quiet-note", DAY_ONE + 1, [words("note", DAY_ONE + 1, null)]),
      ],
      {
        events: [
          event("turn.started", "quiet-note", "outside-start", DAY_ONE + 1),
        ],
        activeTurn: null,
      },
      [],
      asListed,
    );
    const unproven = draw([
      outsideRow(priya("outside-start", DAY_ONE)),
      ownerRow("human-start", DAY_ONE + 1),
      turn("quiet-note", DAY_ONE + 2, [words("note", DAY_ONE + 2, null)]),
    ]);

    expect(proven.lines.size).toBe(1);
    expect(proven.closedOver.size).toBe(2);
    expect(unproven.closedOver.size).toBe(1);
  });

  it("starts a new line at every person message and preserves the person rows", () => {
    const drawn = draw([
      outsideRow(priya("first", DAY_ONE)),
      ownerRow("person-1", DAY_ONE + 2),
      outsideRow(priya("second", DAY_ONE + 3)),
      ownerRow("person-2", DAY_ONE + 4),
      outsideRow(priya("third", DAY_ONE + 5)),
    ]);

    expect(lines(drawn).map(({ count }) => count)).toEqual([1, 1, 1]);
    expect(
      summaries(drawn.rows).filter((id) => id.startsWith("person-")),
    ).toEqual(["person-1", "person-2"]);
  });

  it("splits a long assistant row around a visible approval part", () => {
    const approval: Extract<ContentBlock, { type: "approval" }> = {
      type: "approval",
      blockId: "approval-boundary",
      status: "streaming",
      timestamp: DAY_ONE + 2,
      toolName: "bash",
      description: null,
      inputSummary: null,
      inputDetail: null,
      decision: null,
      request: stampOf("approval-boundary", null, null),
    };
    const messages: Message[] = [
      outsideRow(priya("ask", DAY_ONE)),
      turn("mixed", DAY_ONE + 1, [
        posted("before", DAY_ONE + 1, "ask"),
        approval,
        posted("after", DAY_ONE + 3, "ask"),
        posted("other", DAY_ONE + 4, null),
      ]),
    ];
    const closed = draw(messages);
    const opened: string[] = [];
    for (const activity of lines(closed)) {
      const conversation = activity.conversations[0];
      opened.push(activity.id, conversationId(activity.id, conversation.id));
    }
    const drawn = drawOpened(messages, opened);

    expect(lines(drawn)).toHaveLength(2);
    expect(drawn.targets.get("after")?.line).toBe(lineAt(drawn, 0).id);
    expect(drawn.targets.get("other")?.line).toBe(lineAt(drawn, 1).id);
    const segments = drawn.rows.flatMap((row) =>
      row.kind === "hydrated" ? row.model.segments : [],
    );
    expect(segments.some((segment) => segment.kind === "approval")).toBe(true);
    expect(
      segments.filter(
        (segment) =>
          (segment.kind === "tool" || segment.kind === "text") &&
          segment.connectorPost !== undefined,
      ),
    ).toHaveLength(3);
  });

  it("keeps a failed connector post in the line and counts it as not sent", () => {
    const drawn = draw([
      outsideRow(priya("ask", DAY_ONE)),
      turn("failed", DAY_ONE + 1, [
        post("failed-post", DAY_ONE + 1, "ask", {
          status: "failed",
          cause: "no_answer",
          dismissed: false,
        }),
      ]),
    ]);

    expect(lines(drawn)).toMatchObject([
      {
        count: 1,
        answered: 0,
        unanswered: 0,
        failed: 1,
        counts: ["1 message", "1 not sent"],
      },
    ]);
  });

  it.each([
    ["private work", [call("read", DAY_ONE + 1)], "turn.stopped", "none"],
    [
      "an interrupted private tool",
      [{ ...call("read", DAY_ONE + 1), status: "interrupted", stopped: true }],
      "turn.stopped",
      "none",
    ],
    [
      "plain draft",
      [words("draft", DAY_ONE + 1, null)],
      "turn.stopped",
      "none",
    ],
    ["empty reply", [], "turn.stopped", "none"],
    [
      "visible send",
      [reply("sent", DAY_ONE + 1, null)],
      "turn.stopped",
      "drawn",
    ],
    [
      "interrupted work",
      [call("read", DAY_ONE + 1)],
      "turn.interrupted",
      "none",
    ],
    [
      "interrupted send",
      [reply("sent", DAY_ONE + 1, null)],
      "turn.interrupted",
      "drawn",
    ],
    [
      "failed private work",
      [call("read", DAY_ONE + 1)],
      "turn.completed",
      "none",
    ],
    ["no assistant record", null, "turn.stopped", "none"],
  ] as const)(
    "keeps the ordinary Focused treatment for %s",
    (_, blocks, terminal, expected) => {
      const messages = [
        ownerRow("ask", DAY_ONE),
        ...(blocks === null ? [] : [turn("t", DAY_ONE + 1, blocks)]),
      ];
      const events = [
        event("turn.started", "t", "ask", DAY_ONE),
        {
          ...event(terminal, "t", "ask", DAY_ONE + 2),
          severity:
            terminal === "turn.completed"
              ? ("error" as const)
              : ("info" as const),
        },
      ];
      const rows = projectTranscriptRows({
        messages,
        events,
        activeTurnId: null,
        chatId: "chat",
      });
      const { classes } = focusedRowClasses(rows, messages, events, null);
      const drawn = drawRun(
        messages,
        { events, activeTurn: null },
        [],
        asListed,
      );
      const replies = drawn.rows.flatMap((row) =>
        row.kind === "hydrated" && row.model.role === "assistant"
          ? [row.model.stopped]
          : [],
      );
      expect.soft(classes.at(-1)).toBe(expected);
      expect(replies).toEqual(expected === "drawn" ? [null] : []);
    },
  );

  it.each([true, false])(
    "keeps only the outside stop in a mixed conversation (assistant record %s)",
    (record) => {
      const messages = [
        ownerRow("own", DAY_ONE),
        turn("first", DAY_ONE + 1, [call("read", DAY_ONE + 1)]),
        outsideRow(priya("incoming", DAY_ONE + 3)),
        ...(record
          ? [turn("second", DAY_ONE + 4, [call("check", DAY_ONE + 4)])]
          : []),
      ];
      const events = [
        event("turn.started", "first", "own", DAY_ONE),
        event("turn.stopped", "first", "own", DAY_ONE + 2),
        event("turn.started", "second", "incoming", DAY_ONE + 3),
        event("turn.stopped", "second", "incoming", DAY_ONE + 5),
      ];
      const rows = projectTranscriptRows({
        messages,
        events,
        activeTurnId: null,
        chatId: "chat",
      });
      const { classes } = focusedRowClasses(rows, messages, events, null);
      expect(classes.at(-1)).toBe("full");
      const drawn = drawRun(
        messages,
        { events, activeTurn: null },
        [],
        asListed,
      );
      expect(
        drawn.rows.flatMap((row) =>
          row.kind === "hydrated" && row.model.stopped
            ? [row.model.stopped.stoppedAt]
            : [],
        ),
      ).toEqual([DAY_ONE + 5]);
    },
  );

  it.each(["large call", "queued arrivals", "a personal prompt"])(
    "updates the 1.75 stop when the missing starter loads (%s)",
    (reason) => {
      const queued = reason === "queued arrivals";
      const personal = reason === "a personal prompt";
      const prompt = (id: string, at: number) =>
        personal ? ownerRow(id, at) : outsideRow(priya(id, at));
      const ask = prompt("ask", DAY_ONE - 851);
      if (ask.message.kind !== "external" && ask.message.kind !== "user")
        throw new Error("Expected a written question");
      const messages: Message[] = [
        {
          ...ask,
          message: {
            ...ask.message,
            content: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "x".repeat(10000) }],
                },
              ],
            },
          },
        },
        ...Array.from({ length: queued ? 850 : 0 }, (_, i) =>
          outsideRow(priya("arrival-" + String(i), DAY_ONE - 850 + i)),
        ),
        turn("t", DAY_ONE + 1, [
          {
            ...call("read", DAY_ONE + 1),
            inputSummary: queued ? null : "x".repeat(255000),
          },
        ]),
        prompt("next", DAY_ONE + 4),
      ];
      const events = [
        event("turn.started", "t", "ask", DAY_ONE + 1),
        event("turn.stopped", "t", null, DAY_ONE + 2),
      ];
      const source = { messages, events, chatId: "chat", activeTurnId: null };
      const rows = projectTranscriptRows(source);
      const tail = sliceTranscriptTail(
        rows,
        buildTranscriptRecordLookup(messages, events),
        TRANSCRIPT_TAIL_MAX_BYTES,
        null,
      );
      expect(tail.fromOrdinal).toBeGreaterThan(0);
      const skeleton = buildRowSkeleton(
        source,
        transcriptPreviewProjection,
        null,
      );
      const legacy = skeleton.map((entry) =>
        rowSkeletonEntrySchemaV172.parse(entry),
      );
      if (queued) {
        const window = windowOf({
          rowCount: rows.length,
          spans: [tail],
          skeleton: legacy,
          skeletonComplete: true,
          invalidated: false,
        });
        const opening = openingScreenOrdinals({
          window,
          index: "focused",
          opening: { savedPlace: null, oldHistory: null },
          screenHeightPx: 900,
          exchangePeers: NO_EXCHANGE_PEERS,
        });
        expect(opening?.[0]).toBeGreaterThanOrEqual(tail.fromOrdinal);
      }
      const display = { ...DISPLAY };
      const view = renderHook(
        (records: Pick<typeof tail, "messages" | "events">) =>
          useRenderedMessages(
            renderedInput(records.messages, {
              events: records.events,
              activeTurn: null,
            }),
            display,
          ),
        { initialProps: { messages: tail.messages, events: tail.events } },
      );
      const stop = (
        index: typeof skeleton,
        outsideView: "focused" | undefined,
      ) =>
        projectActivityTranscript({
          messages: view.result.current,
          judgingApprovalIds: new Set(),
          exchangePeers: NO_EXCHANGE_PEERS,
          skeleton: index,
          outsideView,
        }).find((row) => row.stopped)?.stopped?.stoppedAt;
      const known = personal ? undefined : DAY_ONE + 2;
      expect(stop(skeleton, "focused")).toBe(known);
      expect(stop(legacy, undefined)).toBe(DAY_ONE + 2);
      expect(stop(legacy, "focused")).toBeUndefined();
      view.rerender(source);
      expect(stop(legacy, undefined)).toBe(known);
      view.unmount();
    },
  );

  it("splits at a stopped turn even when later outside work follows", () => {
    const drawn = drawInterrupted(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("stopped-turn", DAY_ONE + 1, [
          words("stopped", DAY_ONE + 1, "ask"),
        ]),
        outsideRow(priya("later", DAY_ONE + 2)),
      ],
      "stopped-turn",
    );

    expect(lines(drawn)).toHaveLength(2);
    expect(lines(drawn).map(({ count }) => count)).toEqual([1, 1]);
  });

  it("keeps a failed turn's error visible between outside intervals", () => {
    const failed: ContentBlock = {
      type: "error",
      blockId: "failure",
      status: "errored",
      timestamp: DAY_ONE + 1,
      message: "The turn failed",
      recoverable: false,
      code: "provider_error",
      failure: null,
    };
    const drawn = draw([
      outsideRow(priya("before-failure", DAY_ONE)),
      turn("failed-turn", DAY_ONE + 1, [failed]),
      outsideRow(priya("after-failure", DAY_ONE + 2)),
    ]);

    expect(lines(drawn)).toHaveLength(2);
    expect(summaries(drawn.rows)).toContain("assistant:failed-turn");
  });

  it("starts another interval when displayed parts cross the chat's local day", () => {
    const drawn = draw([
      outsideRow(priya("before-midnight", DAY_ONE)),
      turn("after-midnight", DAY_TWO, [
        posted("late-post", DAY_TWO, "before-midnight"),
        posted("standalone", DAY_TWO + 1, null),
      ]),
    ]);

    expect(drawn.targets.get("late-post")?.line).toBe(lineAt(drawn, 0).id);
    expect(drawn.targets.get("standalone")?.line).toBe(lineAt(drawn, 1).id);
    const firstDay = new Date(DAY_ONE);
    firstDay.setHours(0, 0, 0, 0);
    const secondDay = new Date(DAY_TWO);
    secondDay.setHours(0, 0, 0, 0);
    expect(
      lines(drawn).map(({ day, count, answered }) => ({
        day,
        count,
        answered,
      })),
    ).toEqual([
      { day: firstDay.getTime(), count: 1, answered: 1 },
      { day: secondDay.getTime(), count: 0, answered: 0 },
    ]);
  });

  it.each(["issue", "event", "request", "incident"] as const)(
    "ignores a saved active stamp on a trigger %s",
    (category) => {
      const messages = [
        eventRow("delivery", DAY_ONE, { title: "Checkout", reference: "42" }),
      ];
      const [row] = buildRowSkeleton(
        { messages, events: [], activeTurnId: null, chatId: "chat" },
        transcriptPreviewProjection,
        null,
      );
      if (row.outside?.kind !== "arrival") throw new Error("expected arrival");
      const entry = {
        ...row,
        outside: {
          ...row.outside,
          category,
          activity: "active" as const,
          ...(category === "incident" && {
            incidents: [{ id: "42", resolved: true, at: DAY_ONE }],
          }),
        },
      };
      const { lines } = foldOutsideActivity({
        rows: [
          {
            kind: "placeholder",
            key: row.rowId,
            ordinal: 0,
            entry,
            provenance: "index",
          },
        ],
        skeleton: [entry],
        turnEvents: new Map(),
        opened: new Set(),
      });
      expect([...lines.values()]).toMatchObject([
        {
          active: 0,
          answered: 0,
          unanswered: 0,
          conversations: [
            { active: 0, resolved: category === "incident" ? 1 : 0 },
          ],
        },
      ]);
    },
  );

  it("keeps a pending post in progress when it answers a trigger", () => {
    const trigger = eventRow("ask", DAY_ONE, {
      title: "Checkout",
      reference: "42",
    });
    const pending = post("pending", DAY_ONE + 1, "ask", {
      status: "checking",
      cause: null,
      dismissed: false,
    });
    const line = lineAt(
      draw([trigger, turn("answer", DAY_ONE + 1, [pending])]),
      0,
    );
    expect(line).toMatchObject({ active: 1, answered: 0, unanswered: 0 });
  });

  it.each([
    ["gitlab", "GitLab", "repositories"],
    ["pagerduty", "PagerDuty", "services"],
  ] as const)(
    "counts only named places on the %s line",
    (provider, label, noun) => {
      const trigger = (id: string, service: string | null) => {
        const row = eventRow(id, DAY_ONE, { title: "Checkout", reference: id });
        const { message } = row;
        if (message.kind !== "external" || !message.event)
          throw new Error("expected an event");
        const facts =
          provider === "gitlab" ? ["Issue opened"] : ["Incident triggered"];
        if (service !== null) facts.push(service);
        return {
          ...row,
          message: {
            ...message,
            sender: { displayName: null, provider },
            event: { ...message.event, facts },
          },
        };
      };
      const named = (name: string) =>
        provider === "gitlab"
          ? outsideRow(
              providerMessage(priya(name, DAY_ONE + 1), provider, name, name),
            )
          : trigger(name, name);
      const unknown = trigger("without-place", null);
      const first = named("checkout");
      const second = named("billing");
      const mixed = lineAt(draw([unknown, first]), 0);
      expect(mixed.name).toBe(label);
      expect(mixed.conversations.map((group) => group.name)).toContain(
        "checkout",
      );
      expect(lineAt(draw([first, second, unknown]), 0).name).toBe(`2 ${noun}`);
      expect(lineAt(draw([first]), 0).name).toBe("checkout");
      expect(lineAt(draw([unknown]), 0).name).toBe(label);
    },
  );

  it.each(["same", "different"])(
    "keeps a named GitLab project with a blank name in a %s thread",
    (thread) => {
      const comment = (
        id: string,
        project: string,
        name: string,
        key: string,
      ) => {
        const input = providerMessage(
          priya(id, DAY_ONE),
          "gitlab",
          project,
          name,
        );
        return outsideRow({
          ...input,
          place: { ...input.place, kind: "project", thread: key },
        });
      };
      const checkout = comment("first", "42", "checkout", "a");
      const blank = comment("blank", "42", "", thread === "same" ? "a" : "b");
      const billing = comment("second", "43", "billing", "c");
      const deploy = comment("third", "44", "deploy", "d");
      for (const [first, last] of [
        [checkout, blank],
        [blank, checkout],
      ]) {
        expect(lineAt(draw([first, billing, deploy, last]), 0).name).toBe(
          "3 repositories",
        );
        expect(lineAt(draw([first, last]), 0).name).toBe("checkout");
      }
    },
  );

  it.each([
    [1, "Sent to GitLab"],
    [3, "Sent 3 messages to GitLab"],
  ] as const)(
    "keeps the send heading without a place name (confirmed posts %i)",
    (count, expected) => {
      const posts = Array.from({ length: count }, (_, i): ContentBlock => {
        const block = posted(String(i), DAY_ONE + i, null);
        if (!block.connectorPost) throw new Error("expected a post");
        return {
          ...block,
          connectorPost: {
            ...block.connectorPost,
            provider: "gitlab",
            place: { id: "42", name: "", kind: "project" },
          },
        };
      });
      expect(lineAt(draw([turn("sent", DAY_ONE, posts)]), 0).name).toBe(
        expected,
      );
    },
  );

  it("prioritizes failed and active conversations before the newest ones in a one-place card", () => {
    const arrivals = Array.from({ length: 6 }, (_, index) => {
      const id = `conversation-${String(index + 1)}`;
      const outside = priya(id, DAY_ONE + index);
      return outsideRow({
        ...outside,
        place: { ...outside.place, thread: `thread-${String(index + 1)}` },
      });
    });
    const messages: Message[] = [
      ...arrivals,
      turn("answers", DAY_ONE + 10, [
        post("preview-failed", DAY_ONE + 10, "conversation-1", {
          status: "failed",
          cause: "no_answer",
          dismissed: false,
        }),
        post("preview-checking", DAY_ONE + 11, "conversation-2", {
          status: "checking",
          cause: null,
          dismissed: false,
        }),
        posted("preview-post-3", DAY_ONE + 12, "conversation-3"),
        posted("preview-post-4", DAY_ONE + 13, "conversation-4"),
      ]),
    ];
    const line = lines(draw(messages))[0];

    const cards = previewConversations(line);

    expect(line.conversations).toHaveLength(6);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.rows.map((row) => row.latest.arrival?.messageId)).toEqual([
      "conversation-1",
      "conversation-2",
      "conversation-6",
    ]);
  });

  it("puts failed and checking places before newer messages", () => {
    const messages = Array.from({ length: 6 }, (_, index) => {
      const id = `place-${String(index + 1)}`;
      const place =
        index === 0 ? { id: "C-eng", name: "#eng" } : { id, name: `#${id}` };
      return outsideRow(
        providerMessage(
          priya(id, DAY_ONE + index),
          "slack",
          place.id,
          place.name,
        ),
      );
    });
    const checking = post("old-place-checking", DAY_ONE + 20, "place-2", {
      status: "checking",
      cause: null,
      dismissed: false,
    });
    const stamp = checking.connectorPost;
    if (!stamp) throw new Error("expected the checking post stamp");
    const multiPlace = [
      ...messages,
      turn("post-results", DAY_ONE + 20, [
        post("old-place-failed", DAY_ONE + 19, "place-1", {
          status: "failed",
          cause: "no_answer",
          dismissed: false,
        }),
        {
          ...checking,
          connectorPost: {
            ...stamp,
            place: { id: "place-2", name: "#place-2", kind: "public" },
          },
        },
      ]),
    ];
    const line = lineAt(draw(multiPlace), 0);

    const cards = previewConversations(line);

    expect(cards.map((card) => card.group.name)).toEqual([
      "#eng",
      "#place-2",
      "#place-6",
      "#place-5",
    ]);
    expect(cards.map((card) => card.rows).map((rows) => rows.length)).toEqual([
      1, 1, 1, 1,
    ]);
  });

  it.each([
    { failed: 0, active: true, order: [1, 5, 4, 3] },
    { failed: 5, active: false, order: [5, 4, 3, 2] },
    { failed: 3, active: true, order: [5, 4, 3, 1] },
  ])(
    "orders five places with $failed failures and active=$active",
    ({ failed, active, order }) => {
      const places = [1, 2, 3, 4, 5].map((n) => ({
        id: String(n),
        name: "#" + String(n),
        kind: "public" as const,
      }));
      const messages: Message[] = places.map(({ id, name }, i) => {
        const row = outsideRow(
          providerMessage(
            { ...priya(id, DAY_ONE + i), ended: i !== 0 || !active },
            "slack",
            id,
            name,
          ),
        );
        if (!active || i !== 0 || row.message.kind !== "external") return row;
        return { ...row, message: { ...row.message, deliveryId: "live" } };
      });
      if (failed)
        messages.push(
          turn(
            "answers",
            DAY_ONE + 10,
            places.slice(-failed).map((place, i) => {
              const result = post(
                "answer-" + place.id,
                DAY_ONE + 11 + i,
                place.id,
                { status: "failed", cause: "no_answer", dismissed: false },
              );
              if (!result.connectorPost) throw new Error("Missing post");
              return {
                ...result,
                connectorPost: { ...result.connectorPost, place },
              };
            }),
          ),
        );
      const line = lineAt(draw(messages), 0);
      expect([line.failed, line.active]).toEqual([failed, Number(active)]);
      const cards = previewConversations(line);
      expect(cards.map((card) => card.group.name)).toEqual(
        order.map((n) => "#" + String(n)),
      );
      if (active)
        expect(
          cards.find((card) => card.group.name === "#1")?.counts,
        ).toContain("1 in progress");
    },
  );

  it("keeps the named recipient for a failed answer from the previous day", () => {
    const drawn = draw([
      outsideRow(priya("yesterday-message", DAY_ONE)),
      turn("today-failure", DAY_TWO, [
        post("failed-yesterday-answer", DAY_TWO, "yesterday-message", {
          status: "failed",
          cause: "no_answer",
          dismissed: false,
        }),
      ]),
    ]);
    const today = lineAt(drawn, 1);
    const recipient =
      previewConversations(today)[0]?.rows[0]?.failure?.recipient;
    if (recipient?.row.kind !== "hydrated")
      throw new Error("expected the failed post's recipient row");

    expect(recipient.row.model.externalMessage?.sender.displayName).toBe(
      "Priya Shah",
    );
  });

  it("reads a saved Slack direct title even when the old index used a writer id", () => {
    const direct = priya("ask", DAY_ONE);
    const messages = [
      outsideRow({
        ...direct,
        place: {
          ...direct.place,
          id: "D123",
          kind: "direct",
          name: direct.name,
        },
      }),
    ];
    const skeleton = buildRowSkeleton(
      { messages, events: [], activeTurnId: null, chatId: "chat" },
      transcriptPreviewProjection,
      null,
    ).map((row) =>
      row.outside?.kind === "arrival"
        ? { ...row, outside: { ...row.outside, name: "U023ABCDE45" } }
        : row,
    );
    const { lines } = foldOutsideActivity({
      rows: coldRows(skeleton),
      skeleton,
      turnEvents: new Map(),
      opened: new Set(),
    });
    expect([...lines.values()]).toMatchObject([
      { name: "Slack", conversations: [{ name: "Slack" }] },
    ]);
  });

  it("keeps the same place cards when a bot note gains its target from the body", () => {
    const messages: Message[] = [
      outsideRow(priya("ask", DAY_ONE)),
      outsideRow(
        providerMessage(priya("second", DAY_ONE + 2), "slack", "C-ops", "#ops"),
      ),
      turn("t", DAY_ONE + 1, [
        steer("second", DAY_ONE + 2),
        { ...reply("note", DAY_ONE + 3, "ask"), reading: "skippable" },
      ]),
    ];
    const events = [
      event("turn.started", "t", "ask", DAY_ONE + 1),
      event("turn.completed", "t", null, DAY_ONE + 4),
    ];
    const skeleton = buildRowSkeleton(
      { messages, events, activeTurnId: null, chatId: "chat" },
      transcriptPreviewProjection,
      null,
    );
    const cold = coldRows(skeleton);
    const loaded = drawRun(
      messages,
      { events, activeTurn: null },
      [],
      asListed,
    );
    const opened = new Set([lineAt(loaded, 0).id]);
    const project = createActivityProjection();
    const cards = (rows: readonly TranscriptListRow[]) => {
      const folded = project({ rows, skeleton, turnEvents: new Map(), opened });
      return folded.rows.flatMap((row) => {
        if (row.kind !== "hydrated" || row.activity?.content.kind !== "preview")
          return [];
        return row.activity.content.cards.map((card) => card.group.name);
      });
    };
    expect(cards(cold)).toEqual(["#ops", "#eng"]);
    expect(cards(loaded.listed)).toEqual(["#ops", "#eng"]);
    const eng = lineAt(loaded, 0).conversations.find(
      (group) => group.name === "#eng",
    );
    expect(eng?.parts.map((part) => part.row.key)).toContain(
      loaded.targets.get("note")?.key,
    );
  });

  it("formats large preview counts with the app count formatter", () => {
    const event = eventRow("large-batch", DAY_ONE, {
      title: "Many changes",
      reference: null,
    });
    if (event.message.kind !== "external" || !event.message.event)
      throw new Error("expected an external event message");
    const count = 20_000;
    const batched = {
      ...event,
      message: {
        ...event.message,
        event: {
          ...event.message.event,
          batch: { count, firstAt: DAY_ONE, lastAt: DAY_ONE },
        },
      },
    };
    const line = lineAt(draw([batched]), 0);

    expect(line.counts).toEqual([`${formatCount(count)} issues`]);
  });

  it("groups 300 arrivals across three services and counts 100 confirmed answers", () => {
    const services = [
      { provider: "slack", placeId: "C-eng", name: "#eng" },
      { provider: "github", placeId: "repo-1", name: "acme/web" },
      { provider: "sentry", placeId: "project-1", name: "checkout" },
    ];
    const messages: Message[] = [];
    for (let batch = 0; batch < 3; batch += 1) {
      const ids: string[] = [];
      for (let index = 0; index < 100; index += 1) {
        const id = `arrival-${String(batch * 100 + index)}`;
        const service = services[index % services.length];
        const batchAt = DAY_ONE + batch * 1_000;
        messages.push(
          outsideRow(
            providerMessage(
              priya(id, batchAt + index),
              service.provider,
              service.placeId,
              service.name,
            ),
          ),
        );
        ids.push(id);
      }
      if (batch === 0) {
        messages.push(
          turn(
            "bulk-replies",
            DAY_ONE + 100,
            ids.map((id, index) =>
              posted(`post-${String(index)}`, DAY_ONE + 100 + index, id),
            ),
          ),
        );
      }
      messages.push(
        ownerRow(`person-${String(batch)}`, DAY_ONE + batch * 1_000 + 500),
      );
    }

    const drawn = draw(messages);

    expect(
      lines(drawn).map(({ count, answered, providers }) => ({
        count,
        answered,
        services: providers.length,
      })),
    ).toEqual([
      { count: 100, answered: 100, services: 3 },
      { count: 100, answered: 0, services: 3 },
      { count: 100, answered: 0, services: 3 },
    ]);
  });

  it("keeps an event with no reply target as a standalone conversation", () => {
    const drawn = draw([
      eventRow("incident", DAY_ONE, { title: "Checkout", reference: "INC-7" }),
    ]);

    expect(lines(drawn)).toMatchObject([{ count: 1, unanswered: 0 }]);
    expect(lines(drawn)[0].conversations).toHaveLength(1);
  });

  it("folds a skippable person send on an outside-only turn", () => {
    const send: ContentBlock = {
      ...reply("skippable-send", DAY_ONE + 1, null),
      reading: "skippable",
    };
    const drawn = drawRun(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("outside-only", DAY_ONE + 1, [send]),
      ],
      {
        events: [
          event("turn.started", "outside-only", "ask", DAY_ONE + 1),
          event("turn.completed", "outside-only", null, DAY_ONE + 2),
        ],
        activeTurn: null,
      },
      [],
      asListed,
    );

    expect(lines(drawn)).toHaveLength(1);
    expect(drawn.closedOver.has("assistant:outside-only")).toBe(true);
  });

  it("keeps a skippable person send visible when a human message steered the turn", () => {
    const send: ContentBlock = {
      ...reply("skippable-send", DAY_ONE + 2, null),
      reading: "skippable",
    };
    const drawn = drawRun(
      [
        outsideRow(priya("ask", DAY_ONE)),
        ownerRow("human-steer", DAY_ONE + 1),
        turn("mixed-inputs", DAY_ONE + 2, [
          steer("human-steer", DAY_ONE + 2),
          send,
        ]),
      ],
      {
        events: [
          event("turn.started", "mixed-inputs", "ask", DAY_ONE + 2),
          event("turn.completed", "mixed-inputs", null, DAY_ONE + 3),
        ],
        activeTurn: null,
      },
      [],
      asListed,
    );

    expect(drawn.closedOver.size).toBe(1);
  });

  it("keeps a refused external copy visible", () => {
    const refused: ExternalReplyStamp = {
      sendId: "refused-copy",
      status: "refused",
    };
    const send: ContentBlock = {
      ...reply("refused-copy", DAY_ONE + 1, "ask"),
      reading: "skippable",
      externalReply: refused,
    };
    const drawn = drawRun(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("refused-turn", DAY_ONE + 1, [send]),
      ],
      {
        events: [event("turn.started", "refused-turn", "ask", DAY_ONE + 1)],
        activeTurn: null,
      },
      [],
      asListed,
    );

    expect(drawn.closedOver.size).toBe(1);
  });

  it("counts a confirmed posted external copy as an answer", () => {
    const postedCopy: ExternalReplyStamp = {
      sendId: "posted-copy",
      status: "posted",
    };
    const send: ContentBlock = {
      ...reply("posted-copy", DAY_ONE + 1, "ask"),
      reading: "skippable",
      externalReply: postedCopy,
    };
    const drawn = drawRun(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("posted-turn", DAY_ONE + 1, [send]),
      ],
      {
        events: [event("turn.started", "posted-turn", "ask", DAY_ONE + 1)],
        activeTurn: null,
      },
      [],
      asListed,
    );

    expect(lines(drawn)).toMatchObject([
      { count: 1, answered: 1, unanswered: 0 },
    ]);
  });
});

it.each([
  ["linear", "issue#root", "comment-id", "1 comment"],
  ["linear", "issue/session", "session", "1 event"],
  ["jira", "42", "issue:42", "1 issue"],
  ["jira", "42", "assigned:42:23", "1 issue"],
  ["jira", "42", "asked:42:call", "1 event"],
  ["jira", "42", "comment:123", "1 comment"],
  ["github", "#42", "issue-42", "1 event"],
  ["github", "#42", "discussion-42", "1 event"],
  ["github", "#42", "#42/pullrequestreview-1", "1 event"],
  ["github", "#42", "issuecomment-42", "1 comment"],
  ["github", "#42", "discussion_r42", "1 comment"],
  ["github", "#42", "discussioncomment-DC_kw", "1 comment"],
])(
  "counts %s %s %s by the post it represents",
  (provider, thread, id, expected) => {
    const post = priya(id, DAY_ONE);
    const row = outsideRow({
      ...post,
      provider,
      place: { ...post.place, thread },
    });
    expect(lineAt(draw([row]), 0).counts).toEqual([expected]);
  },
);

it("names alerts and comments on their cards and combines them as events", () => {
  const trigger = (provider: string, fact: string) => {
    const row = eventRow(provider, DAY_ONE, {
      title: "Checkout",
      reference: "PAY-42",
    });
    const { message } = row;
    if (message.kind !== "external" || !message.event)
      throw new Error("Expected an event");
    return {
      ...row,
      message: {
        ...message,
        sender: { ...message.sender, provider },
        event: { ...message.event, facts: [fact] },
      },
    };
  };
  const alert = trigger("sentry", "Alert triggered");
  const comment = trigger("jira", "Comment mention");
  expect(lineAt(draw([trigger("sentry", "Issue created")]), 0).counts).toEqual([
    "1 issue",
  ]);
  expect(
    lineAt(draw([trigger("linear", "Session started")]), 0).counts,
  ).toEqual(["1 event"]);
  const line = lineAt(draw([alert, comment]), 0);
  expect(line.counts).toEqual(["2 events"]);
  expect(previewConversations(line).map((card) => card.counts)).toEqual([
    ["1 alert"],
    ["1 comment"],
  ]);
});

describe("indexed service counts", () => {
  function indexedCounts(messages: Message[], loadLast: boolean) {
    const skeleton = buildRowSkeleton(
      { messages, events: [], activeTurnId: null, chatId: "chat" },
      transcriptPreviewProjection,
      null,
    );
    const rows = coldRows(skeleton);
    const listed = loadLast
      ? [...rows.slice(0, -1), ...draw(messages.slice(-1)).listed]
      : rows;
    const { lines } = foldOutsideActivity({
      rows: listed,
      skeleton,
      turnEvents: new Map(),
      opened: new Set(),
    });
    return [...lines.values()].map((line) => line.counts);
  }

  it.each([
    ["github", "#42", "issuecomment-123", "1 comment"],
    ["github", "#42", "issue-42", "1 comment"],
    ["jira", "42", "comment:123", "1 comment"],
    ["linear", "issue/session", "session", "1 event"],
  ])(
    "counts an unloaded %s post in %s (%s)",
    (provider, thread, id, expected) => {
      const post = priya(id, DAY_ONE);
      const message = outsideRow({
        ...post,
        provider,
        place: { ...post.place, thread },
      });
      expect(indexedCounts([message], false)).toEqual([[expected]]);
    },
  );

  it.each(["github", "jira"])(
    "keeps 100 %s comments when only the last is loaded",
    (provider) => {
      const messages = Array.from({ length: 100 }, (_, index) => {
        const post = priya(
          provider === "github"
            ? `issuecomment-${String(index + 1)}`
            : `comment:${String(index + 1)}`,
          DAY_ONE + index,
        );
        return outsideRow({
          ...post,
          provider,
          place: {
            ...post.place,
            thread: provider === "github" ? "#42" : "42",
          },
        });
      });
      expect(indexedCounts(messages, true)).toEqual([["100 comments"]]);
    },
  );

  it("keeps the indexed issue count until the alert kind loads", () => {
    const sentry = eventRow("alert", DAY_ONE, {
      title: "Error rate above 2%",
      reference: "WEB-152",
    });
    const { message } = sentry;
    if (message.kind !== "external" || !message.event)
      throw new Error("Expected an event");
    const alert = {
      ...sentry,
      message: {
        ...message,
        event: { ...message.event, facts: ["Alert triggered"] },
      },
    };
    expect(indexedCounts([alert], false)).toEqual([["1 issue"]]);
  });
});
