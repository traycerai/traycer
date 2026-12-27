import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { rowRecordIds } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { focusedTurnBody } from "@traycer/protocol/persistence/chat-transcript/focused-body";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ManagedCommandStatus } from "@traycer/protocol/host/managed-command/unary-schemas";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { ToolCallBlock } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  DAY_ONE,
  DAY_TWO,
  asListed,
  call,
  drawRun,
  outsideRow,
  ownerRow,
  posted,
  priya,
  renderRows,
  reply,
  shape,
  turn,
  words,
  type ContentBlock,
  type Drawn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  alert,
  answered,
  event,
  inARow,
  ran,
  requestRow,
  steer,
  type Scene,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import { foldWorkerRequests } from "@/components/courier/courier-outside-folds";
import {
  outsideTurnEvents,
  unpostedOutsideTexts,
} from "@/components/courier/outside-events";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { threadOpenerOf } from "@/components/courier/thread-starter";
import {
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { focusedIndexLeavesOut } from "@/stores/chats/transcript-window";
import {
  questionInput,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";

const PRIVATE: Partial<ToolCallBlock> = { inputSummary: "private-command" };
const STOPPED: Partial<ToolCallBlock> = { status: "errored", stopped: true };

// A copy is read as the app reads it; these fixtures' ids are not a wire's.
const SENT_MESSAGE = z.custom<Message>();
const SENT_EVENT = z.custom<ChatEvent>();

/** `scene` as Focused view is served it: each turn reduced, or whole. */
function served({ messages, events }: Scene): Scene {
  const input = {
    messages,
    events,
    activeTurnId: null,
    chatId: "chat-1",
  };
  const rows = projectTranscriptRows(input);
  const { classes, checked, exchangeAgentIds } = focusedRowClasses(
    rows,
    messages,
    events,
    null,
  );
  let sent: Scene = { messages, events };
  for (const [turnKey, turn] of checked) {
    if (turn === "unknown") continue;
    const whole = rows.some(
      ({ source }, index) =>
        "turnKey" in source &&
        source.turnKey === turnKey &&
        classes[index] === "full",
    );
    if (whole) continue;
    const body = focusedTurnBody({ turnKey, ...turn, live: false });
    if ("declined" in body) continue;
    const records = new Map(
      body.records.map((r) => [r.messageId, SENT_MESSAGE.parse(r)]),
    );
    const kept = new Map(
      body.events.map((e) => [e.eventId, SENT_EVENT.parse(e)]),
    );
    const own = new Set([
      ...turn.records.map((r) => r.messageId),
      ...turn.steeredUsers.keys(),
    ]);
    const decorating = new Set(turn.events.map((e) => e.eventId));
    sent = {
      messages: sent.messages.flatMap((message) =>
        own.has(message.messageId)
          ? (records.get(message.messageId) ?? [])
          : [message],
      ),
      events: sent.events.flatMap((e) =>
        decorating.has(e.eventId) ? (kept.get(e.eventId) ?? []) : [e],
      ),
    };
  }
  // Only rows this viewer loads supply records. Steers carry no lifecycle events.
  const skeleton = buildRowSkeleton(input, transcriptPreviewProjection, null);
  const peers = new Set<string>();
  const ids = rows.flatMap(({ source }, i) => {
    const entry = {
      ...skeleton[i],
      focusedClass: classes[i],
      focusedExchangeAgentIds: [...(exchangeAgentIds[i] ?? [])],
    };
    return focusedIndexLeavesOut(entry, peers) ? [] : [rowRecordIds(source)];
  });
  return {
    messages: sent.messages.filter((m) =>
      ids.some((r) => r.messageIds.includes(m.messageId)),
    ),
    events: sent.events.filter((e) =>
      ids.some((r) => r.eventIds.includes(e.eventId)),
    ),
  };
}

function drawFull(scene: Scene, open: ReadonlyArray<string>): Drawn {
  return drawRun(
    scene.messages,
    { events: scene.events, activeTurn: null },
    open,
    asListed,
  );
}

/** Draws `scene`, and checks that what Focused view is served draws alike. */
function draw(scene: Scene, open: ReadonlyArray<string>): Drawn {
  const full = drawFull(scene, open);
  const wire = served(scene);
  const reduced = drawFull(wire, open);
  expect(shape(reduced.rows)).toEqual(shape(full.rows));
  expect([...reduced.hiddenRowIds]).toEqual([...full.hiddenRowIds]);
  expect(marks(reduced)).toEqual(marks(full));
  expect(threadOpenerOf(reduced.rendered, null)).toEqual(
    threadOpenerOf(full.rendered, null),
  );
  expect(unposted(wire)).toEqual(unposted(scene));
  return full;
}

/** Who starts and ends a run of messages in what is drawn. */
function marks({ rows }: Drawn) {
  return courierThreadMarks(rows, {
    now: DAY_ONE * 2,
    unseen: null,
    greetedAt: null,
    teamChat: true,
    group: true,
    authors: null,
    viewerUserId: null,
    ownerUserId: null,
  });
}

function boxes(drawn: Pick<Drawn, "rows">) {
  return drawn.rows.map((row) =>
    row.kind === "hydrated" ? (row.outsideFold?.box ?? null) : null,
  );
}

function heads(drawn: Pick<Drawn, "rows">) {
  return drawn.rows.flatMap((row) => {
    const head = row.kind === "hydrated" ? row.outsideFold?.head : null;
    return head === null || head === undefined ? [] : [head];
  });
}

const FIRST = { first: true, last: false, titled: false };
const LAST = { first: false, last: true, titled: false };

describe("a webhook's finished request", () => {
  it.each([
    { title: "Disk is full", label: "Alerts · Disk is full" },
    { title: null, label: "Alerts" },
  ])("folds with the bot's words under $label", ({ title, label }) => {
    const scene = answered([alert("r1", DAY_ONE, title)]);

    const closed = draw(scene, []);
    expect(shape(closed.rows)).toEqual([`r1 [${label} · 1]`]);
    expect([...closed.hiddenRowIds]).toEqual(["assistant:t1"]);

    const open = draw(scene, ["r1"]);
    expect(shape(open.rows)).toEqual([`r1 (${label} · 1)`, "assistant:t1 end"]);
    expect(boxes(open)).toEqual([FIRST, LAST]);
  });

  it("folds on its computer's ended alone", () => {
    const scene = {
      messages: answered([alert("r1", DAY_ONE, "Disk")]).messages.map(
        (message, index) =>
          index === 0
            ? requestRow({ ...alert("r1", DAY_ONE, "Disk"), ended: true })
            : message,
      ),
      events: [],
    };

    // A host's turn has its events, so this scene is not one it serves.
    expect(shape(drawFull(scene, []).rows)).toEqual(["r1 [Alerts · Disk · 1]"]);
  });

  it("folds once a second attempt on it completed", () => {
    const first = answered([alert("r1", DAY_ONE, "Disk")]);
    const failed = [
      event("turn.started", "t0", "r1", DAY_ONE),
      {
        ...event("turn.interrupted", "t0", null, DAY_ONE),
        severity: "error" as const,
      },
    ];

    const drawn = draw(
      { messages: first.messages, events: [...failed, ...first.events] },
      [],
    );

    expect(shape(drawn.rows)).toEqual(["r1 [Alerts · Disk · 1]"]);
  });
});

describe("one divider over several requests", () => {
  it("counts four equal ones, and boxes each turn when opened", () => {
    const scene = answered(inARow(["Disk", "Disk", "Disk", "Disk"]));

    expect(shape(draw(scene, []).rows)).toEqual(["r1 [Alerts · Disk · 4]"]);
    const open = draw(scene, ["r1"]);
    expect(boxes(open)).toEqual([
      FIRST,
      LAST,
      FIRST,
      LAST,
      FIRST,
      LAST,
      FIRST,
      LAST,
    ]);
    expect(heads(open).map((head) => head.requests)).toEqual([undefined]);
  });

  it("does not join equal ones around a different title", () => {
    const drawn = draw(answered(inARow(["Disk", "Queue", "Disk"])), []);

    expect(shape(drawn.rows)).toEqual([
      "r1 [Alerts · Disk · 1]",
      "r2 [Alerts · Queue · 1]",
      "r3 [Alerts · Disk · 1]",
    ]);
  });

  it.each([
    {
      differs: "webhook",
      later: { ...alert("r2", DAY_ONE + 10, "Disk"), bindingId: "b2" },
    },
    { differs: "day", later: alert("r2", DAY_TWO, "Disk") },
  ])("does not join the same title of another $differs", ({ later }) => {
    const drawn = draw(answered([alert("r1", DAY_ONE, "Disk"), later]), []);

    expect(shape(drawn.rows)).toEqual([
      "r1 [Alerts · Disk · 1]",
      "r2 [Alerts · Disk · 1]",
    ]);
  });

  function together(titles: ReadonlyArray<string>): Scene {
    const [a, b, c] = inARow(titles);
    return {
      messages: [
        requestRow(a),
        requestRow(b),
        requestRow(c),
        turn("t1", a.at + 100, [
          steer(b.id, a.at + 101),
          steer(c.id, a.at + 102),
          words("w1", a.at + 103, null),
        ]),
      ],
      events: ran("t1", a.id, a.at + 100),
    };
  }

  it("counts different ones one turn took in as requests, in one titled box", () => {
    const scene = together(["Disk", "Queue", "Latency"]);
    const closed = draw(scene, []);

    expect(heads(closed)).toEqual([
      expect.objectContaining({
        label: "Alerts",
        count: 3,
        requests: true,
      }),
    ]);
    expect(closed.rows).toHaveLength(1);
    const inBox = boxes(draw(scene, ["r1"]));
    expect(inBox.every((box) => box?.titled === true)).toBe(true);
    expect(inBox.filter((box) => box?.first === true)).toHaveLength(1);
    expect(inBox.filter((box) => box?.last === true)).toHaveLength(1);
  });

  it("names the title over equal ones one turn took in", () => {
    const closed = draw(together(["Disk", "Disk", "Disk"]), []);

    expect(shape(closed.rows)).toEqual(["r1 [Alerts · Disk · 3]"]);
    expect(heads(closed)[0].requests).toBeUndefined();
  });
});

const AT = DAY_ONE + 1;
const REQUEST = alert("r1", DAY_ONE, "Disk");
const WORDS = words("w1", AT, null);

function oneTurn(blocks: ReadonlyArray<ContentBlock>): Scene {
  return {
    messages: [requestRow(REQUEST), turn("t1", AT, blocks)],
    events: ran("t1", "r1", AT),
  };
}

const PLAIN = oneTurn([WORDS]);

function ending(
  type: "turn.stopped" | "turn.interrupted",
  severity: "info" | "error",
): Scene {
  return {
    ...PLAIN,
    events: [
      event("turn.started", "t1", "r1", AT),
      { ...event(type, "t1", null, AT + 1), severity },
    ],
  };
}

const CARDS: ReadonlyArray<readonly [string, ContentBlock]> = [
  [
    "a question",
    {
      ...call("question", AT),
      request: stampOf("q1", questionInput(null, []), null),
    },
  ],
  [
    "a decided approval",
    {
      type: "approval",
      blockId: "approval",
      status: "completed",
      timestamp: AT,
      toolName: "Bash",
      description: "Run it",
      inputSummary: null,
      inputDetail: null,
      decision: { approved: true, reason: null },
      request: null,
    },
  ],
  [
    "a dismissed trigger card",
    {
      ...call("trigger", AT),
      triggerProposal: {
        catalogueId: "sentry",
        scopeKey: "project:checkout-web",
        scopeLabel: "checkout-web",
        eventKind: "issue.created",
        filters: {},
        reason: "Watch checkout errors.",
        installSnapshot: { state: "disconnected" as const },
        dismissed: true,
      },
    },
  ],
  [
    "an added webhook card",
    {
      ...call("webhook", AT),
      webhook: {
        kind: "ask",
        bindingId: "b1",
        name: "Alerts",
        instruction: "Look into it.",
        receiverChatId: null,
        state: "done",
        reason: null,
      },
    },
  ],
];

function sentTo(receiverAgentId: string): ToolCallBlock {
  return {
    ...call("handed-over", AT),
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId,
      message: "Look into it.",
      responseId: null,
      expectReply: false,
    },
  };
}

/** A call that started a shell, as its block is left once the call returned. */
function shell(
  lastStatus: ManagedCommandStatus,
  deleted: boolean,
): ToolCallBlock {
  return {
    ...call("shell", AT),
    toolName: "mcp__traycer_a2a__traycer_run_shell",
    managedCommand: {
      event: "started",
      commandId: "command-1",
      description: "deploy watcher",
      monitoring: false,
      cwd: null,
      lastStatus,
      deleted,
    },
  };
}

const RUNNING: ManagedCommandStatus = {
  state: "running",
  pid: 1,
  startedAtMs: AT,
};

describe("a browser shortcut on a completed webhook", () => {
  const browserSession = {
    hostId: "studio",
    sessionId: "trail",
    tabId: "map",
    profile: "primary",
  } as const;
  const card: ContentBlock = {
    type: "text",
    blockId: "card",
    status: "completed",
    timestamp: AT + 2,
    text: "Browser · Primary",
    providerNotice: null,
    browserSession,
  };

  it("keeps the only visible action outside the fold", () => {
    const scene = oneTurn([card]);
    const full = drawFull(scene, []);
    expect(full.hiddenRowIds.size).toBe(0);
    expect(draw(scene, []).rows).toEqual(full.rows);
    expect(ownWords(scene)).toEqual([]);
  });

  it("retains the actual tab in the reduced turn", () => {
    const wire = served(oneTurn([card]));
    const blocks = wire.messages.flatMap((message) =>
      message.role === "assistant" ? message.blocks : [],
    );
    expect(blocks).toContainEqual(
      expect.objectContaining({ blockId: "card", browserSession }),
    );
  });

  it("keeps the preceding unposted answer in full and reduced history", () => {
    expect(ownWords(oneTurn([WORDS, card]))).toEqual(["w1"]);
  });
});

describe("a webhook's request that stays in full", () => {
  it.each<{ readonly holds: string; readonly scene: Scene }>([
    {
      holds: "a turn that is still running",
      scene: {
        ...PLAIN,
        events: [event("turn.started", "t1", "r1", AT)],
      },
    },
    { holds: "a stopped turn", scene: ending("turn.stopped", "info") },
    { holds: "a failed turn", scene: ending("turn.interrupted", "error") },
    {
      holds: "a stopped turn, though its computer says it ended",
      scene: {
        ...ending("turn.stopped", "info"),
        messages: [
          requestRow({ ...REQUEST, ended: true }),
          turn("t1", AT, [WORDS]),
        ],
      },
    },
    {
      holds: "an error the completed turn shows",
      scene: oneTurn([
        WORDS,
        {
          type: "error",
          blockId: "failure",
          status: "completed",
          timestamp: AT,
          message: "The model is unavailable.",
          recoverable: false,
          code: null,
          failure: null,
        },
      ]),
    },
    {
      holds: "a message to the person",
      scene: oneTurn([WORDS, reply("note", AT, null)]),
    },
    {
      holds: "a post into Slack",
      scene: oneTurn([WORDS, posted("sent", AT, null)]),
    },
    ...CARDS.map(([holds, block]) => ({
      holds,
      scene: oneTurn([WORDS, block]),
    })),
    {
      holds: "a command it started that still runs",
      scene: oneTurn([
        {
          ...call("shell", AT),
          toolName: "Bash",
          status: "streaming",
          backgroundTask: true,
        },
        WORDS,
      ]),
    },
    {
      holds: "a shell it started that still runs",
      scene: oneTurn([shell(RUNNING, false), WORDS]),
    },
    {
      holds: "a message to a worker",
      scene: oneTurn([sentTo("worker-9"), WORDS]),
    },
    {
      holds: "a message to the person that did not reach them",
      scene: oneTurn([
        { ...reply("lost", AT, null), status: "errored", error: "No app." },
        WORDS,
      ]),
    },
    {
      holds: "a person's message steered in after it",
      scene: {
        messages: [
          requestRow(REQUEST),
          ownerRow("mine", AT),
          turn("t1", AT, [steer("mine", AT), WORDS]),
        ],
        events: PLAIN.events,
      },
    },
  ])("is not folded with $holds", ({ scene }) => {
    const drawn = draw(scene, []);

    expect(drawn.rows).toBe(drawn.listed);
    expect(drawn.hiddenRowIds.size).toBe(0);
  });

  it.each<{ readonly once: string; readonly block: ContentBlock }>([
    {
      once: "ended",
      block: shell(
        { state: "exited", exitCode: 0, signal: null, exitedAtMs: AT },
        false,
      ),
    },
    { once: "was deleted", block: shell(RUNNING, true) },
  ])("folds once the shell it started $once", ({ block }) => {
    const drawn = draw(oneTurn([block, WORDS]), []);

    expect(heads(drawn).map((head) => head.events)).toEqual([["r1"]]);
  });

  it("is not folded while the computer says its turn is the running one", () => {
    const drawn = drawRun(
      PLAIN.messages,
      {
        events: PLAIN.events,
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "t1",
          status: "running",
          harnessId: "claude",
          model: "claude-sonnet",
          profileId: null,
          userMessageId: "r1",
          startedAt: AT,
          updatedAt: AT,
          reasoningEffort: null,
          serviceTier: null,
        },
      },
      [],
      asListed,
    );

    expect(drawn.hiddenRowIds.size).toBe(0);
    expect(heads(drawn)).toEqual([]);
  });

  it("is not folded while a slice of its turn is not loaded", () => {
    const drawn = drawRun(
      PLAIN.messages,
      { events: PLAIN.events, activeTurn: null },
      [],
      (rows) => [
        ...rows,
        {
          kind: "placeholder",
          key: "unloaded",
          ordinal: 2,
          entry: null,
          provenance: "index",
        },
      ],
    );

    expect(heads(drawn)).toEqual([]);
  });

  it("folds when the bot wrote to a worker before it came", () => {
    const later = alert("r2", AT + 1, "Queue");
    const drawn = draw(
      {
        messages: [
          requestRow(REQUEST),
          requestRow(later),
          turn("t1", AT, [sentTo("worker-9"), steer("r2", AT + 1), WORDS]),
        ],
        events: PLAIN.events,
      },
      [],
    );

    expect(heads(drawn).map((head) => head.events)).toEqual([["r2"]]);
  });

  it("folds with a person's message steered in before it", () => {
    const earlier = alert("r2", DAY_ONE + 2, "Queue");
    const drawn = draw(
      {
        messages: [
          requestRow(REQUEST),
          ownerRow("mine", AT),
          requestRow(earlier),
          turn("t1", AT + 5, [
            steer("mine", AT),
            steer("r2", AT + 6),
            words("w1", AT + 7, null),
          ]),
        ],
        events: ran("t1", "r1", AT),
      },
      [],
    );

    expect(heads(drawn).map((head) => head.events)).toEqual([["r2"]]);
  });
});

/** The words nobody outside got, the same from what Focused view is served. */
function ownWords(scene: Scene): ReadonlyArray<string> {
  const full = unposted(scene);
  expect(unposted(served(scene))).toEqual(full);
  return full;
}

function unposted(messages: Scene): ReadonlyArray<string> {
  return [
    ...unpostedOutsideTexts(
      renderRows(messages.messages, {
        events: messages.events,
        activeTurn: null,
      }),
    ),
  ];
}

describe("the bot's words on a webhook's request", () => {
  it("are drawn when it wrote to nobody", () => {
    expect(ownWords(PLAIN)).toEqual(["w1"]);
  });

  it("are not drawn when it also wrote to the person", () => {
    expect(ownWords(oneTurn([WORDS, reply("note", AT + 1, null)]))).toEqual([]);
  });

  it("are drawn under a second request the send came before", () => {
    const later = alert("r2", DAY_ONE + 2, "Queue");
    const messages: ReadonlyArray<Message> = [
      requestRow(REQUEST),
      requestRow(later),
      turn("t1", AT + 5, [
        reply("note", AT + 6, null),
        steer("r2", AT + 7),
        words("w2", AT + 8, null),
      ]),
    ];

    expect(ownWords({ messages, events: ran("t1", "r1", AT) })).toEqual(["w2"]);
  });
});

describe("a second request a turn took in and left open", () => {
  const later = alert("r2", DAY_ONE + 2, "Queue");

  it.each<{ readonly holds: string; readonly block: ContentBlock }>([
    { holds: "a running shell", block: shell(RUNNING, false) },
    {
      holds: "a command still running behind it",
      block: {
        ...call("bash", AT),
        toolName: "Bash",
        status: "streaming",
        backgroundTask: true,
      },
    },
    {
      holds: "a send that reached nobody",
      block: {
        ...reply("lost", AT, null),
        status: "errored",
        error: "No app.",
      },
    },
    {
      holds: "a stopped send to an agent",
      block: { ...sentTo("worker-9"), ...STOPPED },
    },
  ])("stays in full over $holds", ({ block }) => {
    const scene: Scene = {
      messages: [
        requestRow(REQUEST),
        requestRow(later),
        turn("t1", AT + 3, [
          steer("r2", AT + 1),
          block,
          words("w2", AT + 8, "r2"),
        ]),
      ],
      events: PLAIN.events,
    };

    expect(shape(draw(scene, []).rows)).toEqual(
      shape(drawFull(scene, []).rows),
    );
    expect(ownWords(scene)).toEqual([]);
  });
});

describe("a webhook's request beside other messages", () => {
  it("joins neither the owner's message nor a finished Slack exchange", () => {
    const hook = answered([alert("r1", DAY_ONE, "Disk")]);
    const drawn = draw(
      {
        messages: [
          ...hook.messages,
          ownerRow("mine", DAY_ONE + 5),
          outsideRow(priya("ask", DAY_ONE + 6)),
          turn("t9", DAY_ONE + 7, [words("a9", DAY_ONE + 7, "ask")]),
        ],
        events: hook.events,
      },
      [],
    );

    expect(shape(drawn.rows)).toEqual([
      "r1 [Alerts · Disk · 1]",
      "mine",
      "ask [Priya Shah · #eng · 1]",
    ]);
  });
});

/** A worker's chat draws the rendered rows as they are. */
function drawWorker(scene: Scene, open: ReadonlyArray<string>) {
  const rendered = renderRows(scene.messages, {
    events: scene.events,
    activeTurn: null,
  });
  const listed = transcriptRowsForView(
    transcriptListRows({
      window: null,
      rendered,
      projected: rendered,
      splitLongTurns: true,
      oldHistory: null,
    }),
    null,
  );
  return {
    listed,
    ...foldWorkerRequests({
      rows: listed,
      turnEvents: outsideTurnEvents(rendered),
      openEvents: new Set(open),
    }),
  };
}

function modelsAndParts(rows: ReadonlyArray<TranscriptListRow>) {
  return rows.map((row) =>
    row.kind === "hydrated" ? { model: row.model, part: row.part } : null,
  );
}

const SHELL: ContentBlock = { ...call("shell", AT), toolName: "Bash" };

describe("a webhook's finished request in a worker's chat", () => {
  it("folds past the worker's own tools, and opens on the very rows it took", () => {
    const later = alert("r2", DAY_ONE + 2, "Queue");
    const scene: Scene = {
      messages: [
        requestRow(REQUEST),
        requestRow(later),
        turn("t1", AT + 5, [
          SHELL,
          words("w1", AT + 6, null),
          steer("r2", AT + 7),
          words("w2", AT + 8, null),
        ]),
      ],
      events: ran("t1", "r1", AT),
    };

    const closed = drawWorker(scene, []);
    expect(shape(closed.rows)).toEqual(["r1 [Alerts · 2]"]);

    const opened = drawWorker(scene, ["r1"]);
    expect(
      opened.listed.some((row) => row.kind === "hydrated" && row.part),
    ).toBe(true);
    const drawnRows = modelsAndParts(opened.rows);
    const listedRows = modelsAndParts(opened.listed);
    expect(drawnRows).toHaveLength(listedRows.length);
    drawnRows.forEach((row, index) => {
      expect(row?.model).toBe(listedRows[index]?.model);
      expect(row?.part).toBe(listedRows[index]?.part);
    });
    expect(boxes(opened)).not.toContain(null);
  });

  it.each([
    {
      told: "its bot",
      send: {
        ...call("to-bot", AT),
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageSend: {
          receiverAgentId: "bot-9",
          message: "Disk is full.",
          responseId: null,
          expectReply: false,
        },
      },
    },
    { told: "the person", send: reply("to-person", AT, null) },
  ])("stays in full once it told $told", ({ send }) => {
    const drawn = drawWorker(oneTurn([SHELL, send, WORDS]), []);

    expect(drawn.hiddenRowIds.size).toBe(0);
    expect(heads(drawn)).toEqual([]);
  });

  it("leaves a finished Slack message as it was", () => {
    const hook = answered([alert("r1", DAY_ONE, "Disk")]);
    const drawn = drawWorker(
      {
        messages: [
          ...hook.messages,
          outsideRow(priya("ask", DAY_ONE + 5)),
          turn("t9", DAY_ONE + 6, [words("a9", DAY_ONE + 6, "ask")]),
        ],
        events: hook.events,
      },
      [],
    );

    expect(shape(drawn.rows)).toEqual([
      "r1 [Alerts · Disk · 1]",
      "ask",
      "assistant:t9",
    ]);
    expect(drawn.rows[1]).toBe(
      drawn.listed.find((row) => row.key === drawn.rows[1].key),
    );
  });

  it("counts four equal ones", () => {
    const title = "Queue is growing";
    const scene = answered(inARow([title, title, title, title]));

    expect(shape(drawWorker(scene, []).rows)).toEqual([
      `r1 [Alerts · ${title} · 4]`,
    ]);
  });
});

it("keeps one writer's messages one run when a turn took the second in", () => {
  const a = DAY_ONE + 1;
  const written = (id: string, at: number) => {
    const row = outsideRow({ ...priya(id, at), ended: false });
    if (row.message.kind !== "external") throw new Error("not from outside");
    return {
      ...row,
      message: {
        ...row.message,
        sender: { ...row.message.sender, accountId: "same" },
      },
    };
  };
  const scene = {
    messages: [
      written("m1", a),
      written("m2", a + 3),
      turn("t1", a + 1, [steer("m2", a + 3), words("w2", a + 8, "m2")]),
    ],
    events: ran("t1", "m1", a),
  };

  expect([...marks(draw(scene, [])).authorStart]).toEqual(["m1"]);
});

it("keeps who opened the chat when the first one outside to write joins", () => {
  const joined = outsideRow({ ...priya("m2", DAY_ONE + 4), ended: false });
  if (joined.message.kind !== "external") throw new Error("not from outside");
  const scene: Scene = {
    messages: [
      requestRow(alert("m1", DAY_ONE + 1, "Disk")),
      {
        ...joined,
        message: { ...joined.message, fromCreator: true, replyable: false },
      },
      turn("t1", DAY_ONE + 2, [
        steer("m2", DAY_ONE + 4),
        words("w2", DAY_ONE + 8, "m2"),
      ]),
    ],
    events: ran("t1", "m1", DAY_ONE + 2),
  };

  expect(threadOpenerOf(draw(scene, []).rendered, null)?.kind).toBe("creator");
});

it("serves none of what the bot ran or sent with the facts it keeps", () => {
  const request = alert("r1", DAY_ONE, "Disk");
  const scene: Scene = {
    messages: [
      requestRow(request),
      turn("t1", request.at + 1, [
        { ...shell(RUNNING, false), ...PRIVATE },
        sentTo("worker-9"),
        words("w1", request.at + 8, null),
      ]),
    ],
    events: ran("t1", "r1", request.at + 1),
  };

  const sent = JSON.stringify(served(scene));

  expect(JSON.stringify(scene)).toContain("private-command");
  expect(sent).not.toContain("private-command");
  expect(sent).not.toBe(JSON.stringify(scene));
  draw(scene, []);
});

function sentRows(scene: Scene) {
  const rows = projectTranscriptRows({
    ...scene,
    activeTurnId: null,
    chatId: "chat-1",
  });
  const { classes } = focusedRowClasses(
    rows,
    scene.messages,
    scene.events,
    null,
  );
  const ids = rows.flatMap(({ source }, i) =>
    classes[i] === "none" ? [] : [rowRecordIds(source)],
  );
  const copy = served(scene);
  const wire = {
    messages: copy.messages.filter((m) =>
      ids.some((r) => r.messageIds.includes(m.messageId)),
    ),
    events: copy.events.filter((e) =>
      ids.some((r) => r.eventIds.includes(e.eventId)),
    ),
  };
  return { wire, classes };
}
it("wire proof after a second webhook joins", () => {
  const scene = {
    messages: [
      requestRow(REQUEST),
      requestRow(alert("r2", AT + 1, "Queue")),
      turn("t1", AT, [steer("r2", AT + 1), words("w2", AT + 2, null)]),
    ],
    events: PLAIN.events,
  };
  const { wire, classes } = sentRows(scene);
  expect(unposted(scene)).toEqual(["w2"]);
  expect(unposted(wire), JSON.stringify(classes)).toEqual(unposted(scene));
});
it("wire proof after the bot completed with only a private read", () => {
  const scene = oneTurn([call("read", AT)]);
  const { wire, classes } = sentRows(scene);
  expect(shape(drawFull(wire, []).rows), JSON.stringify(classes)).toEqual(
    shape(drawFull(scene, []).rows),
  );
});
it("wire proof with the existing PLAIN scene", () => {
  const { wire, classes } = sentRows(PLAIN);
  expect(unposted(wire), JSON.stringify(classes)).toEqual(unposted(PLAIN));
});

it("loads the last words of an outside turn without the private read before them", () => {
  const scene = oneTurn([{ ...call("read", AT), ...PRIVATE }, WORDS]);
  const wire = served(scene);
  expect(
    wire.messages.find((record) => record.role === "assistant")?.blocks,
  ).toEqual([
    expect.objectContaining({ type: "text", blockId: "w1", text: "w1" }),
  ]);
  expect(unposted(wire)).toEqual(["w1"]);
});

it("loads an outside turn even when the viewer does not see its exchange", () => {
  const scene = oneTurn([sentTo("worker-9")]);
  const wire = served(scene);
  expect(wire.events.map((event) => event.eventId)).toEqual(
    scene.events.map((event) => event.eventId),
  );
  expect(JSON.stringify(wire)).not.toContain("Look into it.");
  draw(scene, []);
});
