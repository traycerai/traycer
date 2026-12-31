import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { recordingRefusedHost } from "@/lib/host/refused-host";
import { unsupportedHostMethodError } from "@traycer/protocol/host-transport/remote/unavailable-method-degrade";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  epicCreateCommentThreadV11,
  epicCreateCommentThreadV12,
} from "@traycer/protocol/host/epic/contracts";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { readNewConversationAnnotations } from "@/stores/epics/new-conversation-modal-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { AnchoredDraftSendToChatSurface } from "@/components/comments/anchored-draft-send-to-chat";
import { CanvasSelectionAction } from "@/components/canvas-artifact/canvas-annotation-action";
import type { PhotographGuard } from "@/components/canvas-artifact/canvas-annotation-attach";
import {
  drawPickedElement,
  NO_DRAWING,
} from "@/components/canvas-artifact/canvas-element-drawing";
import type { DrawnElement } from "@/lib/sandbox/draw-element";
import { useCanvasSelectionStore } from "@/components/canvas-artifact/canvas-selection-store";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import {
  BOARD_PATH,
  besideTheSend,
  disposeBridges,
  pendingSaves,
  quotedSelection,
  realBridge,
  registryServing,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { pngBytesWithHeader } from "@/lib/composer/__tests__/composer-image-preparation-fixtures";
import { CanvasFrameRegistry } from "@/components/canvas-artifact/canvas-frame-registry";
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerEditorAt,
  createDeferred,
  STILL_BEING_SENT_QUESTION,
  typeIntoEditor,
} from "./comment-submit-test-support";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { warmSendToTask } from "@/components/task-bots/__tests__/send-to-task";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";

// The popover, its Send to button and its list run for real, over a real open
// task. What is mocked lies outside them: revealing a chat, the host's copy of
// the source and the attach that finally writes the composer card.

vi.mock("@/components/canvas-artifact/use-artboard-edit", async () =>
  (
    await import("@/components/canvas-artifact/__tests__/canvas-edit-test-support")
  ).artboardEditModule(),
);
vi.mock("@/components/task-bots/use-send-to-menu-closed", async () =>
  (
    await import("@/components/canvas-artifact/__tests__/canvas-edit-test-support")
  ).sendToMenuClosedModule(),
);
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => <span data-testid="spinner" />,
}));

interface AttachInput {
  readonly chatId: string;
  readonly record: CanvasAnnotationRecord;
  readonly crop: Uint8Array | null;
}
const outside = vi.hoisted(() => ({
  attach: vi.fn(),
  reveal: vi.fn(),
  /** The desktop's window capture; `null` where nothing can be photographed. */
  captureBridge: null as {
    readonly captureRegion: () => Promise<ArrayBuffer> | undefined;
  } | null,
}));
const attach = outside.attach as Mock<
  (input: AttachInput) => Promise<CanvasAnnotationRecord>
>;
const reveal = outside.reveal as Mock<(chatId: string) => void>;

vi.mock("@/components/epic-canvas/renderers/use-reveal-chat-in-tab", () => ({
  useRevealChatInTab: () => outside.reveal,
}));
vi.mock("@/hooks/files/use-artifact-object-text-query", () => ({
  useArtifactObjectTextQuery: () => ({
    data: { kind: "text", text: `<p data-tid="t">Hello big world</p>` },
  }),
}));
vi.mock(
  "@/components/canvas-artifact/canvas-annotation-attach",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/canvas-artifact/canvas-annotation-attach")
    >()),
    canvasWindowCaptureBridge: () => outside.captureBridge,
    attachCanvasAnnotation: outside.attach,
  }),
);

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "canvas-1";
const TILE_ID = "tile-1";
const SCOPE = {
  epicId: EPIC_ID,
  artifactId: ARTIFACT_ID,
  artifactTitle: "Wiring",
  artifactType: "canvas" as const,
  hostId: "host-1",
  viewTabId: "tab-1",
};
const NOTHING_IN_THE_WAY: PhotographGuard = {
  allows: () => Promise.resolve(true),
  stillAllows: () => true,
};
/** A surface whose board is not on screen, so nothing is photographed. */
const SURFACE = {
  scope: SCOPE,
  frameFor: (path: string) => new CanvasFrameRegistry().get(path).frame,
  guardOf: () => NOTHING_IN_THE_WAY,
  authorityFor: () => null,
  draw: () => Promise.resolve(null),
};

/** A board's frame that shows all of its page. */
function shownFrame(): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  // What jsdom does not lay out.
  Object.defineProperties(frame, {
    clientWidth: { value: 640 },
    clientHeight: { value: 420 },
    getBoundingClientRect: { value: () => new DOMRect(100, 50, 640, 420) },
  });
  document.body.append(frame);
  onTestFinished(() => frame.remove());
  return frame;
}
const onClosed = vi.fn<() => void>();
const hostClientDisposers: Array<() => void> = [];

function storeDraft(overrides: Partial<AnchoredCommentDraft>): void {
  useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId: TILE_ID,
    artifactId: ARTIFACT_ID,
    artifactType: "canvas",
    anchor: {
      kind: "element",
      artboard: BOARD_PATH,
      elementId: "t",
      label: "p",
    },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: quotedSelection("Hello big world", 6, 9, {
      tid: "t",
      tagName: "p",
      marker: 0,
    }),
    retargeted: false,
    ...overrides,
  });
}

/** A task holding one bot, the recipient every pick below names. */
const CHAT_ONE = chatProjection("chat-1", {
  chatKind: "bot",
  title: "Chat one",
  hostId: SCOPE.hostId,
});

function popoverTree(
  sendToChat: AnchoredDraftSendToChatSurface | null,
  hostClient: HostClient<HostRpcRegistry> | null,
): ReactNode {
  const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (task === null) throw new Error("the task is not open");
  return (
    <EpicSessionContext.Provider value={task}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AnchoredDraftPopover
          epicId={EPIC_ID}
          artifactId={ARTIFACT_ID}
          tileId={TILE_ID}
          hostClient={hostClient}
          isOnPage={() => false}
          onCreated={() => undefined}
          onClosed={onClosed}
          sendToChat={sendToChat}
          surface={STILL_COMMENT_SURFACE}
        />
      </QueryClientProvider>
    </EpicSessionContext.Provider>
  );
}

function renderPopover(
  sendToChat: AnchoredDraftSendToChatSurface | null,
  hostClient: HostClient<HostRpcRegistry> | null,
): RenderResult {
  warmSendToTask(EPIC_ID, [CHAT_ONE]);
  return render(popoverTree(sendToChat, hostClient));
}

function hostClientFor(hostId: string): HostClient<HostRpcRegistry> {
  const queryClient = createAppQueryClient();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (candidate) => {
      if (candidate === POOL_HOST_ID) return poolEntry;
      if (candidate === hostId) return remoteEntry(candidate, null);
      return null;
    },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "comment-draft-request",
      handlers: {
        "epic.listCollaborators": () => ({
          collaborators: [],
          collaboratorsAvailable: true,
        }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "comment-token",
    }),
  );
  const requester = spine.createRequesterForHostId(hostId);
  hostClientDisposers.push(() => {
    spine.dispose();
    queryClient.clear();
  });
  return requester;
}

function hostClientForUnsupportedPoolComment(): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
} {
  const queryClient = createAppQueryClient();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "comment-draft-unsupported-request",
    handlers: {
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.createCommentThread": () => {
        throw unsupportedHostMethodError(
          "epic.createCommentThread",
          "host-request",
        );
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (candidate) =>
      candidate === POOL_HOST_ID ? poolEntry : null,
    messenger: recordingRefusedHost(messenger),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "comment-token",
    }),
  );
  hostClientDisposers.push(() => {
    spine.dispose();
    queryClient.clear();
  });
  return {
    client: spine.createRequesterForHostId(POOL_HOST_ID),
    messenger,
  };
}

function hostClientForPendingPoolUnknown(
  code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN" | "E_WRITE_NOT_STARTED",
): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly rejectUnknown: () => void;
} {
  const queryClient = createAppQueryClient();
  let rejectUnknown: (() => void) | null = null;
  const error = HostRpcError.fromWireEnvelope(
    {
      code,
      message:
        code === "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
          ? "The authoritative write outcome could not be confirmed."
          : "The authoritative write did not start.",
    },
    "comment-draft-unknown-request",
    "epic.createCommentThread",
  );
  markTargetAnswer(error);
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "comment-draft-unknown-request",
    handlers: {
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.createCommentThread": () =>
        new Promise((_, reject) => {
          rejectUnknown = () => reject(error);
        }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (candidate) =>
      candidate === POOL_HOST_ID ? poolEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "comment-token",
    }),
  );
  hostClientDisposers.push(() => {
    spine.dispose();
    queryClient.clear();
  });
  return {
    client: spine.createRequesterForHostId(POOL_HOST_ID),
    messenger,
    rejectUnknown: () => {
      if (rejectUnknown === null) {
        throw new Error("the pool create request was not pending");
      }
      rejectUnknown();
    },
  };
}

const SEND_TO_CHAT_ONE = { name: /^Send to\s*Chat one$/ };

/** The main part, which sends to the bot it names. */
function sendButton(): HTMLElement {
  return screen.getByRole("button", SEND_TO_CHAT_ONE);
}

function arrowButton(): HTMLElement {
  return screen.getByRole("button", { name: "Choose who to send to" });
}

// Raw pointer events, as the list is a real Radix menu portalled outside the
// box: a press in it must read as inside the box.
function openList(): void {
  fireEvent.pointerDown(arrowButton(), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
}

function pickRow(row: HTMLElement): void {
  fireEvent.pointerDown(row, { button: 0, pointerType: "mouse" });
  fireEvent.pointerUp(row, { button: 0, pointerType: "mouse" });
  fireEvent.click(row);
}

async function chooseChatOneFromList(): Promise<void> {
  openList();
  pickRow(await screen.findByRole("menuitem", { name: /Chat one/ }));
}

beforeEach(() => {
  attach
    .mockReset()
    .mockImplementation((input) => Promise.resolve(input.record));
  reveal.mockReset();
  onClosed.mockReset();
  besideTheSend.onPickerClosed = () => undefined;
  outside.captureBridge = null;
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useComposerDraftStore.setState({ drafts: {} });
  useLastFocusedChatStore.setState(
    useLastFocusedChatStore.getInitialState(),
    true,
  );
  resetNegotiatedManifests();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
});

afterEach(() => {
  for (const dispose of hostClientDisposers.splice(0)) dispose();
  useNewConversationModalOpenStore.setState({ request: null });
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanup();
  disposeBridges();
  coolAllEpics();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useComposerDraftStore.setState({ drafts: {} });
  useAuthStore.setState({ status: "signed-out" });
});

describe("the comment draft box's Send to", () => {
  it.each([
    [POOL_HOST_ID, "The comment could not be saved. Try again."],
    ["comment-computer", "Update the host to comment on this artifact."],
  ] as const)(
    "shows the pool save fallback or preserves computer upgrade copy for an older negotiated comment contract (%s)",
    async (hostId, expectedFailure) => {
      recordNegotiatedHostManifest(hostId, {
        "epic.createCommentThread": epicCreateCommentThreadV11.schemaVersion,
      });
      storeDraft({});
      renderPopover(SURFACE, hostClientFor(hostId));
      typeIntoEditor(composerEditorAt(0), "Needs attention");
      fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));

      expect((await screen.findByRole("alert")).textContent).toBe(
        expectedFailure,
      );
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();
      expect(onClosed).not.toHaveBeenCalled();
    },
  );

  it("keeps the draft after a dispatched pool refusal despite a passing negotiated precheck", async () => {
    useAuthStore.setState({ status: "signed-in" });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    });
    const { client, messenger } = hostClientForUnsupportedPoolComment();
    storeDraft({});
    renderPopover(SURFACE, client);
    typeIntoEditor(composerEditorAt(0), "Needs attention");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The comment could not be saved. Try again.",
    );
    const dispatchedComment = messenger.calls.filter(
      (call) => call.method === "epic.createCommentThread",
    );
    expect(dispatchedComment).toHaveLength(1);
    expect(dispatchedComment[0]?.authority.endpoint.hostId).toBe(POOL_HOST_ID);
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("uses the captured pool peer when an unknown answer arrives after the popover follows another host", async () => {
    useAuthStore.setState({ status: "signed-in" });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    });
    const { client, messenger, rejectUnknown } =
      hostClientForPendingPoolUnknown("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
    storeDraft({});
    const view = renderPopover(SURFACE, client);
    typeIntoEditor(composerEditorAt(0), "Needs attention");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));

    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(1);
    });
    const [dispatchedComment] = messenger.calls.filter(
      (call) => call.method === "epic.createCommentThread",
    );
    expect(dispatchedComment.authority.endpoint.hostId).toBe(POOL_HOST_ID);

    view.rerender(popoverTree(SURFACE, hostClientFor("comment-computer")));
    rejectUnknown();

    await waitFor(() => {
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toMatchObject({
        submitting: false,
      });
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();
    expect(
      messenger.calls.filter(
        (call) => call.method === "epic.createCommentThread",
      ),
    ).toHaveLength(1);
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("keeps the anchored draft inline after the exact pool E_WRITE_NOT_STARTED answer", async () => {
    useAuthStore.setState({ status: "signed-in" });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    });
    const { client, messenger, rejectUnknown } =
      hostClientForPendingPoolUnknown("E_WRITE_NOT_STARTED");
    storeDraft({});
    renderPopover(SURFACE, client);
    typeIntoEditor(composerEditorAt(0), "Needs attention");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));

    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(1);
    });
    rejectUnknown();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The comment could not be saved. Try again.",
    );
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toMatchObject({
      submitting: false,
    });
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();
    expect(
      messenger.calls.filter(
        (call) => call.method === "epic.createCommentThread",
      ),
    ).toHaveLength(1);
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("shows an unknown anchor-preparation failure inline without creating a thread", async () => {
    useAuthStore.setState({ status: "signed-in" });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    });
    const { client, messenger } = hostClientForUnsupportedPoolComment();
    storeDraft({
      anchor: {
        kind: "element",
        artboard: BOARD_PATH,
        elementId: null,
        label: "p",
      },
    });
    const pendingSaveIndex = pendingSaves.length;
    renderPopover(SURFACE, client);
    typeIntoEditor(composerEditorAt(0), "Needs attention");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));

    await waitFor(() => {
      expect(pendingSaves).toHaveLength(pendingSaveIndex + 1);
    });
    expect(pendingSaves[pendingSaveIndex]?.variables.edit).toEqual({
      kind: "insert-tid-only",
    });

    const preparationError = HostRpcError.fromWireEnvelope(
      {
        code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
        message: "The authoritative write outcome could not be confirmed.",
      },
      "comment-draft-anchor-unknown-request",
      "epic.editArtboard",
    );
    markTargetAnswer(preparationError);
    const pendingSave = pendingSaves.at(pendingSaveIndex);
    if (pendingSave === undefined)
      throw new Error("the pool anchor edit request was not pending");
    await act(async () => {
      pendingSave.fail(preparationError);
      await Promise.resolve();
    });

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The comment could not be saved. Try again.",
    );
    await waitFor(() => {
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toMatchObject({
        submitting: false,
      });
    });
    expect(
      messenger.calls.filter(
        (call) => call.method === "epic.createCommentThread",
      ),
    ).toHaveLength(0);
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toMatchObject({
      submitting: false,
    });
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("is enabled with an empty box and sends just the element, closing the box", async () => {
    storeDraft({});
    renderPopover(SURFACE, null);
    expect(sendButton().hasAttribute("disabled")).toBe(false);

    await chooseChatOneFromList();

    await waitFor(() => {
      expect(reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(attach).toHaveBeenCalledOnce();
    expect(attach.mock.calls[0][0].record).toMatchObject({
      kind: "browser-annotation",
      source: {
        kind: "canvas",
        artifactId: ARTIFACT_ID,
        artifactTitle: "Wiring",
        boardPath: BOARD_PATH,
      },
    });
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    expect(onClosed).toHaveBeenCalledOnce();
    expect(
      readComposerDraftSnapshot(epic1Chat("chat-1")).content.content,
    ).toEqual([{ type: "paragraph" }]);
  });

  it("sends the element and the typed text to the bot the main part names, in one click", async () => {
    storeDraft({});
    renderPopover(SURFACE, null);
    typeIntoEditor(composerEditorAt(0), "make this bolder");

    await userEvent.click(sendButton());

    await waitFor(() => {
      expect(reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(attach).toHaveBeenCalledOnce();
    expect(attach.mock.calls[0][0].record.comment).toBe("make this bolder");
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it("attaches the typed text to the element in the chosen chat", async () => {
    storeDraft({});
    renderPopover(SURFACE, null);
    typeIntoEditor(composerEditorAt(0), "make this bolder");

    await chooseChatOneFromList();

    await waitFor(() => {
      expect(reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(attach.mock.calls[0][0].record.comment).toBe("make this bolder");
    expect(
      readComposerDraftSnapshot(epic1Chat("chat-1")).content.content,
    ).toEqual([{ type: "paragraph" }]);
  });

  // The words are used, not discarded, so there is nothing to ask.
  it("closes with no question once its words are sent to a bot, though a save of them was never answered", async () => {
    useAuthStore.setState({ status: "signed-in" });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    });
    const { client, messenger, rejectUnknown } =
      hostClientForPendingPoolUnknown("E_IDEMPOTENCY_OUTCOME_UNKNOWN");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    storeDraft({});
    renderPopover(SURFACE, client);
    typeIntoEditor(composerEditorAt(0), "make this bolder");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
    await waitFor(() =>
      expect(messenger.calls.map((call) => call.method)).toContain(
        "epic.createCommentThread",
      ),
    );
    rejectUnknown();
    await waitFor(() =>
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toMatchObject({
        submitting: false,
        submissions: [{ quotedText: "" }],
      }),
    );

    await chooseChatOneFromList();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps the draft and shows the failure when the attach fails", async () => {
    attach.mockRejectedValue(new Error("Composer unavailable"));
    storeDraft({});
    renderPopover(SURFACE, null);
    typeIntoEditor(composerEditorAt(0), "make this bolder");

    await chooseChatOneFromList();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Composer unavailable",
    );
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();
    expect(reveal).not.toHaveBeenCalled();
    expect(onClosed).not.toHaveBeenCalled();
    expect(
      readComposerDraftSnapshot(epic1Chat("chat-1")).content.content,
    ).toEqual([{ type: "paragraph" }]);
  });

  it("keeps a click in the list inside the box: no discard prompt, one send", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    storeDraft({});
    renderPopover(SURFACE, null);
    typeIntoEditor(composerEditorAt(0), "make this bolder");

    await chooseChatOneFromList();

    await waitFor(() => {
      expect(reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(attach).toHaveBeenCalledOnce();
    expect(attach.mock.calls[0][0].record.comment).toBe("make this bolder");
    expect(
      readComposerDraftSnapshot(epic1Chat("chat-1")).content.content,
    ).toEqual([{ type: "paragraph" }]);
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
  });

  it("asks where its element shows only once the list is gone and the outline is hidden", async () => {
    // jsdom runs no animation, so the list gets an exit that the test ends.
    const computedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, part) => {
      const style = computedStyle(element, part);
      if (element.getAttribute("role") === "menu")
        Object.defineProperty(style, "animationName", {
          configurable: true,
          get: () => element.getAttribute("data-state") ?? "none",
        });
      return style;
    });
    const asked: { listUp: boolean; outlineHidden: boolean }[] = [];
    outside.captureBridge = { captureRegion: vi.fn() };
    const frame = shownFrame();
    storeDraft({});
    renderPopover(
      {
        ...SURFACE,
        frameFor: () => frame,
        guardOf: () => ({
          ...NOTHING_IN_THE_WAY,
          allows: () => {
            asked.push({
              listUp: screen.queryByRole("menu") !== null,
              outlineHidden: useCanvasSelectionStore.getState().capturing,
            });
            return Promise.resolve(false);
          },
        }),
      },
      null,
    );
    openList();
    const row = await screen.findByRole("menuitem", { name: /Chat one/ });
    // The send goes on without the list's exit after a while, held here.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const frames = (): Promise<void> =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(0);
        await new Promise<void>((painted) =>
          requestAnimationFrame(() => requestAnimationFrame(() => painted())),
        );
      });

    pickRow(row);
    await frames();

    // Pressed, and the list still on screen.
    expect(asked).toEqual([]);
    expect(screen.getByRole("menu").dataset.state).toBe("closed");

    const leaving = new Event("animationend", { bubbles: true });
    Object.assign(leaving, { animationName: "closed" });
    act(() => {
      screen.getByRole("menu").dispatchEvent(leaving);
    });
    await frames();
    await frames();

    expect(asked).toEqual([{ listUp: false, outlineHidden: true }]);
  });

  it("takes no photograph when its board does not show right before it", async () => {
    const captureRegion = vi.fn();
    outside.captureBridge = { captureRegion };
    const frame = shownFrame();
    // There at the press, gone when the rectangle is read again.
    const frameFor = vi
      .fn<() => HTMLIFrameElement | null>()
      .mockReturnValueOnce(frame)
      .mockReturnValue(null);
    const allows = vi.fn(() => Promise.resolve(true));
    storeDraft({});
    renderPopover(
      {
        ...SURFACE,
        frameFor,
        guardOf: () => ({ ...NOTHING_IN_THE_WAY, allows }),
      },
      null,
    );

    fireEvent.click(sendButton());

    await waitFor(() => expect(attach).toHaveBeenCalledOnce());
    expect({
      picture: attach.mock.calls[0][0].crop,
      pageAsks: allows.mock.calls.length,
      photographs: captureRegion.mock.calls.length,
    }).toEqual({ picture: null, pageAsks: 0, photographs: 0 });
  });

  /** The box in a tab of a pane, each in front or not. */
  const inItsTab = (tree: ReactNode, tab: boolean, pane: boolean) => (
    <PaneVisibilityContext value={pane}>
      <TabBodySelectedContext value={tab}>{tree}</TabBodySelectedContext>
    </PaneVisibilityContext>
  );

  /**
   * The box on an element that shows, in front, with a window that hands over
   * the photograph when a case says.
   */
  function boxThatPhotographs() {
    const photograph = createDeferred<ArrayBuffer>();
    const captureRegion = vi.fn(() => photograph.promise);
    outside.captureBridge = { captureRegion };
    const frame = shownFrame();
    storeDraft({});
    warmSendToTask(EPIC_ID, [CHAT_ONE]);
    const tree = popoverTree({ ...SURFACE, frameFor: () => frame }, null);
    const view = render(inItsTab(tree, true, true));
    return {
      captureRegion,
      /** Takes the reader to another tab, or pane, and back. */
      leaveAndReturn: (left: "tab" | "pane") => {
        view.rerender(inItsTab(tree, left !== "tab", left !== "pane"));
        view.rerender(inItsTab(tree, true, true));
      },
      takePhotograph: () => photograph.resolve(new Uint8Array([1]).buffer),
    };
  }

  it.each(["tab", "pane"] as const)(
    "sends no picture when its %s was left while the photograph was out, though come back to",
    async (left) => {
      const box = boxThatPhotographs();
      fireEvent.click(sendButton());
      await waitFor(() => expect(box.captureRegion).toHaveBeenCalledOnce());

      box.leaveAndReturn(left);
      box.takePhotograph();

      await waitFor(() => expect(attach).toHaveBeenCalledOnce());
      expect(attach.mock.calls[0][0].crop).toBeNull();
    },
  );

  it.each(["tab", "pane"] as const)(
    "sends its picture when its %s was left and come back to before the press",
    async (left) => {
      const box = boxThatPhotographs();
      box.leaveAndReturn(left);

      fireEvent.click(sendButton());
      box.takePhotograph();

      await waitFor(() => expect(attach).toHaveBeenCalledOnce());
      expect(attach.mock.calls[0][0].crop).not.toBeNull();
    },
  );

  it("is absent on a surface that cannot capture elements", () => {
    storeDraft({});
    renderPopover(null, null);
    expect(screen.queryByRole("button", SEND_TO_CHAT_ONE)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Choose who to send to" }),
    ).toBeNull();
  });

  it("is absent on a draft pinned to a canvas point, which has no element", () => {
    storeDraft({
      selection: null,
      anchor: { kind: "canvas-point", page: "flow", x: 1, y: 2, label: "Pin" },
    });
    renderPopover(SURFACE, null);
    expect(screen.queryByRole("button", SEND_TO_CHAT_ONE)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Choose who to send to" }),
    ).toBeNull();
  });
});

interface Desktop {
  readonly captureRegion: Mock<() => Promise<ArrayBuffer>>;
  readonly draw: MockInstance<SandboxBridgeHost["drawElement"]>;
  readonly drawing: PromiseWithResolvers<DrawnElement | null>;
  /** Where the board's left edge is in the window, and at what zoom. */
  readonly showAt: (x: number, scale: number) => void;
  readonly resize: (width: number) => void;
  readonly laterBoard: HTMLElement;
  readonly surface: AnchoredDraftSendToChatSurface;
}

/**
 * A desktop with the draft's board mounted, a later board over part of it, and
 * a page whose drawing a test settles. The element is at (40, 100), 200 by 24,
 * on a board of 640 by 360.
 */
function desktop(): Desktop {
  const canvas = document.createElement("div");
  const [own, later] = [0, 1].map((order) => {
    const node = document.createElement("div");
    node.className = "react-flow__node-board";
    node.style.zIndex = String(order);
    canvas.append(node);
    return node;
  });
  later.getBoundingClientRect = () => new DOMRect(0, 0, 320, 360);
  const frame = document.createElement("iframe");
  own.append(frame);
  document.body.append(canvas);
  onTestFinished(() => canvas.remove());
  let shown = { x: 0, scale: 1 };
  let width = 640;
  Object.defineProperty(frame, "clientWidth", { get: () => width });
  Object.defineProperty(frame, "clientHeight", { value: 360 });
  frame.getBoundingClientRect = () =>
    new DOMRect(shown.x, 0, width * shown.scale, 360 * shown.scale);
  const captureRegion = vi.fn(() =>
    Promise.resolve(pngBytesWithHeader(10, 10, 64).buffer),
  );
  outside.captureBridge = { captureRegion };
  const bridge = realBridge();
  const drawing = Promise.withResolvers<DrawnElement | null>();
  const draw = vi.spyOn(bridge, "drawElement").mockReturnValue(drawing.promise);
  const registry = registryServing(bridge, "sha-served");
  registry.update(BOARD_PATH, { frame });
  return {
    captureRegion,
    draw,
    drawing,
    showAt: (x, scale) => {
      shown = { x, scale };
    },
    resize: (to) => {
      width = to;
    },
    laterBoard: later,
    surface: {
      scope: SCOPE,
      frameFor: (path) => registry.get(path).frame,
      guardOf: () => NOTHING_IN_THE_WAY,
      authorityFor: () => null,
      draw: (selection) => drawPickedElement(registry, selection),
    },
  };
}

describe("the comment draft box's Send to, where the window can be photographed", () => {
  /** Sends, moves the board while the drawing is pending, and has it refused. */
  async function sendAndMove(desk: Desktop, move: () => void): Promise<void> {
    storeDraft({});
    renderPopover(desk.surface, null);
    await userEvent.click(sendButton());
    await waitFor(() => {
      expect(desk.draw).toHaveBeenCalledOnce();
    });
    move();
    desk.drawing.resolve(null);
    await waitFor(() => {
      expect(reveal).toHaveBeenCalledWith("chat-1");
    });
  }

  it("photographs nothing of an element that was out of the pane at the press, though it is panned back behind another board while its drawing is pending", async () => {
    const shown = desktop();
    shown.showAt(-2000, 1);

    await sendAndMove(shown, () => shown.showAt(0, 1));

    expect(shown.captureRegion).not.toHaveBeenCalled();
    expect(attach.mock.calls[0][0].crop).toBeNull();
  });

  it("photographs an element that was in the pane and did not show well, where it is at the capture, when its page draws nothing", async () => {
    const shown = desktop();
    shown.showAt(0, 0.5);

    await sendAndMove(shown, () => shown.showAt(100, 0.5));

    expect(shown.captureRegion).toHaveBeenCalledExactlyOnceWith({
      x: 110,
      y: 40,
      width: 120,
      height: 32,
      edges: "inside",
    });
  });

  it("measures the board before what else waited for the list's close can move it", async () => {
    const desk = desktop();
    // Nothing over the element, and the frame ends where it does.
    desk.laterBoard.getBoundingClientRect = () => new DOMRect();
    desk.resize(240);
    storeDraft({});
    renderPopover(desk.surface, null);
    openList();
    const row = await screen.findByRole("menuitem", { name: /Chat one/ });
    // Asked for its own two frames once the send has asked for its.
    const widened = vi.fn(() => desk.resize(640));
    besideTheSend.onPickerClosed = () => {
      requestAnimationFrame(() => requestAnimationFrame(widened));
    };
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    pickRow(row);
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(desk.captureRegion).toHaveBeenCalledExactlyOnceWith({
      x: 20,
      y: 80,
      width: 220,
      height: 64,
      edges: "inside",
    });
    expect(widened).toHaveBeenCalledOnce();
  });
});

describe("the comment draft box's Send to, where no window can be photographed", () => {
  it.each([
    ["out of view", -2000, 1],
    ["in view", 0, 0.5],
  ])(
    "sends the card without a picture at once, asking its page nothing, of an element %s",
    async (_name, x, scale) => {
      const desk = desktop();
      desk.showAt(x, scale);
      // As in a browser or on a phone.
      outside.captureBridge = null;
      const sent = Promise.withResolvers<void>();
      attach.mockImplementation((input) => {
        sent.resolve();
        return Promise.resolve(input.record);
      });
      storeDraft({});
      renderPopover(desk.surface, null);
      // No time passes: a send that waited for anything would not arrive.
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });

      fireEvent.click(sendButton());
      await act(() => sent.promise);

      expect(desk.draw).not.toHaveBeenCalled();
      expect(attach.mock.calls[0][0].crop).toBeNull();
    },
  );
});

describe("the selection bar's Send to", () => {
  it("photographs nothing, and leaves the outline, when its element does not show at the press", async () => {
    const captureRegion = vi.fn();
    outside.captureBridge = { captureRegion };
    // Not showing at the press; asked again later it would show.
    const captureRect = vi
      .fn<() => CanvasBox | null>()
      .mockReturnValueOnce(null)
      .mockReturnValue({ x: 0, y: 0, width: 10, height: 10 });
    const outlineHidden: boolean[] = [];
    onTestFinished(
      useCanvasSelectionStore.subscribe((state) => {
        outlineHidden.push(state.capturing);
      }),
    );
    warmSendToTask(EPIC_ID, [CHAT_ONE]);
    const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (task === null) throw new Error("the task is not open");
    render(
      <EpicSessionContext.Provider value={task}>
        <QueryClientProvider client={createAppQueryClient()}>
          <CanvasSelectionAction
            scope={SCOPE}
            selection={quotedSelection("Hello big world", 6, 9, {
              tid: "t",
              tagName: "p",
              marker: 0,
            })}
            captureRect={captureRect}
            drawing={NO_DRAWING}
            authority={() => null}
          />
        </QueryClientProvider>
      </EpicSessionContext.Provider>,
    );

    await userEvent.click(sendButton());

    await waitFor(() => {
      expect(attach).toHaveBeenCalledOnce();
    });
    expect({
      picture: attach.mock.calls[0][0].crop,
      photographs: captureRegion.mock.calls.length,
      placeAsks: captureRect.mock.calls.length,
      outlineHidden: outlineHidden.includes(true),
    }).toEqual({
      picture: null,
      photographs: 0,
      placeAsks: 1,
      outlineHidden: false,
    });
  });
});

describe("the comment draft box while a send or a save is under way", () => {
  function commentButton(): HTMLElement {
    return screen.getByRole("button", { name: /^Comment/ });
  }

  /** The box with words in it, sent to a bot, the attach not landed yet. */
  async function sending() {
    const landing = createDeferred<CanvasAnnotationRecord>();
    attach.mockImplementation(() => landing.promise);
    storeDraft({});
    renderPopover(SURFACE, null);
    typeIntoEditor(composerEditorAt(0), "make this bolder");
    await chooseChatOneFromList();
    await waitFor(() => expect(attach).toHaveBeenCalledOnce());
    return landing;
  }

  /** A pick, in another tile, of the element the box is open on. */
  async function pickTheSameElementIn(tileId: string): Promise<void> {
    const selection =
      useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.selection;
    if (selection === undefined || selection === null)
      throw new Error("no box is open on an element");
    const bridge = realBridge();
    vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
    await act(() =>
      openFrameCommentDraft({
        epicId: EPIC_ID,
        tileId,
        artifactType: "canvas",
        selection: { ...selection, textRange: null },
        bridge,
        board: { adoptedText: null, source: null },
        registry: new CanvasFrameRegistry(),
        queryClient: new QueryClient(),
        isCurrent: () => true,
      }),
    );
  }

  it("keeps the comment in its own pane when the same element is picked in another, and closes once the send lands", async () => {
    const landing = await sending();

    await pickTheSameElementIn("tile-2");

    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.tileId).toBe(
      TILE_ID,
    );
    await act(async () => {
      landing.resolve(attach.mock.calls[0][0].record);
      await landing.promise;
    });
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
  });

  /** A task's tab holding the tile the box is in. */
  function openTabHoldingTheBox() {
    const before = useEpicCanvasStore.getState();
    onTestFinished(() => {
      useEpicCanvasStore.setState(before, true);
    });
    const tabId = before.openEpicTab(EPIC_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: ARTIFACT_ID,
      instanceId: TILE_ID,
      type: "canvas",
      name: "Wiring",
      hostId: SCOPE.hostId,
    });
    return {
      close: () => closeTaskTile(EPIC_ID, tabId, TILE_ID),
      isOpen: () =>
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          TILE_ID
        ] !== undefined,
    };
  }

  function answerCloseQuestion(close: boolean) {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(close);
    onTestFinished(() => confirm.mockRestore());
    return confirm;
  }

  it("asks before its tile closes, and on Cancel keeps the tile until the send has landed", async () => {
    const tile = openTabHoldingTheBox();
    const landing = await sending();
    const confirm = answerCloseQuestion(false);

    act(tile.close);

    expect(confirm).toHaveBeenCalledExactlyOnceWith(STILL_BEING_SENT_QUESTION);
    expect(tile.isOpen()).toBe(true);
    await act(async () => {
      landing.resolve(attach.mock.calls[0][0].record);
      await landing.promise;
    });
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());

    act(tile.close);

    expect(confirm).toHaveBeenCalledOnce();
    expect(tile.isOpen()).toBe(false);
  });

  it("lets its tile close on OK", async () => {
    const tile = openTabHoldingTheBox();
    await sending();
    const confirm = answerCloseQuestion(true);

    act(tile.close);

    expect(confirm).toHaveBeenCalledExactlyOnceWith(STILL_BEING_SENT_QUESTION);
    expect(tile.isOpen()).toBe(false);
  });

  it("locks the text, so it stays what was sent", async () => {
    await sending();

    expect(composerEditorAt(0).isEditable).toBe(false);
  });

  it("gives the text back to be edited when the send fails", async () => {
    const landing = await sending();

    landing.reject(new Error("Composer unavailable"));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Composer unavailable",
    );
    await waitFor(() => expect(composerEditorAt(0).isEditable).toBe(true));
    expect(composerEditorAt(0).getText()).toBe("make this bolder");
  });

  it("turns Comment off and leaves the spinner to Send to, while it is sent", async () => {
    await sending();

    expect(commentButton().hasAttribute("disabled")).toBe(true);
    expect(within(commentButton()).queryByTestId("spinner")).toBeNull();
    expect(within(sendButton()).getByTestId("spinner")).toBeDefined();
  });

  it("spins Comment, and not Send to, while the comment itself is saved", async () => {
    useAuthStore.setState({ status: "signed-in" });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    });
    const { client } = hostClientForPendingPoolUnknown("E_WRITE_NOT_STARTED");
    storeDraft({});
    renderPopover(SURFACE, client);
    typeIntoEditor(composerEditorAt(0), "Needs attention");

    fireEvent.click(commentButton());

    await waitFor(() =>
      expect(within(commentButton()).getByTestId("spinner")).toBeDefined(),
    );
    expect(commentButton().hasAttribute("disabled")).toBe(true);
    expect(within(sendButton()).queryByTestId("spinner")).toBeNull();
  });
});

describe("the draft box's New bot", () => {
  async function openPicker(): Promise<void> {
    storeDraft({});
    renderPopover(SURFACE, null);
    typeIntoEditor(composerEditorAt(0), "make this bolder");
    openList();
    await screen.findByRole("menuitem", { name: "Chat one" });
  }

  it("moves the element and the text into the new-conversation modal and closes the box", async () => {
    recordNegotiatedHostManifest(SCOPE.hostId, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    await openPicker();

    pickRow(screen.getByRole("menuitem", { name: "New bot" }));

    await waitFor(() => {
      expect(onClosed).toHaveBeenCalledOnce();
    });
    expect(readNewConversationAnnotations(EPIC_ID)).toMatchObject([
      { comment: "make this bolder" },
    ]);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content?.content,
    ).toEqual([{ type: "paragraph" }]);
    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: EPIC_ID,
      tabId: SCOPE.viewTabId,
      placement: null,
      parentId: null,
      hostId: null,
    });
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    expect(attach).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
  });

  it.each([
    ["a host below the minor", { major: 1, minor: 4 }],
    ["a host that has not negotiated", null],
  ])("offers no New bot for %s", async (_name, version) => {
    if (version !== null)
      recordNegotiatedHostManifest(SCOPE.hostId, {
        "epic.createChat": version,
      });
    await openPicker();

    expect(screen.queryByRole("menuitem", { name: "New bot" })).toBeNull();
  });
});
