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
import type {
  CommentThreadWire,
  CreateCommentThreadResponse,
  ListCommentThreadsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { commentThreadsQueryKey } from "@/hooks/comments/use-epic-comment-threads";
import {
  Analytics,
  AnalyticsEvent,
  sanitizeAnalyticsProperties,
} from "@/lib/analytics";
import {
  notePendingPinDrawn,
  retryPendingComment,
  savePendingComment,
  settleListedComments,
} from "@/lib/comments/pending-comment-sender";
import { queryClient } from "@/lib/query-client";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  getOpenEpicRegistry,
  handleHostClients,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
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
  lostAnswer,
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

const press = async (): Promise<string> =>
  (await pressComment({})).request.ids.threadId;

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

/**
 * Shows the artifact's polled list, which the computer answers with
 * `session.list`. `reads` tells when it was read, from the press on.
 */
async function showPolledList(): Promise<{
  readonly reads: number[];
  readonly hide: () => void;
}> {
  const reads: number[] = [];
  const started = Date.now();
  const noteRead = () => reads.push(Date.now() - started);
  const observer = new QueryObserver(queryClient, {
    queryKey: commentThreadsQueryKey(
      HOST_ID,
      { epicId: EPIC_ID, artifactType: "canvas", artifactId: ARTIFACT_ID },
      "viewer",
    ),
    queryFn: () => {
      noteRead();
      return session.list();
    },
  });
  const hide = observer.subscribe(() => undefined);
  await advance(0);
  reads.length = 0;
  onTestFinished(() => {
    hide();
    queryClient.clear();
  });
  return { reads, hide };
}

/** The second send repeats the first one's ids under a new write key. */
function expectResentUnderNewKey(): void {
  const [first, second] = session.sends;
  expect(second.request).toEqual(first.request);
  expect(second.key).not.toBe(first.key);
}

describe("saving a pending comment", () => {
  it("shows the comment as saving and sends its ids before any answer", async () => {
    const threadId = await press();

    expect(status(threadId)).toEqual({ state: "saving" });
    await advance(0);
    expect(session.sends).toHaveLength(1);
    expect(session.sends[0].request).toEqual(entry(threadId).request);
    expect(session.sends[0].request.ids?.threadId).toBe(threadId);
    expect(session.sends[0].requiredMinor).toBe(4);
  });

  it("says it is still saving after 30 s without sending again", async () => {
    const threadId = await press();

    await advance(29_999);
    expect(status(threadId)).toEqual({ state: "saving" });
    await advance(1);
    const checking = { state: "checking", unsent: false };
    expect(status(threadId)).toEqual(checking);
    await advance(WINDOW_MS - 30_001);
    expect(status(threadId)).toEqual(checking);
    await advance(1);
    expect(status(threadId)).toEqual({
      state: "failed",
      reason: "unconfirmed",
    });
    expect(session.sends).toHaveLength(1);
  });

  it("sends a lost save again after 2 s", async () => {
    session.answer = answerLost;
    const threadId = await press();
    await advance(0);
    session.answer = answerSaved;

    await advance(1_999);
    expect(session.sends).toHaveLength(1);
    await advance(1);
    expectResentUnderNewKey();
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("follows up on the schedule, then calls the save unconfirmed after 10 minutes", async () => {
    session.answer = answerLost;
    const started = Date.now();
    const threadId = await press();

    await advance(WINDOW_MS - 1);
    expect(status(threadId)).toEqual({ state: "checking", unsent: false });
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

  it.each([
    "RPC_ERROR",
    "E_WRITE_NOT_STARTED",
    "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
  ] as const)(
    "takes the computer's %s answer as unknown and sends again",
    async (code) => {
      session.answer = answerError(code);
      const threadId = await press();
      await advance(0);
      expect(status(threadId)).toEqual({ state: "checking", unsent: false });

      await advance(2_000);
      expectResentUnderNewKey();
    },
  );

  it.each(PENDING_COMMENT_REFUSALS)(
    "fails on %s and sends nothing more",
    async (code) => {
      session.answer = answerError(code);
      const threadId = await press();

      await advance(WINDOW_MS);
      expect(status(threadId)).toEqual({
        state: "failed",
        reason: code,
      });
      expect(session.sends).toHaveLength(1);
    },
  );

  it.each([
    "FORBIDDEN",
    "E_EPIC_READ_ONLY",
    "E_COMMENT_THREAD_ID_TAKEN",
  ] as const)(
    "cannot rule out a lost save when a later send answers %s",
    async (code) => {
      session.answer = answerLost;
      const threadId = await press();
      await advance(0);
      session.answer = answerError(code);
      const unconfirmed = { state: "failed", reason: "unconfirmed" };

      await advance(2_000);
      expect(status(threadId)).toEqual(unconfirmed);
      retryPendingComment(threadId);
      await advance(0);
      expect(session.sends).toHaveLength(3);
      expect(status(threadId)).toEqual(unconfirmed);
    },
  );

  it("stays unconfirmed after a send that outlived the window lost its answer", async () => {
    const held = createDeferred<CreateCommentThreadResponse>();
    session.answer = () => held.promise;
    const threadId = await press();
    await advance(WINDOW_MS);
    held.reject(lostAnswer());
    await advance(0);
    session.answer = answerError("FORBIDDEN");

    retryPendingComment(threadId);
    await advance(0);
    expect(session.sends).toHaveLength(2);
    expect(status(threadId)).toEqual({
      state: "failed",
      reason: "unconfirmed",
    });
  });

  it("removes a comment that was created and then deleted", async () => {
    session.answer = answerError("E_COMMENT_CREATED_THEN_DELETED");
    const threadId = await press();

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
      const threadId = await press();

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
    const threadId = await press();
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
    expect(status(threadId)).toEqual({ state: "checking", unsent: false });
    await advance(1);
    expect(status(threadId)).toEqual({
      state: "failed",
      reason: "unconfirmed",
    });
  });
});

describe("a comment that is saved and never listed", () => {
  const answerDeleted = answerError("E_COMMENT_CREATED_THEN_DELETED");

  /** Up to the last moment a list may still lack it for being saved so late. */
  async function saveAndWait(): Promise<string> {
    session.answer = answerSaved;
    const threadId = await press();
    await advance(9_999);
    settleListedComments([entry(threadId)], []);
    await advance(0);
    expect(session.sends).toHaveLength(1);
    return threadId;
  }

  /** The open task has no computer until the returned function runs. */
  function loseComputer(): () => void {
    const handle = getOpenEpicRegistry().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    handleHostClients.set(handle, null);
    return () => handleHostClients.set(handle, session.client);
  }

  it.each([
    [
      "pushed",
      async () => {
        pushThreads([]);
        await advance(0);
      },
    ],
    ["polled", showPolledList],
  ])(
    "is sent once more after 10 s with a %s list, and removed if it was deleted",
    async (_, showList) => {
      await showList();
      const threadId = await saveAndWait();
      session.answer = answerDeleted;

      await advance(2);
      expectResentUnderNewKey();
      expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
    },
  );

  it("is not asked about until a list is shown without it, however late", async () => {
    const threadId = await saveAndWait();
    session.answer = answerDeleted;

    await advance(60 * 60_000);
    settleListedComments([entry(threadId)], null);
    await advance(0);
    expect(session.sends).toHaveLength(1);

    settleListedComments([entry(threadId)], []);
    await advance(0);
    expectResentUnderNewKey();
    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
  });

  it.each([
    [
      "the list could not be read",
      () => {
        session.list = () => Promise.reject(lostAnswer());
        return () => {
          session.list = () => ({ threads: [] });
        };
      },
    ],
    [
      "the computer could not take the ids",
      () => {
        session.handshakeMinor = 3;
        return () => {
          session.handshakeMinor = 4;
          recordCommentVersion(4);
        };
      },
    ],
    ["the task had no computer", loseComputer],
  ])("is still asked about on the open list after %s", async (_, obstruct) => {
    await showPolledList();
    const threadId = await saveAndWait();
    session.answer = answerDeleted;
    const clear = obstruct();

    await advance(60_000);
    expect(session.sends).toHaveLength(1);
    clear();
    await advance(60_000);
    expectResentUnderNewKey();
    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
  });

  it.each([
    ["the known version is too old", () => recordCommentVersion(3), 2],
    ["the send's own handshake finds it too old", () => undefined, 1],
  ])(
    "is still asked about on a list opened late when %s, once per wait",
    async (_, limit, surfaces) => {
      const threadId = await saveAndWait();
      session.answer = answerDeleted;
      await advance(60 * 60_000);
      session.handshakeMinor = 3;
      limit();
      await showPolledList();
      const reread = vi.spyOn(queryClient, "invalidateQueries");
      onTestFinished(() => reread.mockRestore());

      for (let surface = 0; surface < surfaces; surface += 1) {
        settleListedComments([entry(threadId)], []);
        await advance(0);
      }
      await advance(30_000);
      expect(reread).toHaveBeenCalledOnce();
      expect(session.sends).toHaveLength(1);

      session.handshakeMinor = 4;
      recordCommentVersion(4);
      await advance(30_000);
      expectResentUnderNewKey();
      expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
    },
  );

  it.each([
    {
      left: "it is listed",
      leave: (threadId: string) =>
        settleListedComments([entry(threadId)], [entry(threadId).thread]),
      noticedAfterMs: 0,
    },
    {
      left: "its list leaves the screen",
      leave: (_: string, hide: () => void) => hide(),
      noticedAfterMs: 30_000,
    },
    {
      left: "sign-out",
      leave: () => useAuthStore.getState().setSignedOut(),
      noticedAfterMs: 0,
    },
  ])(
    "is not asked about any more once $left",
    async ({ leave, noticedAfterMs }) => {
      getEpicSessionController();
      const { hide } = await showPolledList();
      const threadId = await saveAndWait();
      session.list = () => Promise.reject(lostAnswer());
      const reread = vi.spyOn(queryClient, "invalidateQueries");
      onTestFinished(() => reread.mockRestore());
      await advance(60_000);
      expect(reread.mock.calls.length).toBeGreaterThan(1);

      leave(threadId, hide);
      await advance(noticedAfterMs);
      reread.mockClear();
      await advance(WINDOW_MS);
      expect(reread).not.toHaveBeenCalled();
      expect(session.sends).toHaveLength(1);
    },
  );

  it("leaves no timer behind with no computer and no list on screen", async () => {
    const idle = vi.getTimerCount();
    await saveAndWait();
    loseComputer();

    await advance(30_000);
    expect(vi.getTimerCount()).toBe(idle);
  });

  it.each([
    ["a success", answerSaved],
    ["a lost answer", answerLost],
    ["a refusal", answerError("FORBIDDEN")],
  ])("stays saved, and is sent no more, after %s", async (_, answer) => {
    pushThreads([]);
    const threadId = await saveAndWait();
    session.answer = answer;

    await advance(WINDOW_MS);
    settleListedComments([entry(threadId)], []);
    await advance(0);
    expect(session.sends).toHaveLength(2);
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("is not sent again when it leaves while its list is read", async () => {
    await showPolledList();
    const threadId = await saveAndWait();
    const held = createDeferred<ListCommentThreadsResponse>();
    session.list = () => held.promise;

    await advance(2);
    usePendingCommentStore.getState().remove(EPIC_ID, threadId);
    held.resolve({ threads: [] });
    await advance(60_000);
    expect(session.sends).toHaveLength(1);
  });

  it("is not sent again once listed", async () => {
    pushThreads([]);
    const threadId = await saveAndWait();

    settleListedComments([entry(threadId)], [entry(threadId).thread]);
    await advance(60_000);
    expect(session.sends).toHaveLength(1);
  });
});

describe("a computer that can no longer take the ids", () => {
  it("is not sent to, and gets the comment at once when it can", async () => {
    session.answer = answerLost;
    const threadId = await press();
    await advance(0);
    recordCommentVersion(3);

    await advance(60_000);
    expect(session.sends).toHaveLength(1);
    expect(status(threadId)).toEqual({ state: "checking", unsent: false });
    session.answer = answerSaved;
    recordCommentVersion(4);
    await advance(0);
    expectResentUnderNewKey();
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("refuses at the handshake, and gets the comment at once when it can", async () => {
    session.answer = answerLost;
    const threadId = await press();
    await advance(0);
    session.handshakeMinor = 3;

    await advance(60_000);
    expect(session.sends).toHaveLength(1);
    expect(status(threadId)).toEqual({ state: "checking", unsent: false });
    session.answer = answerSaved;
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(0);
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("calls a comment that never left unsent, and sends it no more", async () => {
    session.handshakeMinor = 3;
    const threadId = await press();
    await advance(WINDOW_MS - 1);
    expect(status(threadId)).toEqual({ state: "checking", unsent: true });
    await advance(1);
    expect(status(threadId)).toEqual({
      state: "failed",
      reason: "unsent",
    });

    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(WINDOW_MS);
    expect(session.sends).toHaveLength(0);
  });

  it("does not slow the first follow-up with waits that never left", async () => {
    session.handshakeMinor = 3;
    const threadId = await press();
    await advance(60_000);
    expect(session.sends).toHaveLength(0);

    session.answer = answerLost;
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(0);
    expect(status(threadId)).toEqual({ state: "checking", unsent: false });
    await advance(2_000);
    expect(session.sends).toHaveLength(2);
  });

  it("is unsent only while no send has left or is on its way out", async () => {
    session.handshakeMinor = 3;
    const threadId = await press();
    const unsent = { state: "checking", unsent: true };
    const sent = { state: "checking", unsent: false };
    await advance(30_000);
    expect(status(threadId)).toEqual(unsent);

    recordCommentVersion(4);
    expect(status(threadId)).toEqual(sent);
    await advance(0);
    expect(status(threadId)).toEqual(unsent);

    session.answer = answerLost;
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(0);
    expect(status(threadId)).toEqual(sent);
    session.handshakeMinor = 3;
    await advance(60_000);
    expect(session.sends).toHaveLength(1);
    expect(status(threadId)).toEqual(sent);
  });

  it("is sent when the task's connection returns", async () => {
    const connection = (hostTransportStatus: "open" | "closed") =>
      getOpenEpicRegistry()
        .peek(EPIC_ID)
        ?.store.setState({ hostTransportStatus });
    connection("closed");
    session.handshakeMinor = 3;
    await press();
    await advance(0);
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(0);
    expect(session.sends).toHaveLength(0);

    connection("open");
    await advance(0);
    expect(session.sends).toHaveLength(1);
  });
});

describe("a pending comment with no surface mounted", () => {
  it("is still sent after its task leaves the registry", async () => {
    session.answer = answerLost;
    const threadId = await press();
    await advance(0);
    getOpenEpicRegistry().release(EPIC_ID, "discard", null);
    expect(getOpenEpicRegistry().peek(EPIC_ID)).toBeNull();
    session.answer = answerSaved;

    await advance(2_000);
    expectResentUnderNewKey();
    expect(status(threadId)).toEqual({ state: "saved" });
  });

  it("stays while only listed, and leaves in the step that answers its send", async () => {
    const { reads } = await showPolledList();
    const held = createDeferred<CreateCommentThreadResponse>();
    session.answer = () => held.promise;
    const threadId = await press();
    await advance(0);
    pushThreads([entry(threadId).thread]);
    expect(status(threadId)).toEqual({ state: "saving" });

    held.resolve(answerSaved(session.sends[0].request));
    await advance(0);
    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
    await advance(WINDOW_MS);
    expect(reads).toEqual([]);
    expect(session.sends).toHaveLength(1);
  });

  it("goes on being sent on the usual schedule while listed and unanswered", async () => {
    session.answer = answerLost;
    const started = Date.now();
    const threadId = await press();
    pushThreads([entry(threadId).thread]);

    await advance(52_000);
    expect(session.sends.map((send) => send.at - started)).toEqual([
      0, 2_000, 7_000, 22_000, 52_000,
    ]);
  });
});

describe("an answer that comes late", () => {
  async function pressAndHold() {
    const held = createDeferred<CreateCommentThreadResponse>();
    session.answer = () => held.promise;
    const threadId = await press();
    await advance(0);
    const answer = () => held.resolve(answerSaved(session.sends[0].request));
    return { threadId, answer };
  }

  it.each([
    {
      left: "Discard",
      leave: (threadId: string) =>
        usePendingCommentStore.getState().remove(EPIC_ID, threadId),
    },
    {
      left: "sign-out",
      leave: () => {
        useAuthStore.getState().setSignedOut();
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "next", userName: "Next", email: "next@example.test" },
            { userId: "next", username: "next" },
            [],
          );
      },
    },
  ])("brings nothing back after $left", async ({ leave }) => {
    // Sign-out reaches the comments through the session controller.
    getEpicSessionController();
    const { threadId, answer } = await pressAndHold();

    leave(threadId);
    expect(usePendingCommentStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    answer();
    await advance(WINDOW_MS);
    expect(usePendingCommentStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    expect(session.sends).toHaveLength(1);
  });

  it("makes a comment saved after the 10 minute stop", async () => {
    const { threadId, answer } = await pressAndHold();
    await advance(WINDOW_MS);
    expect(status(threadId)).toEqual({
      state: "failed",
      reason: "unconfirmed",
    });

    answer();
    await advance(0);
    expect(status(threadId)).toEqual({ state: "saved" });
  });
});

describe("reading the list again after a save", () => {
  it("reads nothing for a lost answer, only at 0, 1, 3 and 10 s after the save", async () => {
    const { reads } = await showPolledList();
    session.answer = answerLost;
    await press();
    await advance(0);
    session.answer = answerSaved;

    await advance(60_000);
    expect(reads.map((at) => Math.round(at / 1_000))).toEqual([2, 3, 5, 12]);
  });

  it("stops reading once the comment is listed", async () => {
    const { reads } = await showPolledList();
    session.answer = answerSaved;
    const threadId = await press();
    await advance(2_000);

    settleListedComments([entry(threadId)], [entry(threadId).thread]);
    await advance(60_000);
    expect(reads).toEqual([0, 1_000]);
  });

  it("does not read a list that is pushed", async () => {
    const { reads } = await showPolledList();
    pushThreads([]);
    session.answer = answerSaved;
    await press();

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
        submissions: [
          {
            epicId: EPIC_ID,
            artifactType: "canvas",
            artifactId: ARTIFACT_ID,
            content: CONTENT,
            quotedText: "",
            anchor: { kind: "artifact" },
          },
        ],
      },
    ],
    ["a draft whose id was already written", 4, { insertedId: "written" }],
  ];

  it.each(drafts)("leaves %s alone", async (_, minor, overrides) => {
    recordCommentVersion(minor);

    await expect(
      savePendingComment(EPIC_ID, pendingDraft(overrides), CONTENT, null),
    ).resolves.toBeNull();
    await advance(0);
    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
    expect(session.sends).toHaveLength(0);
  });
});

describe("the times reported for a saved comment", () => {
  async function reportedFor(
    drawPin: (threadId: string) => Promise<void>,
    savedAfterMs: number,
  ) {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    onTestFinished(() => track.mockRestore());
    const held = createDeferred<CreateCommentThreadResponse>();
    session.answer = () => held.promise;
    const started = Date.now();
    const threadId = await press();
    await advance(0);
    await drawPin(threadId);
    await advance(savedAfterMs - (Date.now() - started));
    held.resolve(answerSaved(session.sends[0].request));
    await advance(0);
    settleListedComments([entry(threadId)], [entry(threadId).thread]);
    return track.mock.calls.filter(
      ([event]) => event === AnalyticsEvent.CommentCreated,
    );
  }

  it("counts it once, timing the first drawn pin", async () => {
    const reported = await reportedFor(async (threadId) => {
      await advance(100);
      notePendingPinDrawn(threadId);
      await advance(200);
      notePendingPinDrawn(threadId);
    }, 2_000);

    expect(reported.map(([, properties]) => properties)).toEqual([
      { has_mention: false, press_to_pin_ms: 100, press_to_saved_ms: 2_000 },
    ]);
  });

  it("has no pin time when a list was shown but no pin drawn", async () => {
    const reported = await reportedFor(async (threadId) => {
      await advance(100);
      settleListedComments([entry(threadId)], []);
    }, 2_000);

    expect(reported[0][1]).toMatchObject({ press_to_pin_ms: null });
  });

  it("caps both times at what the event accepts", async () => {
    const reported = await reportedFor(async (threadId) => {
      await advance(1_200_000);
      notePendingPinDrawn(threadId);
    }, 1_500_000);

    const [, properties] = reported[0];
    expect(properties).toMatchObject({
      press_to_pin_ms: 1_000_000,
      press_to_saved_ms: 1_000_000,
    });
    expect(
      sanitizeAnalyticsProperties(AnalyticsEvent.CommentCreated, properties),
    ).toEqual(properties);
  });
});
