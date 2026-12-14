import { describe, expect, it } from "vitest";
import type { OpenViewCut } from "@traycer/protocol/host/open-view";
import {
  coversPosition,
  matchesHostRevision,
} from "@/components/epic-canvas/renderers/chat-opening-prepare";
import { emptyTranscriptWindow } from "@/stores/chats/transcript-window";

function cut(indexRevision: number, rowCount: number): OpenViewCut {
  return {
    revision: JSON.stringify({
      epoch: 1,
      indexRevision,
      rowCount,
      generation: "generation-a",
      throughSeq: 0,
    }),
    anchor: "empty",
    window: 1,
    empty: rowCount === 0,
  };
}

describe("matchesHostRevision", () => {
  it("accepts the first numeric barrier for an idle cold empty skeleton", () => {
    const cold = {
      ...emptyTranscriptWindow(),
      epoch: 1,
      skeletonComplete: true,
    };

    expect(cold.indexRevisionRebuilding).toBe(true);
    expect(matchesHostRevision(cold, cut(37, 0))).toBe(true);
  });

  it("accepts the first numeric barrier for an idle cold non-empty skeleton", () => {
    const cold = {
      ...emptyTranscriptWindow(),
      epoch: 1,
      rowCount: 1,
      skeleton: [
        {
          rowId: "row-one",
          createdAt: 1,
          role: "user" as const,
          byteLength: 0,
          bodyDigest: "digest",
        },
      ],
      skeletonComplete: true,
    };

    expect(cold.indexRevisionRebuilding).toBe(true);
    expect(cold.skeleton).toHaveLength(1);
    expect(matchesHostRevision(cold, cut(37, 1))).toBe(true);
  });

  it("requires exact index revision equality after the window has one", () => {
    const concrete = {
      ...emptyTranscriptWindow(),
      epoch: 1,
      indexRevision: 37,
      indexRevisionRebuilding: false,
      skeletonComplete: true,
    };

    expect(matchesHostRevision(concrete, cut(37, 0))).toBe(true);
    expect(matchesHostRevision(concrete, cut(38, 0))).toBe(false);
  });
});

it("requires current anchor body without requiring an unrelated tail fence", () => {
  const row = (rowId: string) => ({
    rowId,
    createdAt: 1,
    role: "user" as const,
    byteLength: 0,
    bodyDigest: "digest",
  });
  const window = {
    ...emptyTranscriptWindow(),
    epoch: 1,
    indexRevision: 37,
    indexRevisionRebuilding: false,
    rowCount: 2,
    skeletonComplete: true,
    skeleton: [row("anchor"), row("tail")],
    spans: [
      {
        fromOrdinal: 0,
        rowIds: ["anchor", "tail"],
        rowContext: {},
        messageIds: [],
        eventIds: [],
        contextBytes: 0,
      },
    ],
    passiveFollowBodyFences: new Map([[1, "tail"]]),
  };
  const anchorCut = { ...cut(37, 2), anchorOrdinal: 0 };
  expect(coversPosition(window, anchorCut, false)).toBe(true);
  expect(
    coversPosition(
      { ...window, passiveFollowBodyFences: new Map([[0, "anchor"]]) },
      anchorCut,
      false,
    ),
  ).toBe(false);
});
