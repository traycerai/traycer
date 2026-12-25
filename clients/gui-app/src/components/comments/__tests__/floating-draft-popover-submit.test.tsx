import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ComputePositionReturn } from "@floating-ui/dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { ySyncPlugin, ySyncPluginKey } from "@tiptap/y-tiptap";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { epicCollaboratorsQueryKey } from "@/hooks/epics/epic-collaborators-query-key";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { FloatingDraftPopover } from "@/components/comments/floating-draft-popover";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import { answerClaimedSystemBack } from "@/lib/system-back-claims";
import { collaboratorEntry } from "@/lib/identity/__tests__/collaborator-fixture";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { ThreadAnchor } from "@/editor-core/extensions/thread-anchor";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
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

let queryClient: QueryClient;
let epicHandle: OpenEpicStoreHandle;
let hostClient: HostClient<HostRpcRegistry>;
let messenger: MockHostMessenger<HostRpcRegistry>;
let artifactEditor: Editor;
let bodyDoc: Y.Doc;
let artifactElement: HTMLElement;
let creates: RecordedCreate[];
const onCreated = vi.fn<(threadId: string) => void>();

beforeEach(() => {
  floatingUiHarness.restore();
  floatingUiHarness.computePosition.mockClear();
  floatingUiHarness.autoUpdate.mockClear();
  creates = [];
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
  messenger = new MockHostMessenger<HostRpcRegistry>({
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
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  hostClient = spine.createRequester(mockLocalHostEntry);
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  epicHandle.store.setState({ durabilityStatus: null });

  artifactElement = document.createElement("div");
  bodyDoc = new Y.Doc();
  document.body.appendChild(artifactElement);
  const extensions = () =>
    buildArtifactExtensions({
      doc: bodyDoc,
      fragment: bodyDoc.getXmlFragment("default"),
      awareness: new Awareness(bodyDoc),
      user: deriveCollabUser({ userName: "U", email: "u@example.com" }),
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    });
  const seedEditor = new Editor({ extensions: extensions() });
  seedEditor.commands.setContent({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: DOCUMENT_TEXT }] },
    ],
  });
  seedEditor.destroy();
  artifactEditor = new Editor({
    element: artifactElement,
    extensions: extensions(),
  });
  useCommentThreadsStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId: TILE_ID,
    artifactId: ARTIFACT_ID,
    bodyDoc,
    from: DRAFT_FROM,
    to: DRAFT_TO,
    quotedText: "commentable",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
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

async function renderPopoverWithPermission(
  canUseServer: boolean,
  canSubmit: () => boolean,
) {
  const mounted = render(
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
          canUseServer={canUseServer}
          canSubmit={canSubmit}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: /^Comment/ });
  return mounted;
}

async function renderPopover(canUseServer: boolean) {
  return renderPopoverWithPermission(canUseServer, () => true);
}

/** The popover as a phone's tile draws it: in the row under the document. */
async function renderDockedPopover(canSubmit: () => boolean) {
  const dock = document.createElement("div");
  document.body.appendChild(dock);
  artifactElement.setAttribute("data-artifact-body-scroll", "");
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epicHandle}>
        <TileDockContext value={dock}>
          <FloatingDraftPopover
            epicId={EPIC_ID}
            hostClient={hostClient}
            artifactType="spec"
            artifactId={ARTIFACT_ID}
            tileId={TILE_ID}
            editor={artifactEditor}
            onCreated={onCreated}
            canUseServer
            canSubmit={canSubmit}
          />
        </TileDockContext>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: /^Comment/ });
}

function openDraft() {
  return useCommentThreadsStore.getState().draftByEpicId[EPIC_ID] ?? null;
}

function useStandaloneEditorForExistingRemountCase(): void {
  artifactEditor.destroy();
  bodyDoc = new Y.Doc();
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
  const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
  if (draft === null) throw new Error("expected the comment draft");
  useCommentThreadsStore.getState().setDraft(EPIC_ID, { ...draft, bodyDoc });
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

function paintedAnchorRanges(): ReadonlyArray<{
  readonly threadId: string;
  readonly text: string;
  readonly from: number;
  readonly to: number;
}> {
  const anchors: Array<{
    threadId: string;
    text: string;
    from: number;
    to: number;
  }> = [];
  artifactEditor.state.doc.descendants((node, from) => {
    for (const mark of node.marks) {
      if (mark.type.name !== "threadAnchor") continue;
      const threadId: unknown = mark.attrs.threadId;
      if (typeof threadId === "string") {
        anchors.push({
          threadId,
          text: node.text ?? "",
          from,
          to: from + node.nodeSize,
        });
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

function unknownCreateOutcome(): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    {
      code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
      message: "The authoritative write outcome could not be confirmed.",
    },
    "floating-comment-unknown",
    "epic.createCommentThread",
  );
  markTargetAnswer(error);
  return error;
}

describe("<FloatingDraftPopover /> positioning lifecycle", () => {
  it("ignores an old position result after the same artifact editor remounts", async () => {
    useStandaloneEditorForExistingRemountCase();
    const positions: Deferred<ComputePositionReturn>[] = [];
    floatingUiHarness.computePosition.mockImplementation(() => {
      const position = createDeferred<ComputePositionReturn>();
      positions.push(position);
      return position.promise;
    });
    floatingUiHarness.autoUpdate.mockReturnValue(() => undefined);

    await renderPopover(true);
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

  it("restores the pool's shared author text without reopening its mention list", async () => {
    useStandaloneEditorForExistingRemountCase();
    const persistedDraft = "Please review @Grace";
    await renderPopover(true);

    await waitFor(() => {
      const data: unknown = queryClient.getQueryData(
        epicCollaboratorsQueryKey(mockLocalHostEntry.hostId, EPIC_ID, "user-1"),
      );
      const collaboratorResponseLoaded =
        typeof data === "object" &&
        data !== null &&
        "collaborators" in data &&
        Array.isArray(data.collaborators) &&
        data.collaborators.length === 1;
      expect(collaboratorResponseLoaded).toBe(true);
    });
    const composer = composerEditorAt(0);
    typeIntoEditor(composer, persistedDraft);
    await screen.findByRole("option", { name: /Grace Hopper/ });
    const initialListbox = screen.getByRole("listbox", {
      name: "Mention collaborator",
    });
    const initialDialog = screen.getByRole("dialog", { name: "New comment" });
    expect(composer.getText()).toBe(persistedDraft);

    await waitFor(() => {
      const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
      expect(draft?.composer?.dirty).toBe(true);
      expect(JSON.stringify(draft?.composer?.content)).toContain(
        persistedDraft,
      );
    });

    act(() => artifactEditor.unmount());
    await waitFor(() => {
      expect(document.body.contains(initialDialog)).toBe(false);
      expect(document.body.contains(initialListbox)).toBe(false);
      expect(
        document.body.querySelector('[data-slot="floating-draft-popover"]'),
      ).toBeNull();
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    });
    const draftWhileDetached =
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
    expect(draftWhileDetached?.draftId).toBe("draft-1");
    expect(draftWhileDetached?.bodyDoc).toBe(bodyDoc);
    expect(draftWhileDetached?.composer?.dirty).toBe(true);
    expect(JSON.stringify(draftWhileDetached?.composer?.content)).toContain(
      persistedDraft,
    );

    act(() => artifactEditor.mount(artifactElement));
    const restoredDialog = await screen.findByRole("dialog", {
      name: "New comment",
    });
    await waitFor(() => {
      expect(composerEditorAt(0).getText()).toBe(persistedDraft);
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    });
    expect(document.body.contains(restoredDialog)).toBe(true);
    const restoredComposer = composerEditorAt(0);
    expect(restoredComposer.getText()).toBe(persistedDraft);

    act(() => {
      restoredComposer.view.dom.blur();
      restoredComposer.view.focus();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(restoredComposer.view.dom);
    });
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
  it("paints a saved anchor on the same standalone editor", async () => {
    useStandaloneEditorForExistingRemountCase();
    await renderPopover(true);
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => expect(creates).toHaveLength(1));
    createAt(0).answer.resolve({
      threadId: "thread-standalone",
      commentId: "comment-1",
    });
    await waitFor(() =>
      expect(onCreated).toHaveBeenCalledWith("thread-standalone"),
    );
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-standalone", text: "commentable" },
    ]);
  });
  it("does not paint an old create acknowledgement onto a successor binding", async () => {
    await renderPopover(true);
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => expect(creates).toHaveLength(1));
    const successor = new Y.Doc();
    Y.applyUpdate(successor, Y.encodeStateAsUpdate(bodyDoc));
    const oldPlugin = ySyncPluginKey.get(artifactEditor.state);
    if (oldPlugin === undefined)
      throw new Error("Expected the collaboration plugin");
    const nextPlugin: unknown = ySyncPlugin(
      successor.getXmlFragment("default"),
    );
    if (!(nextPlugin instanceof Plugin))
      throw new Error("Expected a sync plugin");
    act(() => {
      artifactEditor.view.updateState(
        artifactEditor.state.reconfigure({
          plugins: artifactEditor.state.plugins.map((plugin) =>
            plugin === oldPlugin ? nextPlugin : plugin,
          ),
        }),
      );
    });
    expect(editorYjsBinding(artifactEditor)?.doc).toBe(successor);
    createAt(0).answer.resolve({
      threadId: "thread-old",
      commentId: "comment-1",
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("thread-old"));
    expect(paintedAnchors()).toEqual([]);
    successor.destroy();
  });
  it("does not select a portalled mention while server actions are blocked", async () => {
    let ready = true;
    const canSubmit = () => ready;
    const view = await renderPopoverWithPermission(true, canSubmit);
    await waitFor(() =>
      expect(
        queryClient.getQueryData(
          epicCollaboratorsQueryKey(
            mockLocalHostEntry.hostId,
            EPIC_ID,
            "user-1",
          ),
        ),
      ).toBeDefined(),
    );
    const composer = composerEditorAt(0);
    typeIntoEditor(composer, "@Grace");
    const option = await screen.findByRole("option", { name: /Grace Hopper/ });
    ready = false;
    view.rerender(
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
            canUseServer={false}
            canSubmit={canSubmit}
          />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    expect(option.closest("[inert]")).not.toBeNull();
    fireEvent.click(option);
    expect(composer.getText()).toBe("@Grace");
  });
  it("retains the composer while the same editor is bound to a successor document", async () => {
    await renderPopover(false);
    const original = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
    expect(original).toBeTruthy();
    const successor = new Y.Doc();
    Y.applyUpdate(successor, Y.encodeStateAsUpdate(bodyDoc));
    const oldPlugin = ySyncPluginKey.get(artifactEditor.state);
    if (oldPlugin === undefined)
      throw new Error("Expected the collaboration plugin");
    const nextPlugin: unknown = ySyncPlugin(
      successor.getXmlFragment("default"),
    );
    if (!(nextPlugin instanceof Plugin))
      throw new Error("Expected a sync plugin");
    act(() => {
      const state = artifactEditor.state.reconfigure({
        plugins: artifactEditor.state.plugins.map((plugin) =>
          plugin === oldPlugin ? nextPlugin : plugin,
        ),
      });
      artifactEditor.view.updateState(state);
      const paragraph = successor.getXmlFragment("default").get(0);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("Expected the successor paragraph");
      const text = paragraph.get(0);
      if (!(text instanceof Y.XmlText))
        throw new Error("Expected the successor text");
      text.insert(0, "synthetic ");
    });
    expect(editorYjsBinding(artifactEditor)?.doc).toBe(successor);
    expect(artifactEditor.getText()).toContain("synthetic ");
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBe(
      original,
    );
    expect(screen.getByRole("dialog", { name: "New comment" })).toBeTruthy();
    successor.destroy();
  });

  it("keeps a gated draft inert and does not create a thread", async () => {
    await renderPopover(false);

    const dialog = screen.getByRole("dialog", { name: "New comment" });
    expect(dialog.hasAttribute("inert")).toBe(true);
    fireEvent.click(submitButton());

    expect(creates).toEqual([]);
    const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
    expect(draft?.draftId).toBe("draft-1");
    expect(draft?.composer?.pending).not.toBe(true);
  });

  it("sends one createCommentThread for a second submit made while the first is in flight", async () => {
    await renderPopover(true);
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

    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledTimes(1);
    });
  });

  it("paints the anchor of the thread the host created and reports it once", async () => {
    await renderPopover(true);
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
      recorded.answer.resolve({
        threadId: `thread-${String(index + 1)}`,
        commentId: "comment-1",
      });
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
    await renderPopover(true);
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

    createAt(1).answer.resolve({
      threadId: "thread-retry",
      commentId: "comment-1",
    });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-retry");
    });
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-retry", text: "commentable" },
    ]);
  });

  it.each([
    { action: "retrying the retained draft", edited: false },
    { action: "editing and restoring its text", edited: true },
  ])(
    "preserves submission identity only for an unchanged draft after an unknown outcome: $action",
    async ({ edited }) => {
      await renderPopover(true);
      const editor = composerEditorAt(0);
      typeIntoEditor(editor, "retry this comment");
      fireEvent.click(submitButton());
      await waitFor(() => expect(creates).toHaveLength(1));
      createAt(0).answer.reject(unknownCreateOutcome());
      await waitFor(() =>
        expect(submitButton().hasAttribute("disabled")).toBe(false),
      );
      expect(editor.getText()).toBe("retry this comment");
      if (edited) {
        act(() => {
          editor.commands.clearContent();
        });
        typeIntoEditor(editor, "retry this comment");
      }
      fireEvent.click(submitButton());
      await waitFor(() => expect(creates).toHaveLength(2));
      expect(createAt(1).request).toEqual(createAt(0).request);
      const keys = messenger.calls
        .filter((call) => call.method === "epic.createCommentThread")
        .map((call) => call.idempotencyKey);
      expect(keys).toEqual([expect.any(String), expect.any(String)]);
      if (edited) expect(keys[1]).not.toBe(keys[0]);
      else expect(keys[1]).toBe(keys[0]);
      createAt(1).answer.resolve({
        threadId: "thread-retry",
        commentId: "comment-1",
      });
      await waitFor(() =>
        expect(onCreated).toHaveBeenCalledWith("thread-retry"),
      );
    },
  );

  it("keeps the anchor on the quoted text when text is inserted before it while the create is pending", async () => {
    await renderPopover(true);
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });
    expect(createAt(0).request.quotedText).toBe("commentable");

    act(() => {
      artifactEditor.commands.insertContentAt(1, "Well, ");
    });
    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
    expect(paintedAnchors()).toEqual([
      { threadId: "thread-1", text: "commentable" },
    ]);
    expect(paintedAnchorRanges()).toEqual([
      {
        threadId: "thread-1",
        text: "commentable",
        from: DRAFT_FROM + 6,
        to: DRAFT_TO + 6,
      },
    ]);
  });

  it("keeps the submitted quote frozen and skips anchoring if it changes before the create ack", async () => {
    await renderPopover(true);
    typeIntoEditor(composerEditorAt(0), "looks good");

    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });
    expect(createAt(0).request.quotedText).toBe("commentable");

    act(() => {
      artifactEditor.commands.insertContentAt(DRAFT_FROM + 4, "-changed");
    });
    createAt(0).answer.resolve({
      threadId: "thread-invalidated",
      commentId: "comment-1",
    });

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-invalidated");
    });
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
    expect(createAt(0).request.quotedText).toBe("commentable");
    expect(paintedAnchors()).toEqual([]);
    expect(paintedAnchorRanges()).toEqual([]);
  });

  it("finalizes the saved thread without an anchor when the quoted text is deleted while the create is pending", async () => {
    await renderPopover(true);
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
    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledTimes(1);
    });
    expect(onCreated).toHaveBeenCalledWith("thread-1");
    expect(paintedAnchors()).toEqual([]);
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
  });

  it("keeps the saving draft's composer frozen when it remounts while its create is in flight", async () => {
    useStandaloneEditorForExistingRemountCase();
    floatingUiHarness.autoUpdate.mockReturnValue(() => undefined);
    await renderPopover(true);
    const original = composerEditorAt(0);
    typeIntoEditor(original, "saving comment");

    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });

    act(() => artifactEditor.unmount());
    await waitFor(() => {
      expect(
        document.body.querySelector('[data-slot="floating-draft-popover"]'),
      ).toBeNull();
    });
    act(() => artifactEditor.mount(artifactElement));
    await screen.findByRole("dialog", { name: "New comment" });

    const remounted = composerEditorAt(0);
    expect(remounted).not.toBe(original);
    expect(remounted.isEditable).toBe(false);
    expect(submitButton().hasAttribute("disabled")).toBe(true);
    expect(remounted.getText()).toBe("saving comment");

    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
  });

  async function openDraftWhileFirstCreateIsInFlight(): Promise<void> {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderPopover(true);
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
        bodyDoc,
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

    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-1");
    });
    await settle();
    expect(composerEditorAt(0).isEditable).toBe(false);
    expect(submitButton().hasAttribute("disabled")).toBe(true);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({ quotedText: "world" });

    createAt(1).answer.resolve({
      threadId: "thread-2",
      commentId: "comment-1",
    });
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

    createAt(1).answer.resolve({
      threadId: "thread-2",
      commentId: "comment-1",
    });
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("thread-2");
    });
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
    expect(paintedAnchors()).toEqual([{ threadId: "thread-2", text: "world" }]);

    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });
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

    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });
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
    await renderPopover(true);
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });

    act(() => {
      artifactEditor.destroy();
    });
    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });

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
    await renderPopover(true);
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
        bodyDoc,
        from: 19,
        to: 24,
        quotedText: "world",
      });
    });

    act(() => {
      artifactEditor.destroy();
    });
    createAt(0).answer.resolve({
      threadId: "thread-1",
      commentId: "comment-1",
    });
    await settle();

    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({ draftId: "draft-2" });
    expect(onCreated).not.toHaveBeenCalled();
  });
});

describe("<FloatingDraftPopover /> naming what the comment is on", () => {
  it("quotes the chosen words above the field, and nothing for a draft without words", async () => {
    await renderPopover(true);
    const box = screen.getByRole("dialog", { name: "New comment" });
    expect(within(box).getByText('"commentable"')).toBeTruthy();

    const draft = openDraft();
    if (draft === null) throw new Error("expected the comment draft");
    // As on a picture.
    act(() => {
      useCommentThreadsStore.getState().setDraft(EPIC_ID, {
        ...draft,
        draftId: "draft-picture",
        quotedText: "",
      });
    });
    const next = screen.getByRole("dialog", { name: "New comment" });
    expect(within(next).queryByText(/^".*"$/)).toBeNull();
  });
});

describe("<FloatingDraftPopover /> in the row under a phone's document", () => {
  it("leaves the reader on the page once posted: the thread is not brought forward", async () => {
    await renderDockedPopover(() => true);
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => expect(creates).toHaveLength(1));
    createAt(0).answer.resolve({
      threadId: "thread-phone",
      commentId: "comment-1",
    });

    await waitFor(() =>
      expect(paintedAnchors()).toEqual([
        { threadId: "thread-phone", text: "commentable" },
      ]),
    );
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("lets the phone's Back drop a draft that cannot be sent, as with the connection lost", async () => {
    await renderDockedPopover(() => false);

    act(() => {
      expect(answerClaimedSystemBack()).toBe(true);
    });

    expect(openDraft()).toBeNull();
  });

  it("keeps a draft that is being saved when the phone's Back is pressed", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderDockedPopover(() => true);
    typeIntoEditor(composerEditorAt(0), "looks good");
    fireEvent.click(submitButton());
    await waitFor(() => expect(creates).toHaveLength(1));

    act(() => {
      expect(answerClaimedSystemBack()).toBe(true);
    });

    expect(openDraft()?.draftId).toBe("draft-1");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("gives a tap on the text nothing to open while the draft is kept", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await renderDockedPopover(() => true);
    typeIntoEditor(composerEditorAt(0), "looks good");
    // Stands for the link, or the thread's mark, under the finger.
    const under = artifactEditor.view.dom.querySelector("p");
    if (under === null) throw new Error("the document has no paragraph");
    const opened = vi.fn<() => void>();
    under.addEventListener("click", opened);

    fireEvent.mouseDown(under);
    fireEvent.click(under);

    expect(window.confirm).toHaveBeenCalledOnce();
    expect(openDraft()?.draftId).toBe("draft-1");
    expect(opened).not.toHaveBeenCalled();
  });
});
