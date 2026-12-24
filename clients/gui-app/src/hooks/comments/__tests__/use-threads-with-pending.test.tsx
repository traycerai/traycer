import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { useThreadsWithPending } from "@/hooks/comments/use-threads-with-pending";
import {
  ARTIFACT_ID,
  closeCommentSession,
  EPIC_ID,
  openCommentSession,
  pressComment,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import {
  readPendingComment,
  usePendingCommentStore,
  type PendingCommentStatus,
} from "@/stores/comments/pending-comment-store";

beforeEach(() => {
  openCommentSession();
});

afterEach(() => {
  cleanup();
  closeCommentSession();
});

const listed: CommentThreadWire = {
  threadId: "listed",
  resolved: false,
  createdAt: 1,
  comments: [],
  data: { createdByUserId: "viewer", quotedText: "" },
};

function renderThreads(threads: readonly CommentThreadWire[] | null) {
  return renderHook(
    (props) => useThreadsWithPending(EPIC_ID, ARTIFACT_ID, props.threads),
    { initialProps: { threads } },
  );
}

describe("useThreadsWithPending", () => {
  it("adds the artifact's pending comments to its list", async () => {
    const pending = await pressComment({});
    await pressComment({ artifactId: "other-artifact" });

    expect(renderThreads([listed]).result.current).toEqual([
      listed,
      pending.thread,
    ]);
    expect(renderThreads(null).result.current).toEqual([pending.thread]);
  });

  it("returns the list it was given when nothing is pending for it", async () => {
    await pressComment({ artifactId: "other-artifact" });
    const threads = [listed];

    expect(renderThreads(threads).result.current).toBe(threads);
    expect(renderThreads(null).result.current).toBeNull();
  });

  it.each<PendingCommentStatus>([
    { state: "saving" },
    { state: "checking", unsent: false },
    { state: "saved" },
    { state: "failed", reason: "unconfirmed" },
  ])(
    "drops a $state comment once listed, showing its thread once throughout",
    async (status) => {
      const pending = await pressComment({});
      const { threadId } = pending.request.ids;
      act(() => {
        usePendingCommentStore.getState().setStatus(EPIC_ID, threadId, status);
      });
      const shown: number[] = [];
      const view = renderHook(
        (props) => {
          const threads = useThreadsWithPending(
            EPIC_ID,
            ARTIFACT_ID,
            props.threads,
          );
          shown.push(
            threads?.filter((thread) => thread.threadId === threadId).length ??
              0,
          );
          return threads;
        },
        { initialProps: { threads: [listed] } },
      );
      const saved = [listed, { ...pending.thread, createdAt: 2 }];

      view.rerender({ threads: saved });

      expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
      expect(view.result.current).toBe(saved);
      expect(new Set(shown)).toEqual(new Set([1]));
    },
  );
});
