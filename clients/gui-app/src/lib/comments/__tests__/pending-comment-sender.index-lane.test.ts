/**
 * A new comment sent in the background waits while its artifact does not stand
 * in the task's index, and goes out once, under the same ids, when a fresh
 * answer for it arrives.
 */
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { epicArtifactRecordSchema } from "@traycer/protocol/host/epic/state-subscribe";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  createCommentHost,
  type CommentHost,
} from "@/components/comments/__tests__/comment-write-fence-support";
import { toast } from "sonner";
import { useCommentTargetStands } from "@/hooks/comments/use-comment-target-stands";
import {
  clearCommentEditorRegistryForTests,
  registerCommentEditor,
} from "@/lib/comments/comment-editor-registry";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  announcePagedTask,
  createLaneSessionDriver,
  laneTask,
  type LaneServedSession,
  type LaneSessionDriver,
  servePagedTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  retryPendingComment,
  savePendingComment,
} from "@/lib/comments/pending-comment-sender";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  installPagedIndexLane,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  getEpicSessionHandleHostClient,
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readPendingComment,
  usePendingCommentStore,
} from "@/stores/comments/pending-comment-store";
import { CONTENT, pendingDraft } from "./pending-comment-test-support";
import { textSelection } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import type {
  ElementStamper,
  StampInsertion,
  StampFailure,
} from "@/lib/comments/element-stamp";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  announceAuthorityEpoch,
  replaceRows,
} from "@/stores/epics/open-epic/test-support/task-reload-rig";

const EPIC_ID = "epic-sender-fence";
const TAB_ID = "tab-sender-fence";
const TARGET = {
  epicId: EPIC_ID,
  artifactType: "canvas",
  artifactId: "doc",
} as const;

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

let rig: IndexLaneRig;
let host: CommentHost;
/** The computer's client, which tells when a request is handed to it. */
let client: CommentHost["client"];
/** Run once, as the next request is handed over and before it can leave. */
let atHandOver: (() => void) | null = null;

function watchedClient(inner: CommentHost["client"]): CommentHost["client"] {
  return new Proxy(inner, {
    get: (target, property) => {
      if (property === "requestWithOptions") {
        const handOver: CommentHost["client"]["requestWithOptions"] = (
          method,
          params,
          options,
        ) => {
          atHandOver?.();
          atHandOver = null;
          return target.requestWithOptions(method, params, options);
        };
        return handOver;
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "epic.createCommentThread": { major: 1, minor: 4 },
  });
  host = createCommentHost();
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  // The session sends the comment through the recording computer.
  client = watchedClient(host.client);
  atHandOver = null;
  setTestEpicSessionHostClientResolver(() => client);
  rig.lane.upsert([entryOf("doc", { kind: "canvas", title: "Design doc" })]);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  act(() => usePendingCommentStore.getState().clear());
  disposeIndexLaneRig();
  clearCommentEditorRegistryForTests();
  resetNegotiatedManifests();
  useAnchoredDraftStore.getState().clearDrafts();
  vi.restoreAllMocks();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

/** A surface showing the artifact, which keeps it answered while mounted. */
function Surface(): ReactNode {
  return createElement(
    "output",
    { "data-testid": "stands" },
    String(useCommentTargetStands(TARGET)),
  );
}

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function tree(surface: boolean): ReactNode {
  return createElement(
    WhenTaskOpen,
    null,
    createElement("span", { "data-testid": "task-open" }),
    surface ? createElement(Surface) : null,
  );
}

/** What a press on Comment answers with. */
type Saved = { readonly threadId: string } | "page-changed" | null;

/** `serve` answers the task's lanes where nothing does as they open. */
async function openTask(serve: (() => void) | null) {
  const view = render(tree(true), { wrapper: rig.Wrapper });
  await screen.findByTestId("task-open");
  if (serve !== null) act(serve);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  await waitFor(() =>
    expect(getEpicSessionHandleHostClient(handle)).toBe(client),
  );
  act(() => handle.store.setState({ hostTransportStatus: "open" }));
  await waitFor(() =>
    expect(screen.getByTestId("stands").textContent).toBe("true"),
  );
  return view;
}

it("follows a task opened after the comment control mounted outside its provider", async () => {
  const control = renderHook(() => useCommentTargetStands(TARGET));
  expect(control.result.current).toBe(true);
  await openTask(null);
  act(() => rig.lane.setIndexConfirmed(false));
  expect(screen.getByTestId("stands").textContent).toBe("false");
  expect(control.result.current).toBe(false);
});

describe("a background comment across a hold of the task's index", () => {
  it.each(["stays mounted", "is gone before the index returns"])(
    "sends nothing when held in the turn of the press, then goes out once; the surface %s",
    async (surface) => {
      const view = await openTask(null);
      // No resend timer can be what sends it: the clock moves 100 ms at most.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      const pressed: Promise<Saved>[] = [];
      act(() => {
        pressed.push(
          savePendingComment(
            EPIC_ID,
            pendingDraft({
              artifactId: "doc",
              artifactType: "canvas",
              anchor: { kind: "artifact" },
            }),
            CONTENT,
            null,
          ),
        );
        rig.lane.setIndexConfirmed(false);
      });
      const saved = await pressed[0];
      if (saved === null || saved === "page-changed")
        throw new Error("the comment was not taken");
      await act(() => vi.advanceTimersByTimeAsync(0));

      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).toBeNull();
      expect(host.sent).toEqual([]);
      const ids = readPendingComment(EPIC_ID, saved.threadId)?.request.ids;
      if (ids === undefined) throw new Error("no pending comment");

      if (surface === "is gone before the index returns")
        view.rerender(tree(false));
      act(() => rig.lane.setIndexConfirmed(true));
      await act(() => vi.advanceTimersByTimeAsync(100));

      expect(host.sent.map((write) => write.method)).toEqual(["create"]);
      expect(host.sent[0].params).toMatchObject({ ids, artifactId: "doc" });
    },
  );

  it("sends nothing when held between being handed over and leaving, then goes out once", async () => {
    await openTask(null);
    // The index is withdrawn after the sender's own look, before the request
    // leaves the client's queue.
    atHandOver = () => act(() => rig.lane.setIndexConfirmed(false));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await act(() =>
      savePendingComment(
        EPIC_ID,
        pendingDraft({
          artifactId: "doc",
          artifactType: "canvas",
          anchor: { kind: "artifact" },
        }),
        CONTENT,
        null,
      ),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();
    expect(host.sent).toEqual([]);

    act(() => rig.lane.setIndexConfirmed(true));
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(host.sent.map((write) => write.method)).toEqual(["create"]);
  });
});

/** A surface that can show the artifact's draft box. */
function showsDraftBox(commentCardId: string | undefined): () => void {
  return registerCommentEditor({
    epicId: EPIC_ID,
    artifactId: "doc",
    tileInstanceId: "tile-1",
    draftOwner: { tileId: "tile-1", commentCardId },
    isActive: true,
    isOnScreen: true,
    reveal: () => true,
  });
}

describe("a background comment whose task session ends before it leaves", () => {
  const NEWER = pendingDraft({
    draftId: "newer",
    artifactId: "doc",
    artifactType: "canvas",
    anchor: { kind: "artifact" },
  });

  /** A press that the index is withdrawn from in the same turn. */
  async function pressIntoHold(): Promise<string> {
    await openTask(null);
    return pressAndHold(true, undefined);
  }

  async function pressAndHold(
    showBox: boolean,
    commentCardId: string | undefined,
  ): Promise<string> {
    if (showBox) showsDraftBox(commentCardId);
    const pressed: Promise<Saved>[] = [];
    act(() => {
      pressed.push(
        savePendingComment(
          EPIC_ID,
          pendingDraft({
            artifactId: "doc",
            artifactType: "canvas",
            commentCardId,
            anchor: { kind: "artifact" },
          }),
          CONTENT,
          null,
        ),
      );
      rig.lane.setIndexConfirmed(false);
    });
    const saved = await pressed[0];
    if (saved === null || saved === "page-changed")
      throw new Error("the comment was not taken");
    expect(host.sent).toEqual([]);
    return saved.threadId;
  }

  /** A new authority, holding another artifact of the same kind at the ID. */
  async function replaceAuthority(): Promise<void> {
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.lane.upsert([
        entryOf("doc", {
          kind: "canvas",
          title: "Replacement",
          createdAt: 2,
        }),
      ]);
      rig.serveCurrentEpoch();
      rig.lane.setIndexConfirmed(true);
      await Promise.resolve();
    });
  }

  async function endSession(change: "revoked" | "moved"): Promise<void> {
    const handle = getOpenEpicRegistry().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    await act(async () => {
      handle.store.setState(
        change === "revoked"
          ? { accessLost: true }
          : { poolTaskStatus: "replace" },
      );
      await Promise.resolve();
    });
  }

  const draft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];

  it.each([
    { end: "a new authority epoch", change: replaceAuthority },
    { end: "revocation", change: () => endSession("revoked") },
    { end: "a task move", change: () => endSession("moved") },
  ])("is not sent after $end, and goes back to its box", async ({ change }) => {
    const notice = vi.spyOn(toast, "error");
    const threadId = await pressIntoHold();

    await change();
    act(() => rig.lane.setIndexConfirmed(true));

    await waitFor(() =>
      expect(readPendingComment(EPIC_ID, threadId)).toBeNull(),
    );
    expect(host.sent).toEqual([]);
    expect(draft()).toMatchObject({ artifactId: "doc", content: CONTENT });
    expect(notice).toHaveBeenCalledWith("Couldn't post comment.");
  });

  it("is not sent by a later session of the task on the same computer and epoch", async () => {
    const threadId = await pressIntoHold();
    const pressedIn = getOpenEpicRegistry().peek(EPIC_ID);
    cleanup();
    act(() => __getOpenEpicRegistryForTests().disposeAll());

    render(tree(true), { wrapper: rig.Wrapper });
    await screen.findByTestId("task-open");
    const successor = getOpenEpicRegistry().peek(EPIC_ID);
    if (successor === null) throw new Error("the task is not open");
    expect(successor).not.toBe(pressedIn);
    expect(successor.hostId).toBe(pressedIn?.hostId);
    act(() => successor.store.setState({ hostTransportStatus: "open" }));
    act(() => rig.lane.setIndexConfirmed(true));

    await waitFor(() =>
      expect(readPendingComment(EPIC_ID, threadId)?.status.state).not.toBe(
        "saving",
      ),
    );
    await settleSends();
    expect(host.sent).toEqual([]);
    expect(draft()?.content).toEqual(CONTENT);
  });

  it("is not sent while the status lane alone names a new authority", async () => {
    // Served by hand, so the new authority's records stay unanswered.
    const paged = installPagedIndexLane(rig.lane, "byHand");
    const task = () => {
      const opened = paged.tasks.at(-1);
      if (opened === undefined) throw new Error("the task has not opened");
      return opened;
    };
    await openTask(() => servePagedTask(task(), "epoch-1"));
    const threadId = await pressAndHold(true, undefined);
    const handle = getOpenEpicRegistry().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");

    act(() => announcePagedTask(task(), "epoch-2"));
    await waitFor(() =>
      expect(handle.store.getState().artifactRecordMode).toBeNull(),
    );
    // The index lane has not heard of it, and confirms the old authority.
    act(() => rig.lane.setIndexConfirmed(true));
    await settleSends();

    expect(
      handle.store.getState().artifactRecordDisplayMode?.authorityEpoch,
    ).toBe("epoch-1");
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();
    expect(host.sent).toEqual([]);
    // Refused already, ahead of the records: its text is back in the box.
    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
    expect(draft()?.content).toEqual(CONTENT);
    paged.restore();
  });

  it.each([
    { composer: "empty", newerDraft: false },
    { composer: "holding a newer draft", newerDraft: true },
  ])(
    "returns to a remounted draft owner when the composer is $composer",
    async ({ newerDraft }) => {
      await openTask(null);
      const threadId = await pressAndHold(false, undefined);

      await replaceAuthority();

      await waitFor(() =>
        expect(readPendingComment(EPIC_ID, threadId)?.status.state).toBe(
          "failed",
        ),
      );
      expect(draft()).toBeUndefined();
      if (newerDraft)
        act(() => useAnchoredDraftStore.getState().setDraft(EPIC_ID, NEWER));

      let release: () => void = () => undefined;
      act(() => {
        release = showsDraftBox(undefined);
      });
      try {
        if (newerDraft) {
          expect(draft()?.draftId).toBe(NEWER.draftId);
          expect(readPendingComment(EPIC_ID, threadId)?.status.state).toBe(
            "failed",
          );
        } else {
          await waitFor(() => expect(draft()?.content).toEqual(CONTENT));
          expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
        }
        expect(host.sent).toEqual([]);
      } finally {
        act(() => release());
      }
    },
  );

  it("returns an unsent draft only to the card that pressed it", async () => {
    await openTask(null);
    const threadId = await pressAndHold(false, "card-a");
    await replaceAuthority();
    await waitFor(() =>
      expect(readPendingComment(EPIC_ID, threadId)?.status.state).toBe(
        "failed",
      ),
    );

    const releaseOther = showsDraftBox("card-b");
    try {
      expect(draft()).toBeUndefined();
      expect(readPendingComment(EPIC_ID, threadId)?.status.state).toBe(
        "failed",
      );

      const releaseOriginal = showsDraftBox("card-a");
      try {
        expect(draft()).toMatchObject({
          commentCardId: "card-a",
          content: CONTENT,
        });
        expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
      } finally {
        releaseOriginal();
      }
    } finally {
      releaseOther();
    }
    expect(host.sent).toEqual([]);
  });

  it("retries a possibly saved new comment in the current epoch with the original create ids", async () => {
    await openTask(null);
    host.holdCreates = true;
    const saved = await act(() =>
      savePendingComment(
        EPIC_ID,
        pendingDraft({
          artifactId: "doc",
          artifactType: "canvas",
          anchor: { kind: "artifact" },
        }),
        CONTENT,
        null,
      ),
    );
    if (saved === null || saved === "page-changed")
      throw new Error("the comment was not taken");
    await waitFor(() => expect(host.sent).toHaveLength(1));
    const original = host.sent[0];
    await replaceAuthority();
    await act(async () => {
      host.creates[0].reject(
        new HostRequestAbortedError({
          method: "epic.createCommentThread",
          requestId: "create-with-lost-answer",
          message: "The reply did not come back",
          mayHaveDispatched: true,
        }),
      );
      await host.creates[0].promise.catch(() => undefined);
    });
    await waitFor(
      () =>
        expect(readPendingComment(EPIC_ID, saved.threadId)?.status).toEqual({
          state: "failed",
          reason: "unconfirmed",
        }),
      { timeout: 3_000 },
    );
    expect(draft()).toBeUndefined();

    host.holdCreates = false;
    act(() => retryPendingComment(saved.threadId));
    await waitFor(() => expect(host.sent).toEqual([original, original]));
  });

  it("stays on screen, failed, where a newer draft is open", async () => {
    const threadId = await pressIntoHold();
    act(() => useAnchoredDraftStore.getState().setDraft(EPIC_ID, NEWER));

    await replaceAuthority();

    await waitFor(() =>
      expect(readPendingComment(EPIC_ID, threadId)?.status).toEqual({
        state: "failed",
        reason: "unsent",
      }),
    );
    expect(host.sent).toEqual([]);
    expect(draft()).toEqual(NEWER);
  });

  it("shows nothing of it to the account that signs in next", async () => {
    const threadId = await pressIntoHold();
    act(() => useAnchoredDraftStore.getState().setDraft(EPIC_ID, NEWER));
    expect(readPendingComment(EPIC_ID, threadId)).not.toBeNull();

    // The sign-out itself clears both, with no next account yet.
    act(() => useAuthStore.getState().setSignedOut());
    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
    expect(draft()).toBeUndefined();

    act(() =>
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "other", userName: "Other", email: "o@example.test" },
          { userId: "other", username: "other" },
          [],
        ),
    );
    act(() => rig.lane.setIndexConfirmed(true));
    await settleSends();

    expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
    expect(draft()).toBeUndefined();
    expect(host.sent).toEqual([]);
  });
});

describe("a background comment queued on a task that lists all its artifacts", () => {
  const ROWS = [
    epicArtifactRecordSchema.parse({
      kind: "html",
      id: "doc",
      folderName: "doc",
      title: "Design doc",
      parentId: null,
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      createdManually: true,
      head: {
        files: {
          "index.html": {
            sha256: "a".repeat(64),
            byteLength: 10,
            mediaType: "text/html",
            status: "published",
          },
        },
        capturedAt: 1,
      },
    }),
  ];

  let restoreWorker: () => void = () => undefined;
  afterEach(() => restoreWorker());

  /** Opens the task over its real lanes and worker. */
  async function openTaskLanes() {
    disposeIndexLaneRig();
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    setTestEpicSessionHostClientResolver(() => client);
    const previous = getEpicRuntimeWorkerFactoryOverride();
    restoreWorker = () => __setEpicRuntimeWorkerFactoryForTests(previous);
    const tasks: LaneSessionDriver[] = [];
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const task = createLaneSessionDriver({
        unaries: absentLaneUnaries(),
        onLanesOpened: () => tasks.push(task),
      });
      return createInProcessEpicRuntimeWorker(task.factories).createWorker();
    });
    render(tree(false), { wrapper: rig.Wrapper });
    await screen.findByTestId("task-open");
    await waitFor(() => expect(tasks).not.toHaveLength(0));
    const lanes = tasks[0];
    act(() => lanes.serve(laneTask({ artifactRecords: ROWS })));
    const handle = getOpenEpicRegistry().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    await waitFor(() =>
      expect(handle.store.getState().snapshotLoaded).toBe(true),
    );

    return { handle, lanes };
  }

  /** Presses a comment on an open task, which waits. */
  async function pressWaiting() {
    const session = await openTaskLanes();
    showsDraftBox(undefined);

    // The comment waits for the change to its board's file.
    const file = Promise.withResolvers<StampInsertion | StampFailure>();
    const stamper: ElementStamper = {
      stamp: () =>
        Promise.resolve({
          insertion: () => file.promise,
          disown: () => undefined,
        }),
      isInFile: () => Promise.resolve(false),
    };
    const saved = await act(() =>
      savePendingComment(
        EPIC_ID,
        pendingDraft({
          artifactId: "doc",
          artifactType: "html",
          anchor: {
            kind: "element",
            artboard: "index.html",
            elementId: null,
            label: "p",
          },
          selection: textSelection(null, { tid: null, marker: 6 }),
        }),
        CONTENT,
        stamper,
      ),
    );
    if (saved === null || saved === "page-changed")
      throw new Error("the comment was not taken");
    expect(host.sent).toEqual([]);
    const takeTurn = async (): Promise<void> => {
      await act(async () => {
        file.resolve({
          insert: {
            boardPath: "index.html",
            servedSha256: "a".repeat(64),
            startTagOffset: 6,
            tagName: "p",
          },
          sha256After: "b".repeat(64),
        });
        await file.promise;
      });
      await settleSends();
    };
    return { threadId: saved.threadId, session, takeTurn };
  }

  /** Delivers a lane frame and lets the task's worker publish it. */
  async function deliver(frame: () => void): Promise<void> {
    await act(async () => {
      frame();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it.each(["nothing more arrives", "the status lane drops"])(
    "is not sent once the status lane confirms another authority, before its records, when %s",
    async (after) => {
      const { threadId, session, takeTurn } = await pressWaiting();

      await deliver(() => announceAuthorityEpoch(session, "epoch-2", "editor"));
      await waitFor(() =>
        expect(session.handle.store.getState().snapshotLoaded).toBe(false),
      );
      if (after === "the status lane drops")
        await deliver(() =>
          session.lanes
            .statusCallbacks()
            .onConnectionStatus("reconnecting", null, null, null),
        );
      await takeTurn();

      expect(host.sent).toEqual([]);
      expect(readPendingComment(EPIC_ID, threadId)?.status.state).not.toBe(
        "saving",
      );
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.content,
      ).toEqual(CONTENT);
    },
  );

  it.each([
    {
      hold: "both lanes reconnecting",
      apply: (session: Pick<LaneServedSession, "lanes">) => {
        session.lanes
          .statusCallbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        session.lanes
          .stateCallbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      },
    },
    {
      hold: "the records replaced after resumeTooOld",
      apply: (session: Pick<LaneServedSession, "lanes">) =>
        replaceRows(session, {
          authorityEpoch: "epoch-1",
          basis: "resumeTooOld",
          rows: ROWS,
        }),
    },
  ])("still goes out within its authority: $hold", async ({ apply }) => {
    const { session, takeTurn } = await pressWaiting();

    await deliver(() => apply(session));
    await takeTurn();

    expect(host.sent.map((write) => write.method)).toEqual(["create"]);
  });

  it("still goes out after a fresh snapshot the app asked for, with the status lane back and no records yet", async () => {
    const { session, takeTurn } = await pressWaiting();

    await deliver(() => session.handle.store.getState().requestFreshSnapshot());
    await deliver(() => {
      session.lanes
        .statusCallbacks()
        .onConnectionStatus("open", null, null, null);
      announceAuthorityEpoch(session, "epoch-1", "editor");
    });
    expect(session.handle.store.getState().snapshotLoaded).toBe(false);
    await takeTurn();

    expect(host.sent.map((write) => write.method)).toEqual(["create"]);
  });

  it.each(["nothing more arrives", "the status lane drops again"])(
    "is not sent when a fresh snapshot brings status back at another authority, ahead of its records, when %s",
    async (after) => {
      const { threadId, session, takeTurn } = await pressWaiting();

      await deliver(() =>
        session.handle.store.getState().requestFreshSnapshot(),
      );
      expect(session.handle.store.getState().statusAuthorityEpoch).toBeNull();
      await deliver(() => {
        session.lanes
          .statusCallbacks()
          .onConnectionStatus("open", null, null, null);
        announceAuthorityEpoch(session, "epoch-2", "editor");
      });
      expect(session.handle.store.getState().statusAuthorityEpoch).toBe(
        "epoch-2",
      );
      if (after === "the status lane drops again") {
        await deliver(() =>
          session.lanes
            .statusCallbacks()
            .onConnectionStatus("reconnecting", null, null, null),
        );
        expect(session.handle.store.getState().statusAuthorityEpoch).toBeNull();
      }
      await takeTurn();

      expect(host.sent).toEqual([]);
      expect(readPendingComment(EPIC_ID, threadId)).toBeNull();
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.content,
      ).toEqual(CONTENT);
    },
  );

  it.each([
    {
      when: "status has confirmed another authority ahead of its records",
      frame: (session: Pick<LaneServedSession, "lanes">) =>
        announceAuthorityEpoch(session, "epoch-2", "editor"),
      confirmed: "epoch-2",
    },
    {
      when: "status has confirmed none",
      frame: (session: Pick<LaneServedSession, "lanes">) =>
        session.lanes
          .statusCallbacks()
          .onConnectionStatus("reconnecting", null, null, null),
      confirmed: null,
    },
  ])(
    "is not taken at the session's first press when $when",
    async ({ frame, confirmed }) => {
      const session = await openTaskLanes();
      await deliver(() => frame(session));
      expect(session.handle.store.getState().statusAuthorityEpoch).toBe(
        confirmed,
      );

      const pressed = await act(() =>
        savePendingComment(
          EPIC_ID,
          pendingDraft({
            artifactId: "doc",
            artifactType: "html",
            anchor: { kind: "artifact" },
          }),
          CONTENT,
          null,
        ),
      );
      await settleSends();

      expect(pressed).toBeNull();
      expect(host.sent).toEqual([]);
    },
  );
});

async function settleSends(): Promise<void> {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}
