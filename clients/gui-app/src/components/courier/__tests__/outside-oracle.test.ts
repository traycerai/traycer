import { it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { RowFoldStore } from "@traycer/protocol/persistence/chat-transcript/__tests__/support/row-fold-store";
import {
  approval,
  artifactOperation,
  ARTIFACT_STAMP,
  subagent,
  errorBlock,
  planBlock,
  commandBlock,
  fileChange,
  interview,
} from "@traycer/protocol/persistence/chat-transcript/__tests__/support/focused-records";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { courierRowView } from "@/components/chat/use-chat-drawing";
import { NO_WORKER_SKILL_CHANGES } from "@/components/chat/worker-skill-changes";
import { runningActiveTurn } from "@/stores/chats/__tests__/held-records-host-fixture";
import { windowOf } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  useRenderedMessages,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import { NO_EXCHANGE_PEERS } from "../courier-bot-exchanges";
import { createCourierOmittedRowMemory } from "../courier-omitted-row-memory";
import {
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "../courier-outside-folds";
import { outsideTurnEvents } from "../outside-events";
import { projectActivityTranscript } from "../courier-transcript-projection";
import {
  call,
  outsideRow,
  ownerRow,
  priya,
  reply,
  post,
  posted,
  words,
  turn,
  type ContentBlock,
  type UserRow,
  type Run,
  renderedInput,
  DISPLAY,
} from "./courier-outside-folds-support";
import {
  event,
  steer,
  alert,
  requestRow,
} from "./courier-webhook-folds-support";

const midnight = new Date(2026, 11, 12).getTime();

type PickIndex = (n: number) => number;
type Base = { blockId: string; timestamp: number };

function addDelivery(
  blocks: ContentBlock[],
  kind: number,
  base: Base,
  {
    stamp,
    target,
    pick,
  }: {
    stamp: string | null;
    target: string | null;
    pick: PickIndex;
  },
) {
  const { blockId, timestamp: at } = base;
  switch (kind) {
    case 0:
    case 1:
      blocks.push(words(blockId, at, null));
      break;
    case 2:
      blocks.push(words(blockId, at, target));
      break;
    case 3:
      blocks.push({
        type: "reasoning",
        ...base,
        startedAt: at,
        status: "completed",
        content: "thinking",
      });
      break;
    case 4:
      blocks.push(call(blockId, at));
      break;
    case 5:
      blocks.push(
        contentBlockSchema.parse({
          ...call(blockId, at),
          artifact: ARTIFACT_STAMP,
        }),
      );
      break;
    case 6: {
      const held = posted(blockId, at, stamp);
      if (!held.connectorPost) throw new Error("no stamp");
      blocks.push({
        ...held,
        connectorPost: {
          ...held.connectorPost,
          place: {
            ...held.connectorPost.place,
            id: "C-support",
            name: "#support",
          },
        },
      });
      break;
    }
    case 7:
    case 8:
      blocks.push(posted(blockId, at, stamp));
      break;
    case 9:
      blocks.push(
        post(blockId, at, stamp, {
          status: "checking",
          cause: null,
          dismissed: false,
        }),
      );
      break;
    case 10:
      blocks.push(
        post(blockId, at, stamp, {
          status: "failed",
          cause: "no_answer",
          dismissed: pick(2) === 0,
        }),
      );
      break;
    case 11:
      blocks.push({ ...reply(blockId, at, stamp), reading: "skippable" });
      break;
    case 12:
      blocks.push({ ...reply(blockId, at, stamp), reading: "must_read" });
      break;
    case 13:
      blocks.push(reply(blockId, at, stamp));
      break;
  }
}
function addWork(blocks: ContentBlock[], kind: number, base: Base, i: number) {
  switch (kind) {
    case 14:
      blocks.push(contentBlockSchema.parse(approval(base)));
      break;
    case 15:
      blocks.push(contentBlockSchema.parse(planBlock(base)));
      break;
    case 16:
      blocks.push(contentBlockSchema.parse(errorBlock(base)));
      break;
    case 17:
      blocks.push(
        contentBlockSchema.parse(
          interview({ ...base, status: i % 2 ? "streaming" : "completed" }),
        ),
      );
      break;
    case 18:
      blocks.push(contentBlockSchema.parse(artifactOperation(base)));
      break;
    case 19:
      blocks.push(contentBlockSchema.parse(commandBlock(base)));
      break;
    case 20:
      blocks.push(contentBlockSchema.parse(fileChange(base)));
      break;
    case 21:
      blocks.push({
        type: "todo",
        ...base,
        status: "completed",
        items: [],
      });
      break;
    case 22:
      blocks.push({
        type: "compaction",
        ...base,
        status: "completed",
        trigger: "auto",
        preTokens: 1,
        postTokens: 1,
        durationMs: 10,
        summary: null,
        error: null,
        notApplied: false,
      });
      break;
    case 23:
      blocks.push({
        type: "autonomous_resume",
        ...base,
        status: "completed",
        deliveryPlacement: null,
        triggers: [],
      });
      break;
  }
}
function bodyOf({
  seed,
  id,
  time,
  target,
  earlier,
  empty,
  pick,
}: {
  seed: number;
  id: string;
  time: number;
  target: string | null;
  earlier: string | null;
  empty: boolean;
  pick: PickIndex;
}) {
  const blocks: ContentBlock[] = [];
  const additions: Message[] = [];
  const length = empty ? 0 : 1 + pick(5);
  for (let i = 0; i < length; i++) {
    const blockId = `${pick(3) === 0 ? "reuse" : id}-${i}`;
    time += 1 + pick(1500);
    const at = time;
    const recipient = (seed + i) % 3 === 0 && earlier ? earlier : target;
    const stamp = pick(2) ? recipient : null;
    const base = { blockId, timestamp: at };
    const kind = pick(26);
    if (kind < 14) {
      addDelivery(blocks, kind, base, { stamp, target, pick });
    } else if (kind < 24) {
      addWork(blocks, kind, base, i);
    } else {
      const parent = pick(2) === 0;
      if (parent) blocks.push(contentBlockSchema.parse(subagent(base)));
      if (!parent || pick(2) === 0) {
        const s = `${id}-s${i}`;
        additions.push(
          pick(2) ? ownerRow(s, ++time) : outsideRow(priya(s, ++time)),
        );
        blocks.push(steer(s, time));
      }
      const childId = blockId + "-child";
      const child = pick(2)
        ? posted(childId, ++time, stamp)
        : words(childId, ++time, null);
      blocks.push(parent ? { ...child, parentBlockId: blockId } : child);
    }
  }
  return { blocks, additions, time };
}

function starter(mode: number, ask: UserRow): UserRow {
  const { messageId, timestamp } = ask;
  if (mode === 0) return ownerRow(messageId, timestamp);
  if (mode === 1) return { ...ask, providerHistory: "excluded" };
  if (mode === 2) return requestRow(alert(messageId, timestamp, "Alert"));
  return ask;
}
function ending(
  last: boolean,
  pick: PickIndex,
): "active" | "turn.stopped" | "turn.completed" {
  if (last && pick(4) === 0) return "active";
  return pick(8) === 0 ? "turn.stopped" : "turn.completed";
}

function generate(seed: number) {
  let state = seed;
  const pick = (n: number) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor((state * n) / 4294967296);
  };
  const store = new RowFoldStore("chat");

  let activeTurn: Run["activeTurn"] = null;
  let earlier: string | null = null;
  const turns = 1 + pick(3);
  let time = midnight - pick(12000);
  for (let t = 0; t < turns; t++) {
    const id = `t${t}`;
    const first = `m${t}`;
    const end = ending(t === turns - 1, pick);
    const ask = outsideRow({ ...priya(first, time), ended: end !== "active" });
    const mode = pick(8);
    const start = starter(mode, ask);
    const target = mode < 2 ? null : first;
    time += 1 + pick(3000);
    const startedAt = time;
    const begun = event("turn.started", id, first, time);
    const late = seed % 5 === 0 && mode > 2 && end !== "active";
    store.apply({
      upserts: [
        late
          ? outsideRow({ ...priya(first, ask.timestamp), ended: false })
          : start,
      ],
      events: [begun],
      activeTurnId: id,
      removes: [],
    });
    const next = bodyOf({
      seed,
      id,
      time,
      target,
      earlier,
      empty: (seed + t) % 11 === 0,
      pick,
    });
    const { blocks, additions } = next;
    time = next.time;
    additions.unshift({ ...turn(id, startedAt, blocks), timestamp: ++time });
    const done = end === "active" ? [] : [event(end, id, null, ++time)];
    if (end === "active")
      activeTurn = {
        ...runningActiveTurn(),
        turnId: id,
        startedAt,
        updatedAt: time,
        userMessageId: first,
      };
    store.apply({
      upserts: additions,
      events: done,
      activeTurnId: activeTurn?.turnId ?? null,
      removes: [],
    });
    if (late)
      store.apply({
        upserts: [start],
        events: [],
        activeTurnId: null,
        removes: [],
      });
    if (target) earlier = target;
    time += 1000;
  }
  return { store, activeTurn };
}

// The index has one identity per source row. The list can split its body
// into several parts and can split those again around a control.
function sourceId(row: TranscriptListRow): string {
  if (row.kind === "hydrated") return row.model.id;
  if (row.kind === "placeholder") return row.entry?.rowId ?? row.key;
  return row.key;
}

function summary(result: FoldedOutsideRows, seed: number) {
  const keys = result.rows.flatMap((row) =>
    row.kind === "hydrated" && row.activity ? [row.key] : [],
  );
  expect(keys, `seed=${seed} duplicate line`).toEqual([...result.lines.keys()]);
  return {
    rows: [...new Set(result.rows.map(sourceId))],
    lines: [...result.lines.values()].map(({ conversations, ...line }) => ({
      ...line,
      members: [
        ...new Set(
          conversations.flatMap((group) =>
            group.parts.map((part) => sourceId(part.row)),
          ),
        ),
      ].sort(),
      deliveries: conversations
        .flatMap((group) =>
          group.parts.flatMap((part) =>
            part.post || part.arrival
              ? [
                  JSON.stringify([
                    sourceId(part.row),
                    group.id,
                    part.post,
                    part.arrival,
                  ]),
                ]
              : [],
          ),
        )
        .sort(),
    })),
  };
}

function compare(
  skeleton: readonly RowSkeletonEntry[],
  rendered: readonly ChatMessage[],
  focused: boolean,
  seed: number,
) {
  const drawn = focused
    ? projectActivityTranscript({
        messages: rendered,
        exchangePeers: NO_EXCHANGE_PEERS,
        judgingApprovalIds: new Set(),
      })
    : rendered;
  const loaded = transcriptListRows({
    window: null,
    rendered: drawn,
    projected: rendered,
    oldHistory: null,
    splitLongTurns: true,
  }).map((row) =>
    row.kind === "fold"
      ? row
      : {
          ...row,
          ordinal: skeleton.findIndex((entry) => entry.rowId === sourceId(row)),
        },
  );
  const transcript = {
    ...windowOf({
      rowCount: skeleton.length,
      skeleton,
      skeletonComplete: true,
      invalidated: false,
      spans: [],
    }),
    focused: focused ? { ruleVersion: BOTS_VIEW_RULE_VERSION } : null,
  };
  const view = focused
    ? courierRowView({
        messages: [],
        drawn: [],
        cut: null,
        transcript,
        tailStart: skeleton.length,
        fetchStart: skeleton.length,
        saved: null,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_SKILL_CHANGES,
        omittedRowMemory: createCourierOmittedRowMemory(),
      })
    : null;
  const cold = transcriptListRows({
    window: transcript,
    rendered: [],
    projected: [],
    oldHistory: null,
    splitLongTurns: true,
  });
  // Mixed lines need their parts. A pending row also needs its body to
  // decide whether the question belongs only in the composer.
  const placeholders = transcriptRowsForView(
    cold,
    view,
  ).flatMap<TranscriptListRow>((r) =>
    r.kind === "placeholder" &&
    (r.entry?.outside?.kind === "mixed" || r.entry?.focusedClass === "pending")
      ? loaded.filter((l) => l.ordinal === r.ordinal)
      : [r],
  );
  const opened = new Set<string>();
  const indexed = summary(
    foldOutsideActivity({
      focused,
      rows: placeholders,
      turnEvents: new Map(),
      skeleton,
      opened,
    }),
    seed,
  );
  const hydrated = summary(
    foldOutsideActivity({
      focused,
      rows: loaded,
      turnEvents: outsideTurnEvents(rendered),
      skeleton,
      opened,
    }),
    seed,
  );
  expect(indexed, `seed=${seed} focused=${focused}`).toEqual(hydrated);
  return indexed;
}

it.each([10000, 10500, 11000, 11500, 24000])(
  "preserves activity through appends and hydration from seed %i",
  (first) => {
    const hook = renderHook(
      (input: RenderedMessagesInput) => useRenderedMessages(input, DISPLAY),
      { initialProps: renderedInput([], { events: [], activeTurn: null }) },
    );
    for (let seed = first; seed < first + 500; seed++) {
      const { store, activeTurn } = generate(seed);
      const input = store.projectionInput();
      const { messages, events } = input;
      const skeleton = buildRowSkeleton(
        input,
        transcriptPreviewProjection,
        null,
      );
      const incremental = store.skeletonSorted();
      expect(store.declines, `seed=${seed}`).toEqual([]);
      expect(incremental, `seed=${seed}`).toEqual(skeleton);
      hook.rerender(renderedInput(messages, { events, activeTurn }));
      const { classes } = focusedRowClasses(
        projectTranscriptRows(input),
        messages,
        events,
        null,
      );
      compare(skeleton, hook.result.current, false, seed);
      compare(
        skeleton.map((entry, i) => ({ ...entry, focusedClass: classes[i] })),
        hook.result.current,
        true,
        seed,
      );
    }
  },
);

type Attempt =
  | "queued"
  | "unknown"
  | "refused"
  | "posted"
  | "checking"
  | "failed"
  | "dismissed"
  | "confirmed";

function deliveryBlock(status: Attempt): ContentBlock {
  const at = midnight + 4100;
  switch (status) {
    case "checking":
      return post("real", at, "ask", { status, cause: null, dismissed: false });
    case "failed":
    case "dismissed":
      return post("real", at, "ask", {
        status: "failed",
        cause: "no_answer",
        dismissed: status === "dismissed",
      });
    case "confirmed":
      return posted("real", at, "ask");
    default:
      return {
        ...reply("real", at, null),
        reading: "must_read",
        externalReply: { sendId: "real", status },
      };
  }
}

const attempts: readonly Attempt[][] = [
  ["queued", "refused"],
  ["queued", "unknown", "posted"],
  ["checking", "failed", "dismissed"],
  ["checking", "confirmed"],
];
it.each([false, true])(
  "updates draft visibility and confirmed counts (later turn: %s)",
  (later) => {
    for (const sequence of attempts) {
      const store = new RowFoldStore("chat");
      const draft = words("words", midnight + 1000, null);
      const started = event("turn.started", "draft", "ask", midnight + 500);
      const events = later
        ? [
            started,
            event("turn.completed", "draft", null, midnight + 2000),
            event("turn.started", "answer", "ask", midnight + 4000),
            event("turn.completed", "answer", null, midnight + 5000),
          ]
        : [started, event("turn.completed", "draft", null, midnight + 5000)];
      const ask = outsideRow(priya("ask", midnight - 10000));
      const hook = renderHook(
        (input: RenderedMessagesInput) => useRenderedMessages(input, DISPLAY),
        { initialProps: renderedInput([], { events: [], activeTurn: null }) },
      );
      for (const [i, status] of sequence.entries()) {
        const answer = deliveryBlock(status);
        const row = later
          ? turn("answer", midnight + 4000, [answer])
          : turn("draft", midnight + 500, [draft, answer]);
        const initial = later
          ? [ask, turn("draft", midnight + 500, [draft])]
          : [ask];
        store.apply({
          upserts: i === 0 ? [...initial, row] : [row],
          events: i === 0 ? events : [],
          activeTurnId: null,
          removes: [],
        });
        const input = store.projectionInput();
        const skeleton = buildRowSkeleton(
          input,
          transcriptPreviewProjection,
          null,
        );
        expect(store.skeletonSorted(), status).toEqual(skeleton);
        hook.rerender(
          renderedInput(input.messages, { events, activeTurn: null }),
        );
        const focused = compare(skeleton, hook.result.current, true, i);
        expect(focused.lines[0].answered, status).toBe(
          status === "confirmed" || status === "posted" ? 1 : 0,
        );
        compare(skeleton, hook.result.current, false, i);
      }
      hook.unmount();
    }
  },
);

it("retracts an unposted draft when another turn posts its answer", () => {
  const messages = [
    outsideRow(priya("ask", midnight - 10000)),
    turn("draft", midnight + 500, [words("words", midnight + 1000, null)]),
    ownerRow("person", midnight + 3000),
    turn("answer", midnight + 4000, [posted("real", midnight + 4100, "ask")]),
  ];
  const events = [
    event("turn.started", "draft", "ask", midnight + 500),
    event("turn.completed", "draft", null, midnight + 2000),
    event("turn.started", "answer", "person", midnight + 4000),
    event("turn.completed", "answer", null, midnight + 5000),
  ];
  const input = { messages, events, activeTurnId: null, chatId: "chat" };
  const skeleton = buildRowSkeleton(input, transcriptPreviewProjection, null);
  const rendered = renderHook(() =>
    useRenderedMessages(
      renderedInput(messages, { events, activeTurn: null }),
      DISPLAY,
    ),
  ).result.current;
  compare(skeleton, rendered, true, 0);
  compare(skeleton, rendered, false, 0);
});

it("indexes ten Discord arrivals steered into one turn without loading their text", () => {
  const store = new RowFoldStore("chat");
  const start = midnight + 2_000;
  for (let i = 0; i < 10; i++) {
    const at = start + i * 1000;
    const id = "ask-" + i;
    const arrival = outsideRow({ ...priya(id, at), provider: "discord" });
    if (arrival.message.kind !== "external")
      throw new Error("Expected an outside message");
    const text = words("draft-" + i, at + 500, null);
    const assistant = turn(
      "batch",
      start + 1,
      i === 0 ? [text] : [steer(id, at), text],
    );
    store.apply({
      upserts: [
        { ...arrival, message: { ...arrival.message, replyable: false } },
        { ...assistant, messageId: "response-" + i, timestamp: at + 501 },
      ],
      removes: [],
      events: i === 0 ? [event("turn.started", "batch", id, start + 1)] : [],
      activeTurnId: "batch",
    });
  }
  store.apply({
    upserts: [],
    removes: [],
    events: [event("turn.completed", "batch", null, start + 10000)],
    activeTurnId: null,
  });
  const input = store.projectionInput();
  const skeleton = buildRowSkeleton(input, transcriptPreviewProjection, null);
  expect(store.declines).toEqual([]);
  expect(store.skeletonSorted()).toEqual(skeleton);
  const assistant = skeleton.filter((row) => row.role === "assistant");
  expect(assistant.map((row) => row.outside?.kind)).toEqual(
    Array(10).fill("work"),
  );
  expect(assistant[0].outside).toMatchObject({
    target: "ask-0",
    proseOnly: true,
  });
  for (const row of assistant.slice(1)) {
    expect(row.outside).toMatchObject({ workerOnly: true });
    expect(row.outside).not.toHaveProperty("target");
  }
  const rendered = renderHook(() =>
    useRenderedMessages(
      renderedInput(input.messages, { events: input.events, activeTurn: null }),
      DISPLAY,
    ),
  ).result.current;
  const { classes } = focusedRowClasses(
    projectTranscriptRows(input),
    input.messages,
    input.events,
    null,
  );
  const focused = compare(
    skeleton.map((entry, i) => ({ ...entry, focusedClass: classes[i] })),
    rendered,
    true,
    0,
  );
  const worker = compare(skeleton, rendered, false, 0);
  expect(focused.rows).toHaveLength(1);
  expect(worker.rows).toHaveLength(1);
  expect(focused.lines).toHaveLength(1);
  expect(worker.lines).toHaveLength(1);
});

it.each(["connector", "trigger"])(
  "keeps the same boundary when a %s proposal is dismissed and reopened",
  (kind) => {
    const store = new RowFoldStore("proposal");
    const events = [
      event("turn.started", "request", "ask", 11),
      event("turn.completed", "request", null, 13),
    ];
    const run = { events, activeTurn: null };
    const hook = renderHook(
      (input: RenderedMessagesInput) => useRenderedMessages(input, DISPLAY),
      { initialProps: renderedInput([], run) },
    );
    const before = outsideRow(priya("ask", 10));
    const after = outsideRow(priya("next", 14));
    let previous: readonly string[] | null = null;
    for (const [index, dismissed] of [false, true, false].entries()) {
      const stamp =
        kind === "connector"
          ? {
              connectorProposal: {
                catalogueId: "github",
                reason: "Read issues",
                dismissed,
              },
            }
          : {
              triggerProposal: {
                catalogueId: "sentry",
                scopeKey: "project:checkout-web",
                scopeLabel: "checkout-web",
                eventKind: "issue.created",
                filters: { levels: ["fatal"] },
                reason: "Check new issues",
                installSnapshot: {
                  state: "connected",
                  installKeys: ["install-1"],
                },
                dismissed,
              },
            };
      const block = contentBlockSchema.parse({
        ...call("choose", 12),
        toolName: "traycer_propose_" + kind,
        ...stamp,
      });
      const row = { ...turn("request", 11, [block]), blocksVersion: index + 1 };
      store.apply({
        upserts: index === 0 ? [before, row, after] : [row],
        events: index === 0 ? events : [],
        activeTurnId: null,
        removes: [],
      });
      const input = store.projectionInput();
      const skeleton = buildRowSkeleton(
        input,
        transcriptPreviewProjection,
        null,
      );
      expect(store.skeletonSorted()).toEqual(skeleton);
      const { classes } = focusedRowClasses(
        projectTranscriptRows(input),
        input.messages,
        events,
        null,
      );
      hook.rerender(renderedInput(input.messages, run));
      const proposal = hook.result.current.find(
        (m) => m.id === "assistant:request",
      );
      expect(proposal?.segments).toMatchObject([
        { id: "choose", kind: "tool", ...stamp },
      ]);
      const focused = compare(
        skeleton.map((entry, i) => ({ ...entry, focusedClass: classes[i] })),
        hook.result.current,
        true,
        index,
      );
      const worker = compare(skeleton, hook.result.current, false, index);
      expect(focused.lines.map((line) => line.count)).toEqual([1, 1]);
      expect(focused.rows).toEqual([
        focused.lines[0].id,
        "assistant:request",
        focused.lines[1].id,
      ]);
      expect(worker.rows).toEqual(focused.rows);
      if (previous) expect(focused.rows).toEqual(previous);
      previous = focused.rows;
    }
    hook.unmount();
  },
);
