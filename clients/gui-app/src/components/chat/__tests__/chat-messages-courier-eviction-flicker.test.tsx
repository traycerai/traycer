import { act, cleanup, screen } from "@testing-library/react";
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
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { OrdinalRange } from "@/stores/chats/transcript-window";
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

  it("keeps the collapsed trailing row protected when a prefix row resurrects and shifts list indexes", async () => {
    const hiddenAbove = proseRow(0, "Earlier hidden work", DAY + 5_000, false);
    const prompt = userRow(1, "Update the docs", DAY + 10_000);
    const firstDoc = docTurn(2, "doc-a", "Plan A", DAY + 20_000);
    const secondDoc = docTurn(3, "doc-b", "Plan B", DAY + 30_000);
    const hiddenTail = proseRow(4, "Waiting on workers", DAY + 40_000, false);

    const skeleton: RowSkeletonEntry[] = [
      skeletonForRow(hiddenAbove, 512, "d-0"),
      skeletonForRow(prompt, 64, "d-1"),
      skeletonForRow(firstDoc, 512, "d-2"),
      skeletonForRow(secondDoc, 512, "d-3"),
      skeletonForRow(hiddenTail, 512, "d-4"),
    ];
    const hydratedWindow = windowOf({
      rowCount: 5,
      spans: [
        span(0, [hiddenAbove.id]),
        span(1, [prompt.id, firstDoc.id]),
        span(3, [secondDoc.id]),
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
      ...scene(null, [hiddenAbove, prompt, firstDoc, secondDoc, hiddenTail]),
      transcriptWindow: hydratedWindow,
      onVisibleOrdinalRangeChange,
    });
    await settle();
    expect(visibleRanges.at(-1)).toEqual({ fromOrdinal: 1, toOrdinal: 4 });

    // Evict ordinal 0, then bump its bodyDigest so a placeholder reappears at
    // list index 0, shifting [prompt, firstDoc] from [0, 2) to [1, 3). The
    // layout effect must resolve the shifted bounds rather than replaying [0, 2)
    // and dropping protection for collapsed ordinal 3.
    const shiftedSkeleton = skeleton.map((entry, index) =>
      index === 0 ? { ...entry, bodyDigest: "d-0-updated" } : entry,
    );
    const shiftedWindow = windowOf({
      rowCount: 5,
      spans: [
        span(1, [prompt.id, firstDoc.id]),
        span(3, [secondDoc.id]),
        span(4, [hiddenTail.id]),
      ],
      skeleton: shiftedSkeleton,
      skeletonComplete: true,
      invalidated: false,
    });

    act(() => {
      mounted.update({
        messages: [prompt, firstDoc, secondDoc, hiddenTail],
        transcriptWindow: shiftedWindow,
      });
    });
    await settle();

    expect(visibleRanges.at(-1)?.toOrdinal).toBe(4);
  });
});
