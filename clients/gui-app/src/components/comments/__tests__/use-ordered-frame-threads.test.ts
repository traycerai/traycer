/**
 * Numbering rules the browser spec does not reach: a resolved thread keeps the
 * number its creation gave it (so resolving never renumbers the pins left),
 * and threads created at the same instant are told apart by thread id.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { useOrderedFrameThreads } from "@/components/comments/use-ordered-frame-threads";

function thread(
  threadId: string,
  createdAt: number,
  resolved: boolean,
): CommentThreadWire {
  return {
    threadId,
    resolved,
    createdAt,
    comments: [],
    data: { createdByUserId: "user-1", anchorKind: "element", elementId: "x" },
  };
}

const stored = vi.hoisted(() => ({ threads: [] as CommentThreadWire[] }));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => stored.threads,
}));

describe("useOrderedFrameThreads", () => {
  it("numbers resolved threads by creation and breaks ties by thread id", () => {
    stored.threads = [
      thread("newest", 3, false),
      thread("b-tie", 2, false),
      thread("oldest-resolved", 1, true),
      thread("a-tie", 2, false),
    ];

    const { result } = renderHook(() =>
      useOrderedFrameThreads("epic-1", "canvas-1", "canvas"),
    );

    expect(
      result.current?.map(({ thread: { threadId }, number }) => [
        number,
        threadId,
      ]),
    ).toEqual([
      [1, "oldest-resolved"],
      [2, "a-tie"],
      [3, "b-tie"],
      [4, "newest"],
    ]);
  });
});
