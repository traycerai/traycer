import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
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
  type FakeStream,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  runningActiveTurn,
  snapshot,
  userMessage,
} from "./held-records-host-fixture";
import { turnEvent } from "./range-record-fixtures";

const active = runningActiveTurn();
const prompt = userMessage("new-prompt", 50);
const saved = savedTurn("reply", "Bot", [
  savedToolCall("send", "traycer_reply", 60, {
    detail: "",
    stamps: {
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: "The parcel arrived.",
        responseId: null,
        expectReply: false,
      },
    },
  }),
]);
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
const started = {
  ...turnEvent("start", active.turnId),
  type: "turn.started" as const,
  timestamp: 51,
};

function publish(
  stream: FakeStream,
  input: {
    epoch: number;
    body: typeof saved;
    current: typeof active | null;
    ending: "turn.completed" | "turn.interrupted" | "turn.stopped" | null;
  },
) {
  const { epoch, body, current, ending } = input;
  const messages = [prompt, body];
  const events =
    ending === null
      ? [started]
      : [
          started,
          {
            ...turnEvent("end", active.turnId),
            type: ending,
            timestamp: 61,
          },
        ];
  const entries = buildRowSkeleton(
    {
      chatId: CHAT_ID,
      messages,
      events,
      activeTurnId: current?.turnId ?? null,
    },
    () => "",
    null,
  ).map((entry) => ({
    ...entry,
    focusedClass:
      entry.role === "assistant" && ending === null
        ? ("pending" as const)
        : ("drawn" as const),
  }));
  const base = focusedFrame(
    snapshot({
      rowCount: entries.length,
      tailFromOrdinal: 0,
      tailMessages: messages,
    }),
  );
  answer(stream, {
    ...base,
    snapshot: {
      ...base.snapshot,
      transcriptEpoch: epoch,
      activeTurn: current,
      runStatus: current === null ? "idle" : "running",
      turnInProgress: current !== null,
      tail: {
        ...base.snapshot.tail,
        events,
        rowIds: entries.map((entry) => entry.rowId),
      },
    },
  });
  return () =>
    stream.callbacks.onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: { epoch, fromOrdinal: 0, entries, isFinal: true },
    });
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
