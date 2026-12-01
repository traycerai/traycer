import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ComputePositionReturn } from "@floating-ui/dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorContent } from "@tiptap/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { FloatingDraftPopover } from "@/components/comments/floating-draft-popover";
import { ThreadAnchor } from "@/editor-core/extensions/thread-anchor";
import { collaboratorEntry } from "@/lib/identity/__tests__/collaborator-fixture";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  type EpicStreamClientFactory,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  composerEditorAt,
  createDeferred,
  settle,
  typeIntoEditor,
  type Deferred,
} from "./comment-submit-test-support";

const floatingUiHarness = vi.hoisted(() => ({
  computePosition: vi.fn<typeof import("@floating-ui/dom").computePosition>(),
  autoUpdate: vi.fn<typeof import("@floating-ui/dom").autoUpdate>(),
  restore: (): void => undefined,
}));

vi.mock("@floating-ui/dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@floating-ui/dom")>();
  const restore = (): void => {
    floatingUiHarness.computePosition.mockImplementation((...args) =>
      actual.computePosition(...args),
    );
    floatingUiHarness.autoUpdate.mockImplementation((...args) =>
      actual.autoUpdate(...args),
    );
  };
  floatingUiHarness.restore = restore;
  restore();
  return {
    ...actual,
    autoUpdate: floatingUiHarness.autoUpdate,
    computePosition: floatingUiHarness.computePosition,
  };
});

/**
 * Two submissions made while the first create is still in flight produced two
 * durable threads, and only the LAST call's per-call `onSuccess` ran - so the
 * first thread was never painted onto the document. These tests run the real
 * popover, the real Query mutation observer and a real host client whose
 * `epic.createCommentThread` answers only when the test says so.
 */

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "spec-1";
const TILE_ID = "tile-1";
const DOCUMENT_TEXT = "Hello commentable world";
// Paragraph content starts at position 1, so "commentable" spans 7..18.
const DRAFT_FROM = 7;
const DRAFT_TO = 18;

interface RecordedCreate {
  readonly request: CreateCommentThreadRequest;
  readonly answer: Deferred<CreateCommentThreadResponse>;
}

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

let queryClient: QueryClient;
let epicHandle: OpenEpicStoreHandle;
let hostClient: HostClient<HostRpcRegistry>;
let artifactEditor: Editor;
let artifactElement: HTMLElement;
let lifecycleEditor: Editor | null;
let creates: RecordedCreate[];
const onCreated = vi.fn<(threadId: string) => void>();

beforeEach(() => {
  floatingUiHarness.restore();
  floatingUiHarness.computePosition.mockClear();
  floatingUiHarness.autoUpdate.mockClear();
  creates = [];
  lifecycleEditor = null;
  onCreated.mockReset();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  queryClient = createAppQueryClient();
  let requestCount = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${String((requestCount += 1))}`,
      handlers: {
        "epic.createCommentThread": (request) => {
          const answer = createDeferred<CreateCommentThreadResponse>();
          creates.push({ request, answer });
          return answer.promise;
        },
        "epic.listCommentThreads": () => ({ threads: [] }),
        "epic.listCollaborators": () => ({
          collaborators: [
            collaboratorEntry("user-2", {
              displayName: "Grace Hopper",
              avatarUrl: "https://example.com/grace.png",
            }),
          ],
          collaboratorsAvailable: true,
        }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  hostClient = spine.createRequester(mockLocalHostEntry);
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: {
      streamClientFactory: noopEpicStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  epicHandle.store.setState({ durabilityStatus: null });

  artifactElement = document.createElement("div");
  document.body.appendChild(artifactElement);
  artifactEditor = new Editor({
    element: artifactElement,
    extensions: [StarterKit, ThreadAnchor],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: DOCUMENT_TEXT }] },
      ],
    },
  });
  useCommentThreadsStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId: TILE_ID,
    artifactId: ARTIFACT_ID,
    from: DRAFT_FROM,
    to: DRAFT_TO,
    quotedText: "commentable",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  if (lifecycleEditor !== null && !lifecycleEditor.isDestroyed) {
    lifecycleEditor.destroy();
  }
  lifecycleEditor = null;
  if (!artifactEditor.isDestroyed) artifactEditor.destroy();
  artifactElement.remove();
  epicHandle.dispose();
  queryClient.clear();
  useAuthStore.getState().setSignedOut();
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
});

async function renderPopover(): Promise<void> {
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epicHandle}>
        <FloatingDraftPopover
          epicId={EPIC_ID}
          hostClient={hostClient}
          artifactType="spec"
          artifactId={ARTIFACT_ID}
          tileId={TILE_ID}
          editor={artifactEditor}
          onCreated={onCreated}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: /^Comment/ });
}

function popoverWithEditorView(editor: Editor, editorViewMounted: boolean) {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epicHandle}>
        <section data-testid="draft-lifecycle-parent">
          {editorViewMounted ? <EditorContent editor={editor} /> : null}
          <FloatingDraftPopover
            epicId={EPIC_ID}
            hostClient={hostClient}
            artifactType="spec"
            artifactId={ARTIFACT_ID}
            tileId={TILE_ID}
            editor={editor}
            onCreated={onCreated}
          />
        </section>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

function submitButton(): HTMLElement {
  return screen.getByRole("button", { name: /^Comment/ });
}

function pressCtrlEnter(): void {
  fireEvent.keyDown(composerEditorAt(0).view.dom, {
    key: "Enter",
    ctrlKey: true,
  });
}

/** Every `threadAnchor` mark in the artifact document, with the text it covers. */
function paintedAnchors(): ReadonlyArray<{
  readonly threadId: string;
  readonly text: string;
}> {
  const anchors: Array<{ threadId: string; text: string }> = [];
  artifactEditor.state.doc.descendants((node) => {
    for (const mark of node.marks) {
      if (mark.type.name !== "threadAnchor") continue;
      const threadId: unknown = mark.attrs.threadId;
      if (typeof threadId === "string") {
        anchors.push({ threadId, text: node.text ?? "" });
      }
    }
  });
  return anchors;
}

function createAt(index: number): RecordedCreate {
  const recorded = creates.at(index);
  if (recorded === undefined) {
    throw new Error(`no createCommentThread request at index ${String(index)}`);
  }
  return recorded;
}

describe("<FloatingDraftPopover /> positioning lifecycle", () => {
  it("ignores an old position result after the same artifact editor remounts", async () => {
    const positions: Deferred<ComputePositionReturn>[] = [];
    floatingUiHarness.computePosition.mockImplementation(() => {
      const position = createDeferred<ComputePositionReturn>();
      positions.push(position);
      return position.promise;
    });
    floatingUiHarness.autoUpdate.mockReturnValue(() => undefined);

    await renderPopover();
    const floating = screen.getByRole("dialog", { name: "New comment" });
    await waitFor(() => expect(positions).toHaveLength(1));

    act(() => artifactEditor.unmount());
    act(() => artifactEditor.mount(artifactElement));
    await waitFor(() => {
      expect(positions).toHaveLength(2);
      expect(document.body.contains(floating)).toBe(false);
    });
    const replacement = await screen.findByRole("dialog", {
      name: "New comment",
    });
    expect(replacement).not.toBe(floating);
    expect(document.body.contains(replacement)).toBe(true);

    const oldPosition = positions.at(0);
    const currentPosition = positions.at(1);
    if (oldPosition === undefined || currentPosition === undefined)
      throw new Error("both editor views must start a position calculation");
    await act(async () => {
      currentPosition.resolve({
        x: 20,
        y: 30,
        placement: "bottom-start",
        strategy: "absolute",
        middlewareData: {},
      });
      await currentPosition.promise;
    });
    await waitFor(() => {
      expect(replacement.style.transform).toBe("translate3d(20px, 30px, 0)");
    });

    await act(async () => {
      oldPosition.resolve({
        x: 1,
        y: 2,
        placement: "bottom-start",
        strategy: "absolute",
        middlewareData: {},
      });
      await oldPosition.promise;
    });
    expect(document.body.contains(floating)).toBe(false);
    expect(document.body.contains(replacement)).toBe(true);
    expect(replacement.style.transform).toBe("translate3d(20px, 30px, 0)");
  });

  it("unmounts the draft presentation while detached and restores text without reopening mentions", async () => {
    let position = { x: 20, y: 30 };
    floatingUiHarness.computePosition.mockImplementation(() =>
      Promise.resolve({
        x: position.x,
        y: position.y,
        placement: "bottom-start",
        strategy: "absolute",
        middlewareData: {},
      }),
    );
    floatingUiHarness.autoUpdate.mockReturnValue(() => undefined);
    lifecycleEditor = new Editor({
      extensions: [StarterKit, ThreadAnchor],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: DOCUMENT_TEXT }],
          },
        ],
      },
    });
    const artifactViewEditor = lifecycleEditor;
    const view = render(popoverWithEditorView(artifactViewEditor, true));
    await screen.findByRole("button", { name: /^Comment/ });

    await waitFor(() => {
      const collaboratorResponseLoaded = queryClient
        .getQueryCache()
        .getAll()
        .some((query) => {
          const data: unknown = query.state.data;
          if (
            typeof data !== "object" ||
            data === null ||
            !("collaborators" in data)
          ) {
            return false;
          }
          return (
            Array.isArray(data.collaborators) && data.collaborators.length === 1
          );
        });
      expect(collaboratorResponseLoaded).toBe(true);
    });
    const composer = composerEditorAt(0);
    typeIntoEditor(composer, "Please review @Grace");
    await screen.findByRole("option", { name: /Grace Hopper/ });
    const initialListbox = screen.getByRole("listbox", {
      name: "Mention collaborator",
    });
    const initialDialog = screen.getByRole("dialog", { name: "New comment" });
    await waitFor(() => {
      expect(initialDialog.style.transform).toBe("translate3d(20px, 30px, 0)");
    });
    const persistedDraft = "Please review @Grace";
    expect(composer.getText()).toBe(persistedDraft);
    expect(document.body.querySelector('[role="listbox"]')).toBe(
      initialListbox,
    );
    expect(document.body.contains(initialDialog)).toBe(true);

    const positionsBeforeRetirement =
      floatingUiHarness.computePosition.mock.calls.length;
    view.rerender(popoverWithEditorView(artifactViewEditor, false));

    await waitFor(() => {
      expect(
        document.body.querySelector('[data-slot="floating-draft-popover"]'),
      ).toBeNull();
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    });
    expect(document.body.contains(initialListbox)).toBe(false);
    expect(view.getByTestId("draft-lifecycle-parent")).toBeTruthy();

    position = { x: 40, y: 50 };
    view.rerender(popoverWithEditorView(artifactViewEditor, true));
    const restoredDialog = await screen.findByRole("dialog", {
      name: "New comment",
    });
    await waitFor(() => {
      expect(
        floatingUiHarness.computePosition.mock.calls.length,
      ).toBeGreaterThan(positionsBeforeRetirement);
      expect(restoredDialog.style.transform).toBe("translate3d(40px, 50px, 0)");
    });
    const restoredComposer = composerEditorAt(0);
    expect(restoredComposer.getText()).toBe(persistedDraft);
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();

    typeIntoEditor(restoredComposer, " ");
    await waitFor(() => {
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    });
    typeIntoEditor(restoredComposer, "@Grace");
    await screen.findByRole("option", { name: /Grace Hopper/ });
    expect(
      screen.getByRole("listbox", { name: "Mention collaborator" }),
    ).toBeTruthy();
  });
});

describe("<FloatingDraftPopover /> duplicate submit", () => {
  it("sends one createCommentThread for a second submit made while the first is in flight", async () => {
    await renderPopover();
    typeIntoEditor(composerEditorAt(0), "looks good");

    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
      expect(submitButton().hasAttribute("disabled")).toBe(true);
    });

    // Simulated repeated dispatch, by every route.
    fireEvent.click(submitButton());
    pressCtrlEnter();
    await settle();

    expect(creates).toHaveLength(1);
    expect(createAt(0).request.quotedText).toBe("commentable");
    expect(JSON.stringify(createAt(0).request.content)).toContain("looks good");

    createAt(0).answer.resolve({ threadId: "thread-1" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledTimes(1);
    });
  });

  it("paints the anchor of the thread the host created and reports it once", async () => {
    await renderPopover();
    typeIntoEditor(composerEditorAt(0), "looks good");

    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });
    fireEvent.click(submitButton());
    pressCtrlEnter();
    await settle();

    // Answer every request that reached the host, in order. With one submission
    // there is one; a build that let the repeat through would answer two, and
    // only the later call's `onSuccess` would run.
    for (const [index, recorded] of creates.entries()) {
      recorded.answer.resolve({ threadId: `thread-${String(index + 1)}` });
      await settle();
    }

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalled();
    });
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-1", text: "commentable" },
    ]);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith("thread-1");
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
  });

  it("keeps the draft and text after a rejected create and lets a retry through", async () => {
    await renderPopover();
    const editor = composerEditorAt(0);
    typeIntoEditor(editor, "retry me");

    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });
    await act(async () => {
      createAt(0).answer.reject(new Error("host unavailable"));
      await Promise.resolve();
    });

    // Query reports the failure on its own schedule; wait for the observable
    // result (the button usable again) rather than a fixed number of ticks.
    await waitFor(() => {
      expect(submitButton().hasAttribute("disabled")).toBe(false);
    });
    expect(editor.getText()).toBe("retry me");
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).not.toBe(
      null,
    );
    expect(paintedAnchors()).toEqual([]);
    expect(onCreated).not.toHaveBeenCalled();

    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(2);
    });

    createAt(1).answer.resolve({ threadId: "thread-retry" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-retry");
    });
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-retry", text: "commentable" },
    ]);
  });

  it("keeps the anchor on the quoted text when text is inserted before it while the create is pending", async () => {
    await renderPopover();
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });

    act(() => {
      artifactEditor.commands.insertContentAt(1, "Well, ");
    });
    createAt(0).answer.resolve({ threadId: "thread-1" });

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-1", text: "commentable" },
    ]);
  });

  it("finalizes the saved thread without an anchor when the quoted text is deleted while the create is pending", async () => {
    await renderPopover();
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });

    // Leaves the document shorter than the range the submit captured.
    act(() => {
      artifactEditor.commands.deleteRange({
        from: 1,
        to: 1 + DOCUMENT_TEXT.length,
      });
    });
    createAt(0).answer.resolve({ threadId: "thread-1" });

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledTimes(1);
    });
    expect(onCreated).toHaveBeenCalledWith("thread-1");
    expect(paintedAnchors()).toEqual([]);
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
  });

  it("keeps the saving draft's composer frozen when it remounts while its create is in flight", async () => {
    floatingUiHarness.autoUpdate.mockReturnValue(() => undefined);
    lifecycleEditor = new Editor({
      extensions: [StarterKit, ThreadAnchor],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: DOCUMENT_TEXT }],
          },
        ],
      },
    });
    const artifactViewEditor = lifecycleEditor;
    const view = render(popoverWithEditorView(artifactViewEditor, true));
    await screen.findByRole("button", { name: /^Comment/ });
    const original = composerEditorAt(0);
    typeIntoEditor(original, "saving comment");

    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });

    view.rerender(popoverWithEditorView(artifactViewEditor, false));
    await waitFor(() => {
      expect(
        document.body.querySelector('[data-slot="floating-draft-popover"]'),
      ).toBeNull();
    });
    view.rerender(popoverWithEditorView(artifactViewEditor, true));
    await screen.findByRole("dialog", { name: "New comment" });

    const remounted = composerEditorAt(0);
    expect(remounted).not.toBe(original);
    expect(remounted.isEditable).toBe(false);
    expect(submitButton().hasAttribute("disabled")).toBe(true);
    expect(remounted.getText()).toBe("saving comment");

    createAt(0).answer.resolve({ threadId: "thread-1" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
  });

  async function openDraftWhileFirstCreateIsInFlight(): Promise<void> {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderPopover();
    typeIntoEditor(composerEditorAt(0), "old comment");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });
    // Dismiss the pending draft, then start another one on "world".
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
    });
    act(() => {
      useCommentThreadsStore.getState().setDraft(EPIC_ID, {
        draftId: "draft-2",
        tileId: TILE_ID,
        artifactId: ARTIFACT_ID,
        from: 19,
        to: 24,
        quotedText: "world",
      });
    });
    await screen.findByRole("button", { name: /^Comment/ });
  }

  async function sendNewDraft(): Promise<void> {
    typeIntoEditor(composerEditorAt(0), "new comment");
    expect(submitButton().hasAttribute("disabled")).toBe(false);
    pressCtrlEnter();
    await waitFor(() => {
      expect(creates).toHaveLength(2);
    });
  }

  it("sends a draft opened after a cancelled one while the earlier create is in flight", async () => {
    await openDraftWhileFirstCreateIsInFlight();
    await sendNewDraft();
    expect(createAt(1).request.quotedText).toBe("world");
    expect(JSON.stringify(createAt(1).request.content)).toContain(
      "new comment",
    );

    createAt(0).answer.resolve({ threadId: "thread-1" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
    await settle();
    expect(composerEditorAt(0).isEditable).toBe(false);
    expect(submitButton().hasAttribute("disabled")).toBe(true);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({ quotedText: "world" });

    createAt(1).answer.resolve({ threadId: "thread-2" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-2");
    });
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-1", text: "commentable" },
      { threadId: "thread-2", text: "world" },
    ]);
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
  });

  it("keeps the earlier anchor and the newer draft's retirement when the newer create is acknowledged first", async () => {
    await openDraftWhileFirstCreateIsInFlight();
    await sendNewDraft();

    createAt(1).answer.resolve({ threadId: "thread-2" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-2");
    });
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
    expect(paintedAnchors()).toEqual([{ threadId: "thread-2", text: "world" }]);

    createAt(0).answer.resolve({ threadId: "thread-1" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-1", text: "commentable" },
      { threadId: "thread-2", text: "world" },
    ]);
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
  });

  it("keeps a newer draft when an earlier, dismissed draft's create is acknowledged", async () => {
    await openDraftWhileFirstCreateIsInFlight();
    const newEditor = composerEditorAt(0);
    expect(newEditor.isEditable).toBe(true);
    typeIntoEditor(newEditor, "new comment");

    createAt(0).answer.resolve({ threadId: "thread-1" });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
    await settle();

    expect(paintedAnchors()).toEqual([
      { threadId: "thread-1", text: "commentable" },
    ]);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({ quotedText: "world" });
    expect(newEditor.getText()).toBe("new comment");
  });

  it("retires the saved draft without anchoring when the artifact editor is destroyed before the ack", async () => {
    await renderPopover();
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });

    act(() => {
      artifactEditor.destroy();
    });
    createAt(0).answer.resolve({ threadId: "thread-1" });

    // The thread is saved, so the draft must not stay open to be resubmitted.
    await waitFor(() => {
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
      ).toBeNull();
    });
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("keeps a newer draft when the artifact editor is destroyed before an earlier create's ack", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderPopover();
    typeIntoEditor(composerEditorAt(0), "old comment");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
    });
    act(() => {
      useCommentThreadsStore.getState().setDraft(EPIC_ID, {
        draftId: "draft-2",
        tileId: TILE_ID,
        artifactId: ARTIFACT_ID,
        from: 19,
        to: 24,
        quotedText: "world",
      });
    });

    act(() => {
      artifactEditor.destroy();
    });
    createAt(0).answer.resolve({ threadId: "thread-1" });
    await settle();

    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({ draftId: "draft-2" });
    expect(onCreated).not.toHaveBeenCalled();
  });
});
