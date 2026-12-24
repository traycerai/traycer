import { QueryObserver } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { commentThreadsQueryKey } from "@/hooks/comments/use-epic-comment-threads";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  notePendingCommentsShown,
  retryPendingComment,
  savePendingComment,
} from "@/lib/comments/pending-comment-sender";
import { queryClient } from "@/lib/query-client";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import {
  PENDING_COMMENT_REFUSALS,
  readPendingComment,
  usePendingCommentStore,
  type PendingComment,
} from "@/stores/comments/pending-comment-store";
import {
  answerError,
  answerLost,
  answerSaved,
  ARTIFACT_ID,
  closeCommentSession,
  CONTENT,
  EPIC_ID,
  HOST_ID,
  openCommentSession,
  pendingDraft,
  pressComment,
  recordCommentVersion,
  type CommentSession,
} from "./pending-comment-test-support";

const WINDOW_MS = 10 * 60_000;

let session: CommentSession;

beforeEach(() => {
  session = openCommentSession();
});

afterEach(() => {
  closeCommentSession();
});

const press = (): string => pressComment({}).request.ids.threadId;

function entry(threadId: string): PendingComment {
  const pending = readPendingComment(EPIC_ID, threadId);
  if (pending === null) throw new Error("no pending comment");
  return pending;
}

const status = (threadId: string) => entry(threadId).status;
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function pushThreads(threads: readonly CommentThreadWire[]): void {
  getOpenEpicRegistry()
    .peek(EPIC_ID)
    ?.store.setState({
      recordsTransportStatus: "open",
      commentThreads: { byArtifactId: { [ARTIFACT_ID]: threads } },
    });
}

/** The second send repeats the first one's ids under a new write key. */
function expectResentUnderNewKey(): void {
  const [first, second] = session.sends;
  expect(second.request).toEqual(first.request);
  expect(second.key).not.toBe(first.key);
}

describe("saving a pending comment", () => {
  it("shows the comment as saving and sends its ids before any answer", async () => {
    const threadId = press();

    expect(status(threadId)).toEqual({ state: "saving" });
    await advance(0);
    expect(session.sends).toHaveLength(1);
    expect(session.sends[0].request).toEqual(entry(threadId).request);
    expect(session.sends[0].request.ids?.threadId).toBe(threadId);
    expect(session.sends[0].requiredMinor).toBe(4);
  });

  it("says it is still saving after 30 s without sending again", async () => {
    const threadId = press();

    await advance(29_999);
    expect(status(threadId)).toEqual({ state: "saving" });
    await advance(1);
    expect(status(threadId)).toEqual({ state: "checking" });
    await advance(WINDOW_MS);
    expect(status(threadId)).toEqual({ state: "checking" });
    expect(session.sends).toHaveLength(1);
  });

  it("sends a lost save again after 2 s and keeps the entry until it is listed", async () => {
    session.answer = answerLost;
    const threadId = press();
    await advance(0);
    session.answer = answerSaved;

    await advance(1_999);
    expect(session.sends).toHaveLength(1);
    await advance(1);
    expectResentUnderNewKey();
    expect(status(threadId)).toEqual({ state: "saved" });
    await advance(WINDOW_MS);
    expect(session.sends).toHaveLength(2);
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("follows up on the schedule, then calls the save unconfirmed after 10 minutes", async () => {
    session.answer = answerLost;
    const started = Date.now();
    const threadId = press();

    await advance(WINDOW_MS - 1);
    expect(status(threadId)).toEqual({ state: "checking" });
    await advance(1);
    expect(status(threadId)).toEqual({
      state: "failed",
      reason: "unconfirmed",
    });
    await advance(WINDOW_MS);
    expect(session.sends.map((send) => send.at - started)).toEqual([
      0,
      2_000,
      7_000,
      ...Array.from({ length: 20 }, (_, index) => 22_000 + index * 30_000),
    ]);
  });

  it.each(["RPC_ERROR", "E_WRITE_NOT_STARTED"] as const)(
    "takes the computer's %s answer as unknown and sends again",
    async (code) => {
      session.answer = answerError(code);
      const threadId = press();
      await advance(0);
      expect(status(threadId)).toEqual({ state: "checking" });

      await advance(2_000);
      expectResentUnderNewKey();
    },
  );

  it.each(PENDING_COMMENT_REFUSALS)(
    "fails on %s and sends nothing more",
    async (code) => {
      session.answer = answerError(code);
      const threadId = press();

      await advance(WINDOW_MS);
      expect(status(threadId)).toEqual({ state: "failed", reason: code });
      expect(session.sends).toHaveLength(1);
    },
  );

  it("removes a comment that was created and then deleted", async () => {
    session.answer = answerError("E_COMMENT_CREATED_THEN_DELETED");
    const threadId = press();

    await advance(0);
    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
  });

  it.each(["another-comment", ""])(
    "stops at an answer whose comment id is %j",
    async (commentId) => {
      session.answer = (request) => ({
        threadId: request.ids?.threadId ?? "",
        commentId,
      });
      const threadId = press();

      await advance(WINDOW_MS);
      expect(status(threadId)).toEqual({
        state: "failed",
        reason: "unconfirmed",
      });
      expect(session.sends).toHaveLength(1);
    },
  );

  it("retries an unconfirmed comment under the same ids with a new window", async () => {
    session.answer = answerLost;
    const threadId = press();
    await advance(WINDOW_MS);
    const before = session.sends.length;

    retryPendingComment(threadId);
    expect(status(threadId)).toEqual({ state: "saving" });
    await advance(0);
    const retried = session.sends[before];
    expect(retried.request).toEqual(session.sends[0].request);
    expect(
      session.sends.slice(0, before).map((send) => send.key),
    ).not.toContain(retried.key);
    await advance(WINDOW_MS - 1);
    expect(status(threadId)).toEqual({ state: "checking" });
    await advance(1);
    expect(status(threadId)).toEqual({
      state: "failed",
      reason: "unconfirmed",
    });
  });
});

describe("a computer that can no longer take the ids", () => {
  it("is not sent to, and gets the comment at once when it can", async () => {
    session.answer = answerLost;
    const threadId = press();
    await advance(0);
    recordCommentVersion(3);

    await advance(60_000);
    expect(session.sends).toHaveLength(1);
    expect(status(threadId)).toEqual({ state: "checking" });
    session.answer = answerSaved;
    recordCommentVersion(4);
    await advance(0);
    expectResentUnderNewKey();
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("refuses at the handshake, and gets the comment at once when it can", async () => {
    session.answer = answerLost;
    const threadId = press();
    await advance(0);
    session.handshakeMinor = 3;

    await advance(60_000);
    expect(session.sends).toHaveLength(1);
    expect(status(threadId)).toEqual({ state: "checking" });
    session.answer = answerSaved;
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(0);
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("does not slow the first follow-up with waits that never left", async () => {
    session.handshakeMinor = 3;
    const threadId = press();
    await advance(60_000);
    expect(session.sends).toHaveLength(0);

    session.answer = answerLost;
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(0);
    expect(status(threadId)).toEqual({ state: "checking" });
    await advance(2_000);
    expect(session.sends).toHaveLength(2);
  });
});

describe("a pending comment with no surface mounted", () => {
  it("is still sent after its task leaves the registry", async () => {
    session.answer = answerLost;
    const threadId = press();
    await advance(0);
    getOpenEpicRegistry().release(EPIC_ID, "discard", null);
    expect(getOpenEpicRegistry().peek(EPIC_ID)).toBeNull();
    session.answer = answerSaved;

    await advance(2_000);
    expectResentUnderNewKey();
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("is removed when the pushed list has its thread", async () => {
    const threadId = press();
    await advance(0);

    pushThreads([entry(threadId).thread]);
    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
  });
});

describe("reading the list again after a save", () => {
  /** When the artifact's polled list was read, from the press on. */
  async function watchPolledReads(): Promise<number[]> {
    const reads: number[] = [];
    let started = Date.now();
    const observer = new QueryObserver(queryClient, {
      queryKey: commentThreadsQueryKey(
        HOST_ID,
        { epicId: EPIC_ID, artifactType: "canvas", artifactId: ARTIFACT_ID },
        "viewer",
      ),
      queryFn: () => {
        reads.push(Date.now() - started);
        return { threads: [] };
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await advance(0);
    reads.length = 0;
    started = Date.now();
    onTestFinished(() => {
      unsubscribe();
      queryClient.clear();
    });
    return reads;
  }

  it("reads once after a lost answer, then at 0, 1, 3 and 10 s after the save", async () => {
    const reads = await watchPolledReads();
    session.answer = answerLost;
    press();
    await advance(0);
    session.answer = answerSaved;

    await advance(60_000);
    // The zero-delay read after the save fires on the next tick.
    expect(reads).toEqual([0, 2_001, 3_000, 5_000, 12_000]);
  });

  it("stops reading once the comment is listed", async () => {
    const reads = await watchPolledReads();
    session.answer = answerSaved;
    const threadId = press();
    await advance(2_000);

    notePendingCommentsShown([entry(threadId)], [entry(threadId).thread]);
    await advance(60_000);
    expect(reads).toEqual([0, 1_000]);
  });

  it("does not read a list that is pushed", async () => {
    const reads = await watchPolledReads();
    pushThreads([]);
    session.answer = answerSaved;
    press();

    await advance(60_000);
    expect(reads).toEqual([]);
  });
});

describe("a draft the box has to save itself", () => {
  const drafts: ReadonlyArray<
    readonly [string, number, Partial<AnchoredCommentDraft>]
  > = [
    ["a computer below 1.4", 3, {}],
    [
      "an element without an id",
      4,
      {
        anchor: {
          kind: "element",
          artboard: "index.html",
          elementId: null,
          label: "p",
        },
      },
    ],
    [
      "a draft already sent without ids",
      4,
      {
        submission: {
          epicId: EPIC_ID,
          artifactType: "canvas",
          artifactId: ARTIFACT_ID,
          content: CONTENT,
          quotedText: "",
          anchor: { kind: "artifact" },
        },
      },
    ],
    ["a draft whose id was already written", 4, { insertedId: "written" }],
  ];

  it.each(drafts)("leaves %s alone", async (_, minor, overrides) => {
    recordCommentVersion(minor);

    expect(
      savePendingComment(EPIC_ID, pendingDraft(overrides), CONTENT),
    ).toBeNull();
    await advance(0);
    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
    expect(session.sends).toHaveLength(0);
  });
});

it("counts the comment once, with the times to its pin and to its save", async () => {
  const track = vi.spyOn(Analytics.getInstance(), "track");
  session.answer = () =>
    new Promise((resolve) => {
      setTimeout(() => resolve(answerSaved(session.sends[0].request)), 2_000);
    });
  const threadId = press();
  await advance(100);
  notePendingCommentsShown([entry(threadId)], null);
  await advance(1_900);
  expect(status(threadId)).toEqual({ state: "saved" });

  notePendingCommentsShown([entry(threadId)], [entry(threadId).thread]);
  expect(
    track.mock.calls.filter(
      ([event]) => event === AnalyticsEvent.CommentCreated,
    ),
  ).toEqual([
    [
      AnalyticsEvent.CommentCreated,
      { has_mention: false, press_to_pin_ms: 100, press_to_saved_ms: 2_000 },
    ],
  ]);
});
