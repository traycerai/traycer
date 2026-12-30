/**
 * A comment write from the panel needs the artifact confirmed in the active
 * index, or a whole artifact list: the panel draws on through a hold, and
 * nothing it offers reaches the computer until the artifact stands again.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { artifactProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { CommentSidebarPanel } from "@/components/comments/comment-sidebar-panel";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { showTiles } from "@/lib/comments/__tests__/comment-tile-test-support";
import { registerCommentEditor } from "@/lib/comments/comment-editor-registry";
import { artifactIndexLaneServed } from "@/lib/registries/artifact-index-seam";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  setTestArtifactIndexLane,
  setTestEpicSessionHostClientResolver,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { usePendingThreadChangeStore } from "@/stores/comments/pending-thread-change-store";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  createCommentHost,
  type CommentHost,
} from "./comment-write-fence-support";
import {
  composerEditorAt,
  composerEditors,
  settle,
  typeIntoEditor,
} from "./comment-submit-test-support";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { announceAuthorityEpoch } from "@/stores/epics/open-epic/test-support/task-reload-rig";

const EPIC_ID = "epic-comment-fence";
const TAB_ID = "tab-comment-fence";
const THREAD_ID = "thread-1";
const QUOTED = "the quoted sentence";

const mocks = vi.hoisted(() => ({
  client: null as
    | import("./comment-write-fence-support").CommentHost["client"]
    | null,
  openTile: vi.fn(() => null),
}));

// The threads reach the panel from the state lane; one array for every render.
const laneThreads = vi.hoisted((): CommentThreadWire[] => [
  {
    threadId: "thread-1",
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: "comment-1",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "original" }],
            },
          ],
        },
        createdAt: 1,
        updatedAt: null,
        author: { userId: "user-1", fallbackHandle: "someone" },
      },
    ],
    data: { createdByUserId: "user-1", quotedText: "the quoted sentence" },
  },
]);
vi.mock(
  "@/hooks/comments/use-lane-comment-threads",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/comments/use-lane-comment-threads")
    >()),
    useEpicLaneCommentThreads: () => laneThreads,
    useEpicLaneCommentThreadsDroppedAt: () => null,
  }),
);
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.client,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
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
let restoreWorker: () => void = () => undefined;
let host: CommentHost;
let toasts: unknown[];

beforeEach(() => {
  // Comments of a cloud-backed task are reachable only to a signed-in person.
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  host = createCommentHost();
  host.threads = laneThreads;
  mocks.client = host.client;
  mocks.openTile.mockClear();
  toasts = [];
  vi.spyOn(toast, "error").mockImplementation((message) => {
    toasts.push(message);
    return "toast";
  });
});

afterEach(async () => {
  // A reply waiting its turn is dropped, then what is out is answered.
  act(() => usePendingThreadChangeStore.getState().clear());
  for (const reply of host.replies) reply.resolve({ ok: true });
  await settle();
  cleanup();
  useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);
  disposeIndexLaneRig();
  restoreWorker();
  restoreWorker = () => undefined;
  mocks.client = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  vi.restoreAllMocks();
});

/** The task's session, on the computer that the panel writes through. */
function openRig(lane: boolean): void {
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane });
  setTestEpicSessionHostClientResolver(() => host.client);
}

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function tree(panel: boolean) {
  return (
    <WhenTaskOpen>
      <span data-testid="task-open" />
      {panel ? (
        <TooltipProvider>
          <EpicViewTabContext value={TAB_ID}>
            <CommentSidebarPanel
              epicId={EPIC_ID}
              viewTabId={TAB_ID}
              tileInstanceId="tile-front"
              activeArtifactId="doc"
              activeArtifactType="ticket"
            />
          </EpicViewTabContext>
        </TooltipProvider>
      ) : null}
    </WhenTaskOpen>
  );
}

const sent = (): string[] => host.sent.map((write) => write.method);

async function expandThread() {
  act(() => {
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, THREAD_ID);
  });
  await screen.findByText(QUOTED);
}

/** The panel on a paged task's ticket, its thread open and writes allowed. */
async function openThread() {
  openRig(true);
  rig.lane.upsert([entryOf("doc", { kind: "ticket", title: "Design doc" })]);
  const view = render(tree(true), { wrapper: rig.Wrapper });
  await screen.findByTestId("task-open");
  await expandThread();
  await waitFor(() => expect(button("Delete thread").disabled).toBe(false));
  return view;
}

/** The panel on a task that lists all its artifacts, current or held. */
async function openWholeList(held: boolean) {
  openRig(false);
  // The app's own rule for which tasks the lane serves: a held whole list
  // names no record mode, so what it reads through is not known.
  setTestArtifactIndexLane({
    serves: artifactIndexLaneServed,
    streamClientFor: () => rig.lane,
  });
  render(tree(true), { wrapper: rig.Wrapper });
  await screen.findByTestId("task-open");
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  act(() =>
    handle.store.setState((state) => ({
      snapshotLoaded: true,
      artifacts: {
        allIds: ["doc"],
        byId: {
          doc: { ...artifactProjection("doc"), kind: "ticket", status: 0 },
        },
      },
      tree: {
        ...state.tree,
        nodeById: {
          doc: {
            id: "doc",
            parentId: null,
            title: "Design doc",
            type: "ticket",
            status: 0,
            createdAt: 0,
            updatedAt: 0,
          },
        },
      },
      artifactRecordMode: held ? null : WHOLE_LIST_MODE,
      artifactRecordDisplayMode: WHOLE_LIST_MODE,
      statusAuthorityEpoch: WHOLE_LIST_MODE.authorityEpoch,
    })),
  );
  await expandThread();
}

/** The panel on a task that lists all its artifacts, over its real lanes. */
async function openRealWholeList(): Promise<LaneSessionDriver> {
  openRig(false);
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
  render(tree(true), { wrapper: rig.Wrapper });
  await screen.findByTestId("task-open");
  await waitFor(() => expect(tasks).not.toHaveLength(0));
  const lanes = tasks[0];
  await deliver(() =>
    lanes.serve(
      laneTask({
        artifactRecords: [
          laneArtifactRecord({
            kind: "ticket",
            status: 0,
            id: "doc",
            title: "Design doc",
            parentId: null,
            revision: 1,
          }),
        ],
      }),
    ),
  );
  await expandThread();
  await waitFor(() => expect(button("Delete thread").disabled).toBe(false));
  return lanes;
}

/** Delivers a lane frame and lets the task's worker publish it. */
async function deliver(frame: () => void): Promise<void> {
  await act(async () => {
    frame();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function hold(): void {
  rig.lane.setIndexConfirmed(false);
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
}

/** The hold as a case needs it proved: no active index, the panel still drawn. */
function holdAndRender(): void {
  act(() => hold());
  expect(screen.getByText(QUOTED)).toBeTruthy();
  // The comment room is still available: the reply box is offered.
  expect(composerEditors().length).toBeGreaterThan(0);
}

const button = (name: string | RegExp): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>("button", { name });

async function openCommentMenu(): Promise<void> {
  await userEvent.setup().click(button("Comment actions"));
}

async function openEdit(text: string): Promise<Editor> {
  await openCommentMenu();
  await userEvent.setup().click(screen.getByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(composerEditors()).toHaveLength(2));
  const editor = composerEditorAt(0);
  typeIntoEditor(editor, text);
  return editor;
}

function modEnter(editor: Editor): void {
  act(() => {
    editor.commands.keyboardShortcut("Mod-Enter");
  });
}

const replyEditor = (): Editor => {
  const editor = composerEditors().at(-1);
  if (editor === undefined) throw new Error("no reply box");
  return editor;
};

interface Write {
  readonly name: string;
  readonly method: string;
  readonly toast: string;
  /** Gets the control ready, and returns its press. */
  readonly ready: () => Promise<() => void>;
  /** What the person is left with after a refusal. */
  readonly refused: () => void;
}

const retryOffered = (text: string) => (): void => {
  expect(screen.getByText(text, { exact: false })).toBeTruthy();
  expect(button("Retry")).toBeTruthy();
};

const WRITES: readonly Write[] = [
  {
    name: "a reply",
    method: "reply",
    toast: "Couldn't post reply.",
    ready: async () => {
      typeIntoEditor(replyEditor(), "kept reply");
      await settle();
      return () => fireEvent.click(button(/^Reply/));
    },
    refused: retryOffered("kept reply"),
  },
  {
    name: "an edit",
    method: "edit",
    toast: "Couldn't update comment.",
    ready: async () => {
      await openEdit(" kept edit");
      return () => fireEvent.click(button(/^Save/));
    },
    refused: retryOffered("kept edit"),
  },
  {
    name: "a resolve",
    method: "resolve",
    toast: "Couldn't update thread.",
    ready: () => Promise.resolve(() => fireEvent.click(button(/^Resolve/))),
    refused: () => {
      expect(screen.getByText(QUOTED)).toBeTruthy();
      expect(document.querySelector("[data-resolved]")).toBeNull();
    },
  },
  {
    name: "a thread delete",
    method: "deleteThread",
    toast: "Couldn't delete thread.",
    ready: () =>
      Promise.resolve(() => fireEvent.click(button("Delete thread"))),
    refused: () => expect(screen.getByText(QUOTED)).toBeTruthy(),
  },
  {
    name: "a comment delete",
    method: "deleteComment",
    toast: "Couldn't delete comment.",
    ready: async () => {
      await openCommentMenu();
      const item = screen.getByRole("menuitem", { name: "Delete" });
      return () => fireEvent.click(item);
    },
    refused: () => expect(screen.getByText("original")).toBeTruthy(),
  },
];

describe("the comments panel while the task's index is held", () => {
  it("draws on, keeps what was typed, and sends nothing", async () => {
    await openThread();
    const edit = await openEdit(" half an edit");
    const reply = replyEditor();
    typeIntoEditor(reply, "half a reply");

    holdAndRender();

    expect(button(/^Reply/).disabled).toBe(true);
    expect(button(/^Save/).disabled).toBe(true);
    expect(button(/^Resolve/).disabled).toBe(true);
    expect(button("Delete thread").disabled).toBe(true);
    fireEvent.click(button(/^Reply/));
    fireEvent.click(button(/^Save/));
    fireEvent.click(button(/^Resolve/));
    fireEvent.click(button("Delete thread"));
    modEnter(reply);
    modEnter(edit);
    await openCommentMenu();
    const remove = screen.getByRole("menuitem", { name: "Delete" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(remove);
    await settle();

    expect(sent()).toEqual([]);
    expect(toasts).toEqual([]);
    typeIntoEditor(reply, " more");
    typeIntoEditor(edit, " more");
    expect(reply.getText()).toBe("half a reply more");
    expect(edit.getText()).toContain("half an edit more");
  });

  describe.each(WRITES)("$name", (write) => {
    it.each(["the withdrawal first", "the press first"])(
      "is not sent when the index is withdrawn in the turn of the press, %s",
      async (order) => {
        await openThread();
        const press = await write.ready();

        act(() => {
          if (order === "the press first") press();
          hold();
          if (order === "the withdrawal first") press();
        });
        await settle();

        expect(sent()).toEqual([]);
        const queued =
          order === "the press first" &&
          ["reply", "edit", "resolve"].includes(write.method);
        if (queued) {
          expect(toasts).toEqual([]);
          expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
          act(() => rig.lane.setIndexConfirmed(true));
          await waitFor(() => expect(sent()).toEqual([write.method]));
          await settle();
          expect(sent()).toEqual([write.method]);
        } else {
          expect(toasts).toEqual([write.toast]);
          write.refused();
        }
      },
    );

    it("is sent while the artifact stands", async () => {
      await openThread();
      const press = await write.ready();

      act(() => press());

      await waitFor(() => expect(sent()).toEqual([write.method]));
      expect(toasts).toEqual([]);
    });

    it("waits for the fresh answer after the index returns, then is sent", async () => {
      await openThread();
      // An open menu would hide the card, so a comment delete is readied after.
      if (write.method !== "deleteComment") await write.ready();
      holdAndRender();
      rig.lane.mode = "queued";

      act(() => rig.lane.setIndexConfirmed(true));
      await settle();
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).not.toBeNull();
      expect(button("Delete thread").disabled).toBe(true);

      act(() => rig.lane.flush());
      await waitFor(() => expect(button("Delete thread").disabled).toBe(false));
      const press =
        write.name === "a comment delete"
          ? await write.ready()
          : await Promise.resolve(() => {
              if (write.name === "a reply") fireEvent.click(button(/^Reply/));
              else if (write.name === "an edit")
                fireEvent.click(button(/^Save/));
              else if (write.name === "a resolve")
                fireEvent.click(button(/^Resolve/));
              else fireEvent.click(button("Delete thread"));
            });
      act(() => press());

      await waitFor(() => expect(sent()).toEqual([write.method]));
    });
  });

  async function replyBehindAnother() {
    const view = await openThread();
    await queueSecondReply();
    return view;
  }

  /** Reply A is out and unanswered; reply B waits its turn behind it. */
  async function queueSecondReply() {
    host.holdReplies = true;
    typeIntoEditor(replyEditor(), "reply A");
    modEnter(replyEditor());
    await waitFor(() => expect(sent()).toEqual(["reply"]));
    typeIntoEditor(replyEditor(), "reply B");
    modEnter(replyEditor());
    await settle();
    expect(sent()).toEqual(["reply"]);
  }

  async function answerFirstReply(): Promise<void> {
    await act(async () => {
      host.replies[0].resolve({ ok: true });
      await host.replies[0].promise;
    });
    await settle();
  }

  it("sends a reply that reached its turn during a hold when standing returns before its pin answers", async () => {
    await replyBehindAnother();
    holdAndRender();

    await answerFirstReply();

    expect(sent()).toEqual(["reply"]);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    host.holdReplies = false;
    rig.lane.mode = "queued";
    act(() => rig.lane.setIndexConfirmed(true));
    const current =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    expect(current?.pinAnswerConfirmed("doc")).toBe(false);
    await waitFor(() => expect(sent()).toEqual(["reply", "reply"]));
    expect(current?.pinAnswerConfirmed("doc")).toBe(false);
    await settle();
    expect(sent()).toHaveLength(2);
    expect(JSON.stringify(host.sent[1].params)).toContain("reply B");
  });

  async function replaceAuthority(): Promise<void> {
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.lane.upsert([
        entryOf("doc", { kind: "ticket", title: "Replacement", createdAt: 2 }),
      ]);
      rig.serveCurrentEpoch();
      rig.lane.setIndexConfirmed(true);
      await Promise.resolve();
    });
    await settle();
  }

  const replyText = (): string => replyEditor().getText();

  it("gives a reply waiting its turn back to its box when the authority is replaced, and sends nothing", async () => {
    await replyBehindAnother();
    holdAndRender();
    await replaceAuthority();

    await answerFirstReply();

    await waitFor(() => expect(replyText()).toBe("reply B"));
    expect(sent()).toEqual(["reply"]);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(toasts).toContain("Couldn't post reply.");
  });

  it("keeps a reply whose answer was lost after a reset and retries it under the same key", async () => {
    await openThread();
    host.holdReplies = true;
    typeIntoEditor(replyEditor(), "possibly saved");
    modEnter(replyEditor());
    await waitFor(() => expect(sent()).toEqual(["reply"]));
    const firstKey = host.replyKeys[0];
    expect(typeof firstKey).toBe("string");

    await replaceAuthority();
    await act(async () => {
      host.replies[0].reject(
        new HostRequestAbortedError({
          method: "epic.replyToCommentThread",
          requestId: "reply-with-lost-answer",
          message: "The reply did not come back",
          mayHaveDispatched: true,
        }),
      );
      await host.replies[0].promise.catch(() => undefined);
    });

    await waitFor(() => retryOffered("possibly saved")());
    expect(replyText()).toBe("");
    expect(sent()).toEqual(["reply"]);
    host.holdReplies = false;
    fireEvent.click(button("Retry"));
    await waitFor(() => expect(sent()).toEqual(["reply", "reply"]));
    expect(host.replyKeys).toEqual([firstKey, firstKey]);
  });

  it("gives an unsent paged reply back as soon as the controller follows a task move", async () => {
    await replyBehindAnother();
    const controller = getEpicSessionController();
    const outgoing = getOpenEpicRegistry().peek(EPIC_ID);
    if (outgoing === null) throw new Error("the task is not open");
    const previous = getEpicRuntimeWorkerFactoryOverride();
    restoreWorker = () => __setEpicRuntimeWorkerFactoryForTests(previous);
    // Leave the candidate's lanes unanswered so the controller keeps the
    // outgoing session installed for the entire press.
    const candidate = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: () => undefined,
    });
    __setEpicRuntimeWorkerFactoryForTests(() =>
      createInProcessEpicRuntimeWorker(candidate.factories).createWorker(),
    );

    act(() => {
      expect(controller.followMovedTask(EPIC_ID, outgoing.hostId)).toBe(true);
    });
    expect(controller.readMovedAwayFrom(EPIC_ID)).toBe(outgoing.hostId);
    expect(getOpenEpicRegistry().peek(EPIC_ID)).toBe(outgoing);
    expect(controller.readArtifactIndexSession(EPIC_ID)).not.toBeNull();

    await answerFirstReply();

    expect(getOpenEpicRegistry().peek(EPIC_ID)).toBe(outgoing);
    expect(sent()).toEqual(["reply"]);
    await waitFor(() => expect(replyText()).toBe("reply B"));
  });

  it("keeps a newer reply in the box, and offers no send of the old one to the new authority", async () => {
    await replyBehindAnother();
    holdAndRender();
    await replaceAuthority();
    typeIntoEditor(replyEditor(), "reply C");

    await answerFirstReply();

    await waitFor(() => retryOffered("reply B")());
    expect(replyText()).toBe("reply C");
    fireEvent.click(button("Retry"));
    await settle();
    expect(sent()).toEqual(["reply"]);
  });

  it("returns an unsent edit to its box once the authority is replaced", async () => {
    await openThread();
    await openEdit(" kept edit");
    act(() => {
      fireEvent.click(button(/^Save/));
      hold();
    });
    await settle();
    expect(toasts).toEqual([]);
    expect(sent()).toEqual([]);

    await replaceAuthority();

    await waitFor(() => expect(composerEditors()).toHaveLength(2));
    expect(composerEditorAt(0).getText()).toContain("kept edit");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(toasts).toContain("Couldn't update comment.");
    expect(sent()).toEqual([]);
  });

  it("returns the edit's text after an authority reset and a lost reply", async () => {
    await openThread();
    host.holdCommentEdits = true;
    await openEdit(" edit whose answer was lost");
    fireEvent.click(button(/^Save/));
    await waitFor(() => expect(sent()).toEqual(["edit"]));

    await replaceAuthority();
    await act(async () => {
      host.commentEdits[0].reject(
        new HostRequestAbortedError({
          method: "epic.editComment",
          requestId: "edit-with-lost-answer",
          message: "The reply did not come back",
          mayHaveDispatched: true,
        }),
      );
      await host.commentEdits[0].promise.catch(() => undefined);
    });

    await waitFor(() => expect(composerEditors()).toHaveLength(2));
    expect(composerEditorAt(0).getText()).toContain(
      "edit whose answer was lost",
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(sent()).toEqual(["edit"]);
    host.holdCommentEdits = false;
    fireEvent.click(button(/^Save/));
    await waitFor(() => expect(sent()).toEqual(["edit", "edit"]));
  });

  it("gives a reply waiting its turn back to its box in a later session of the task, and sends nothing", async () => {
    const view = await replyBehindAnother();
    const pressedIn = getOpenEpicRegistry().peek(EPIC_ID);
    view.unmount();
    act(() => __getOpenEpicRegistryForTests().disposeAll());
    render(tree(true), { wrapper: rig.Wrapper });
    await screen.findByTestId("task-open");
    expect(getOpenEpicRegistry().peek(EPIC_ID)).not.toBe(pressedIn);

    await answerFirstReply();

    await waitFor(() => expect(replyText()).toBe("reply B"));
    expect(sent()).toEqual(["reply"]);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(toasts).toContain("Couldn't post reply.");
  });

  it("sends no queued reply once a confirmed authority is followed by a status drop", async () => {
    const lanes = await openRealWholeList();
    await queueSecondReply();

    await deliver(() => announceAuthorityEpoch({ lanes }, "epoch-2", "editor"));
    await deliver(() =>
      lanes
        .statusCallbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );
    await answerFirstReply();

    expect(sent()).toEqual(["reply"]);
    await waitFor(() => expect(replyText()).toBe("reply B"));
  });

  it("still sends a reply waiting its turn once the panel is gone", async () => {
    const view = await replyBehindAnother();
    view.rerender(tree(false));
    host.holdReplies = false;

    await answerFirstReply();

    await waitFor(() => expect(sent()).toEqual(["reply", "reply"]));
    expect(toasts).toEqual([]);
  });

  it.each(["while the index stands", "across a hold"])(
    "refuses a reply pressed on an artifact that changed kind %s",
    async (when) => {
      await replyBehindAnother();
      if (when === "across a hold") holdAndRender();

      act(() => {
        rig.lane.upsert([
          entryOf("doc", { kind: "spec", title: "Design doc" }),
        ]);
        if (when === "across a hold") rig.lane.setIndexConfirmed(true);
      });
      await settle();
      await answerFirstReply();

      expect(sent()).toEqual(["reply"]);
      expect(toasts).toEqual(["Couldn't post reply."]);
    },
  );

  it("opens a thread's anchor during a hold in the panel's tile, sending nothing and opening no tile", async () => {
    await openThread();
    showTiles(TAB_ID, ["tile-behind", "tile-front"], "tile-front");
    const surface = (tileInstanceId: string) => {
      const reveal = vi.fn(() => true);
      const stop = registerCommentEditor({
        epicId: EPIC_ID,
        artifactId: "doc",
        tileInstanceId,
        isActive: true,
        isOnScreen: true,
        reveal,
      });
      return { reveal, stop };
    };
    const behind = surface("tile-behind");
    const front = surface("tile-front");
    const header = screen.getByText(QUOTED).closest("button");
    if (header === null) throw new Error("no thread header");
    holdAndRender();

    // The open thread's header closes it, and the next press opens it.
    fireEvent.click(header);
    fireEvent.click(header);
    await settle();

    expect(front.reveal).toHaveBeenCalledExactlyOnceWith(THREAD_ID);
    expect(behind.reveal).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    behind.stop();
    front.stop();
  });

  describe.each([false, true])("on a whole list, held: %s", (held) => {
    it.each(WRITES)("sends $name", async (write) => {
      await openWholeList(held);
      const press = await write.ready();

      act(() => press());

      await waitFor(() => expect(sent()).toEqual([write.method]));
      expect(toasts).toEqual([]);
    });
  });
});
