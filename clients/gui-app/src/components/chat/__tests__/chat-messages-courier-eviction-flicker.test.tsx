import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  scene,
  sceneIdentity,
  scrollAwayFromEnd,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { messageSchema } from "@traycer/protocol/persistence/epic/schemas";
import { assistantMessage } from "@/stores/chats/__tests__/windowed-session-fixtures";
import { evictChatWindowForAccountant } from "@/stores/replica-memory/chat-window-budget";
import {
  isOrdinalSeated,
  planTranscriptHydration,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import type {
  ArtifactOperationSegment,
  ChatMessage,
} from "@/stores/composer/chat-store";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const DAY = new Date(2026, 11, 21, 7, 0).getTime();

function skeletonForRow(
  row: ChatMessage,
  byteLength: number,
  bodyDigest: string,
): RowSkeletonEntry {
  return {
    ...skeletonEntry(row.id),
    role: row.role,
    createdAt: row.createdAt,
    byteLength,
    bodyDigest,
  };
}

function docTurn(
  index: number,
  artifactId: string,
  title: string,
  createdAt: number,
): ChatMessage {
  const segment: ArtifactOperationSegment = {
    id: `doc-${String(index)}`,
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId,
    title,
    change: null,
    changedAt: createdAt,
  };
  return {
    ...makeMessageAt(index, "assistant", createdAt),
    completedAt: createdAt + 1,
    runState: null,
    segments: [segment],
  };
}

describe("bot view eviction stability", () => {
  it.each(["in", "outside"] as const)(
    "keeps an unread saved fallback %s the tail until it proves empty",
    async (where) => {
      const prompt = userRow(0, "Start", DAY);
      const hidden = proseRow(1, "Checking", DAY + 1, false);
      const tail = proseRow(2, "Waiting", DAY + 2, false);
      const rows = [prompt, hidden, tail];
      const index = {
        rowCount: rows.length,
        skeleton: rows.map((row) => skeletonForRow(row, 64, row.id)),
        skeletonComplete: true,
        invalidated: false,
      };
      const first = span(0, [prompt.id]);
      const last = span(2, [tail.id]);
      // A missing last span puts both assistant rows in the eager tail.
      const cold = windowOf({
        ...index,
        spans: where === "in" ? [first] : [first, last],
      });
      saveChatTabState({
        identity: sceneIdentity(null),
        mode: "free-scrolling",
        anchorMessageId: prompt.id,
        anchorIndex: 0,
        offset: 0,
        readerAnchorFallbacks: [{ key: hidden.id, offset: 32 }],
      });
      const reports: Array<OrdinalRange | null> = [];
      const mounted = mount({
        ...scene(null, where === "in" ? [prompt] : [prompt, tail]),
        transcriptWindow: cold,
        onVisibleOrdinalRangeChange: (range) => reports.push(range),
      });
      const placeholders = () =>
        screen
          .queryAllByTestId("chat-transcript-placeholder-row")
          .map((node) => node.dataset.ordinal);
      await settle();
      expect(placeholders()).toEqual(["1"]);

      const demand = (window: TranscriptWindow) =>
        planTranscriptHydration(window, reports.at(-1) ?? null, []);
      expect(demand(cold)).toEqual({
        fromOrdinal: 1,
        toOrdinal: where === "in" ? 3 : 2,
      });

      const body = messageSchema.parse(
        assistantMessage(hidden.id, hidden.createdAt),
      );
      const loaded = windowOf({
        ...index,
        spans: [first, { ...span(1, [hidden.id]), messages: [body] }, last],
      });
      act(() => {
        mounted.update({ messages: rows, transcriptWindow: loaded });
      });
      await settle();
      expect(placeholders()).toEqual([]);
      const visible = reports.at(-1) ?? null;
      expect(visible).toEqual({ fromOrdinal: 0, toOrdinal: 1 });

      // The shared pool needs all the bytes this window can give up.
      const { window: evicted } = evictChatWindowForAccountant(
        loaded,
        0,
        visible,
        [],
      );
      expect(isOrdinalSeated(evicted, 1)).toBe(false);
      act(() => {
        mounted.update({ messages: [prompt, tail], transcriptWindow: evicted });
      });
      await settle();
      expect(placeholders()).toEqual([]);
      expect(demand(evicted)).toBeNull();

      const changed = {
        ...evicted,
        skeleton: index.skeleton.map((entry, at) =>
          at === 1 ? { ...entry, bodyDigest: "updated" } : entry,
        ),
        skeletonRevision: evicted.skeletonRevision + 1,
      };
      act(() => {
        mounted.update({ transcriptWindow: changed });
      });
      await settle();
      expect(placeholders()).toEqual(["1"]);
      expect(demand(changed)).toEqual({ fromOrdinal: 1, toOrdinal: 2 });
    },
  );

  it("does not resurrect evicted hidden trailing assistant turns as placeholders, and reloads once their digest changes", async () => {
    const prompt = userRow(0, "When will the 5 land?", DAY + 10_000);
    const reply = bubbleRow(
      1,
      "All eight checks passed on #14862.",
      DAY + 20_000,
      false,
    );
    const hiddenA = proseRow(
      2,
      "Internal verification pass A",
      DAY + 30_000,
      false,
    );
    const hiddenB = proseRow(
      3,
      "Internal verification pass B",
      DAY + 40_000,
      false,
    );
    const hiddenTail = proseRow(4, "Waiting on workers", DAY + 50_000, false);

    const skeleton: RowSkeletonEntry[] = [
      skeletonForRow(prompt, 128, "d-0"),
      skeletonForRow(reply, 688_000, "d-1"),
      skeletonForRow(hiddenA, 324_368, "d-2"),
      skeletonForRow(hiddenB, 710_971, "d-3"),
      skeletonForRow(hiddenTail, 674_433, "d-4"),
    ];
    const hydratedWindow = windowOf({
      rowCount: 5,
      spans: [
        span(0, [prompt.id, reply.id]),
        span(2, [hiddenA.id]),
        span(3, [hiddenB.id]),
        span(4, [hiddenTail.id]),
      ],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    const visibleRanges: Array<OrdinalRange | null> = [];
    const onVisibleOrdinalRangeChange = vi.fn((range: OrdinalRange | null) => {
      visibleRanges.push(range);
    });

    const mounted = mount({
      ...scene(null, [prompt, reply, hiddenA, hiddenB, hiddenTail]),
      transcriptWindow: hydratedWindow,
      onVisibleOrdinalRangeChange,
    });
    await settle();

    expect(screen.getByText("All eight checks passed on #14862.")).toBeTruthy();
    expect(
      document.querySelectorAll(
        '[data-testid="chat-transcript-placeholder-row"]',
      ),
    ).toHaveLength(0);
    expect(visibleRanges.at(-1)).toEqual({ fromOrdinal: 0, toOrdinal: 2 });

    // Evicting the two hidden trailing assistant turns drops them from spans
    // and messages while the tail span stays pinned. Neither row may reappear
    // as a placeholder or shift the visible range off the drawn chat.
    const evictedWindow = windowOf({
      rowCount: 5,
      spans: [span(0, [prompt.id, reply.id]), span(4, [hiddenTail.id])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    act(() => {
      mounted.update({
        messages: [prompt, reply, hiddenTail],
        transcriptWindow: evictedWindow,
      });
    });
    await settle();

    expect(screen.getByText("All eight checks passed on #14862.")).toBeTruthy();
    expect(
      document.querySelectorAll(
        '[data-testid="chat-transcript-placeholder-row"]',
      ),
    ).toHaveLength(0);
    expect(visibleRanges.at(-1)).toEqual({ fromOrdinal: 0, toOrdinal: 2 });

    // When the host later updates hiddenB's bodyDigest (for example adding a
    // reply), its placeholder must appear so the new body loads.
    const updatedSkeleton = skeleton.map((entry, index) =>
      index === 3 ? { ...entry, bodyDigest: "d-3-updated" } : entry,
    );
    act(() => {
      mounted.update({
        messages: [prompt, reply, hiddenTail],
        transcriptWindow: {
          ...evictedWindow,
          skeleton: updatedSkeleton,
          skeletonRevision: evictedWindow.skeletonRevision + 1,
        },
      });
    });
    await settle();

    const placeholders = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="chat-transcript-placeholder-row"]',
      ),
    );
    expect(placeholders.map((node) => node.dataset.ordinal)).toEqual(["3"]);
  });

  it("keeps evicted hidden turns undrawn while the index is rebuilt in a new epoch, and reloads the one the rebuild changed", async () => {
    const prompt = userRow(0, "When will the 5 land?", DAY + 10_000);
    const hiddenA = proseRow(1, "Internal pass A", DAY + 20_000, false);
    const hiddenB = proseRow(2, "Internal pass B", DAY + 30_000, false);
    const reply = bubbleRow(3, "All eight passed.", DAY + 40_000, false);
    const rows = [prompt, hiddenA, hiddenB, reply];
    const skeleton = rows.map((row) => skeletonForRow(row, 512, `d-${row.id}`));
    const settled = {
      rowCount: rows.length,
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    };
    const drawnSpans = [span(0, [prompt.id]), span(3, [reply.id])];
    const mounted = mount({
      ...scene(null, rows),
      transcriptWindow: windowOf({
        ...settled,
        spans: [
          span(0, [prompt.id]),
          span(1, [hiddenA.id, hiddenB.id]),
          span(3, [reply.id]),
        ],
      }),
    });
    await settle();
    const greyOrdinals = async (window: TranscriptWindow) => {
      act(() => {
        mounted.update({ messages: [prompt, reply], transcriptWindow: window });
      });
      await settle();
      return Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-testid="chat-transcript-placeholder-row"]',
        ),
        (node) => node.dataset.ordinal,
      );
    };
    const evicted = windowOf({ ...settled, spans: drawnSpans });
    expect(await greyOrdinals(evicted)).toEqual([]);

    const voided: TranscriptWindow = {
      ...windowOf({
        rowCount: rows.length,
        spans: [],
        staleSpans: drawnSpans,
        skeleton: [],
        carriedSkeleton: skeleton,
        skeletonComplete: false,
        invalidated: true,
      }),
      epoch: evicted.epoch + 1,
    };
    expect(await greyOrdinals(voided)).toEqual([]);

    const rebuilt: TranscriptWindow = { ...evicted, epoch: voided.epoch };
    expect(await greyOrdinals(rebuilt)).toEqual([]);

    const changed: TranscriptWindow = {
      ...rebuilt,
      epoch: rebuilt.epoch + 1,
      skeleton: skeleton.map((entry, ordinal) =>
        ordinal === 2 ? { ...entry, bodyDigest: "d-changed" } : entry,
      ),
    };
    expect(await greyOrdinals(changed)).toEqual(["2"]);
  });

  it("draws nothing for a hidden last row the voided index no longer names", async () => {
    const prompt = userRow(0, "When will the 5 land?", DAY + 10_000);
    const reply = bubbleRow(1, "All eight passed.", DAY + 20_000, false);
    const hidden = proseRow(2, "Internal pass", DAY + 30_000, false);
    const rows = [prompt, reply, hidden];
    const named = [prompt, reply].map((row) =>
      skeletonForRow(row, 512, `d-${row.id}`),
    );
    const spans = [span(0, [prompt.id, reply.id]), span(2, [hidden.id])];
    const mounted = mount({
      ...scene(null, rows),
      transcriptWindow: windowOf({
        rowCount: rows.length,
        spans,
        skeleton: named,
        skeletonComplete: false,
        invalidated: false,
      }),
    });
    await settle();
    act(() => {
      mounted.update({
        messages: [prompt, reply],
        transcriptWindow: windowOf({
          rowCount: rows.length,
          spans: [],
          staleSpans: [spans[0]],
          skeleton: [],
          carriedSkeleton: named,
          skeletonComplete: false,
          invalidated: true,
        }),
      });
    });
    await settle();
    expect(
      document.querySelector('[data-testid="chat-transcript-placeholder-row"]'),
    ).toBeNull();
    expect(screen.getByText("All eight passed.")).toBeTruthy();
  });

  it("leaves the space above the last drawn message blank while older rows load, and paints them once the reader scrolls up", async () => {
    const reply = bubbleRow(30, "All eight passed.", DAY + 20_000, false);
    const loadingRows = () =>
      Array.from(
        document.querySelectorAll(
          '[data-testid="chat-transcript-placeholder-row"]',
        ),
        (row) =>
          row.firstElementChild?.classList.contains("invisible") === true
            ? "blank"
            : "grey",
      );
    mount({
      ...scene(null, [reply]),
      transcriptWindow: windowOf({
        rowCount: 31,
        spans: [span(30, [reply.id])],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
      }),
    });
    await settle();
    expect(screen.getByText("All eight passed.")).toBeTruthy();
    expect(new Set(loadingRows())).toEqual(new Set(["blank"]));

    fireEvent.wheel(screen.getByTestId("chat-messages-scroll"), {
      deltaY: -80,
    });
    await scrollAwayFromEnd();
    await settle();
    expect(screen.getByTestId("chat-messages-scroll").dataset.scrollMode).toBe(
      "free-scrolling",
    );
    expect(new Set(loadingRows())).toEqual(new Set(["grey"]));
  });

  it("paints loading rows at the end of the detailed view", async () => {
    const reply = bubbleRow(30, "All eight passed.", DAY + 20_000, false);
    mount({
      ...scene(null, [reply]),
      courierSkin: false,
      transcriptWindow: windowOf({
        rowCount: 31,
        spans: [span(30, [reply.id])],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
      }),
    });
    await settle();
    const rows = document.querySelectorAll(
      '[data-testid="chat-transcript-placeholder-row"]',
    );
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach((row) =>
      expect(row.firstElementChild?.classList).not.toContain("invisible"),
    );
  });

  it("extends the reported visible range across contiguous hydrated trailing rows collapsed into the last drawn row", async () => {
    const prompt = userRow(0, "Update the docs", DAY + 10_000);
    const firstDoc = docTurn(1, "doc-a", "Plan A", DAY + 20_000);
    const secondDoc = docTurn(2, "doc-b", "Plan B", DAY + 30_000);
    const agentChatterId = "agent-chatter-3";

    const skeleton: RowSkeletonEntry[] = [
      skeletonForRow(prompt, 64, "d-0"),
      skeletonForRow(firstDoc, 512, "d-1"),
      skeletonForRow(secondDoc, 512, "d-2"),
      {
        ...skeletonEntry(agentChatterId),
        role: "user",
        sentByAgent: true,
        createdAt: DAY + 40_000,
        bodyDigest: "d-3",
      },
    ];
    const window = windowOf({
      rowCount: 4,
      spans: [span(0, [prompt.id, firstDoc.id, secondDoc.id])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    const visibleRanges: Array<OrdinalRange | null> = [];
    const onVisibleOrdinalRangeChange = vi.fn((range: OrdinalRange | null) => {
      visibleRanges.push(range);
    });

    mount({
      ...scene(null, [prompt, firstDoc, secondDoc]),
      transcriptWindow: window,
      onVisibleOrdinalRangeChange,
    });
    await settle();

    // secondDoc (ordinal 2) joined onto firstDoc (ordinal 1), so the list ends
    // at ordinal 1 while the reported visible range extends to toOrdinal=3 to
    // keep ordinal 2 protected without pulling in unhydrated ordinal 3.
    expect(visibleRanges.at(-1)).toEqual({ fromOrdinal: 0, toOrdinal: 3 });
  });

  it("re-publishes the extended visible range when a trailing collapsed row arrives after mount without changing list row keys", async () => {
    const prompt = userRow(0, "Update the docs", DAY + 10_000);
    const firstDoc = docTurn(1, "doc-a", "Plan A", DAY + 20_000);
    const secondDoc = docTurn(2, "doc-b", "Plan B", DAY + 30_000);
    const hiddenTail = proseRow(3, "Waiting on workers", DAY + 40_000, false);

    const initialSkeleton: RowSkeletonEntry[] = [
      skeletonForRow(prompt, 64, "d-0"),
      skeletonForRow(firstDoc, 512, "d-1"),
    ];
    const initialWindow = windowOf({
      rowCount: 2,
      spans: [span(0, [prompt.id, firstDoc.id])],
      skeleton: initialSkeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    const visibleRanges: Array<OrdinalRange | null> = [];
    const onVisibleOrdinalRangeChange = vi.fn((range: OrdinalRange | null) => {
      visibleRanges.push(range);
    });

    const mounted = mount({
      ...scene(null, [prompt, firstDoc]),
      transcriptWindow: initialWindow,
      onVisibleOrdinalRangeChange,
    });
    await settle();
    expect(visibleRanges.at(-1)).toEqual({ fromOrdinal: 0, toOrdinal: 2 });

    // Append hydrated secondDoc (collapsing onto firstDoc) and a hidden tail in
    // a separate span. `listRows` keeps keys [prompt, firstDoc], so LegendList
    // fires no viewability callback, yet the extended range [0, 3) must publish.
    const nextSkeleton: RowSkeletonEntry[] = [
      ...initialSkeleton,
      skeletonForRow(secondDoc, 512, "d-2"),
      skeletonForRow(hiddenTail, 512, "d-3"),
    ];
    const nextWindow = windowOf({
      rowCount: 4,
      spans: [
        span(0, [prompt.id, firstDoc.id]),
        span(2, [secondDoc.id]),
        span(3, [hiddenTail.id]),
      ],
      skeleton: nextSkeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    act(() => {
      mounted.update({
        messages: [prompt, firstDoc, secondDoc, hiddenTail],
        transcriptWindow: nextWindow,
      });
    });
    await settle();

    expect(visibleRanges.at(-1)).toEqual({ fromOrdinal: 0, toOrdinal: 3 });
  });

  it("keeps the collapsed trailing row protected when a prefix row above the buffer resurrects and shifts list indexes", async () => {
    const hiddenAbove = proseRow(0, "Earlier hidden work", DAY + 5_000, false);
    // Enough drawn rows above the tail (20 * ~90px > 700px viewport + 250px
    // buffer) so resurrecting ordinal 0 happens strictly above the buffered
    // window while the visible tail keys stay unchanged.
    const filler: ChatMessage[] = [];
    for (let index = 1; index <= 20; index += 1) {
      filler.push(
        index % 2 === 1
          ? userRow(
              index,
              `Prompt ${String(index)}`,
              DAY + 10_000 + index * 100,
            )
          : bubbleRow(
              index,
              `Reply ${String(index)}`,
              DAY + 10_000 + index * 100,
              false,
            ),
      );
    }
    const firstDoc = docTurn(21, "doc-a", "Plan A", DAY + 20_000);
    const secondDoc = docTurn(22, "doc-b", "Plan B", DAY + 30_000);
    const thirdDoc = docTurn(23, "doc-c", "Plan C", DAY + 35_000);
    const hiddenTail = proseRow(24, "Waiting on workers", DAY + 40_000, false);

    const baseMessages: ChatMessage[] = [hiddenAbove, ...filler, firstDoc];
    const initialSkeleton: RowSkeletonEntry[] = [
      ...baseMessages.map((row) => skeletonForRow(row, 256, `d-${row.id}`)),
      skeletonForRow(secondDoc, 512, "d-22"),
      skeletonForRow(hiddenTail, 512, "d-24"),
    ];
    const initialWindow = windowOf({
      rowCount: initialSkeleton.length,
      spans: [
        span(0, [hiddenAbove.id]),
        span(
          1,
          [...filler, firstDoc].map((row) => row.id),
        ),
        span(22, [secondDoc.id]),
        span(23, [hiddenTail.id]),
      ],
      skeleton: initialSkeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    const visibleRanges: Array<OrdinalRange | null> = [];
    const onVisibleOrdinalRangeChange = vi.fn((range: OrdinalRange | null) => {
      visibleRanges.push(range);
    });

    const mounted = mount({
      ...scene(null, [...baseMessages, secondDoc, hiddenTail]),
      transcriptWindow: initialWindow,
      onVisibleOrdinalRangeChange,
    });
    await settle();

    const initialReported = visibleRanges.at(-1);
    expect(initialReported).not.toBeNull();
    expect(initialReported?.fromOrdinal).toBeGreaterThan(0);
    expect(initialReported?.toOrdinal).toBe(23);

    // Evict ordinal 0 and bump its digest so a placeholder reappears above the
    // buffered window (shifting every buffered index by +1) in the same commit
    // that appends thirdDoc collapsing onto firstDoc. `toOrdinal` must advance
    // from 23 to 24 rather than shrinking off the end with stale numeric bounds.
    const nextSkeleton: RowSkeletonEntry[] = [
      { ...skeletonForRow(hiddenAbove, 512, "d-0-updated") },
      ...filler.map((row) => skeletonForRow(row, 256, `d-${row.id}`)),
      skeletonForRow(firstDoc, 512, `d-${firstDoc.id}`),
      skeletonForRow(secondDoc, 512, "d-22"),
      skeletonForRow(thirdDoc, 512, "d-23"),
      skeletonForRow(hiddenTail, 512, "d-24"),
    ];
    const nextWindow = windowOf({
      rowCount: nextSkeleton.length,
      spans: [
        span(
          1,
          [...filler, firstDoc].map((row) => row.id),
        ),
        span(22, [secondDoc.id]),
        span(23, [thirdDoc.id]),
        span(24, [hiddenTail.id]),
      ],
      skeleton: nextSkeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    act(() => {
      mounted.update({
        messages: [...filler, firstDoc, secondDoc, thirdDoc, hiddenTail],
        transcriptWindow: nextWindow,
      });
    });
    await settle();

    expect(visibleRanges.at(-1)?.toOrdinal).toBe(24);
  });
});
