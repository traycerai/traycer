import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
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
import { sendPendingResolve } from "@/lib/comments/pending-thread-changes";
import {
  readPendingThreadChanges,
  usePendingThreadChangeStore,
} from "@/stores/comments/pending-thread-change-store";

beforeEach(() => {
  openCommentSession();
});

afterEach(() => {
  cleanup();
  usePendingThreadChangeStore.getState().clear();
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

  it("shows a pending change and removes it once saved and listed", async () => {
    const view = renderThreads([listed]);
    const answer = createDeferred<void>();

    act(() => {
      sendPendingResolve(
        {
          epicId: EPIC_ID,
          artifactType: "canvas",
          artifactId: ARTIFACT_ID,
          threadId: listed.threadId,
          resolved: true,
        },
        () => answer.promise,
      );
    });
    expect(view.result.current).toEqual([{ ...listed, resolved: true }]);

    await act(async () => {
      answer.resolve();
      await answer.promise;
    });
    view.rerender({ threads: [{ ...listed, resolved: true }] });

    expect(readPendingThreadChanges(EPIC_ID)).toEqual([]);
  });

  it.each<{ readonly status: PendingCommentStatus; readonly kept: boolean }>([
    { status: { state: "saving" }, kept: true },
    { status: { state: "checking", unsent: false }, kept: true },
    { status: { state: "saved" }, kept: false },
    { status: { state: "failed", reason: "unconfirmed" }, kept: true },
  ])(
    "shows the thread of a listed $status.state comment once, keeping it pending: $kept",
    async ({ status, kept }) => {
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

      expect(readPendingComment(EPIC_ID, threadId) !== null).toBe(kept);
      expect(view.result.current).toBe(saved);
      expect(new Set(shown)).toEqual(new Set([1]));
    },
  );
});
