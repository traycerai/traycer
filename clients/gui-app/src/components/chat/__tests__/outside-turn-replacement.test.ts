import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { buildTranscriptRecordLookup } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { messageSchema, type Message } from "@traycer/protocol/persistence/epic/schemas";
import { heldPresentation } from "../drawn-transcript-screen";
import {
  outsideRow,
  ownerRow,
  priya,
  renderRows,
  turn,
  words,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectActivityTranscript } from "@/components/courier/courier-transcript-projection";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { createActivityProjection } from "@/components/courier/courier-outside-folds";
import {
  createChatSessionStore,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import {
  forgetDrawnScreens,
  rememberDrawnScreen,
} from "@/stores/chats/drawn-screen";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  connect,
  fakeStreams,
  focusedFrame,
  storeOptions,
  streamAt,
} from "@/stores/chats/__tests__/chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  hostSkeleton,
  hostAnswer,
  indexChanged,
  runningActiveTurn,
  snapshot,
} from "@/stores/chats/__tests__/held-records-host-fixture";

const identity = { epicId: EPIC_ID, chatId: CHAT_ID, tileInstanceId: "support" };

afterEach(() => {
  cleanup();
  forgetDrawnScreens([identity.tileInstanceId]);
});

function history(messages: Message[], activeTurnId: string | null) {
  const input = { messages, activeTurnId, events: [], chatId: CHAT_ID };
  const entries = buildRowSkeleton(input, () => "", null);
  const host = {
    entries,
    rows: projectTranscriptRows(input),
    lookup: buildTranscriptRecordLookup(messages, []),
  };
  return {
    host,
    entries,
    chunk: (epoch: number, fromOrdinal: number, toOrdinal: number) =>
      hostSkeleton(host, epoch, { fromOrdinal, toOrdinal }),
    frame(epoch: number, from: number, indexRevision: number | null) {
      const base = snapshot({
        rowCount: entries.length,
        tailFromOrdinal: from,
        tailMessages: messages.slice(from),
      });
      return focusedFrame({
        ...base,
        snapshot: {
          ...base.snapshot,
          transcriptEpoch: epoch,
          indexRevision,
          runStatus: activeTurnId ? "running" : "idle",
          activeTurn: activeTurnId ? runningActiveTurn() : null,
          tail: {
            ...base.snapshot.tail,
            rowIds: entries.slice(from).map((entry) => entry.rowId),
          },
        },
      });
    },
  };
}

function reader() {
  const project = createActivityProjection();
  return (state: ChatSessionState) => {
    const window = state.transcriptWindow;
    const owner = window.screenScope;
    if (!owner) throw new Error("Missing transcript screen");
    const messages = renderRows(
      state.messages.map((message) => messageSchema.parse(message)),
      state,
    );
    const rendered = projectActivityTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers: NO_EXCHANGE_PEERS,
    });
    const { rows } = project({
      rows: transcriptListRows({
        window,
        rendered,
        projected: messages,
        splitLongTurns: true,
        oldHistory: null,
      }),
      skeleton: window.skeleton,
      carried: window.carriedSkeleton,
      awaitingIndex: !window.skeletonComplete,
      turnEvents: outsideTurnEvents(messages),
      opened: new Set(),
    });
    const held = heldPresentation({ owner, identity, window, rows, rendered });
    const drawn = held?.rows ?? rows;
    const first = drawn.findIndex(
      (row) => row.kind === "hydrated" && row.activity,
    );
    if (!held && window.skeletonComplete && !window.invalidated) {
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        first,
        last: rows.length - 1,
        epoch: window.epoch,
        stream: window.screenStream,
        rowCount: window.rowCount,
        atEnd: true,
      });
    }
    expect(first).toBeGreaterThanOrEqual(0);
    return drawn.slice(first).map((row) =>
      row.kind === "hydrated" && row.activity?.content.kind === "head"
        ? { key: row.key, count: row.activity.line.count }
        : row.key,
    );
  };
}

it("keeps six closed lines and the new seventh at every Support turn frame", () => {
  const session = fakeStreams(true, CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    transcriptViews: { opensIn: "focused", streamClientFactory: session.factory },
  });
  const stream = streamAt(session, 0);
  const cb = stream.callbacks;
  const read = reader();
  const picture = () => read(handle.store.getState());
  const prior = Array.from({ length: 602 }, (_, i) =>
    i < 335 || [336, 425, 470, 515, 560, 601].includes(i)
      ? ownerRow("owner-" + i, i)
      : outsideRow(priya("outside-" + i, i)),
  );
  const event = outsideRow({ ...priya("new-prompt", 602), ended: false });
  const first = history(prior, null);
  const active = runningActiveTurn();
  const reply = turn(active.turnId, 603, [words("work", 603, event.messageId)]);
  const live = history([...prior, event, reply], active.turnId);
  // A changed body makes the reader hold the last fully drawn screen
  // until the replacement can vouch for all its seats.
  const replaced = [...prior, event, reply];
  replaced[470] = { ...ownerRow("edited", 470), messageId: "owner-470" };
  const replacement = history(replaced, active.turnId);
  try {
    connect(stream);
    cb.onWindowedSnapshot(first.frame(1, 335, null));
    cb.onSkeletonChunk(first.chunk(1, 0, 602));
    const previous = picture();
    expect(previous).toHaveLength(12);
    cb.onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      message: event,
    });
    const expected = picture();
    expect(expected.slice(0, -1)).toEqual(previous);
    const newest = expected.at(-1);
    if (typeof newest !== "object") throw new Error("Missing activity line");
    expect(newest.key).toContain("outside-activity:");
    expect(newest.count).toBe(1);
    const check = (frame: string) => expect(picture(), frame).toEqual(expected);
    const requested = (ordinal: number) => {
      const release = handle.store.getState().holdTranscriptOrdinal(ordinal);
      const request = stream.ranges.at(-1);
      if (!request || request.fromOrdinal !== ordinal)
        throw new Error("Missing request for " + ordinal);
      return () => {
        cb.onRange(hostAnswer(replacement.host, request, request.epoch));
        release();
        check("range " + ordinal);
      };
    };
    cb.onWindowedSnapshot(live.frame(1, 334, 0));
    check("append snapshot");
    const answer218 = requested(218);
    cb.onIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 604,
        indexRevision: 1,
        changes: [{ type: "appended", entries: live.entries.slice(602) }],
      }),
    );
    check("append");
    cb.onWindowedSnapshot(replacement.frame(2, 337, null));
    check("shorter tail");
    cb.onIndexChanged(
      indexChanged({
        epoch: 2,
        rowCount: 604,
        indexRevision: 2,
        changes: [{ type: "reindexed" }],
      }),
    );
    check("reindexed");
    answer218();
    cb.onWindowedSnapshot(replacement.frame(2, 334, null));
    check("rebuilding");
    cb.onAccumulatedChanges({
      kind: "accumulatedChanges",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: {
        epoch: 2,
        fromIndex: 0,
        generation: 1,
        summaries: [],
        isFinal: true,
      },
    });
    check("changes");
    cb.onSkeletonChunk(replacement.chunk(2, 0, 512));
    check("prefix");
    const answer220 = requested(220);
    cb.onSkeletonChunk(replacement.chunk(2, 512, 604));
    check("suffix");
    cb.onWindowedSnapshot(replacement.frame(2, 604, 2));
    check("empty tail");
    cb.onIndexChanged(
      indexChanged({
        epoch: 2,
        rowCount: 604,
        indexRevision: 3,
        changes: [{
          type: "updated",
          entries: [602, 603].map((ordinal) => ({
            ordinal,
            entry: replacement.entries[ordinal],
          })),
        }],
      }),
    );
    check("event and work indexed");
    answer220();
    requested(305)();
    for (const delta of [
      {
        type: "turn.started",
        turnId: active.turnId,
        blockId: active.turnId,
        timestamp: 604,
      },
      { type: "text.delta", blockId: "work", delta: " now", timestamp: 605 },
      {
        type: "turn.completed",
        turnId: active.turnId,
        blockId: active.turnId,
        timestamp: 606,
      },
    ] satisfies Parameters<typeof cb.onBlockDelta>[0]["event"][]) {
      cb.onBlockDelta({
        kind: "blockDelta",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hasBinaryPayload: false,
        event: delta,
      });
      check(delta.type);
    }
    cb.onTurnStateChanged({
      kind: "turnStateChanged",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hasBinaryPayload: false,
      activeTurn: null,
      runStatus: "idle",
    });
    check("idle");
    cb.onConnectionStatus("reconnecting", null, null, null);
    check("reconnecting");
    connect(stream);
    check("connected");
    const ended = history(replaced, null);
    cb.onWindowedSnapshot(ended.frame(3, 337, null));
    check("reconnected tail");
    cb.onSkeletonChunk(ended.chunk(3, 0, 512));
    check("reconnected prefix");
    cb.onSkeletonChunk(ended.chunk(3, 512, 604));
    check("reconnected suffix");
  } finally {
    handle.dispose();
  }
});
