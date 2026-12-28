import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatSessionState } from "../chat-session-store";
import { transcriptListRows } from "../transcript-list-rows";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { chatEventSchema } from "@traycer/protocol/persistence/epic/chat-events";
import {
  buildTranscriptRecordLookup,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  savedToolCall,
  savedTurn,
} from "@/__tests__/browser/saved-conversation-messages";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import {
  answer,
  createHarness,
  focusedFrame,
  inIndex,
  oneRow,
  streamAt,
  viewsOf,
  type FakeStream,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  runningActiveTurn,
  hostSnapshot,
  hostSkeleton,
  hostAnswer,
  type HostTranscript,
  userMessage,
} from "./held-records-host-fixture";
import { askAt } from "./focused-exchange-chat-fixtures";
import { turnEvent } from "./range-record-fixtures";

const active = runningActiveTurn();
const prompt = userMessage("new-prompt", 50);
function sent(message: string) {
  return savedTurn("reply", "Bot", [
    savedToolCall("send", "traycer_reply", 60, {
      detail: "",
      stamps: {
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message,
          responseId: null,
          expectReply: false,
        },
      },
    }),
  ]);
}
const saved = sent("The parcel arrived.");
const work = {
  ...saved,
  turnId: active.turnId,
  startedAt: 51,
  timestamp: 52,
  blocksVersion: 1,
  blocks: [savedToolCall("lookup", "track", 51, { detail: "", stamps: {} })],
};
// A reduced Focused record omits the private tool and blocksVersion.
const reply = { ...saved, turnId: active.turnId, startedAt: 51, timestamp: 61 };
function publish(
  stream: FakeStream,
  input: {
    epoch: number;
    body: typeof saved;
    retry?: typeof saved;
    detailed?: boolean;
    deferred?: boolean;
    legacyStatus?: boolean;
    current: typeof active | null;
    ending: "turn.completed" | "turn.interrupted" | "turn.stopped" | null;
  },
) {
  const { epoch, body, current, ending } = input;
  const messages = input.retry ? [prompt, body, input.retry] : [prompt, body];
  const events = [
    chatEventSchema.parse({
      ...turnEvent("start", body.turnId ?? active.turnId),
      type: "turn.started",
      timestamp: body.startedAt,
    }),
  ];
  if (ending !== null)
    events.push(
      chatEventSchema.parse({
        ...turnEvent("end", body.turnId ?? active.turnId),
        type: ending,
        timestamp: body.timestamp,
      }),
    );
  if (input.retry && current)
    events.push(
      chatEventSchema.parse({
        ...turnEvent("retry", current.turnId),
        type: "turn.started",
        timestamp: current.startedAt,
      }),
    );
  const records = {
    chatId: CHAT_ID,
    messages,
    events,
    activeTurnId: current?.turnId ?? null,
  };
  const host: HostTranscript = {
    rows: projectTranscriptRows(records),
    entries: buildRowSkeleton(records, () => "", null).map((entry, i) =>
      input.detailed
        ? entry
        : {
            ...entry,
            focusedClass:
              entry.role === "assistant" &&
              (ending === null || (input.retry && i === 2))
                ? "pending"
                : "drawn",
          },
    ),
    lookup: buildTranscriptRecordLookup(records.messages, records.events),
  };
  const frame = hostSnapshot(host, epoch);
  const base = input.detailed ? frame : focusedFrame(frame);
  answer(stream, {
    ...base,
    snapshot: {
      ...base.snapshot,
      tail: input.deferred
        ? {
            fromOrdinal: host.rows.length,
            rowIds: [],
            messages: [],
            events: [],
          }
        : base.snapshot.tail,
      activeTurn: current,
      runStatus: current === null ? "idle" : "running",
      ...(input.legacyStatus ? {} : { turnInProgress: current !== null }),
    },
  });
  return () => {
    stream.callbacks.onSkeletonChunk(
      hostSkeleton(host, epoch, {
        fromOrdinal: 0,
        toOrdinal: host.rows.length,
      }),
    );
    return host;
  };
}

function rendered(chat: ChatSessionState) {
  const { result, unmount } = renderHook(() =>
    useRenderedMessages(
      {
        ...renderedInput([]),
        messages: chat.messages,
        events: chat.events,
        activeTurn: chat.activeTurn,
        runStatus: chat.runStatus,
        liveAssistantMessage: chat.liveAssistantMessage,
        rowContext: chat.transcriptRowContext,
      },
      DISPLAY,
    ),
  );
  const projected = result.current;
  unmount();
  return projected;
}

it.each([
  "turn.completed",
  "turn.interrupted",
  "turn.stopped",
  "next turn",
] as const)(
  "shows the saved reply once after a disconnect across %s",
  (ending) => {
    vi.useFakeTimers();
    const harness = createHarness("focused", true);
    try {
      const stream = streamAt(harness.session, 0);
      publish(stream, {
        epoch: 1,
        body: work,
        current: active,
        ending: null,
      })();
      const state = harness.handle.store.getState;
      expect(state().activeTurn?.turnId).toBe(active.turnId);
      expect(state().messages).toContainEqual(work);
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      vi.advanceTimersByTime(180_000);
      const finish = publish(stream, {
        epoch: 2,
        body: reply,
        current:
          ending === "next turn"
            ? { ...active, turnId: "next", userMessageId: "another-prompt" }
            : null,
        ending: ending === "next turn" ? "turn.completed" : ending,
      });
      // Even before the new index arrives, the answer belongs to its own turn.
      expect(state().messages).toContainEqual(reply);
      finish();
      const chat = state();
      const shown = projectCourierTranscript({
        messages: rendered(chat),
        judgingApprovalIds: new Set(),
        exchangePeers: NO_EXCHANGE_PEERS,
      });
      expect(
        shown.flatMap((row) =>
          row.role === "assistant"
            ? row.segments.flatMap((segment) =>
                segment.kind === "text" ? [segment.markdown] : [],
              )
            : [],
        ),
      ).toEqual(["The parcel arrived."]);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  },
);

it.each(["same connection", "same turn after reconnect"])(
  "keeps a newer live reply on the %s",
  (mode) => {
    const harness = createHarness("focused", true);
    try {
      const stream = streamAt(harness.session, 0);
      publish(stream, {
        epoch: 1,
        body: reply,
        current: active,
        ending: null,
      })();
      const reconnect = mode === "same turn after reconnect";
      if (reconnect)
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      publish(stream, {
        epoch: reconnect ? 2 : 1,
        body: work,
        current: reconnect ? active : null,
        ending: null,
      })();
      expect(harness.handle.store.getState().messages).toContainEqual(reply);
    } finally {
      harness.handle.dispose();
    }
  },
);

it("keeps a finished attempt separate from a retry of the same prompt", () => {
  const harness = createHarness("focused", true);
  try {
    const stream = streamAt(harness.session, 0);
    publish(stream, { epoch: 1, body: work, current: active, ending: null })();
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    const current = {
      ...active,
      turnId: "retry",
      startedAt: 65,
      updatedAt: 66,
    };
    const retry = {
      ...work,
      messageId: "second",
      turnId: current.turnId,
      startedAt: 65,
      timestamp: 66,
    };
    const finish = publish(stream, {
      epoch: 2,
      body: reply,
      retry,
      current,
      ending: "turn.interrupted",
    });
    const state = harness.handle.store.getState;
    expect(state().messages).toEqual([prompt, reply, retry]);
    finish();
    expect(state().messages).toEqual([prompt, reply, retry]);
  } finally {
    harness.handle.dispose();
  }
});

it.each([
  { userMessageId: null, live: reply, earlier: work },
  {
    userMessageId: active.userMessageId,
    live: {
      ...reply,
      blocks: [...work.blocks, ...reply.blocks],
      blocksVersion: 3,
    },
    earlier: { ...reply, blocks: [] },
  },
])(
  "keeps live blocks across a provider rename for prompt $userMessageId until the turn settles",
  ({ userMessageId, live, earlier }) => {
    const harness = createHarness("focused", true);
    try {
      const stream = streamAt(harness.session, 0);
      const launch = { ...active, userMessageId };
      const provider = { ...launch, turnId: "provider" };
      publish(stream, {
        epoch: 1,
        body: live,
        current: launch,
        ending: null,
      })();
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      const shorter = { ...earlier, turnId: provider.turnId };
      const finish = publish(stream, {
        epoch: 2,
        body: shorter,
        current: provider,
        ending: null,
      });
      const state = harness.handle.store.getState;
      expect(state().messages).toContainEqual({
        ...live,
        turnId: provider.turnId,
      });
      finish();
      expect(state().messages).toContainEqual({
        ...live,
        turnId: provider.turnId,
      });
      stream.callbacks.onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        runStatus: "idle",
        activeTurn: null,
        pendingFallback: undefined,
        pendingReturn: undefined,
        lastFailedAttempt: undefined,
      });
      const final = { ...reply, turnId: provider.turnId, timestamp: 68 };
      publish(stream, {
        epoch: 2,
        body: final,
        current: null,
        ending: "turn.completed",
      })();
      expect(state().messages).toEqual([prompt, final]);
    } finally {
      harness.handle.dispose();
    }
  },
);

it.each([1, 2])(
  "loads an oversized saved reply by range after %i stream drops",
  (drops) => {
    const harness = createHarness("focused", true);
    try {
      const stream = streamAt(harness.session, 0);
      publish(stream, {
        epoch: 1,
        body: work,
        current: active,
        ending: null,
      })();
      const state = harness.handle.store.getState;
      state().reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 2 });
      const large = {
        ...reply,
        blocks: sent("x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1)).blocks,
      };
      const reconnect = () => {
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
        const host = publish(stream, {
          epoch: 2,
          body: large,
          current: null,
          ending: "turn.completed",
        })();
        const request = askAt(stream, -1);
        expect(state().activeTurn?.turnId).toBe(active.turnId);
        return hostAnswer(host, request, 2);
      };
      const first = reconnect();
      const latest = drops === 1 ? first : reconnect();
      if (drops === 2) {
        // A new stream can reopen the very same transcript epoch.
        expect(latest.range.requestId).not.toBe(first.range.requestId);
      }
      stream.callbacks.onRange(latest);
      expect(state().activeTurn).toBeNull();
      expect(state().messages).toContainEqual(large);
    } finally {
      harness.handle.dispose();
    }
  },
);

it("keeps the newer Focused record and the separate Detailed body through late snapshots", () => {
  const harness = createHarness("focused", true);
  try {
    const stream = streamAt(harness.session, 0);
    const newer = { ...reply, blocksVersion: 3 };
    const full = {
      ...newer,
      blocks: [...work.blocks, ...newer.blocks],
      blocksVersion: 4,
    };
    const running = { epoch: 1, body: newer, current: active, ending: null };
    publish(stream, running)();
    const views = viewsOf(harness);
    views.open("detailed");
    publish(streamAt(harness.beside, 0), {
      epoch: 1,
      body: full,
      current: null,
      ending: "turn.completed",
      detailed: true,
    })();
    const state = harness.handle.store.getState;
    const before = state().messages[1];
    publish(stream, { ...running, body: { ...newer } })();
    expect(state().messages[1]).toBe(before);
    for (const ending of [
      "turn.completed",
      "turn.stopped",
      "turn.interrupted",
    ] as const) {
      publish(stream, { epoch: 1, body: work, current: null, ending })();
      expect(state().messages).toContainEqual(newer);
    }
    expect(views.storeOf("detailed").getState().messages).toContainEqual(full);
  } finally {
    harness.handle.dispose();
  }
});

const reconnectViews = ["detailed", "focused"] as const;
const orders = ["snapshot", "turn state", "deferred range"] as const;

function reportTurn(stream: FakeStream, current: typeof active | null) {
  stream.callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: current ? "running" : "idle",
    activeTurn: current,
    pendingFallback: undefined,
    pendingReturn: undefined,
    lastFailedAttempt: undefined,
  });
}

function write(stream: FakeStream, blockId: string) {
  stream.callbacks.onBlockDelta({
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    event: { type: "text.delta", blockId, timestamp: 600, delta: " continued" },
  });
}

// A delivered steer heads the next physical record. Only the last part
// gains a version when the host interrupts the turn and resumes in a new one.
function steered(resumed: boolean): HostTranscript {
  const messages = [prompt];
  for (let page = 1; page <= (resumed ? 4 : 3); page++) {
    const time = page * 100;
    const blocks: Extract<Message, { role: "assistant" }>["blocks"] = [];
    if (page === 2 || page === 3)
      blocks.push({
        type: "steer",
        blockId: "steer-" + page,
        queueItemId: "q" + page,
        messageId: "s" + (page - 1),
        content: { type: "doc" },
        mode: "safe_point",
        status: "completed",
        timestamp: time - 1,
        sender: null,
      });
    blocks.push({
      type: "text",
      blockId: "b" + page,
      text: "Page " + page,
      timestamp: time,
      status: "completed",
      providerNotice: null,
    });
    messages.push({
      ...savedTurn("p" + page, "Bot", blocks),
      turnId: page === 4 ? "resumed" : active.turnId,
      startedAt: page === 4 ? time : 51,
      timestamp: time,
      blocksVersion: resumed && page === 3 ? 2 : 1,
    });
    if (page <= 2) messages.push(userMessage("s" + page, time + 2));
  }
  const records = {
    chatId: CHAT_ID,
    messages,
    events: [],
    activeTurnId: resumed ? "resumed" : active.turnId,
  };
  return {
    rows: projectTranscriptRows(records),
    entries: buildRowSkeleton(records, () => "", null),
    lookup: buildTranscriptRecordLookup(messages, []),
  };
}

function checkPages(chat: ChatSessionState, resumed: boolean, suffix: string) {
  const expected = ["p1", "p2", "p3", ...(resumed ? ["p4"] : [])];
  const pages = chat.messages.filter((m) => m.role === "assistant");
  expect(pages.map((m) => m.messageId)).toEqual(expected);
  for (const page of pages) {
    expect(page.turnId).toBe(
      page.messageId === "p4" ? "resumed" : active.turnId,
    );
    expect(
      chat.transcriptWindow.records.messages.get(page.messageId)?.record,
    ).toEqual(page);
  }
  const projected = rendered(chat);
  const rows = transcriptListRows({
    window: chat.transcriptWindow,
    projected,
    rendered: projected,
    splitLongTurns: false,
    oldHistory: null,
  });
  expect(
    rows.flatMap((row) => {
      if (row.kind !== "hydrated") return [];
      if (row.model.role !== "assistant") return [row.key];
      return row.model.segments.flatMap((segment) =>
        segment.kind === "text" ? [segment.markdown] : [],
      );
    }),
  ).toEqual([
    "new-prompt",
    "Page 1",
    "s1",
    "Page 2",
    "s2",
    "Page 3",
    ...(resumed ? ["Page 4" + suffix] : []),
  ]);
}

function indexAndAnswer(stream: FakeStream, host: HostTranscript) {
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
  for (const request of stream.ranges.splice(0))
    stream.callbacks.onRange(hostAnswer(host, request, 1));
}

for (const view of reconnectViews) {
  it.each(orders)(
    view + " keeps steered pages in their original turn when %s comes first",
    (order) => {
      const h = createHarness(view, true);
      try {
        const stream = streamAt(h.session, 0);
        const cb = stream.callbacks;
        const state = h.handle.store.getState;
        const first = steered(false);
        const next = steered(true);
        answer(stream, inIndex(view, hostSnapshot(first, 1)));
        indexAndAnswer(stream, first);
        checkPages(state(), false, "");
        cb.onConnectionStatus("reconnecting", null, null, null);
        cb.onConnectionStatus("open", null, null, null);
        const current = { ...active, turnId: "resumed" };
        if (order === "turn state") {
          reportTurn(stream, current);
          checkPages(state(), false, "");
        }
        const frame = inIndex(view, hostSnapshot(next, 1));
        const deferred = order === "deferred range";
        cb.onWindowedSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            activeTurn: current,
            tail: deferred
              ? {
                  fromOrdinal: next.rows.length,
                  rowIds: [],
                  messages: [],
                  events: [],
                }
              : frame.snapshot.tail,
          },
        });
        if (deferred) reportTurn(stream, current);
        checkPages(state(), !deferred, "");
        indexAndAnswer(stream, next);
        checkPages(state(), true, "");
        write(stream, "b4");
        checkPages(state(), true, " continued");
        indexAndAnswer(stream, next);
        checkPages(state(), true, " continued");
      } finally {
        h.handle.dispose();
      }
    },
  );
}

function pageBody(text: string, version: number) {
  return {
    ...work,
    blocksVersion: version,
    blocks: [
      {
        type: "text" as const,
        blockId: "line",
        status: "completed" as const,
        text,
        timestamp: 52,
        providerNotice: null,
      },
    ],
  };
}

const newer = pageBody("newer", 3);
const earlier = pageBody("earlier", 1);
const finalBody = pageBody("finished", 4);
const provider = { ...active, turnId: "provider" };
const separate = {
  ...earlier,
  messageId: "second",
  turnId: provider.turnId,
  timestamp: 70,
};
const replacements = [
  {
    name: "settled",
    current: null,
    body: finalBody,
    retry: undefined,
    expected: [finalBody],
  },
  {
    name: "continued",
    current: active,
    body: earlier,
    retry: undefined,
    expected: [newer],
  },
  {
    name: "bound to provider",
    current: provider,
    body: { ...earlier, turnId: provider.turnId },
    retry: undefined,
    expected: [{ ...newer, turnId: provider.turnId }],
  },
  {
    name: "retried on same prompt",
    current: provider,
    body: finalBody,
    retry: separate,
    expected: [finalBody, separate],
  },
];

for (const view of reconnectViews) {
  const detailed = view === "detailed";
  it.each(["direct", "idle first", "same connection", "same ID"])(
    view + " handles live text before the first transcript (%s)",
    (mode) => {
      const h = createHarness(view, true);
      try {
        const stream = streamAt(h.session, 0);
        const state = h.handle.store.getState;
        const cb = stream.callbacks;
        cb.onConnectionStatus("open", null, null, null);
        reportTurn(stream, active);
        write(stream, "old-line");
        expect(state().liveAssistantMessage?.blocks).toMatchObject([
          { text: " continued" },
        ]);
        if (mode !== "same connection") {
          cb.onConnectionStatus("reconnecting", null, null, null);
          cb.onConnectionStatus("open", null, null, null);
        }
        const frame = inIndex(view, oneRow("new-prompt", 1));
        if (mode === "idle first") cb.onWindowedSnapshot(frame);
        const next = mode === "same ID" ? active : provider;
        cb.onWindowedSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            activeTurn: next,
            runStatus: "running",
          },
        });
        const retains = mode === "same connection" || mode === "same ID";
        expect(state().liveAssistantMessage).toMatchObject({
          turnId: next.turnId,
          blocks: retains ? [{ blockId: "old-line" }] : [],
        });
        write(stream, "next-line");
        expect(
          state().liveAssistantMessage?.blocks.map((b) => b.blockId),
        ).toEqual(retains ? ["old-line", "next-line"] : ["next-line"]);
        if (!retains) {
          publish(stream, {
            epoch: 2,
            body: finalBody,
            current: provider,
            retry: separate,
            ending: "turn.interrupted",
            detailed,
          })();
          expect(state().messages).toEqual([prompt, finalBody, separate]);
          expect(state().liveAssistantMessage).toBeNull();
        }
      } finally {
        h.handle.dispose();
      }
    },
  );

  for (const order of orders) {
    it.each(replacements)(
      view +
        " with " +
        order +
        " first keeps each reply with its owner when $name",
      ({ current, body, retry, expected }) => {
        const h = createHarness(view, true);
        try {
          const stream = streamAt(h.session, 0);
          const state = h.handle.store.getState;
          publish(stream, {
            epoch: 1,
            body: newer,
            current: active,
            ending: null,
            detailed,
          })();
          stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
          if (order === "turn state") reportTurn(stream, current);
          const deferred = order === "deferred range";
          const ending = current ? null : "turn.completed";
          const finish = publish(stream, {
            epoch: 2,
            body,
            current,
            detailed,
            deferred,
            ...(retry ? { retry } : {}),
            ending: retry ? "turn.interrupted" : ending,
          });
          if (deferred) reportTurn(stream, current);
          else expect(state().messages).toEqual([prompt, ...expected]);
          const host = finish();
          if (deferred) {
            expect(stream.ranges.length).toBeGreaterThan(0);
            for (const request of stream.ranges.splice(0))
              stream.callbacks.onRange(hostAnswer(host, request, 2));
          }
          expect(state().messages).toEqual([prompt, ...expected]);
          if (current) {
            write(stream, "line");
            finish();
            const last = expected.at(-1);
            expect(state().messages.at(-1)).toMatchObject({
              turnId: current.turnId,
              messageId: last?.messageId,
              blocks: [
                { text: retry ? "earlier continued" : "newer continued" },
              ],
            });
          }
        } finally {
          h.handle.dispose();
        }
      },
    );
  }

  it(
    "leaves a buffered write with its original " +
      view +
      " page during a deferred tail",
    () => {
      const h = createHarness(view, true);
      try {
        const stream = streamAt(h.session, 0);
        const state = h.handle.store.getState;
        publish(stream, {
          epoch: 1,
          body: newer,
          current: active,
          ending: null,
          detailed,
        })();
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
        const finish = publish(stream, {
          epoch: 2,
          body: earlier,
          current: active,
          ending: null,
          detailed,
          deferred: true,
        });
        write(stream, "line");
        expect(state().messages).toEqual([prompt, newer]);
        reportTurn(stream, provider);
        const host = finish();
        for (const request of stream.ranges.splice(0))
          stream.callbacks.onRange(hostAnswer(host, request, 2));
        expect(state().messages[1]).toMatchObject({
          turnId: active.turnId,
          blocks: [{ text: "newer continued" }],
        });
        expect(state().activeTurn?.turnId).toBe(provider.turnId);
        expect(state().liveAssistantMessage?.blocks).toEqual([]);
      } finally {
        h.handle.dispose();
      }
    },
  );
  it("does not bind a live-only " + view + " answer after close", () => {
    const h = createHarness(view, true);
    try {
      const stream = streamAt(h.session, 0);
      const state = h.handle.store.getState;
      const frame = inIndex(view, oneRow("new-prompt", 1));
      answer(stream, {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          activeTurn: active,
          runStatus: "running",
        },
      });
      write(stream, "line");
      stream.callbacks.onConnectionStatus("closed", null, null, null);
      expect(state().activeTurn).toBeNull();
      expect(state().liveAssistantMessage?.blocks).toHaveLength(1);
      answer(stream, {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          activeTurn: provider,
          runStatus: "running",
        },
      });
      expect(state().liveAssistantMessage).toMatchObject({
        turnId: provider.turnId,
        blocks: [],
      });
    } finally {
      h.handle.dispose();
    }
  });
  it("uses idle on an older host to settle " + view + " after loss", () => {
    const h = createHarness(view, true);
    try {
      const stream = streamAt(h.session, 0);
      publish(stream, {
        epoch: 1,
        body: work,
        current: active,
        ending: null,
        detailed,
      })();
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      publish(stream, {
        epoch: 2,
        body: reply,
        current: null,
        ending: "turn.completed",
        detailed,
        legacyStatus: true,
      })();
      expect(h.handle.store.getState().messages).toEqual([prompt, reply]);
    } finally {
      h.handle.dispose();
    }
  });
  it.each(["new turn", "same turn", "held", "same stream"])(
    view + " permits a provider rename only until the next loss (%s)",
    (mode) => {
      const h = createHarness(view, true);
      try {
        const stream = streamAt(h.session, 0);
        const state = h.handle.store.getState;
        const cb = stream.callbacks;
        publish(stream, {
          epoch: 1,
          body: newer,
          current: active,
          ending: null,
          detailed,
        })();
        if (mode === "held") {
          cb.onConnectionStatus("reconnecting", null, null, "held");
          cb.onConnectionStatus("open", null, null, "continued");
        } else if (mode !== "same stream") {
          cb.onConnectionStatus("reconnecting", null, null, null);
          cb.onConnectionStatus("open", null, null, null);
          reportTurn(
            stream,
            mode === "new turn" ? { ...active, turnId: "launch" } : active,
          );
          if (mode === "new turn") write(stream, "new");
        }
        reportTurn(stream, provider);
        if (mode === "new turn") {
          expect(state().messages).toEqual([prompt, newer]);
          expect(state().liveAssistantMessage).toMatchObject({
            turnId: provider.turnId,
            blocks: [{ text: " continued" }],
          });
        } else
          expect(state().messages).toEqual([
            prompt,
            { ...newer, turnId: provider.turnId },
          ]);
        cb.onConnectionStatus("reconnecting", null, null, null);
        cb.onConnectionStatus("open", null, null, null);
        reportTurn(stream, { ...active, turnId: "again" });
        expect(state().messages).toEqual([
          prompt,
          mode === "new turn" ? newer : { ...newer, turnId: provider.turnId },
        ]);
      } finally {
        h.handle.dispose();
      }
    },
  );
}

it("trusts the turn IDs in a whole transcript on reconnect to an older host", () => {
  const h = createHarness("detailed", true);
  try {
    const stream = streamAt(h.session, 0);
    publish(stream, {
      epoch: 1,
      body: newer,
      current: active,
      ending: null,
      detailed: true,
    })();
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    stream.callbacks.onConnectionStatus("open", null, null, null);
    const { chat, access } = oneRow("new-prompt", 2).snapshot;
    stream.callbacks.onSnapshot({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      snapshot: {
        chat: { ...chat, messages: [prompt, finalBody, separate], events: [] },
        access,
        queue: { status: "idle", items: [] },
        activeTurn: provider,
        runStatus: "running",
        pendingApprovals: [],
        pendingInterviews: [],
        pendingRequests: [],
        worktreeBinding: null,
        missingWorktreePaths: [],
        pendingFileEditApprovals: [],
        accumulatedFileChanges: [],
        managedCommands: [],
        heldUpdates: [],
        portForwards: [],
      },
    });
    expect(h.handle.store.getState().messages).toEqual([
      prompt,
      finalBody,
      separate,
    ]);
  } finally {
    h.handle.dispose();
  }
});
