import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import {
  createDeferred,
  type Deferred,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { LAST_LIST_REFRESH_AT_MS } from "@/lib/comments/pending-comment-sender";
import {
  discardPendingThreadChange,
  retryPendingThreadChange,
  sendPendingEdit,
  sendPendingReply,
  sendPendingResolve,
  settleListedThreadChanges,
  withPendingThreadChanges,
} from "@/lib/comments/pending-thread-changes";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readPendingThreadChanges,
  usePendingThreadChangeStore,
  type PendingThreadChange,
} from "@/stores/comments/pending-thread-change-store";

const TARGET = {
  epicId: "epic-1",
  artifactType: "spec",
  artifactId: "spec-1",
  threadId: "thread-1",
} as const;

type ThreadComment = CommentThreadWire["comments"][number];

function paragraph(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function comment(commentId: string, userId: string): ThreadComment {
  return {
    commentId,
    content: paragraph(commentId),
    createdAt: 1,
    updatedAt: null,
    author: { userId, fallbackHandle: null },
  };
}

const first = comment("comment-1", "viewer");

const listed: CommentThreadWire = {
  threadId: TARGET.threadId,
  resolved: false,
  createdAt: 1,
  comments: [first],
  data: { createdByUserId: "viewer", quotedText: "" },
};

/** Every send `save` was asked for, in order, each still to be answered. */
let sends: Array<{
  readonly change: PendingThreadChange;
  readonly answer: Deferred<void>;
}>;

function save(change: PendingThreadChange): Promise<void> {
  const answer = createDeferred<void>();
  sends.push({ change, answer });
  return answer.promise;
}

/** Runs what an answer or a press queued. */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

async function answer(index: number): Promise<void> {
  sends[index].answer.resolve();
  await flush();
}

async function refuse(index: number): Promise<void> {
  sends[index].answer.reject(new Error("refused"));
  await flush();
}

function reply(text: string): void {
  sendPendingReply({ ...TARGET, content: paragraph(text) }, [first], save);
}

function edit(text: string): void {
  sendPendingEdit(
    { ...TARGET, commentId: first.commentId, content: paragraph(text) },
    first.updatedAt,
    save,
  );
}

function resolveThread(): void {
  sendPendingResolve({ ...TARGET, resolved: true }, save);
}

function changes(): readonly PendingThreadChange[] {
  return readPendingThreadChanges(TARGET.epicId);
}

function shown(thread: CommentThreadWire): CommentThreadWire | undefined {
  return withPendingThreadChanges([thread], changes())?.[0];
}

function texts(thread: CommentThreadWire): string[] {
  return (
    shown(thread)?.comments.map(({ content }) => JSON.stringify(content)) ?? []
  );
}

function settle(threads: readonly CommentThreadWire[]): void {
  settleListedThreadChanges(TARGET.epicId, TARGET.artifactId, threads);
}

beforeEach(() => {
  vi.useFakeTimers();
  sends = [];
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
});

afterEach(async () => {
  // A thread's next reply waits for the one that is out, so answer them all.
  usePendingThreadChangeStore.getState().clear();
  for (const send of sends) send.answer.resolve();
  await flush();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("withPendingThreadChanges", () => {
  it("returns what it was given for a list or a thread with no changes", () => {
    const other: CommentThreadWire = { ...listed, threadId: "thread-2" };
    const threads = [listed, other];

    expect(withPendingThreadChanges(threads, changes())).toBe(threads);

    resolveThread();

    expect(withPendingThreadChanges(null, changes())).toBeNull();
    expect(withPendingThreadChanges(threads, changes())?.[1]).toBe(other);
  });

  it("applies a resolve, an edit and a reply to their thread", () => {
    resolveThread();
    edit("edited");
    reply("answer");

    const thread = shown(listed);

    expect(thread?.resolved).toBe(true);
    expect(thread?.comments).toEqual([
      { ...first, content: paragraph("edited"), updatedAt: Date.now() },
      {
        commentId: changes()[2].id,
        content: paragraph("answer"),
        createdAt: Date.now(),
        updatedAt: null,
        author: { userId: "viewer", fallbackHandle: "viewer" },
      },
    ]);
  });

  it("leaves a comment the list changed since to the list, unless the edit failed", async () => {
    edit("mine");
    const later: CommentThreadWire = {
      ...listed,
      comments: [{ ...first, content: paragraph("theirs"), updatedAt: 5 }],
    };

    expect(texts(later)).toEqual([JSON.stringify(paragraph("theirs"))]);

    await refuse(0);

    expect(texts(later)).toEqual([JSON.stringify(paragraph("mine"))]);
  });

  it("gives each of the viewer's new listed comments the place of one reply, in order", () => {
    reply("one");
    reply("two");
    const withOne: CommentThreadWire = {
      ...listed,
      comments: [
        first,
        comment("someone-elses", "other"),
        comment("listed-one", "viewer"),
      ],
    };

    expect(texts(withOne)).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("someone-elses")),
      JSON.stringify(paragraph("listed-one")),
      JSON.stringify(paragraph("two")),
    ]);
  });
});

describe("settleListedThreadChanges", () => {
  it("removes a change the list shows only once it is saved", async () => {
    resolveThread();
    edit("edited");
    reply("answer");
    await flush();
    const saved: CommentThreadWire = {
      ...listed,
      resolved: true,
      comments: [{ ...first, updatedAt: 5 }, comment("listed", "viewer")],
    };

    settle([saved]);
    expect(changes()).toHaveLength(3);

    for (const index of [0, 1, 2]) await answer(index);
    settle([saved]);

    expect(changes()).toEqual([]);
  });

  it("removes a saved edit whose comment is gone", async () => {
    edit("edited");
    await answer(0);

    settle([{ ...listed, comments: [] }]);

    expect(changes()).toEqual([]);
  });

  it("settles nothing for a thread the list lacks", async () => {
    edit("edited");
    await answer(0);

    settle([{ ...listed, threadId: "thread-2", comments: [] }]);

    expect(changes()).toHaveLength(1);
  });

  it("keeps a later reply until its own comment is listed, after the earlier one settled", async () => {
    reply("one");
    reply("two");
    await flush();
    await answer(0);
    const withOne: CommentThreadWire = {
      ...listed,
      comments: [first, comment("listed-one", "viewer")],
    };

    settle([withOne]);

    expect(changes()).toHaveLength(1);
    expect(texts(withOne)).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("listed-one")),
      JSON.stringify(paragraph("two")),
    ]);

    await answer(1);
    settle([withOne]);
    expect(changes()).toHaveLength(1);

    settle([
      {
        ...withOne,
        comments: [...withOne.comments, comment("listed-two", "viewer")],
      },
    ]);
    expect(changes()).toEqual([]);
  });

  it("settles a later reply after the earlier one's listed comment is deleted", async () => {
    reply("one");
    reply("two");
    await flush();
    await answer(0);
    settle([{ ...listed, comments: [first, comment("listed-one", "viewer")] }]);
    await answer(1);
    const withoutOne: CommentThreadWire = {
      ...listed,
      comments: [first, comment("listed-two", "viewer")],
    };

    expect(texts(withoutOne)).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("listed-two")),
    ]);
    settle([withoutOne]);
    expect(changes()).toEqual([]);
  });

  it("keeps a later reply when the earlier one is dropped before its comment is listed", async () => {
    reply("one");
    reply("two");
    await flush();
    await answer(0);
    await vi.advanceTimersByTimeAsync(LAST_LIST_REFRESH_AT_MS);
    const withOne: CommentThreadWire = {
      ...listed,
      comments: [first, comment("listed-one", "viewer")],
    };

    expect(texts(withOne)).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("listed-one")),
      JSON.stringify(paragraph("two")),
    ]);

    await answer(1);
    settle([withOne]);
    expect(changes()).toHaveLength(1);

    const withBoth: CommentThreadWire = {
      ...withOne,
      comments: [...withOne.comments, comment("listed-two", "viewer")],
    };
    expect(texts(withBoth)).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("listed-one")),
      JSON.stringify(paragraph("listed-two")),
    ]);
    settle([withBoth]);
    expect(changes()).toEqual([]);
  });

  it("keeps a reply sent after an unlisted one was dropped behind that one's comment too", async () => {
    reply("one");
    reply("two");
    await flush();
    await answer(0);
    await vi.advanceTimersByTimeAsync(LAST_LIST_REFRESH_AT_MS);
    reply("three");
    const withTwo: CommentThreadWire = {
      ...listed,
      comments: [
        first,
        comment("listed-one", "viewer"),
        comment("listed-two", "viewer"),
      ],
    };

    expect(texts(withTwo)).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("listed-one")),
      JSON.stringify(paragraph("listed-two")),
      JSON.stringify(paragraph("three")),
    ]);
    expect(
      texts({
        ...withTwo,
        comments: [...withTwo.comments, comment("listed-three", "viewer")],
      }),
    ).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("listed-one")),
      JSON.stringify(paragraph("listed-two")),
      JSON.stringify(paragraph("listed-three")),
    ]);
  });

  it("gives a new listed comment to the reply behind one that failed", async () => {
    reply("one");
    reply("two");
    await flush();
    await refuse(0);
    const withTwo: CommentThreadWire = {
      ...listed,
      comments: [first, comment("listed-two", "viewer")],
    };

    expect(texts(withTwo)).toEqual([
      JSON.stringify(first.content),
      JSON.stringify(paragraph("listed-two")),
      JSON.stringify(paragraph("one")),
    ]);

    await answer(1);
    settle([withTwo]);
    expect(changes().map(({ status }) => status)).toEqual(["failed"]);
  });
});

describe("saving a change", () => {
  it("sends a thread's replies one after another and other changes at once", async () => {
    reply("one");
    reply("two");
    resolveThread();
    await flush();

    expect(sends.map(({ change }) => change.kind)).toEqual([
      "resolve",
      "reply",
    ]);

    // A refused reply does not hold back the next one.
    await refuse(1);

    expect(sends.map(({ change }) => change.id)).toEqual([
      changes()[2].id,
      changes()[0].id,
      changes()[1].id,
    ]);
  });

  it("never sends a reply that was dropped while it waited", async () => {
    reply("one");
    reply("two");
    await flush();

    usePendingThreadChangeStore.getState().clear();
    await answer(0);

    expect(sends).toHaveLength(1);
  });

  it.each([
    { kind: "reply", press: () => reply("text"), kept: ["failed"] },
    { kind: "edit", press: () => edit("text"), kept: ["failed"] },
    { kind: "resolve", press: resolveThread, kept: [] },
  ])("after a refused $kind keeps $kept", async ({ press, kept }) => {
    press();
    await flush();

    await refuse(0);

    expect(changes().map(({ status }) => status)).toEqual(kept);
  });

  it("drops a saved change the list never shows after the last list read", async () => {
    edit("edited");
    await answer(0);

    await vi.advanceTimersByTimeAsync(LAST_LIST_REFRESH_AT_MS - 1);
    expect(changes().map(({ status }) => status)).toEqual(["saved"]);

    await vi.advanceTimersByTimeAsync(1);
    expect(changes()).toEqual([]);
  });

  it("retries a failed reply behind the others, with its request and the thread's comments now", async () => {
    reply("one");
    await flush();
    await refuse(0);
    reply("two");
    await flush();
    const [failed, second] = changes();

    retryPendingThreadChange(
      failed,
      [first, comment("comment-2", "other")],
      save,
    );

    expect(changes()).toEqual([
      second,
      {
        ...failed,
        status: "saving",
        listedIds: ["comment-1", "comment-2"],
        ahead: [second.id],
      },
    ]);
    await answer(1);
    expect(sends[2].change.variables).toBe(failed.variables);
  });

  it("discards only the change it was asked to", async () => {
    edit("edited");
    resolveThread();
    await flush();
    const [edited, resolved] = changes();

    discardPendingThreadChange(edited);

    expect(changes()).toEqual([resolved]);
  });
});
