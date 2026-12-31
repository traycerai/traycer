import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useMemo, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  CommentThreadWire,
  EditCommentRequest,
  EditCommentResponse,
  ReplyToCommentThreadRequest,
  ReplyToCommentThreadResponse,
  SetCommentThreadResolvedResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host-error-toast";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostClients,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCommentThreadsForClient } from "@/hooks/comments/use-epic-comment-threads";
import {
  ThreadDraftContext,
  clearThreadDrafts,
  threadDraftStore,
} from "@/components/comments/thread-drafts";
import { CommentThreadCard } from "@/components/comments/comment-thread-card";
import { useThreadsWithPending } from "@/hooks/comments/use-threads-with-pending";
import { SAVE_COMMENT_FAILED } from "@/lib/comments/pending-comment-text";
import {
  readPendingThreadChanges,
  usePendingThreadChangeStore,
} from "@/stores/comments/pending-thread-change-store";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  composerEditorAt,
  composerEditors,
  createDeferred,
  settle,
  typeIntoEditor,
  type Deferred,
} from "./comment-submit-test-support";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

/**
 * A reply, an edit and a resolve show in the sidebar's card at the press and are
 * saved behind it. The host is real (a mock messenger behind the real client and
 * mutation hooks) and answers only when the test says so.
 */

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "spec-1";
const THREAD_ID = "thread-1";
const COMMENT_ID = "comment-1";
const poolEntry = poolHostDirectoryEntry("wss://pool.test/rpc");
if (poolEntry === null) throw new Error("pool fixture must build");

interface RecordedCall<Request, Response> {
  readonly request: Request;
  readonly answer: Deferred<Response>;
}

const expandedChanges = vi.fn<(next: boolean) => void>();

let queryClient: QueryClient;
let epicHandle: OpenEpicStoreHandle;
let hostClient: HostClient<HostRpcRegistry>;
let poolHostClient: HostClient<HostRpcRegistry>;
let messenger: MockHostMessenger<HostRpcRegistry>;
let replies: Array<
  RecordedCall<ReplyToCommentThreadRequest, ReplyToCommentThreadResponse>
>;
let edits: Array<RecordedCall<EditCommentRequest, EditCommentResponse>>;
let resolves: Deferred<SetCommentThreadResolvedResponse>[];
let createCount: number;
let threadListReads: number;
let threadListResponse: CommentThreadWire;
let unknownMethod: string | null;
let writeNotStartedMethod: string | null;

function unknownWireAnswer(method: string): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    {
      code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
      message: "The authoritative write outcome could not be confirmed.",
    },
    "pool-comment-unknown-request",
    method,
  );
  markTargetAnswer(error);
  return error;
}

function writeNotStartedWireAnswer(method: string): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    {
      code: "E_WRITE_NOT_STARTED",
      message: "The authoritative write did not start.",
    },
    "pool-comment-refused-request",
    method,
  );
  markTargetAnswer(error);
  return error;
}

const thread: CommentThreadWire = {
  threadId: THREAD_ID,
  resolved: false,
  createdAt: 1,
  comments: [
    {
      commentId: COMMENT_ID,
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "original comment" }],
          },
        ],
      },
      createdAt: 1,
      updatedAt: null,
      author: { userId: "user-1", fallbackHandle: "someone" },
    },
  ],
  data: { createdByUserId: "user-1", quotedText: "quoted" },
};

beforeEach(() => {
  expandedChanges.mockClear();
  replies = [];
  edits = [];
  resolves = [];
  createCount = 0;
  threadListReads = 0;
  threadListResponse = thread;
  unknownMethod = null;
  writeNotStartedMethod = null;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  queryClient = createAppQueryClient();
  let requestCount = 0;
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${String((requestCount += 1))}`,
    handlers: {
      "epic.replyToCommentThread": (request) => {
        if (unknownMethod === "epic.replyToCommentThread") {
          throw unknownWireAnswer("epic.replyToCommentThread");
        }
        if (writeNotStartedMethod === "epic.replyToCommentThread") {
          throw writeNotStartedWireAnswer("epic.replyToCommentThread");
        }
        const answer = createDeferred<ReplyToCommentThreadResponse>();
        replies.push({ request, answer });
        return answer.promise;
      },
      "epic.editComment": (request) => {
        if (unknownMethod === "epic.editComment") {
          throw unknownWireAnswer("epic.editComment");
        }
        if (writeNotStartedMethod === "epic.editComment") {
          throw writeNotStartedWireAnswer("epic.editComment");
        }
        const answer = createDeferred<EditCommentResponse>();
        edits.push({ request, answer });
        return answer.promise;
      },
      "epic.createCommentThread": () => {
        createCount += 1;
        if (unknownMethod === "epic.createCommentThread") {
          throw unknownWireAnswer("epic.createCommentThread");
        }
        if (writeNotStartedMethod === "epic.createCommentThread") {
          throw writeNotStartedWireAnswer("epic.createCommentThread");
        }
        return { threadId: "unexpected-thread", commentId: COMMENT_ID };
      },
      "epic.listCommentThreads": () => {
        threadListReads += 1;
        return { threads: [threadListResponse] };
      },
      "epic.deleteComment": () => {
        if (unknownMethod === "epic.deleteComment") {
          throw unknownWireAnswer("epic.deleteComment");
        }
        if (writeNotStartedMethod === "epic.deleteComment") {
          throw writeNotStartedWireAnswer("epic.deleteComment");
        }
        return { ok: true as const };
      },
      "epic.setCommentThreadResolved": () => {
        if (unknownMethod === "epic.setCommentThreadResolved") {
          throw unknownWireAnswer("epic.setCommentThreadResolved");
        }
        if (writeNotStartedMethod === "epic.setCommentThreadResolved") {
          throw writeNotStartedWireAnswer("epic.setCommentThreadResolved");
        }
        const answer = createDeferred<SetCommentThreadResolvedResponse>();
        resolves.push(answer);
        return answer.promise;
      },
      "epic.deleteCommentThread": () => {
        if (unknownMethod === "epic.deleteCommentThread") {
          throw unknownWireAnswer("epic.deleteCommentThread");
        }
        if (writeNotStartedMethod === "epic.deleteCommentThread") {
          throw writeNotStartedWireAnswer("epic.deleteCommentThread");
        }
        return { ok: true as const };
      },
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
    },
  });
  const appServingHost = {
    ...mockRemoteHostEntry,
    hostId: "app-serving-computer",
  };
  const directory = [mockLocalHostEntry, appServingHost, poolEntry];
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      directory.find((entry) => entry.hostId === hostId) ?? null,
    messenger,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => appServingHost.hostId,
      serving: () => ({
        servingPeer: appServingHost,
        servingPeerMethods: new Set(["epic.replyToCommentThread"]),
        servingPeerEnvironmentId: null,
      }),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  hostClient = spine.createRequester(mockLocalHostEntry);
  poolHostClient = spine.createRequesterForHostId(POOL_HOST_ID);
  useSelectionAuthorityStore.setState({
    attached: true,
    effectiveHostId: appServingHost.hostId,
    servingPeer: { kind: "computer", hostId: appServingHost.hostId },
  });
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  epicHandle.store.setState({ durabilityStatus: null });
});

afterEach(async () => {
  // Drop the changes first, so a reply still waiting its turn is never sent,
  // then answer what is out: the next reply of a thread waits for it.
  act(() => {
    usePendingThreadChangeStore.getState().clear();
  });
  clearThreadDrafts();
  for (const call of [...replies, ...edits]) call.answer.resolve({ ok: true });
  for (const answer of resolves) answer.resolve({ ok: true });
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  cleanup();
  getOpenEpicRegistry().disposeAll();
  epicHandle.dispose();
  queryClient.clear();
  useAuthStore.getState().setSignedOut();
  useSelectionAuthorityStore.getState().reset();
});

/** The card as a surface mounts it: on its list with pending changes applied. */
function ShownThreadCard(props: ComponentProps<typeof CommentThreadCard>) {
  const listed = useMemo(() => [props.thread], [props.thread]);
  const shown = useThreadsWithPending(props.epicId, props.artifactId, listed);
  const thread = shown?.[0] ?? props.thread;
  return <CommentThreadCard {...props} thread={thread} />;
}

function cardElement(
  threadToRender: CommentThreadWire,
  isExpanded: boolean,
  observeThreadRead: boolean,
) {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epicHandle}>
        {observeThreadRead ? (
          <CommentThreadReadProbe client={hostClient} />
        ) : null}
        <ShownThreadCard
          epicId={EPIC_ID}
          hostClient={hostClient}
          artifactType="spec"
          artifactId={ARTIFACT_ID}
          thread={threadToRender}
          pinNumber={null}
          currentUserId="user-1"
          canModerate={false}
          isExpanded={isExpanded}
          hasAnchor
          onExpandedChange={expandedChanges}
          onActivateAnchor={() => undefined}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

function CommentThreadReadProbe({
  client,
}: {
  readonly client: HostClient<HostRpcRegistry>;
}) {
  const query = useEpicCommentThreadsForClient({
    client,
    epicId: EPIC_ID,
    artifactType: "spec",
    artifactId: ARTIFACT_ID,
    options: { enabled: true, laneDroppedAt: null },
  });
  const resolved = query.data?.threads[0]?.resolved;
  let resolutionLabel = "loading";
  if (resolved === true) resolutionLabel = "resolved";
  else if (resolved === false) resolutionLabel = "open";
  return (
    <output data-testid="comment-thread-authority-read">
      {resolutionLabel}
    </output>
  );
}

async function renderCard(
  threadToRender: CommentThreadWire,
  observeThreadRead: boolean,
) {
  const view = render(cardElement(threadToRender, true, observeThreadRead));
  await screen.findByRole("button", { name: /^Reply/ });
  let listed = threadToRender;
  return {
    async setExpanded(isExpanded: boolean) {
      view.rerender(cardElement(listed, isExpanded, false));
      if (isExpanded) await screen.findByRole("button", { name: /^Reply/ });
    },
    /** The thread list now has the thread as `next`. */
    setThread(next: CommentThreadWire) {
      listed = next;
      view.rerender(cardElement(listed, true, false));
    },
  };
}

async function renderExpandedCard(
  threadToRender: CommentThreadWire,
  observeThreadRead: boolean,
): Promise<void> {
  await renderCard(threadToRender, observeThreadRead);
}

function replyButton(): HTMLElement {
  return screen.getByRole("button", { name: /^Reply/ });
}

function commentActionsButton(index: number): HTMLElement {
  const button = screen
    .getAllByRole("button", { name: "Comment actions" })
    .at(index);
  if (button === undefined) {
    throw new Error(`no comment actions button at index ${String(index)}`);
  }
  return button;
}

function replyAt(
  index: number,
): RecordedCall<ReplyToCommentThreadRequest, ReplyToCommentThreadResponse> {
  const recorded = replies.at(index);
  if (recorded === undefined) {
    throw new Error(
      `no replyToCommentThread request at index ${String(index)}`,
    );
  }
  return recorded;
}

function editAt(
  index: number,
): RecordedCall<EditCommentRequest, EditCommentResponse> {
  const recorded = edits.at(index);
  if (recorded === undefined) {
    throw new Error(`no editComment request at index ${String(index)}`);
  }
  return recorded;
}

function sentKeys(method: string): (string | null)[] {
  return messenger.calls
    .filter((call) => call.method === method)
    .map((call) => call.idempotencyKey);
}

/** Opens the first comment's editor, appends `text` and presses Save. */
async function saveEdit(text: string): Promise<void> {
  const user = userEvent.setup();
  // Radix opens the menu on pointerdown, which `userEvent` synthesizes.
  await user.click(commentActionsButton(0));
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  const saveButton = await screen.findByRole("button", { name: /^Save/ });
  typeIntoEditor(composerEditorAt(0), text);
  fireEvent.click(saveButton);
}

/**
 * jsdom runs no animations, so a closed menu unmounts at once. This gives menus
 * the closing animation they have in the app: a closed one stays mounted until
 * `endClosingAnimation`, and hands its focus on only then. The caller restores
 * the returned spy.
 */
function giveMenusAClosingAnimation() {
  const computedStyle = window.getComputedStyle.bind(window);
  return vi
    .spyOn(window, "getComputedStyle")
    .mockImplementation((element, pseudo) => {
      const style = computedStyle(element, pseudo);
      if (element.getAttribute("role") === "menu") {
        Object.defineProperty(style, "animationName", {
          configurable: true,
          get: () =>
            element.getAttribute("data-state") === "closed" ? "exit" : "enter",
        });
      }
      return style;
    });
}

function endClosingAnimation(menu: HTMLElement): void {
  const end = new Event("animationend");
  Object.defineProperty(end, "animationName", { value: "exit" });
  fireEvent(menu, end);
}

/** Chooses Edit in the `index`th comment menu, and returns once the menu is gone. */
async function chooseEdit(index: number): Promise<void> {
  const user = userEvent.setup();
  await user.click(commentActionsButton(index));
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

/** The box has the focus, with nothing selected and the caret behind its text. */
async function expectCaretAtEnd(editorIndex: number): Promise<void> {
  const editor = composerEditorAt(editorIndex);
  await waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  const { selection, doc } = editor.state;
  expect([selection.empty, selection.to]).toEqual([true, doc.content.size - 1]);
}

async function waitForCommentMutationError(
  variables: Readonly<Record<string, unknown>>,
): Promise<void> {
  await waitFor(() => {
    const settled = queryClient
      .getMutationCache()
      .getAll()
      .some((mutation) => {
        const mutationVariables = mutation.state.variables;
        return (
          mutation.state.status === "error" &&
          typeof mutationVariables === "object" &&
          mutationVariables !== null &&
          Object.entries(variables).every(
            ([key, value]) =>
              Object.hasOwn(mutationVariables, key) &&
              Reflect.get(mutationVariables, key) === value,
          )
        );
      });
    expect(settled).toBe(true);
  });
}

describe("<CommentThreadCard /> reply submit", () => {
  it("sends a task comment action to the session peer while another computer serves the app", async () => {
    await renderExpandedCard(thread, false);
    typeIntoEditor(composerEditorAt(0), "original task reply");
    fireEvent.click(replyButton());

    await waitFor(() => expect(replies).toHaveLength(1));
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "app-serving-computer",
    );
    expect(
      messenger.calls.map((call) => [
        call.method,
        call.authority.endpoint.hostId,
      ]),
    ).toEqual([
      ["epic.listCollaborators", mockLocalHostEntry.hostId],
      ["epic.replyToCommentThread", mockLocalHostEntry.hostId],
    ]);

    replyAt(0).answer.resolve({ ok: true });
    await settle();
  });

  it("shows a reply at the press and leaves an empty, editable composer", async () => {
    await renderExpandedCard(thread, false);
    const editor = composerEditorAt(0);
    typeIntoEditor(editor, "first reply");

    fireEvent.click(replyButton());

    expect(screen.getByText("first reply")).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("Saving");
    expect(editor.isEmpty).toBe(true);
    // The composer freezes for the submit it was pressed with, not for the save.
    await waitFor(() => expect(editor.isEditable).toBe(true));

    fireEvent.click(replyButton());
    fireEvent.keyDown(editor.view.dom, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(replies).toHaveLength(1));
    expect(screen.getByText("2 comments")).toBeDefined();
    expect(JSON.stringify(replyAt(0).request.content)).toContain("first reply");
    expect(createCount).toBe(0);
  });

  it("sends a thread's second reply only after the first is answered", async () => {
    await renderExpandedCard(thread, false);
    const editor = composerEditorAt(0);
    typeIntoEditor(editor, "first reply");
    fireEvent.click(replyButton());
    await waitFor(() => expect(replies).toHaveLength(1));

    typeIntoEditor(editor, "second reply");
    fireEvent.click(replyButton());
    expect(screen.getByText("second reply")).toBeDefined();
    // A resolve is sent at once, so a second reply sent beside the first would
    // be at the host before it.
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(resolves).toHaveLength(1));
    expect(replies).toHaveLength(1);

    replyAt(0).answer.resolve({ ok: true });
    await waitFor(() => expect(replies).toHaveLength(2));
    expect(JSON.stringify(replyAt(1).request.content)).toContain(
      "second reply",
    );
  });

  it("keeps a refused reply in the thread, to send again with its key or to discard", async () => {
    await renderExpandedCard(thread, false);
    typeIntoEditor(composerEditorAt(0), "refused reply");
    fireEvent.click(replyButton());
    await waitFor(() => expect(replies).toHaveLength(1));

    replyAt(0).answer.reject(new Error("network error"));

    expect((await screen.findByRole("alert")).textContent).toBe(
      SAVE_COMMENT_FAILED,
    );
    expect(screen.getByText("refused reply")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(replies).toHaveLength(2));
    expect(replyAt(1).request).toEqual(replyAt(0).request);
    const [first, second] = sentKeys("epic.replyToCommentThread");
    expect(first).not.toBeNull();
    expect(second).toBe(first);

    replyAt(1).answer.reject(new Error("network error"));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));

    expect(screen.queryByText("refused reply")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("1 comment")).toBeDefined();
  });

  it("keeps a reply the pool could not confirm in the thread as failed", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.replyToCommentThread";
    await renderExpandedCard(thread, false);
    typeIntoEditor(composerEditorAt(0), "pool reply");

    fireEvent.click(replyButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      SAVE_COMMENT_FAILED,
    );
    expect(screen.getByText("pool reply")).toBeDefined();
    expect(
      messenger.calls.find(
        (call) => call.method === "epic.replyToCommentThread",
      )?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);
    expect(createCount).toBe(0);
  });
});

describe("<CommentThreadCard /> edit submit", () => {
  it("shows an edit's text at the press and closes the edit box", async () => {
    await renderExpandedCard(thread, false);

    await saveEdit(" with more");

    expect(composerEditors()).toHaveLength(1);
    expect(screen.getByText(/with more/)).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("Saving");
    expect(
      screen.queryByRole("button", { name: "Comment actions" }),
    ).toBeNull();
    await waitFor(() => expect(edits).toHaveLength(1));
    expect(editAt(0).request.commentId).toBe(COMMENT_ID);
    expect(JSON.stringify(editAt(0).request.content)).toContain("with more");
    expect(createCount).toBe(0);
    expect(replies).toHaveLength(0);
  });

  it("leaves the cursor behind the comment's text once Edit's menu has closed", async () => {
    await renderExpandedCard(thread, false);
    const closingAnimation = giveMenusAClosingAnimation();
    const user = userEvent.setup();
    await user.click(commentActionsButton(0));
    const edit = await screen.findByRole("menuitem", { name: "Edit" });

    vi.useFakeTimers();
    try {
      fireEvent.click(edit);
      // The box arrives while the menu is still closing.
      await act(() => vi.advanceTimersByTimeAsync(200));
      act(() => {
        endClosingAnimation(screen.getByRole("menu"));
      });
      await act(() => vi.advanceTimersByTimeAsync(200));
    } finally {
      vi.useRealTimers();
      closingAnimation.mockRestore();
    }

    expect(screen.queryByRole("menu")).toBeNull();
    await expectCaretAtEnd(0);
  });

  it("says a refused edit was not saved, and Discard restores the listed text", async () => {
    await renderExpandedCard(thread, false);
    await saveEdit(" with more");
    await waitFor(() => expect(edits).toHaveLength(1));

    editAt(0).answer.reject(writeNotStartedWireAnswer("epic.editComment"));

    expect((await screen.findByRole("alert")).textContent).toBe(
      SAVE_COMMENT_FAILED,
    );
    expect(screen.getByText(/with more/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.queryByText(/with more/)).toBeNull();
    expect(screen.getByText("original comment")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("returns an edit the pool could not confirm to its composer", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.editComment";
    await renderExpandedCard(thread, false);

    await saveEdit(" (pool edit)");

    await waitFor(() => expect(composerEditors()).toHaveLength(2));
    expect(composerEditorAt(0).getText()).toBe("original comment (pool edit)");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("original comment")).toBeDefined();
    expect(
      messenger.calls.find((call) => call.method === "epic.editComment")
        ?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);
    expect(createCount).toBe(0);
  });
});

/** The thread with its comment rewritten to `text` by someone else. */
function rewritten(text: string): CommentThreadWire {
  return {
    ...thread,
    comments: [
      {
        ...thread.comments[0],
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        updatedAt: 5,
      },
    ],
  };
}

function changedNotice(): Element | null {
  return document.querySelector('[data-slot="changed-comment-notice"]');
}

function typeOver(editorIndex: number, text: string): void {
  const editor = composerEditorAt(editorIndex);
  act(() => {
    editor.commands.selectAll();
    editor.commands.insertContent(text);
  });
}

describe("<CommentThreadCard /> a comment changed while it is being edited", () => {
  it("shows the newer text above what was typed, and Save sends the typed text once", async () => {
    const card = await renderCard(thread, false);
    await chooseEdit(0);
    typeOver(0, "Use 30 units");
    expect(changedNotice()).toBeNull();

    card.setThread(rewritten("Use 20 units"));

    expect(composerEditorAt(0).getText()).toBe("Use 30 units");
    expect(changedNotice()?.textContent).toContain(
      "This comment was changed while you were editing",
    );
    expect(changedNotice()?.textContent).toContain("Use 20 units");

    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(edits).toHaveLength(1));
    expect(JSON.stringify(editAt(0).request.content)).toContain("Use 30 units");
    editAt(0).answer.resolve({ ok: true });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(edits).toHaveLength(1);
  });

  it("drops what was typed on Cancel, shows the newer text and sends nothing", async () => {
    const card = await renderCard(thread, false);
    await chooseEdit(0);
    typeOver(0, "Use 30 units");
    card.setThread(rewritten("Use 20 units"));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(composerEditors()).toHaveLength(1);
    expect(screen.getByText("Use 20 units")).toBeDefined();
    expect(screen.queryByText("Use 30 units")).toBeNull();
    expect(changedNotice()).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(edits).toHaveLength(0);
  });

  it("shows the newer text in an untouched box, and Save closes it and sends nothing", async () => {
    const card = await renderCard(thread, false);
    await chooseEdit(0);

    card.setThread(rewritten("Use 20 units"));

    await waitFor(() =>
      expect(composerEditorAt(0).getText()).toBe("Use 20 units"),
    );
    expect(changedNotice()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

    await waitFor(() => expect(composerEditors()).toHaveLength(1));
    // A sent edit shows as saving from the press.
    expect(screen.queryByRole("status")).toBeNull();
    expect(edits).toHaveLength(0);
  });

  it("goes on over an edit the list shows saved, until the comment changes again", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.editComment";
    const card = await renderCard(thread, false);
    await saveEdit(" (pool edit)");
    await waitFor(() => expect(composerEditors()).toHaveLength(2));

    card.setThread(rewritten("original comment (pool edit)"));
    const editor = composerEditorAt(0);
    act(() => {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      editor.commands.insertContent("!");
    });

    expect(editor.getText()).toBe("original comment (pool edit)!");
    expect(changedNotice()).toBeNull();

    card.setThread(rewritten("Use 20 units"));

    expect(editor.getText()).toBe("original comment (pool edit)!");
    expect(changedNotice()?.textContent).toContain("Use 20 units");
  });

  it("keeps each comment's typed text in its own box, and saves one without the other", async () => {
    await renderExpandedCard(
      {
        ...thread,
        comments: [
          thread.comments[0],
          { ...thread.comments[0], commentId: "comment-2" },
        ],
      },
      false,
    );
    await chooseEdit(0);
    typeOver(0, "First, edited");

    await chooseEdit(1);
    typeOver(1, "Second, edited");

    // The two edit boxes, above the reply's.
    expect(composerEditors().map((editor) => editor.getText())).toEqual([
      "First, edited",
      "Second, edited",
      "",
    ]);

    fireEvent.click(screen.getAllByRole("button", { name: /^Save/ })[1]);

    await waitFor(() => expect(edits).toHaveLength(1));
    expect(editAt(0).request.commentId).toBe("comment-2");
    expect(JSON.stringify(editAt(0).request.content)).toContain(
      "Second, edited",
    );
    expect(composerEditors().map((editor) => editor.getText())).toEqual([
      "First, edited",
      "",
    ]);
  });

  it("shows no notice when the comment gets exactly the typed text", async () => {
    const card = await renderCard(thread, false);
    await chooseEdit(0);
    typeOver(0, "Use 20 units");

    card.setThread(rewritten("Use 20 units"));

    expect(composerEditorAt(0).getText()).toBe("Use 20 units");
    expect(changedNotice()).toBeNull();
  });

  it("shows the newer text above an edit that came back from a failed save", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.editComment";
    const card = await renderCard(thread, false);
    await saveEdit(" (pool edit)");
    await waitFor(() => expect(composerEditors()).toHaveLength(2));

    card.setThread(rewritten("Use 20 units"));

    expect(composerEditorAt(0).getText()).toBe("original comment (pool edit)");
    expect(changedNotice()?.textContent).toContain("Use 20 units");
  });

  it("puts the edit back in its box on Retry instead of sending it, and the next Save sends it", async () => {
    // The check before a send asks the registered session's computer.
    getOpenEpicRegistry().acquireMounted(EPIC_ID, () => epicHandle);
    handleHostIds.set(epicHandle, mockLocalHostEntry.hostId);
    handleHostClients.set(epicHandle, hostClient);
    const card = await renderCard(thread, false);
    await saveEdit(" with more");
    await waitFor(() => expect(edits).toHaveLength(1));
    editAt(0).answer.reject(writeNotStartedWireAnswer("epic.editComment"));
    const retry = await screen.findByRole("button", { name: "Retry" });

    threadListResponse = rewritten("Use 20 units");
    fireEvent.click(retry);

    await waitFor(() => expect(composerEditors()).toHaveLength(2));
    card.setThread(threadListResponse);
    expect(composerEditorAt(0).getText()).toBe("original comment with more");
    expect(changedNotice()?.textContent).toContain("Use 20 units");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(edits).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

    await waitFor(() => expect(edits).toHaveLength(2));
    expect(JSON.stringify(editAt(1).request.content)).toContain(
      "original comment with more",
    );
  });
});

describe("<CommentThreadCard /> resolve", () => {
  it("flips the thread at the press and flips it back when refused", async () => {
    await renderExpandedCard(thread, false);

    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));

    expect(screen.getByText("Resolved")).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Reopen" }).hasAttribute("disabled"),
    ).toBe(true);
    await waitFor(() => expect(resolves).toHaveLength(1));

    resolves[0].reject(new Error("network error"));

    const resolveButton = await screen.findByRole("button", {
      name: "Resolve",
    });
    expect(resolveButton.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText("Resolved")).toBeNull();
  });
});

describe("<CommentThreadCard /> other comment verbs", () => {
  it.each([
    "epic.replyToCommentThread",
    "epic.editComment",
    "epic.deleteComment",
    "epic.deleteCommentThread",
    "epic.setCommentThreadResolved",
  ] as const)(
    "keeps the text or the listed state after the exact pool E_WRITE_NOT_STARTED answer for %s",
    async (method) => {
      hostClient = poolHostClient;
      writeNotStartedMethod = method;
      await renderExpandedCard(thread, false);

      if (method === "epic.replyToCommentThread") {
        typeIntoEditor(composerEditorAt(0), "refused reply text");
        fireEvent.click(replyButton());
        await screen.findByRole("alert");
        expect(screen.getByText("refused reply text")).toBeDefined();
      } else if (method === "epic.editComment") {
        await saveEdit(" (refused edit)");
        await screen.findByRole("alert");
        expect(screen.getByText(/\(refused edit\)/)).toBeDefined();
      } else if (method === "epic.deleteComment") {
        const user = userEvent.setup();
        await user.click(
          screen.getByRole("button", { name: "Comment actions" }),
        );
        await user.click(
          await screen.findByRole("menuitem", { name: "Delete" }),
        );
        await waitFor(() =>
          expect(messenger.calls.some((call) => call.method === method)).toBe(
            true,
          ),
        );
        expect(screen.getByText("original comment")).toBeDefined();
      } else if (method === "epic.deleteCommentThread") {
        fireEvent.click(screen.getByRole("button", { name: "Delete thread" }));
        await waitFor(() =>
          expect(messenger.calls.some((call) => call.method === method)).toBe(
            true,
          ),
        );
        expect(screen.getByRole("article").getAttribute("data-slot")).toBe(
          "comment-thread-card",
        );
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
        await waitFor(() =>
          expect(messenger.calls.some((call) => call.method === method)).toBe(
            true,
          ),
        );
        await screen.findByRole("button", { name: "Resolve" });
      }

      const request = messenger.calls.find((call) => call.method === method);
      expect(request).toMatchObject({
        method,
        authority: { endpoint: { hostId: POOL_HOST_ID } },
      });
      expect(
        messenger.calls.filter((call) => call.method === method),
      ).toHaveLength(1);
      expect(createCount).toBe(0);
      expect(replies).toHaveLength(0);
      expect(edits).toHaveLength(0);
    },
  );

  it("keeps the comment after an exact pool delete-comment unknown answer", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.deleteComment";
    await renderExpandedCard(thread, false);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Comment actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    await waitFor(() => {
      expect(
        messenger.calls.some((call) => call.method === "epic.deleteComment"),
      ).toBe(true);
    });
    await waitForCommentMutationError({
      epicId: EPIC_ID,
      artifactType: "spec",
      artifactId: ARTIFACT_ID,
      threadId: THREAD_ID,
      commentId: COMMENT_ID,
    });
    expect(
      messenger.calls.find((call) => call.method === "epic.deleteComment")
        ?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);
    expect(
      messenger.calls.filter((call) => call.method === "epic.deleteComment"),
    ).toHaveLength(1);
    expect(screen.getByText("original comment")).toBeDefined();
    expect(createCount).toBe(0);
  });

  it("keeps the thread after an exact pool delete-thread unknown answer", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.deleteCommentThread";
    await renderExpandedCard(thread, false);
    fireEvent.click(screen.getByRole("button", { name: "Delete thread" }));

    await waitFor(() => {
      expect(
        messenger.calls.some(
          (call) => call.method === "epic.deleteCommentThread",
        ),
      ).toBe(true);
    });
    await waitForCommentMutationError({
      epicId: EPIC_ID,
      artifactType: "spec",
      artifactId: ARTIFACT_ID,
      threadId: THREAD_ID,
    });
    expect(
      messenger.calls.find((call) => call.method === "epic.deleteCommentThread")
        ?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);
    expect(
      messenger.calls.filter(
        (call) => call.method === "epic.deleteCommentThread",
      ),
    ).toHaveLength(1);
    expect(screen.getByRole("article").getAttribute("data-slot")).toBe(
      "comment-thread-card",
    );
    expect(createCount).toBe(0);
  });

  it.each([
    { verb: "Resolve", initialResolved: false, requestedResolved: true },
    { verb: "Reopen", initialResolved: true, requestedResolved: false },
  ] as const)(
    "leaves resolution to authority after an exact pool resolution unknown answer for $verb",
    async ({ verb, initialResolved, requestedResolved }) => {
      hostClient = poolHostClient;
      unknownMethod = "epic.setCommentThreadResolved";
      threadListResponse = { ...thread, resolved: initialResolved };
      const noticesBefore = toast.getToasts().length;
      await renderExpandedCard(threadListResponse, true);
      await waitFor(() => expect(threadListReads).toBe(1));
      fireEvent.click(screen.getByRole("button", { name: verb }));

      await waitFor(() => {
        expect(
          messenger.calls.some(
            (call) => call.method === "epic.setCommentThreadResolved",
          ),
        ).toBe(true);
      });
      await waitForCommentMutationError({
        epicId: EPIC_ID,
        artifactType: "spec",
        artifactId: ARTIFACT_ID,
        threadId: THREAD_ID,
        resolved: requestedResolved,
      });
      expect(
        messenger.calls.find(
          (call) => call.method === "epic.setCommentThreadResolved",
        )?.authority.endpoint.hostId,
      ).toBe(POOL_HOST_ID);
      expect(
        messenger.calls.filter(
          (call) => call.method === "epic.setCommentThreadResolved",
        ),
      ).toHaveLength(1);
      const newNotices = toast.getToasts().slice(noticesBefore);
      expect(
        newNotices.filter(
          (notice) =>
            "title" in notice && notice.title === "Couldn't update thread.",
        ),
      ).toHaveLength(0);
      expect(
        newNotices.filter(
          (notice) =>
            "title" in notice && notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
        ),
      ).toHaveLength(1);
      await waitFor(() => {
        expect(threadListReads).toBe(2);
        expect(
          screen.getByTestId("comment-thread-authority-read").textContent,
        ).toBe(initialResolved ? "resolved" : "open");
      });
      expect(screen.getByRole("button", { name: verb })).toBeDefined();
      expect(screen.queryByText("Resolved") !== null).toBe(initialResolved);
      expect(createCount).toBe(0);
    },
  );
});

describe("<CommentThreadCard /> resolving closes the card", () => {
  // A resolved thread keeps its pin only while it is the open one, so
  // resolving the open card is what takes its pin away.
  it("collapses an expanded card when it is resolved, not when it is reopened", async () => {
    await renderExpandedCard(thread, false);
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    await waitFor(() =>
      expect(
        messenger.calls.some(
          (call) => call.method === "epic.setCommentThreadResolved",
        ),
      ).toBe(true),
    );
    expect(expandedChanges).toHaveBeenCalledExactlyOnceWith(false);
    resolves[0].resolve({ ok: true });
    await waitFor(() =>
      expect(
        readPendingThreadChanges(EPIC_ID).map(({ status }) => status),
      ).toEqual(["saved"]),
    );

    cleanup();
    expandedChanges.mockClear();
    await renderExpandedCard({ ...thread, resolved: true }, false);
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() =>
      expect(
        messenger.calls.filter(
          (call) => call.method === "epic.setCommentThreadResolved",
        ),
      ).toHaveLength(2),
    );
    expect(expandedChanges).not.toHaveBeenCalled();
  });
});

describe("<CommentThreadCard /> sharing a draft across two mounted instances", () => {
  // The normal left panel and the fullscreen sidebar mount their own
  // `CommentThreadCard` for the same thread; `ThreadDraftContext`
  // (thread-drafts.ts) is what makes the SAME in-progress reply or
  // edit show in both rather than only in whichever one the person is
  // looking at. The host is real, same as the suites above - only the
  // outcome of the one in-flight request is what the test decides.
  // The first card is in view tab "tab-1". Two cards of one tab share a draft.
  function pairElement(showFirst: boolean, secondViewTabId: string) {
    const draftsOf = (viewTabId: string) =>
      threadDraftStore({
        userId: "user-1",
        viewTabId,
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
      });
    const card = (
      <ShownThreadCard
        epicId={EPIC_ID}
        hostClient={hostClient}
        artifactType="canvas"
        artifactId={ARTIFACT_ID}
        thread={thread}
        pinNumber={null}
        currentUserId="user-1"
        canModerate={false}
        isExpanded
        hasAnchor
        onExpandedChange={() => undefined}
        onActivateAnchor={() => undefined}
      />
    );
    return (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={epicHandle}>
          <ThreadDraftContext value={draftsOf("tab-1")}>
            {showFirst ? card : null}
          </ThreadDraftContext>
          <ThreadDraftContext value={draftsOf(secondViewTabId)}>
            {card}
          </ThreadDraftContext>
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    );
  }

  it("mirrors a typed reply into the other instance and clears both at the press", async () => {
    render(pairElement(true, "tab-1"));
    await screen.findAllByRole("button", { name: /^Reply/ });

    typeIntoEditor(composerEditorAt(0), "shared reply text");
    await waitFor(() => {
      expect(composerEditorAt(1).getText()).toBe("shared reply text");
    });

    fireEvent.click(screen.getAllByRole("button", { name: /^Reply/ })[0]);

    expect(composerEditorAt(0).isEmpty).toBe(true);
    expect(composerEditorAt(1).isEmpty).toBe(true);
    expect(screen.getAllByText("shared reply text")).toHaveLength(2);
    await waitFor(() => expect(replies).toHaveLength(1));
  });

  it("focuses the edit box of the card whose menu chose Edit, and the menu button again on Escape", async () => {
    render(pairElement(true, "tab-1"));
    await screen.findAllByRole("button", { name: /^Reply/ });

    await chooseEdit(1);

    // Each card draws its edit box above its reply box: 2 is the second's edit.
    await expectCaretAtEnd(2);

    // Opened and dismissed again, the menu keeps the focus for its button.
    const user = userEvent.setup();
    await user.click(commentActionsButton(1));
    const menu = await screen.findByRole("menu");
    await waitFor(() =>
      expect(menu.contains(document.activeElement)).toBe(true),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(commentActionsButton(1)),
    );
  });

  it("keeps typing after a returned edit across the two canvas cards", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.editComment";
    const { rerender } = render(pairElement(true, "tab-1"));
    await screen.findAllByRole("button", { name: /^Reply/ });

    await chooseEdit(0);
    typeIntoEditor(composerEditorAt(0), " (before failed Save)");
    fireEvent.click(screen.getAllByRole("button", { name: /^Save/ })[0]);
    await waitFor(() => {
      expect(composerEditors()).toHaveLength(4);
      expect(composerEditorAt(2).getText()).toContain("(before failed Save)");
      expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(2);
    });

    typeIntoEditor(composerEditorAt(0), " (after returned Save)");
    const typed = composerEditorAt(0).getText();
    expect(typed).toContain("(after returned Save)");
    await waitFor(() =>
      expect(composerEditorAt(2).getText()).toContain("(after returned Save)"),
    );

    rerender(pairElement(false, "tab-1"));

    expect(composerEditors()).toHaveLength(2);
    expect(composerEditorAt(0).getText()).toBe(typed);
  });

  it("puts a returned edit in another tab's open box that nothing was typed in, and its Save sends it", async () => {
    hostClient = poolHostClient;
    unknownMethod = "epic.editComment";
    const { rerender } = render(pairElement(true, "tab-2"));
    await screen.findAllByRole("button", { name: /^Reply/ });

    await chooseEdit(1);
    await chooseEdit(0);
    // Each card draws its edit box above its reply box: 2 is the second's edit.
    expect(composerEditorAt(2).getText()).toBe("original comment");
    typeIntoEditor(composerEditorAt(0), " (returned)");
    expect(composerEditorAt(2).getText()).toBe("original comment");
    fireEvent.click(screen.getAllByRole("button", { name: /^Save/ })[0]);

    // The first card's box is back once the save has returned the edit.
    await waitFor(() => {
      expect(composerEditors()).toHaveLength(4);
      expect(composerEditorAt(2).getText()).toBe("original comment (returned)");
    });

    rerender(pairElement(false, "tab-2"));
    unknownMethod = null;
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

    await waitFor(() => expect(edits).toHaveLength(1));
    expect(JSON.stringify(editAt(0).request.content)).toContain(
      "original comment (returned)",
    );
    expect(sentKeys("epic.editComment")).toHaveLength(2);
  });

  it("mirrors an in-progress edit's text into the other instance", async () => {
    render(pairElement(true, "tab-1"));
    const user = userEvent.setup();

    await user.click(
      screen.getAllByRole("button", { name: "Comment actions" })[0],
    );
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    // One editor per instance now shows the edit, each above its own reply
    // composer: index 0 and 2 are the two edit composers.
    typeIntoEditor(composerEditorAt(0), " (edited together)");

    await waitFor(() => {
      expect(composerEditorAt(2).getText()).toContain("(edited together)");
    });
  });

  it("keeps what was typed when Edit is chosen again for the comment already being edited", async () => {
    render(pairElement(true, "tab-1"));
    const user = userEvent.setup();

    await user.click(
      screen.getAllByRole("button", { name: "Comment actions" })[0],
    );
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    typeIntoEditor(composerEditorAt(0), " (kept)");
    await waitFor(() => {
      expect(composerEditorAt(2).getText()).toContain("(kept)");
    });

    // The other instance's menu offers Edit for the same comment; choosing it
    // must not reseed the shared edit from the stored comment text.
    await user.click(
      screen.getAllByRole("button", { name: "Comment actions" })[1],
    );
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));

    expect(composerEditorAt(0).getText()).toContain("(kept)");
    expect(composerEditorAt(2).getText()).toContain("(kept)");
  });
});
