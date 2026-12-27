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
      activeTurn: current,
      runStatus: current === null ? "idle" : "running",
      turnInProgress: current !== null,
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
      const shown = projectCourierTranscript({
        messages: result.current,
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
      unmount();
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
