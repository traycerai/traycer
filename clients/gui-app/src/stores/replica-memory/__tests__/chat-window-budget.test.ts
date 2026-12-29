import { describe, expect, it, vi } from "vitest";
import type {
  EvictionOutcome,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import {
  BUDGET_PLANE_IDS,
  createMemoryAccountant,
} from "@traycer-clients/shared/replica-runtime";
import { createProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import {
  CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES,
  CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
  chatHolderId,
  chatSessionEstimatedHeapBytes,
  chatWholeSetSliceBytes,
  createChatWindowBudgetBook,
  estimatedTranscriptWindowBytes,
  evictChatWindowForAccountant,
  legacyTranscriptResidencyBytes,
  staleTranscriptProtectedHeapBytes,
} from "@/stores/replica-memory/chat-window-budget";
import {
  appendLiveRecords,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  streamWindowMessage,
  TRANSCRIPT_WINDOW_MAX_BYTES,
  transcriptWindowChargedBytes,
  transcriptWindowStaleTierBytes,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  CHAT_WINDOWS_SOFT_LIMIT_BYTES,
  EPIC_REPLICAS_SOFT_LIMIT_BYTES,
  HOT_DOCS_SOFT_LIMIT_BYTES,
} from "@/stores/replica-memory/budget-limits";

import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function userMessage(messageId: string, timestamp: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

function event(eventId: string, timestamp: number): OpenChatEvent {
  return {
    eventId,
    type: "turn.completed",
    timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: "turn-1",
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
  };
}

function grownUserMessage(message: OpenMessage, index: number): OpenMessage {
  if (message.role !== "user") return message;
  return {
    ...message,
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: `chunk ${index} `.repeat(600) }],
          },
        ],
      },
      browserAnnotations: [],
    },
  };
}

function skeletonEntry(rowId: string, ordinal: number): RowSkeletonEntry {
  return {
    rowId,
    createdAt: 1000 + ordinal,
    role: "user",
    byteLength: 128,
    bodyDigest: `d-${rowId}`,
  };
}

function rangeOf(
  fromOrdinal: number,
  rowIds: readonly string[],
  messages: readonly OpenMessage[],
): OpenChatRangeResponse {
  return {
    requestId: `req-${fromOrdinal}`,
    epoch: 1,
    fromOrdinal,
    rowIds: [...rowIds],
    messages: [...messages],
    events: [],
    rowContext: {},
    reachedStart: fromOrdinal === 0,
    reachedEnd: false,
  };
}

function windowWithSkeleton(rowCount: number): TranscriptWindow {
  const seeded = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: 1,
      rowCount,
      indexRevision: null,
      tail: { fromOrdinal: rowCount, messages: [], events: [] },
    },
    null,
    null,
  );
  return applySkeletonChunk(seeded, {
    epoch: 1,
    fromOrdinal: 0,
    entries: Array.from({ length: rowCount }, (_unused, index) =>
      skeletonEntry(`row-${index}`, index),
    ),
    isFinal: true,
  });
}

function fakeEnvironment(): RuntimeEnvironment {
  return {
    clock: { now: () => 0 },
    scheduler: {
      schedule() {
        return { cancel(): void {} };
      },
      scheduleMicrotask(): void {},
    },
    logger: {
      debug: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };
}

describe("chatWholeSetSliceBytes", () => {
  it("charges empty slices as zero, not the encoding of []/{}", () => {
    expect(
      chatWholeSetSliceBytes({
        queue: {},
        pendingApprovals: [],
        pendingFileEditApprovals: [],
        pendingInterviews: [],
        pendingRequests: [],
        backgroundItems: [],
        managedCommands: [],
      }),
    ).toBe(0);
  });

  it("charges a non-empty slice by its JSON bytes", () => {
    const empty = chatWholeSetSliceBytes({
      queue: { items: [{ id: "q1" }] },
      pendingApprovals: [],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      backgroundItems: [],
      managedCommands: [],
    });
    expect(empty).toBeGreaterThan(0);
  });

  it("charges the open requests an agent raised", () => {
    const base = {
      queue: {},
      pendingApprovals: [],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
      backgroundItems: [],
      managedCommands: [],
    };
    const pendingRequests = [{ id: "request-1", kind: "input" }];

    expect(chatWholeSetSliceBytes({ ...base, pendingRequests })).toBe(
      JSON.stringify(pendingRequests).length,
    );
  });

  function commands(count: number, command: string): ReadonlyArray<object> {
    return Array.from({ length: count }, (_, index) => ({
      id: `cmd-${String(index)}`,
      command,
    }));
  }

  it("does not re-serialize a slice it has already measured", () => {
    // Every transcript publish re-settles the charge, and a publish that moved
    // no slice hands back the very same slice objects.
    const slices = {
      queue: { items: [{ id: "q1" }] },
      pendingApprovals: [],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      backgroundItems: [],
      managedCommands: commands(3, "bun test"),
    };
    const first = chatWholeSetSliceBytes(slices);
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      const again = chatWholeSetSliceBytes({ ...slices });

      expect(again).toBe(first);
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
  });

  it("measures a replaced slice afresh, exactly", () => {
    const managedCommands = commands(3, "bun test");
    const base = {
      queue: {},
      pendingApprovals: [],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      backgroundItems: [],
    };
    const before = chatWholeSetSliceBytes({ ...base, managedCommands });

    // A `managedCommandsChanged` frame: the set is replaced, never mutated.
    const replaced = commands(3, "bun run test --watch");
    const after = chatWholeSetSliceBytes({
      ...base,
      managedCommands: replaced,
    });

    expect(after).toBe(
      new TextEncoder().encode(JSON.stringify(replaced)).length,
    );
    expect(after).toBeGreaterThan(before);
  });
});

describe("legacyTranscriptResidencyBytes", () => {
  it("is the sum of recordByteLength over the whole transcript", () => {
    const messages = [userMessage("m-0", 0), userMessage("m-1", 1)];
    const events = [event("e-0", 0)];
    expect(legacyTranscriptResidencyBytes(messages, events)).toBe(
      recordByteLength(messages[0]) +
        recordByteLength(messages[1]) +
        recordByteLength(events[0]),
    );
  });
});

describe("estimated chat-window eviction units", () => {
  it("settles fixed and per-record heap overhead before the accountant requests eviction", () => {
    const window = appendLiveRecords(emptyTranscriptWindow(), {
      messages: [userMessage("estimated-chat-message", 1)],
      events: [event("estimated-chat-event", 2)],
    });
    const slices = {
      queue: [],
      pendingApprovals: [],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      backgroundItems: [],
      managedCommands: [],
    };
    const rawCharge =
      transcriptWindowChargedBytes(window) + chatWholeSetSliceBytes(slices);
    const recordCount = window.liveMessages.length + window.liveEvents.length;
    const estimatedCharge = chatSessionEstimatedHeapBytes(window, slices);
    expect(estimatedCharge).toBe(
      rawCharge +
        CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
        recordCount * CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
    );
    expect(estimatedCharge).toBeGreaterThan(rawCharge);

    const accountant = createMemoryAccountant({
      environment: fakeEnvironment(),
      observedCeilingBytes: 100_000,
    });
    const book = createChatWindowBudgetBook();
    const evict = vi.fn((): EvictionOutcome => ({
      reclaimedBytes: 0,
      protectedBytesByKind: [{ kind: "required", bytes: estimatedCharge }],
    }));
    book.attach({
      holderId: "estimated-chat",
      touchedAt: () => 1,
      evict,
    });
    accountant.register({
      planeId: BUDGET_PLANE_IDS.chatWindows,
      softLimitBytes: estimatedCharge - 1,
      nearThresholdRatio: 0.8,
      evict: (overBytes) => book.evict(overBytes),
    });
    book.settle(accountant, "estimated-chat", estimatedCharge);
    accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);

    expect(evict).toHaveBeenCalledWith(1);
    expect(
      accountant
        .snapshot()
        .planes.find((plane) => plane.planeId === BUDGET_PLANE_IDS.chatWindows)
        ?.settledBytes,
    ).toBe(estimatedCharge);
  });
});

describe("evictChatWindowForAccountant", () => {
  it("charges the last drawn Focused row as tail and reclaims cold history", () => {
    const base = windowWithSkeleton(5);
    const cold = userMessage("row-0", 0);
    const tail = userMessage("row-2", 2);
    let window = applyRangeResponse(
      {
        ...base,
        focused: { ruleVersion: 1 },
        skeleton: [
          ...base.skeleton.slice(0, 3),
          {
            ...skeletonEntry("row-3", 3),
            focusedClass: "exchange",
            focusedExchangeAgentIds: ["worker"],
          },
          { ...skeletonEntry("row-4", 4), focusedClass: "none" },
        ],
      },
      rangeOf(0, ["row-0"], [cold]),
      null,
      null,
    );
    window = applyRangeResponse(
      window,
      rangeOf(2, ["row-2"], [tail]),
      null,
      null,
    );

    const { window: next, outcome } = evictChatWindowForAccountant(
      window,
      0,
      null,
      [],
    );
    expect(next.spans.map((span) => span.rowIds)).toEqual([["row-2"]]);
    expect(outcome.protectedBytesByKind).toEqual([
      {
        kind: "tail",
        bytes:
          recordByteLength(tail) + CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
      },
    ]);
  });

  it("includes stale carry bytes in process charge and protected reporting", () => {
    let window = applyRangeResponse(
      windowWithSkeleton(4),
      rangeOf(
        0,
        ["row-0", "row-1"],
        [userMessage("stale-carry-0", 0), userMessage("stale-carry-1", 1)],
      ),
      null,
      null,
    );
    window = applyWindowedSnapshot(
      window,
      {
        epoch: 2,
        rowCount: 5,
        indexRevision: null,
        tail: {
          fromOrdinal: 4,
          messages: [userMessage("fresh-tail", 4)],
          events: [],
        },
      },
      null,
      null,
    );

    expect(window.staleSpans).toHaveLength(1);
    const staleProtectedBytes = staleTranscriptProtectedHeapBytes(window);
    const activeBytes = transcriptWindowChargedBytes(window);
    expect(staleProtectedBytes).toBeGreaterThan(0);
    expect(estimatedTranscriptWindowBytes(window)).toBe(
      activeBytes +
        transcriptWindowStaleTierBytes(window) +
        (window.records.messages.size + window.records.events.size) *
          CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
    );

    expect(staleProtectedBytes).toBe(
      transcriptWindowStaleTierBytes(window) +
        2 * CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
    );
  });

  it("selects one span using its estimated heap charge rather than raw bytes", () => {
    const first = userMessage("heap-target-0", 0);
    const second = userMessage("heap-target-1", 2);
    let window = windowWithSkeleton(4);
    window = applyRangeResponse(
      window,
      rangeOf(0, ["row-0"], [first]),
      null,
      null,
    );
    window = applyRangeResponse(
      window,
      rangeOf(2, ["row-2"], [second]),
      null,
      null,
    );
    expect(window.spans).toHaveLength(2);

    const rawSpanBytes = recordByteLength(first);
    const requestedOverage = rawSpanBytes + 300;
    expect(requestedOverage).toBeGreaterThan(rawSpanBytes);
    expect(requestedOverage).toBeLessThan(
      rawSpanBytes + CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
    );
    const beforeEstimated = estimatedTranscriptWindowBytes(window);
    const targetBytes = beforeEstimated - requestedOverage;

    const { window: next, outcome } = evictChatWindowForAccountant(
      window,
      targetBytes,
      null,
      [],
    );

    expect(
      transcriptWindowChargedBytes(window) - transcriptWindowChargedBytes(next),
    ).toBe(rawSpanBytes);
    expect(estimatedTranscriptWindowBytes(next)).toBeLessThanOrEqual(
      targetBytes,
    );
    expect(outcome.reclaimedBytes).toBe(
      beforeEstimated - estimatedTranscriptWindowBytes(next),
    );
  });

  it("reclaims unprotected spans and reports remaining live records as tail", () => {
    let window = windowWithSkeleton(4);
    window = applyRangeResponse(
      window,
      rangeOf(0, ["row-0"], [userMessage("m-0", 0)]),
      null,
      null,
    );
    window = applyRangeResponse(
      window,
      rangeOf(1, ["row-1"], [userMessage("m-1", 1)]),
      null,
      null,
    );
    window = appendLiveRecords(window, {
      messages: [userMessage("m-live", 9)],
      events: [],
    });
    const before = window.hydratedBytes;
    expect(before).toBeGreaterThan(0);

    const { window: next, outcome } = evictChatWindowForAccountant(
      window,
      0,
      null,
      [],
    );
    expect(outcome.reclaimedBytes).toBeGreaterThan(0);
    expect(next.hydratedBytes).toBeLessThan(before);
    expect(next.liveMessages).toHaveLength(1);
    expect(
      outcome.protectedBytesByKind.some((entry) => entry.kind === "tail"),
    ).toBe(true);
  });

  it("reports surviving visible and required spans, not only live records", () => {
    let window = windowWithSkeleton(6);
    window = applyRangeResponse(
      window,
      rangeOf(0, ["row-0"], [userMessage("m-0", 0)]),
      null,
      null,
    );
    window = applyRangeResponse(
      window,
      rangeOf(2, ["row-2"], [userMessage("m-2", 2)]),
      null,
      null,
    );
    window = applyRangeResponse(
      window,
      rangeOf(4, ["row-4"], [userMessage("m-4", 4)]),
      null,
      null,
    );
    const { outcome } = evictChatWindowForAccountant(
      window,
      0,
      { fromOrdinal: 0, toOrdinal: 1 },
      [2],
    );
    expect(
      outcome.protectedBytesByKind.some((entry) => entry.kind === "visible"),
    ).toBe(true);
    expect(
      outcome.protectedBytesByKind.some((entry) => entry.kind === "required"),
    ).toBe(true);
    expect(outcome.reclaimedBytes).toBeGreaterThan(0);
  });
});

/**
 * The feature's own motivating case, end to end: a huge IN-FLIGHT turn has to
 * evict the cold scrollback it is competing with.
 *
 * The chain has three links and each one is load-bearing. The turn's deltas
 * are `deferred`, so they deliberately leave `hydratedBytes` unmoved. The mark
 * they leave in `unsettledByteMessageIds` is what carries the growth forward.
 * `evictTranscriptWindowToBudget` settles FIRST and only then reads its gate,
 * which is the moment the growth becomes a figure at all. Break any link and
 * the window reads as under budget while holding a turn's worth of bytes.
 */
describe("an in-flight turn's growth reaches the eviction gate", () => {
  it("evicts cold spans once a STREAMING row grows past the budget", () => {
    let window = windowWithSkeleton(4);
    window = applyRangeResponse(
      window,
      rangeOf(0, ["row-0"], [userMessage("m-0", 0)]),
      null,
      null,
    );
    window = applyRangeResponse(
      window,
      rangeOf(1, ["row-1"], [userMessage("m-1", 1)]),
      null,
      null,
    );
    window = appendLiveRecords(window, {
      messages: [userMessage("m-live", 9)],
      events: [],
    });
    const spansBefore = window.spans.length;
    expect(spansBefore).toBeGreaterThan(0);

    // The budget is the charge BEFORE the turn grows, so nothing but the
    // growth itself can push this window over it.
    const budget = transcriptWindowChargedBytes(window);
    const figureBeforeGrowth = window.hydratedBytes;

    for (let index = 0; index < 8; index += 1) {
      window = streamWindowMessage(
        window,
        "m-live",
        (message) => grownUserMessage(message, index),
        null,
      ).window;
    }

    // Deferred: the stored figure has NOT moved, which is what keeps
    // `settleWindowBytes` off the per-token path.
    expect(window.hydratedBytes).toBe(figureBeforeGrowth);
    // ...but the true charge has, and by more than the budget allows.
    expect(transcriptWindowChargedBytes(window)).toBeGreaterThan(budget);

    const { window: next, outcome } = evictChatWindowForAccountant(
      window,
      budget,
      null,
      [],
    );

    expect(outcome.reclaimedBytes).toBeGreaterThan(0);
    expect(next.spans.length).toBeLessThan(spansBefore);
    // The live row itself survives - it has no ordinal, so evicting it would
    // not be recoverable by range hydration.
    expect(next.liveMessages.map((message) => message.messageId)).toEqual([
      "m-live",
    ]);
  });
});

describe("createChatWindowBudgetBook", () => {
  it("evicts the coldest session first", () => {
    const book = createChatWindowBudgetBook();
    const coldEvict = vi.fn((): EvictionOutcome => ({
      reclaimedBytes: 50,
      protectedBytesByKind: [],
    }));
    const hotEvict = vi.fn((): EvictionOutcome => ({
      reclaimedBytes: 0,
      protectedBytesByKind: [{ kind: "visible", bytes: 80 }],
    }));
    book.attach({
      holderId: "cold",
      touchedAt: () => 1,
      evict: coldEvict,
    });
    book.attach({
      holderId: "hot",
      touchedAt: () => 9,
      evict: hotEvict,
    });
    const outcome = book.evict(40);
    expect(coldEvict).toHaveBeenCalledTimes(1);
    expect(hotEvict).not.toHaveBeenCalled();
    expect(outcome.reclaimedBytes).toBe(50);
  });

  it("chatHolderId discriminates host, not only epic+chat", () => {
    expect(chatHolderId("h1", "e", "c")).not.toBe(chatHolderId("h2", "e", "c"));
  });

  it("chatHolderId is injective - a `:` inside one segment must not fold two distinct tuples onto the same id", () => {
    // THE REDDENING ONE - `:`-joining is not injective: "host:a" + "b" + "chat-1"
    // and "host" + "a:b" + "chat-1" both stringify to "host:a:b:chat-1" today.
    expect(chatHolderId("host:a", "b", "chat-1")).not.toBe(
      chatHolderId("host", "a:b", "chat-1"),
    );
  });

  it("orders eviction by process-wide recency, not per-session publish count", () => {
    const runtime = createProcessMemoryRuntime(fakeEnvironment());
    const aEvict = vi.fn((): EvictionOutcome => ({
      reclaimedBytes: 10,
      protectedBytesByKind: [],
    }));
    const bEvict = vi.fn((): EvictionOutcome => ({
      reclaimedBytes: 10,
      protectedBytesByKind: [],
    }));
    let aStamp = 0;
    let bStamp = 0;
    runtime.chatWindows.attach({
      holderId: "busy-abandoned",
      touchedAt: () => aStamp,
      evict: aEvict,
    });
    runtime.chatWindows.attach({
      holderId: "just-opened",
      touchedAt: () => bStamp,
      evict: bEvict,
    });
    for (let index = 0; index < 5; index += 1) {
      aStamp = runtime.stampChatRecency();
    }
    bStamp = runtime.stampChatRecency();
    runtime.chatWindows.evict(10);
    expect(aEvict).toHaveBeenCalledTimes(1);
    expect(bEvict).not.toHaveBeenCalled();
  });

  it("one plane walk when a cold session publishes and re-enters reconcile", () => {
    const accountant = createMemoryAccountant({
      environment: fakeEnvironment(),
      observedCeilingBytes: 10_000,
    });
    const book = createChatWindowBudgetBook();
    const planeEvict = vi.fn((overBytes: number): EvictionOutcome => {
      return book.evict(overBytes);
    });
    accountant.register({
      planeId: BUDGET_PLANE_IDS.chatWindows,
      softLimitBytes: 100,
      nearThresholdRatio: 0.8,
      evict: planeEvict,
    });
    const coldEvict = vi.fn((): EvictionOutcome => {
      accountant.settle(BUDGET_PLANE_IDS.chatWindows, "cold", 40);
      accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);
      return { reclaimedBytes: 40, protectedBytesByKind: [] };
    });
    const hotEvict = vi.fn((): EvictionOutcome => ({
      reclaimedBytes: 0,
      protectedBytesByKind: [{ kind: "visible", bytes: 80 }],
    }));
    book.attach({
      holderId: "cold",
      touchedAt: () => 1,
      evict: coldEvict,
    });
    book.attach({
      holderId: "hot",
      touchedAt: () => 9,
      evict: hotEvict,
    });
    accountant.settle(BUDGET_PLANE_IDS.chatWindows, "cold", 80);
    accountant.settle(BUDGET_PLANE_IDS.chatWindows, "hot", 80);
    accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);
    expect(planeEvict).toHaveBeenCalledTimes(1);
    expect(coldEvict).toHaveBeenCalledTimes(1);
    expect(hotEvict).toHaveBeenCalledTimes(1);
  });
});

describe("createProcessMemoryRuntime", () => {
  it("registers the three known planes under their named ids", () => {
    const runtime = createProcessMemoryRuntime(fakeEnvironment());
    const ids = runtime.accountant
      .snapshot()
      .planes.map((plane) => plane.planeId);
    expect(ids).toEqual([
      BUDGET_PLANE_IDS.chatWindows,
      BUDGET_PLANE_IDS.hotDocs,
      BUDGET_PLANE_IDS.epicReplicas,
    ]);
    const limits = runtime.accountant
      .snapshot()
      .planes.map((plane) => plane.softLimitBytes);
    expect(limits).toEqual([
      CHAT_WINDOWS_SOFT_LIMIT_BYTES,
      HOT_DOCS_SOFT_LIMIT_BYTES,
      EPIC_REPLICAS_SOFT_LIMIT_BYTES,
    ]);
  });
});

describe("TRANSCRIPT_WINDOW_MAX_BYTES remains the per-window unit", () => {
  it("is still 8 MiB, and the process pool is a multiple of it", () => {
    expect(TRANSCRIPT_WINDOW_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(CHAT_WINDOWS_SOFT_LIMIT_BYTES).toBe(4 * TRANSCRIPT_WINDOW_MAX_BYTES);
  });
});
