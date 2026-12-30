import { describe, expect, it } from "vitest";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  createCourierOmittedRowMemory,
  extendVisibleOrdinalRangeForHydratedOmittedRows,
  nextDrawnOrdinal,
} from "@/components/courier/courier-omitted-row-memory";
import {
  NO_EXCHANGE_PEERS,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { WorkerSkillChangesByTurn } from "@/components/chat/worker-skill-changes";

const NO_WORKER_CHANGES: WorkerSkillChangesByTurn = new Map();

function assistantSkeleton(
  rowId: string,
  bodyDigest: string,
  createdAt: number,
): RowSkeletonEntry {
  return {
    ...skeletonEntry(rowId),
    createdAt,
    bodyDigest,
  };
}

function settledAssistant(id: string, createdAt: number): ChatMessage {
  return {
    ...model(id),
    role: "assistant",
    createdAt,
    completedAt: createdAt + 1,
    runState: null,
    persistentMessageId: null,
  };
}

describe("createCourierOmittedRowMemory", () => {
  it("remembers a settled self-empty fresh row after eviction and forgets it on digest or fence changes", () => {
    const memory = createCourierOmittedRowMemory();
    const visible = settledAssistant("row-0", 10);
    const hidden = settledAssistant("row-1", 20);
    const tail = settledAssistant("row-2", 30);
    const entry1 = assistantSkeleton("row-1", "digest-a", 20);
    const skeleton = [
      assistantSkeleton("row-0", "digest-0", 10),
      entry1,
      assistantSkeleton("row-2", "digest-2", 30),
    ];
    const hydratedWindow = windowOf({
      rowCount: 3,
      spans: [span(0, ["row-0"]), span(1, ["row-1"]), span(2, ["row-2"])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    memory.observe({
      transcript: hydratedWindow,
      messages: [visible, hidden, tail],
      keptBeforeJoin: [visible],
      exchangePeers: NO_EXCHANGE_PEERS,
      workerChanges: NO_WORKER_CHANGES,
      cut: null,
    });

    // After eviction drops span 1, the unchanged skeleton entry stays omitted.
    const evictedWindow = windowOf({
      rowCount: 3,
      spans: [span(0, ["row-0"]), span(2, ["row-2"])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    expect(
      memory.isOmitted({
        entry: entry1,
        transcript: evictedWindow,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(true);

    // Body or context mutation changes bodyDigest -> must reload.
    expect(
      memory.isOmitted({
        entry: { ...entry1, bodyDigest: "digest-b" },
        transcript: evictedWindow,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);

    // Passive follow body fence or withheld absence proof -> must reload.
    const fencedWindow = {
      ...evictedWindow,
      passiveFollowBodyFences: new Map([[1, "row-1"]]),
    };
    expect(
      memory.isOmitted({
        entry: entry1,
        transcript: fencedWindow,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);
    const withheldAbsenceWindow = {
      ...evictedWindow,
      unavailableRowProofWithheld: new Map([[1, "row-1"]]),
    };
    expect(
      memory.isOmitted({
        entry: entry1,
        transcript: withheldAbsenceWindow,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);
  });

  it("reloads only the rows exchanged with a chat that joined the peers", () => {
    const memory = createCourierOmittedRowMemory();
    const receivedFrom = (id: string, agentId: string): ChatMessage => ({
      ...model(id),
      role: "user",
      agentSenderInfo: {
        agentId,
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    });
    const messages = [
      settledAssistant("row-0", 10),
      receivedFrom("row-1", "worker-1"),
      receivedFrom("row-2", "thread-1"),
    ];
    const skeleton = messages.map((row) =>
      assistantSkeleton(row.id, `d-${row.id}`, row.createdAt),
    );
    const transcript = windowOf({
      rowCount: skeleton.length,
      spans: [
        span(
          0,
          skeleton.map((entry) => entry.rowId),
        ),
      ],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    memory.observe({
      transcript,
      messages,
      keptBeforeJoin: [],
      exchangePeers: NO_EXCHANGE_PEERS,
      workerChanges: NO_WORKER_CHANGES,
      cut: null,
    });

    const exchangePeers: CourierExchangePeers = new Map([
      ["thread-1", "thread-1"],
    ]);
    expect(
      skeleton.map((entry) =>
        memory.isOmitted({
          entry,
          transcript,
          exchangePeers,
          workerChanges: NO_WORKER_CHANGES,
          finishedOutside: new Set(),
        }),
      ),
    ).toEqual([true, true, false]);
  });

  it("does not remember running turns, rows with undecided approvals, or greeting-turn rows", () => {
    const memory = createCourierOmittedRowMemory();
    const greetingId = botGreetingMessageId("chat-1");
    const greeting: ChatMessage = {
      ...model(greetingId),
      role: "user",
      agentSenderInfo: {
        agentId: "traycer:system",
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    };
    const greetingAssistant = settledAssistant("row-1", 20);
    const userAfterGreeting: ChatMessage = {
      ...model("row-2"),
      role: "user",
      createdAt: 30,
    };
    const runningTurn: ChatMessage = {
      ...settledAssistant("row-3", 40),
      runState: "running",
      completedAt: null,
    };
    const pendingApprovalTurn: ChatMessage = {
      ...settledAssistant("row-4", 50),
      segments: [
        {
          id: "approval-1",
          kind: "approval",
          toolName: "bash",
          description: "Run test",
          inputSummary: "bun test",
          inputDetail: null,
          decision: null,
        },
      ],
    };
    const settledEmpty = settledAssistant("row-5", 60);

    const skeleton: RowSkeletonEntry[] = [
      { ...skeletonEntry(greetingId), role: "user", createdAt: 10 },
      assistantSkeleton("row-1", "d-1", 20),
      { ...skeletonEntry("row-2"), role: "user", createdAt: 30 },
      assistantSkeleton("row-3", "d-3", 40),
      assistantSkeleton("row-4", "d-4", 50),
      assistantSkeleton("row-5", "d-5", 60),
    ];
    const window = windowOf({
      rowCount: skeleton.length,
      spans: [
        span(
          0,
          skeleton.map((entry) => entry.rowId),
        ),
      ],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    memory.observe({
      transcript: window,
      messages: [
        greeting,
        greetingAssistant,
        userAfterGreeting,
        runningTurn,
        pendingApprovalTurn,
        settledEmpty,
      ],
      keptBeforeJoin: [userAfterGreeting],
      exchangePeers: NO_EXCHANGE_PEERS,
      workerChanges: NO_WORKER_CHANGES,
      cut: null,
    });

    expect(
      memory.isOmitted({
        entry: skeleton[1],
        transcript: window,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);
    expect(
      memory.isOmitted({
        entry: skeleton[3],
        transcript: window,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);
    expect(
      memory.isOmitted({
        entry: skeleton[4],
        transcript: window,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);
    expect(
      memory.isOmitted({
        entry: skeleton[5],
        transcript: window,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(true);
  });

  it("never caches person reaction rows so passive follow proof still refreshes cold reaction tails", () => {
    const memory = createCourierOmittedRowMemory();
    const reply = settledAssistant("row-0", 10);
    const reaction: ChatMessage = {
      ...model("reaction-1"),
      role: "user",
      createdAt: 20,
      structuredContent: personReactionContent({
        onMessageId: reply.id,
        onBlockId: "send-0",
        emoji: "👍",
      }),
    };
    const reactionEntry: RowSkeletonEntry = {
      ...skeletonEntry(reaction.id),
      role: "user",
      createdAt: 20,
      bodyDigest: "d-react",
      personReaction: true,
    };
    const skeleton: RowSkeletonEntry[] = [
      assistantSkeleton("row-0", "d-0", 10),
      reactionEntry,
    ];
    const hydratedWindow = windowOf({
      rowCount: 2,
      spans: [span(0, [reply.id]), span(1, [reaction.id])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    memory.observe({
      transcript: hydratedWindow,
      messages: [reply, reaction],
      keptBeforeJoin: [reply],
      exchangePeers: NO_EXCHANGE_PEERS,
      workerChanges: NO_WORKER_CHANGES,
      cut: null,
    });

    const coldWindow = windowOf({
      rowCount: 2,
      spans: [span(0, [reply.id])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    expect(
      memory.isOmitted({
        entry: reactionEntry,
        transcript: coldWindow,
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);

    // Observe and query through an unflagged legacy skeleton (no personReaction
    // bit) so the body-level personReactionOfRow guard is exercised directly.
    const legacyMemory = createCourierOmittedRowMemory();
    const unflaggedReactionEntry: RowSkeletonEntry = {
      ...skeletonEntry(reaction.id),
      role: "user",
      createdAt: 20,
      bodyDigest: "d-react",
    };
    const legacySkeleton: RowSkeletonEntry[] = [
      assistantSkeleton("row-0", "d-0", 10),
      unflaggedReactionEntry,
    ];
    legacyMemory.observe({
      transcript: windowOf({
        rowCount: 2,
        spans: [span(0, [reply.id]), span(1, [reaction.id])],
        skeleton: legacySkeleton,
        skeletonComplete: true,
        invalidated: false,
      }),
      messages: [reply, reaction],
      keptBeforeJoin: [reply],
      exchangePeers: NO_EXCHANGE_PEERS,
      workerChanges: NO_WORKER_CHANGES,
      cut: null,
    });
    expect(
      legacyMemory.isOmitted({
        entry: unflaggedReactionEntry,
        transcript: windowOf({
          rowCount: 2,
          spans: [span(0, [reply.id])],
          skeleton: legacySkeleton,
          skeletonComplete: true,
          invalidated: false,
        }),
        exchangePeers: NO_EXCHANGE_PEERS,
        workerChanges: NO_WORKER_CHANGES,
        finishedOutside: new Set(),
      }),
    ).toBe(false);
  });
});

describe("extendVisibleOrdinalRangeForHydratedOmittedRows", () => {
  it("extends the visible range through contiguous hydrated dependent-omitted rows and stops before unhydrated rows", () => {
    const skeleton: RowSkeletonEntry[] = [
      assistantSkeleton("row-0", "d-0", 10),
      assistantSkeleton("row-1", "d-1", 20),
      assistantSkeleton("row-2", "d-2", 30),
      { ...skeletonEntry("row-3"), role: "user", sentByAgent: true },
      assistantSkeleton("row-4", "d-4", 50),
    ];
    const transcript = windowOf({
      rowCount: 5,
      spans: [span(0, ["row-0", "row-1", "row-2"]), span(4, ["row-4"])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    // row-1 is self-empty, row-2 collapsed into row-0, row-3 is an unhydrated
    // agent message: extend through row-2 only so row-3 is never hydrated.
    expect(
      extendVisibleOrdinalRangeForHydratedOmittedRows({
        range: { fromOrdinal: 0, toOrdinal: 1 },
        nextDrawnOrdinal: Number.POSITIVE_INFINITY,
        sandboxLineEnd: 0,
        transcript,
        dependentOmittedRowIds: new Set(["row-2", "row-4"]),
        exchangePeers: NO_EXCHANGE_PEERS,
      }),
    ).toEqual({ fromOrdinal: 0, toOrdinal: 3 });

    // Rows are drawn further down: what row-0 took in is kept up to them.
    expect(
      extendVisibleOrdinalRangeForHydratedOmittedRows({
        range: { fromOrdinal: 0, toOrdinal: 1 },
        nextDrawnOrdinal: 2,
        sandboxLineEnd: 0,
        transcript,
        dependentOmittedRowIds: new Set(["row-1", "row-2"]),
        exchangePeers: NO_EXCHANGE_PEERS,
      }),
    ).toEqual({ fromOrdinal: 0, toOrdinal: 2 });

    // A line of row-0's took in a sandbox from row-2, past row-1, still drawn.
    expect(
      extendVisibleOrdinalRangeForHydratedOmittedRows({
        range: { fromOrdinal: 0, toOrdinal: 1 },
        nextDrawnOrdinal: 1,
        sandboxLineEnd: 3,
        transcript,
        dependentOmittedRowIds: new Set(),
        exchangePeers: NO_EXCHANGE_PEERS,
      }),
    ).toEqual({ fromOrdinal: 0, toOrdinal: 3 });

    // Loaded rows the index does not name yet are kept as well.
    expect(
      extendVisibleOrdinalRangeForHydratedOmittedRows({
        range: { fromOrdinal: 0, toOrdinal: 1 },
        nextDrawnOrdinal: 1,
        sandboxLineEnd: 5,
        transcript: { ...transcript, skeleton: [], skeletonComplete: false },
        dependentOmittedRowIds: new Set(),
        exchangePeers: NO_EXCHANGE_PEERS,
      }),
    ).toEqual({ fromOrdinal: 0, toOrdinal: 3 });
  });
});

describe("a visible line over a row the Focused index leaves out", () => {
  const PEERS: CourierExchangePeers = new Map([["thread-1", "thread-1"]]);

  /** A line on row 0 that took in row 2's sandbox, past an unloaded row 1. */
  function extended(
    between: Partial<RowSkeletonEntry>,
    focused: TranscriptWindow["focused"],
    exchangePeers: CourierExchangePeers,
  ) {
    return extendVisibleOrdinalRangeForHydratedOmittedRows({
      range: { fromOrdinal: 0, toOrdinal: 1 },
      nextDrawnOrdinal: Number.POSITIVE_INFINITY,
      sandboxLineEnd: 3,
      transcript: {
        ...windowOf({
          rowCount: 3,
          spans: [span(0, ["row-0"]), span(2, ["row-2"])],
          skeleton: [
            assistantSkeleton("row-0", "d-0", 10),
            { ...assistantSkeleton("row-1", "d-1", 20), ...between },
            assistantSkeleton("row-2", "d-2", 30),
          ],
          skeletonComplete: true,
          invalidated: false,
        }),
        focused,
      },
      dependentOmittedRowIds: new Set(),
      exchangePeers,
    });
  }

  const exchange: Partial<RowSkeletonEntry> = {
    focusedClass: "exchange",
    focusedExchangeAgentIds: ["thread-1"],
  };

  it.each([
    ["a `none` row", { focusedClass: "none" } as const],
    ["an exchange with no peer", exchange],
  ])("reaches the loaded row past %s", (_case, between) => {
    expect(extended(between, { ruleVersion: 1 }, NO_EXCHANGE_PEERS)).toEqual({
      fromOrdinal: 0,
      toOrdinal: 3,
    });
    expect(extended(between, null, NO_EXCHANGE_PEERS)).toEqual({
      fromOrdinal: 0,
      toOrdinal: 1,
    });
  });

  it("stops at an unloaded exchange with a peer, which is drawn", () => {
    expect(extended(exchange, { ruleVersion: 1 }, PEERS)).toEqual({
      fromOrdinal: 0,
      toOrdinal: 1,
    });
  });
});

describe("nextDrawnOrdinal", () => {
  it("names the next placed row, or the end of the chat", () => {
    const rows = [{ ordinal: 0 }, { ordinal: null }, { ordinal: 4 }];
    expect(nextDrawnOrdinal(rows, 1)).toBe(4);
    expect(nextDrawnOrdinal(rows, 3)).toBe(Number.POSITIVE_INFINITY);
  });
});
