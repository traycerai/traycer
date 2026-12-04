import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useContext, type ComponentProps, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  CommentThreadWire,
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
  ListCommentThreadsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  EpicSessionHostClientContext,
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostClients,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useFrameCommentThreads } from "@/hooks/comments/use-frame-comment-threads";
import { commentThreadsQueryKey } from "@/hooks/comments/use-epic-comment-threads";
import { useAttachmentBlobSrc } from "@/lib/attachments/use-attachment-blob-src";
import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import { createAppQueryClient } from "@/lib/query-client";
import {
  useCommentThreadsStore,
  type DraftRange,
} from "@/stores/comments/comment-threads-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type {
  EpicStreamClientFactory,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { ThreadAnchor } from "@/editor-core/extensions/thread-anchor";
import {
  composerEditors,
  composerEditorAt,
  createDeferred,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { CanvasFrameEventsContext } from "@/components/canvas-artifact/canvas-surface-context";
import type { CanvasFrameEvents } from "@/components/canvas-artifact/canvas-frame";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";
import {
  disposeBridges,
  pendingSaves,
  realBridgeWithPages,
  SAVED,
  settleSave,
  textSelection,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { CollabTileBody } from "../collab-tile-body";

const fixture = vi.hoisted(() => ({
  editor: null as Editor | null,
  doc: null as Y.Doc | null,
  fragment: null as Y.XmlFragment | null,
  awareness: null as Awareness | null,
  editorElement: null as HTMLElement | null,
  staleClient: null as HostClient<HostRpcRegistry> | null,
  attachmentRequests: [] as Array<{ hostId: string | null; hash: string }>,
}));

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

vi.mock("../use-collab-tile-editor", () => ({
  useCollabTileEditor: () => fixture.editor,
}));
vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    EditorContent: (props: ComponentProps<typeof actual.EditorContent>) =>
      props.editor === fixture.editor ? (
        <ScopedBodyContent />
      ) : (
        <actual.EditorContent {...props} />
      ),
  };
});

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicArtifactFragment: () => fixture.fragment,
    useEpicArtifactBodyAwareness: () => fixture.awareness,
    useEpicArtifactBodyAvailability: () => "ready",
    useEpicArtifactBodySubscribeAnswered: () => true,
    useEpicSnapshotLoaded: () => true,
    useChildIdsOf: () => [],
    useEpicPermissionRole: () => "owner",
    useOpenEpicId: () => "epic-peer-routing",
    useEpicCommentsHaveNoUsableRoom: () => false,
    useEpicCommentRoomAvailability: () => ({ kind: "available" }),
  };
});

vi.mock("@/components/comments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/comments")>();
  return { ...actual, ThreadAnchorHoverPopover: () => null };
});
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));

vi.mock("@/editor-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/editor-core")>();
  return {
    ...actual,
    applyCommentDecorationSnapshot: () => undefined,
    ArtifactLinkPopover: () => null,
    ArtifactToolbar: () => null,
    deriveCollabUser: () => ({ name: "Guest", color: "#000" }),
    updateArtifactToolbarPosition: () => undefined,
  };
});
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/hooks/comments/use-lane-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-lane-comment-threads")
    >();
  return {
    ...actual,
    useEpicLaneCommentThreads: () => null,
    useEpicLaneCommentThreadsDroppedAt: () => null,
  };
});
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => fixture.staleClient,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : { ...mockLocalHostEntry, hostId, version: "test" },
}));
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/scroll/use-native-div-scroll-restoration", () => ({
  useNativeDivScrollRestoration: () => ({
    scrollContainerRef: () => undefined,
    onScroll: () => undefined,
  }),
}));
vi.mock("@/lib/comments/comment-editor-registry", () => ({
  registerCommentEditor: () => () => undefined,
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock("../use-artifact-doc-title-follow", () => ({
  useArtifactDocTitleFollow: () => undefined,
}));
vi.mock("../use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock("../artifact-quote/artifact-quote-popover", () => ({
  ArtifactQuotePopover: () => null,
}));
vi.mock("../artifact-quote/use-artifact-quote-surface", () => ({
  useArtifactQuoteSurface: () => ({
    isOpen: false,
    snapshot: null,
    action: null,
    actions: { quoteToChat: () => undefined, quoteToNewChat: () => undefined },
    dismiss: () => undefined,
  }),
}));
vi.mock("@/lib/epic-replica-reads", () => ({
  readHeldEpicAttachmentBytes: () => Promise.resolve(null),
  readEpicAttachmentBytes: () => Promise.resolve(null),
}));
vi.mock("@/components/canvas-artifact/use-artboard-edit", async () =>
  (
    await import("@/components/canvas-artifact/__tests__/canvas-edit-test-support")
  ).artboardEditModule(),
);
vi.mock("@/components/canvas-artifact/canvas-editing-overlay", () => ({
  CanvasEditingOverlay: () => null,
}));
vi.mock("@/components/canvas-artifact/canvas-clipboard-controls", () => ({
  CanvasClipboardBoundary: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/canvas-artifact/canvas-editing-panel", () => ({
  CanvasEditingPanel: () => null,
  CanvasElementEditingPanel: () => null,
}));
vi.mock("@/components/canvas-artifact/canvas-annotation-action", () => ({
  CanvasAnnotationAction: () => null,
  CanvasSelectionAction: () => null,
}));
vi.mock("@/components/canvas-artifact/canvas-properties-panel", () => ({
  CanvasPropertiesPanel: () => null,
}));
vi.mock("@/components/canvas-artifact/canvas-board-panel", () => ({
  CanvasBoardPanel: () => null,
}));
vi.mock("@/components/canvas-artifact/canvas-comments", () => ({
  CanvasCommentIndex: () => null,
  CanvasCommentPins: () => null,
  CanvasCommentPointPins: () => null,
  CanvasCommentsControl: () => null,
  CanvasWholeCommentPin: () => null,
}));

const EPIC_ID = "epic-peer-routing";
const ARTIFACT_ID = "spec-peer-routing";
const TILE_ID = "tile-peer-routing";
const HASH = "a".repeat(64);
const QUOTE = "quoted phrase";
const FRAME_TILE = "00000000-0000-4000-8000-000000000002";
const FRAME_ARTIFACT_ID = "html-peer-routing";
const FRAME_BOARD_PATH = "index.html";
const FRAME_TREE_PATH = "site";
const FRAME_SOURCE_HASH = "b".repeat(64);
const RELOADED_FRAME_SOURCE_HASH = "c".repeat(64);
const TEXT = `A ${QUOTE} stays here`;
const FROM = 3;
const TO = FROM + QUOTE.length;
const NODE: EpicNodeRef = {
  id: ARTIFACT_ID,
  type: "spec",
  name: "Notes",
  instanceId: "spec-instance",
  hostId: POOL_HOST_ID,
};

interface Endpoint {
  readonly client: HostClient<HostRpcRegistry>;
  readonly calls: Array<{ method: string; params: unknown }>;
}

interface EndpointBehavior {
  readonly listThreads?: (
    requestNumber: number,
  ) => ListCommentThreadsResponse | Promise<ListCommentThreadsResponse>;
  readonly createThread?: (
    request: CreateCommentThreadRequest,
  ) => CreateCommentThreadResponse | Promise<CreateCommentThreadResponse>;
}

function endpointWithBehavior(
  hostId: string,
  available: boolean,
  behavior: EndpointBehavior,
): Endpoint {
  const entry = { ...mockLocalHostEntry, hostId };
  const calls: Array<{ method: string; params: unknown }> = [];
  const handlers = {
    "epic.listCommentThreads": (params: unknown) => {
      calls.push({ method: "epic.listCommentThreads", params });
      if (!available) throw new Error("peer unavailable");
      const requestNumber = calls.filter(
        (call) => call.method === "epic.listCommentThreads",
      ).length;
      return behavior.listThreads?.(requestNumber) ?? { threads: [] };
    },
    "epic.createCommentThread": (params: CreateCommentThreadRequest) => {
      calls.push({ method: "epic.createCommentThread", params });
      if (!available) throw new Error("peer unavailable");
      return (
        behavior.createThread?.(params) ?? {
          threadId: `thread-${hostId}`,
        }
      );
    },
    "epic.listCollaborators": () => ({
      collaborators: [],
      collaboratorsAvailable: true,
    }),
    "epic.fetchArtifactAttachment": (params: { readonly hash: string }) => {
      fixture.attachmentRequests.push({ hostId, hash: params.hash });
      if (!available) throw new Error("peer unavailable");
      return {
        ok: true as const,
        bytesBase64: "AQID",
        mediaType: "image/png" as const,
      };
    },
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (candidate) => (candidate === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers,
    }),
  });
  const client = spine.createRequester(entry);
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-test",
    }),
  );
  return { client, calls };
}

function endpoint(hostId: string, available: boolean): Endpoint {
  return endpointWithBehavior(hostId, available, {});
}

function expectNoCommentCreateRpc(peer: Endpoint): void {
  expect(
    peer.calls.filter((call) => call.method === "epic.createCommentThread"),
  ).toHaveLength(0);
}

function threadWire(threadId: string): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: `comment-${threadId}`,
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: threadId }] },
          ],
        },
        createdAt: 1,
        updatedAt: null,
        author: { userId: "peer-test-user", fallbackHandle: null },
      },
    ],
    data: { createdByUserId: "peer-test-user", quotedText: "" },
  };
}

function makeEditor(text: string): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  fixture.editorElement = element;
  return new Editor({
    element,
    extensions: [StarterKit, ThreadAnchor],
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
  });
}

function markdownDraft(
  draftId: string,
  bodyDoc: Y.Doc,
): DraftRange & { readonly bodyDoc: Y.Doc } {
  return {
    draftId,
    tileId: TILE_ID,
    artifactId: ARTIFACT_ID,
    bodyDoc,
    from: FROM,
    to: TO,
    quotedText: QUOTE,
  };
}

function AttachmentReadProbe() {
  const state = useAttachmentBlobSrc(HASH, "image/png", null);
  return <span data-testid="attachment-state">{state.status}</span>;
}

function ScopedBodyContent() {
  return (
    <div data-testid="body-content">
      <AttachmentReadProbe />
    </div>
  );
}

function BodyProviders(props: {
  readonly handle: OpenEpicStoreHandle;
  readonly client: HostClient<HostRpcRegistry>;
  readonly boundHostId: string;
  readonly children: ReactNode;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={props.handle}>
        <EpicSessionHostClientContext.Provider value={props.client}>
          <TabHostContext.Provider value={props.boundHostId}>
            {props.children}
          </TabHostContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

const queryClient = createAppQueryClient();

function Body(props: {
  readonly handle: OpenEpicStoreHandle;
  readonly client: HostClient<HostRpcRegistry>;
  readonly boundHostId: string;
}) {
  return (
    <BodyProviders
      handle={props.handle}
      client={props.client}
      boundHostId={props.boundHostId}
    >
      <CollabTileBody
        node={{ ...NODE, hostId: props.boundHostId }}
        viewTabId="view-peer-routing"
        tileId={TILE_ID}
        testId="task-room-peer-comments"
        isActive
      />
    </BodyProviders>
  );
}

beforeEach(() => {
  fixture.doc = new Y.Doc();
  fixture.fragment = fixture.doc.getXmlFragment("body");
  fixture.awareness = new Awareness(fixture.doc);
  fixture.editor = makeEditor(TEXT);
  fixture.staleClient = endpoint("unavailable-stale-peer", false).client;
  fixture.attachmentRequests.length = 0;
  pendingSaves.length = 0;
  imageBlobCache.clear();
  queryClient.clear();
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useAuthStore.getState().setSignedIn(
    {
      userId: "peer-test-user",
      userName: "Peer Test",
      email: "peer@example.test",
    },
    { userId: "peer-test-user", username: "peer-test-user" },
    [],
  );
  recordNegotiatedHostManifest(POOL_HOST_ID, {
    "epic.createCommentThread": { major: 1, minor: 3 },
  });
  recordNegotiatedHostManifest("computer-peer", {
    "epic.createCommentThread": { major: 1, minor: 3 },
  });
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => "blob:peer-comment",
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  disposeBridges();
  fixture.editor?.destroy();
  fixture.editorElement?.remove();
  fixture.editorElement = null;
  fixture.doc?.destroy();
  fixture.editor = null;
  fixture.doc = null;
  fixture.fragment = null;
  fixture.awareness = null;
  fixture.staleClient = null;
  queryClient.clear();
  imageBlobCache.clear();
  useAuthStore.getState().setSignedOut();
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
  useAnchoredDraftStore.setState({ byEpicId: {} });
  resetNegotiatedManifests();
});

describe("task-room comment peer after a handover", () => {
  it.each([
    [POOL_HOST_ID, "computer-peer"],
    ["computer-peer", POOL_HOST_ID],
  ])(
    "keeps a typed Markdown draft and creates on %s → %s",
    async (from, to) => {
      const oldEndpoint = endpoint(from, true);
      const newEndpoint = endpoint(to, true);
      const staleEndpoint = endpoint(from, false);
      fixture.staleClient = staleEndpoint.client;
      const handle = openStoreForTest({
        epicId: EPIC_ID,
        userId: "peer-test-user",
        factories: {
          streamClientFactory: noopEpicStreamClientFactory,
          laneSelection: null,
        },
        writeCommand: null,
      });
      handle.store.setState({ installedArm: "lanes" });
      handleHostIds.set(handle, from);
      const firstEditor = fixture.editor;
      if (firstEditor === null || fixture.doc === null)
        throw new Error("editor missing");
      useCommentThreadsStore
        .getState()
        .setDraft(EPIC_ID, markdownDraft("handover-draft", fixture.doc));

      const view = render(
        <Body handle={handle} client={oldEndpoint.client} boundHostId={from} />,
      );
      try {
        await waitFor(() => {
          expect(
            oldEndpoint.calls.some(
              (call) => call.method === "epic.listCommentThreads",
            ),
          ).toBe(true);
        });
        typeIntoEditor(
          composerEditorAt(0),
          "Keep this draft across the handover",
        );
        view.unmount();

        firstEditor.destroy();
        fixture.editorElement?.remove();
        fixture.editor = makeEditor(TEXT);
        handleHostIds.set(handle, to);
        const replacement = render(
          <Body
            handle={handle}
            client={newEndpoint.client}
            boundHostId={from}
          />,
        );
        try {
          const restored = composerEditorAt(0);
          expect(restored.getText()).toBe(
            "Keep this draft across the handover",
          );
          await waitFor(() => {
            expect(
              newEndpoint.calls.some(
                (call) => call.method === "epic.listCommentThreads",
              ),
            ).toBe(true);
          });
          fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
          await waitFor(() => {
            expect(
              newEndpoint.calls.filter(
                (call) => call.method === "epic.createCommentThread",
              ),
            ).toHaveLength(1);
          });
          expect(
            oldEndpoint.calls.filter(
              (call) => call.method === "epic.createCommentThread",
            ),
          ).toHaveLength(0);
          expectNoCommentCreateRpc(staleEndpoint);
          const created = newEndpoint.calls.find(
            (call) => call.method === "epic.createCommentThread",
          );
          expect(created?.params).toMatchObject({
            epicId: EPIC_ID,
            artifactId: ARTIFACT_ID,
            quotedText: QUOTE,
          });
          await waitFor(() => {
            expect(fixture.editor?.state.doc.textBetween(FROM, TO, " ")).toBe(
              QUOTE,
            );
            expect(
              fixture.editor?.state.doc.rangeHasMark(
                FROM,
                TO,
                fixture.editor.schema.marks.threadAnchor,
              ),
            ).toBe(true);
          });
          await waitFor(() => {
            expect(fixture.attachmentRequests).toContainEqual({
              hostId: to,
              hash: HASH,
            });
          });
        } finally {
          replacement.unmount();
        }
      } finally {
        view.unmount();
        handle.dispose();
      }
    },
  );

  it.each([
    [POOL_HOST_ID, "computer-peer"],
    ["computer-peer", POOL_HOST_ID],
  ])(
    "keeps the mounted tile's list and create on the new peer for %s → %s",
    async (from, to) => {
      const oldEndpoint = endpoint(from, true);
      const newEndpoint = endpoint(to, true);
      const staleEndpoint = endpoint(from, false);
      fixture.staleClient = staleEndpoint.client;
      const handle = openStoreForTest({
        epicId: EPIC_ID,
        userId: "peer-test-user",
        factories: {
          streamClientFactory: noopEpicStreamClientFactory,
          laneSelection: null,
        },
        writeCommand: null,
      });
      handle.store.setState({ installedArm: "lanes" });
      handleHostIds.set(handle, from);
      if (fixture.doc === null) throw new Error("body document missing");
      useCommentThreadsStore
        .getState()
        .setDraft(EPIC_ID, markdownDraft(`mounted-${from}`, fixture.doc));
      const view = render(
        <Body handle={handle} client={oldEndpoint.client} boundHostId={from} />,
      );
      try {
        await waitFor(() => {
          expect(
            oldEndpoint.calls.some(
              (call) => call.method === "epic.listCommentThreads",
            ),
          ).toBe(true);
        });
        handleHostIds.set(handle, to);
        view.rerender(
          <Body
            handle={handle}
            client={newEndpoint.client}
            boundHostId={from}
          />,
        );
        await waitFor(() => {
          expect(
            newEndpoint.calls.some(
              (call) => call.method === "epic.listCommentThreads",
            ),
          ).toBe(true);
        });
        typeIntoEditor(composerEditorAt(0), "Comment from the retained tile");
        fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
        await waitFor(() => {
          expect(
            newEndpoint.calls.filter(
              (call) => call.method === "epic.createCommentThread",
            ),
          ).toHaveLength(1);
        });
        expect(fixture.staleClient.getActiveHostId()).toBe(from);
        expect(
          oldEndpoint.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(0);
        expectNoCommentCreateRpc(staleEndpoint);
        expect(
          newEndpoint.calls.find(
            (call) => call.method === "epic.createCommentThread",
          )?.params,
        ).toMatchObject({
          epicId: EPIC_ID,
          artifactId: ARTIFACT_ID,
          quotedText: QUOTE,
        });
      } finally {
        view.unmount();
        handle.dispose();
      }
    },
  );

  it("keeps a mismatched replacement draft hidden until a local edit retires it", async () => {
    const session = endpoint("computer-peer", true);
    fixture.staleClient = endpoint("computer-peer", false).client;
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: "peer-test-user",
      factories: {
        streamClientFactory: noopEpicStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    handle.store.setState({ installedArm: "lanes" });
    handleHostIds.set(handle, "computer-peer");
    if (fixture.doc === null) throw new Error("body document missing");
    useCommentThreadsStore
      .getState()
      .setDraft(EPIC_ID, markdownDraft("different-quote-draft", fixture.doc));
    const view = render(
      <Body
        handle={handle}
        client={session.client}
        boundHostId="computer-peer"
      />,
    );
    try {
      typeIntoEditor(composerEditorAt(0), "This must be discarded");
      view.unmount();
      fixture.editor?.destroy();
      fixture.editorElement?.remove();
      fixture.editor = makeEditor("A different phrase stays here");
      const replacement = render(
        <Body
          handle={handle}
          client={session.client}
          boundHostId="computer-peer"
        />,
      );
      try {
        await waitFor(() => {
          expect(composerEditors()).toHaveLength(0);
        });
        const hiddenDraft =
          useCommentThreadsStore.getState().draftByEpicId[EPIC_ID] ?? null;
        if (hiddenDraft === null)
          throw new Error("the replacement draft must remain stored");
        expect(hiddenDraft).toMatchObject({
          draftId: "different-quote-draft",
          from: FROM,
          to: TO,
          quotedText: QUOTE,
          composer: { dirty: true },
        });
        const composerContent = hiddenDraft.composer?.content;
        if (composerContent === null || composerContent === undefined)
          throw new Error("the replacement draft must retain its typed text");
        expect(JSON.stringify(composerContent)).toContain(
          "This must be discarded",
        );
        expect(screen.queryByRole("button", { name: /^Comment/ })).toBeNull();
        expect(
          session.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(0);
        act(() => {
          fixture.editor?.commands.insertContent(" local edit");
        });
        await waitFor(() => {
          expect(
            useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
          ).toBeNull();
        });
      } finally {
        replacement.unmount();
      }
    } finally {
      view.unmount();
      handle.dispose();
    }
  });
});

function FrameRouteProbe(props: {
  readonly onClient: (client: HostClient<HostRpcRegistry> | null) => void;
}) {
  const client = useEpicSessionHostClient();
  const threads = useFrameCommentThreads(EPIC_ID, FRAME_ARTIFACT_ID, "html");
  props.onClient(client);
  return (
    <div data-testid="frame-threads">
      {threads?.map((thread) => thread.threadId).join(",") || "none"}
    </div>
  );
}

function RenderFrameCommentDraft(props: {
  readonly onEvents?: (events: CanvasFrameEvents | null) => void;
}) {
  const events = useContext(CanvasFrameEventsContext);
  props.onEvents?.(events);
  return events?.renderCommentDraft?.() ?? null;
}

function FrameRouteSurface(props: {
  readonly onClient: (client: HostClient<HostRpcRegistry> | null) => void;
  readonly onEvents?: (events: CanvasFrameEvents | null) => void;
}) {
  return (
    <CanvasSelectionProvider
      epicId={EPIC_ID}
      artifactId={FRAME_ARTIFACT_ID}
      artifactTitle="Frame comments"
      artifactType="html"
      hostId="computer-peer"
      viewTabId="retained-frame"
    >
      <FrameRouteProbe onClient={props.onClient} />
      <RenderFrameCommentDraft onEvents={props.onEvents} />
    </CanvasSelectionProvider>
  );
}

function FrameSessionTree(props: {
  readonly handle: OpenEpicStoreHandle;
  readonly client: HostClient<HostRpcRegistry>;
  readonly onClient: (client: HostClient<HostRpcRegistry> | null) => void;
  readonly onEvents?: (events: CanvasFrameEvents | null) => void;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={props.handle}>
        <EpicSessionHostClientContext.Provider value={props.client}>
          <TabHostContext.Provider value="computer-peer">
            <FrameRouteSurface
              onClient={props.onClient}
              onEvents={props.onEvents}
            />
          </TabHostContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

function readyServedPage(bridge: SandboxBridgeHost): void {
  bridge.frameLoaded();
  bridge.receive({
    jsonrpc: "2.0",
    method: "traycer/notifications/document-ready",
    params: {
      nonce: "n",
      url: `traycer-sandbox://artifact-${FRAME_ARTIFACT_ID}/m/frame123/${FRAME_TREE_PATH}/${FRAME_BOARD_PATH}`,
      height: 100,
    },
  });
}

function registerFramedDocument(
  events: CanvasFrameEvents,
  bridge: SandboxBridgeHost,
  frame: HTMLIFrameElement,
  sourceHash: string,
): void {
  events.onFrame?.(FRAME_BOARD_PATH, frame);
  events.onBridge(FRAME_BOARD_PATH, bridge);
  events.onServedSource?.(FRAME_BOARD_PATH, sourceHash);
  readyServedPage(bridge);
  events.onStatus(FRAME_BOARD_PATH, "ready");
}

function requireFrameEvents(holder: {
  readonly current: CanvasFrameEvents | null;
}): CanvasFrameEvents {
  const events = holder.current;
  if (events === null) throw new Error("frame events missing");
  return events;
}

describe("framed comments use the published peer", () => {
  it("lists and creates framed comments through the session client", async () => {
    const session = endpoint(POOL_HOST_ID, true);
    fixture.staleClient = endpoint("computer-peer", false).client;
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: "peer-test-user",
      factories: {
        streamClientFactory: noopEpicStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    handle.store.setState({ installedArm: "lanes" });
    handleHostIds.set(handle, POOL_HOST_ID);
    vi.spyOn(crypto, "randomUUID").mockReturnValue(FRAME_TILE);
    const onClient = vi.fn();
    useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
      draftId: "frame-draft",
      tileId: FRAME_TILE,
      artifactId: FRAME_ARTIFACT_ID,
      artifactType: "html",
      anchor: { kind: "artifact" },
      quotedText: "",
      rect: { x: 0, y: 0, width: 20, height: 20 },
      selection: null,
      retargeted: false,
    });
    const view = render(
      <FrameSessionTree
        handle={handle}
        client={session.client}
        onClient={onClient}
      />,
    );
    try {
      typeIntoEditor(composerEditorAt(0), "A framed comment");
      fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
      await waitFor(() => {
        expect(
          session.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(1);
      });
      await waitFor(() => {
        expect(
          session.calls.some(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toBe(true);
      });
      expect(onClient).toHaveBeenCalledWith(session.client);
      expect(fixture.staleClient.getActiveHostId()).toBe("computer-peer");
      expect(
        session.calls.find((call) => call.method === "epic.createCommentThread")
          ?.params,
      ).toMatchObject({
        epicId: EPIC_ID,
        artifactId: FRAME_ARTIFACT_ID,
        artifactType: "html",
        quotedText: "",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "A framed comment" }],
            },
          ],
        },
      });
    } finally {
      view.unmount();
      handle.dispose();
    }
  });
});

describe("a framed create settling after a session handover", () => {
  function sessionHandle(
    hostId: string,
    client: HostClient<HostRpcRegistry>,
  ): OpenEpicStoreHandle {
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: "peer-test-user",
      factories: {
        streamClientFactory: noopEpicStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    handle.store.setState({ installedArm: "lanes" });
    handleHostIds.set(handle, hostId);
    handleHostClients.set(handle, client);
    return handle;
  }

  function seedDraft(): void {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(FRAME_TILE);
    useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
      draftId: "handover-frame-draft",
      tileId: FRAME_TILE,
      artifactId: FRAME_ARTIFACT_ID,
      artifactType: "html",
      anchor: { kind: "artifact" },
      quotedText: "",
      rect: { x: 0, y: 0, width: 20, height: 20 },
      selection: null,
      retargeted: false,
    });
  }

  function seedElementMarkerDraft(): void {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(FRAME_TILE);
    const selection: CanvasSelection = {
      ...textSelection(null, { marker: 23, tid: null }),
      artifactId: FRAME_ARTIFACT_ID,
      boardPath: FRAME_BOARD_PATH,
      servedSha256: FRAME_SOURCE_HASH,
    };
    useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
      draftId: "frame-marker-draft",
      tileId: FRAME_TILE,
      artifactId: FRAME_ARTIFACT_ID,
      artifactType: "html",
      anchor: {
        kind: "element",
        artboard: FRAME_BOARD_PATH,
        elementId: null,
        label: "Selected element",
      },
      quotedText: "Selected element",
      rect: { x: 0, y: 0, width: 20, height: 20 },
      selection,
      retargeted: false,
    });
  }

  function markerBridge(onNavigate: (path: string) => void): SandboxBridgeHost {
    return realBridgeWithPages({
      treePath: FRAME_TREE_PATH,
      onNavigate,
      onPageMissing: () => undefined,
      onPageUnreachable: () => undefined,
    });
  }

  it("keeps the unprepared anchor when the same iframe serves a new document", async () => {
    const writer = endpoint("computer-peer", true);
    const stale = endpoint("unavailable-stale-peer", false);
    fixture.staleClient = stale.client;
    const handle = sessionHandle("computer-peer", writer.client);
    const registry = getOpenEpicRegistry();
    registry.acquire(EPIC_ID, () => handle);
    seedElementMarkerDraft();
    const pageNavigations = vi.fn();
    const bridge = markerBridge(pageNavigations);
    const stampTid = vi.spyOn(bridge, "stampTid").mockResolvedValue(true);
    const frameEvents: { current: CanvasFrameEvents | null } = {
      current: null,
    };
    const onEvents = (events: CanvasFrameEvents | null): void => {
      frameEvents.current = events;
    };
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const view = render(
      <FrameSessionTree
        handle={handle}
        client={writer.client}
        onClient={() => undefined}
        onEvents={onEvents}
      />,
    );

    try {
      await waitFor(() => {
        expect(
          writer.calls.some(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toBe(true);
      });
      const initialEvents = requireFrameEvents(frameEvents);
      act(() => {
        registerFramedDocument(initialEvents, bridge, frame, FRAME_SOURCE_HASH);
      });
      const originalAnchor =
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.anchor;

      typeIntoEditor(composerEditorAt(0), "Prepare this marker");
      fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
      await waitFor(() => expect(pendingSaves).toHaveLength(1));

      const currentEvents = requireFrameEvents(frameEvents);
      act(() => {
        currentEvents.onServedSource?.(
          FRAME_BOARD_PATH,
          RELOADED_FRAME_SOURCE_HASH,
        );
        readyServedPage(bridge);
        currentEvents.onStatus(FRAME_BOARD_PATH, "ready");
      });
      expect(frame.isConnected).toBe(true);
      expect(pageNavigations).toHaveBeenCalledTimes(2);
      expect(pageNavigations).toHaveBeenLastCalledWith(FRAME_BOARD_PATH);

      await settleSave(0, SAVED);
      await waitFor(() => {
        const draft = useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
        const creates = writer.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        );
        expect(
          draft === undefined ||
            draft.submitting === false ||
            creates.length > 0,
        ).toBe(true);
      });
      expect(
        writer.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(0);
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.anchor).toBe(
        originalAnchor,
      );
      expect(stampTid).not.toHaveBeenCalled();
      expect(
        writer.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(0);
      expect(
        stale.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(0);
    } finally {
      view.unmount();
      frame.remove();
      handle.dispose();
      registry.disposeAll();
    }
  });

  it("vetoes marker submission after session and served document change in the same iframe", async () => {
    const original = endpoint("computer-peer", true);
    const successor = endpoint(POOL_HOST_ID, true);
    const stale = endpoint("unavailable-stale-peer", false);
    fixture.staleClient = stale.client;
    const outgoing = sessionHandle("computer-peer", original.client);
    const incoming = sessionHandle(POOL_HOST_ID, successor.client);
    const registry = getOpenEpicRegistry();
    registry.acquire(EPIC_ID, () => outgoing);
    seedElementMarkerDraft();
    const pageNavigations = vi.fn();
    const bridge = markerBridge(pageNavigations);
    const stampTid = vi.spyOn(bridge, "stampTid").mockResolvedValue(true);
    const frameEvents: { current: CanvasFrameEvents | null } = {
      current: null,
    };
    const onEvents = (events: CanvasFrameEvents | null): void => {
      frameEvents.current = events;
    };
    const onClient = vi.fn();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const view = render(
      <FrameSessionTree
        handle={outgoing}
        client={original.client}
        onClient={onClient}
        onEvents={onEvents}
      />,
    );

    try {
      await waitFor(() => {
        expect(
          original.calls.some(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toBe(true);
      });
      const initialEvents = requireFrameEvents(frameEvents);
      act(() => {
        registerFramedDocument(initialEvents, bridge, frame, FRAME_SOURCE_HASH);
      });
      const originalAnchor =
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.anchor;

      typeIntoEditor(composerEditorAt(0), "Prepare this marker");
      fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
      await waitFor(() => expect(pendingSaves).toHaveLength(1));

      expect(
        registry.replaceMounted(EPIC_ID, outgoing, incoming, {
          hostStamp: null,
          ownerIdentityKey: null,
          editsTransferredToReplacement: false,
          poolRecovery: true,
        }),
      ).toBe(true);
      view.rerender(
        <FrameSessionTree
          handle={incoming}
          client={successor.client}
          onClient={onClient}
          onEvents={onEvents}
        />,
      );
      await waitFor(() => {
        expect(
          successor.calls.some(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toBe(true);
        expect(onClient).toHaveBeenLastCalledWith(successor.client);
      });
      const successorEvents = requireFrameEvents(frameEvents);
      act(() => {
        successorEvents.onServedSource?.(
          FRAME_BOARD_PATH,
          RELOADED_FRAME_SOURCE_HASH,
        );
        readyServedPage(bridge);
        successorEvents.onStatus(FRAME_BOARD_PATH, "ready");
      });
      expect(frame.isConnected).toBe(true);
      expect(pageNavigations).toHaveBeenCalledTimes(2);
      expect(pageNavigations).toHaveBeenLastCalledWith(FRAME_BOARD_PATH);

      await settleSave(0, SAVED);
      await waitFor(() => {
        const draft = useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
        const creates = [stale, original, successor].flatMap((peer) =>
          peer.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        );
        expect(
          draft === undefined ||
            draft.submitting === false ||
            creates.length > 0,
        ).toBe(true);
      });
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.anchor).toBe(
        originalAnchor,
      );
      expect(stampTid).not.toHaveBeenCalled();
      for (const peer of [stale, original, successor])
        expect(
          peer.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(0);
    } finally {
      view.unmount();
      frame.remove();
      outgoing.dispose();
      incoming.dispose();
      registry.disposeAll();
    }
  });

  it("refreshes the exact successor thread only after the original create succeeds", async () => {
    const originalReply = createDeferred<CreateCommentThreadResponse>();
    const staleSuccessorRead = createDeferred<ListCommentThreadsResponse>();
    let committedThreads: readonly CommentThreadWire[] = [];
    const original = endpointWithBehavior("computer-peer", true, {
      createThread: () => originalReply.promise,
    });
    const successor = endpointWithBehavior(POOL_HOST_ID, true, {
      listThreads: (requestNumber) =>
        requestNumber === 1
          ? staleSuccessorRead.promise
          : { threads: [...committedThreads] },
    });
    const outgoing = sessionHandle("computer-peer", original.client);
    const incoming = sessionHandle(POOL_HOST_ID, successor.client);
    const registry = getOpenEpicRegistry();
    registry.acquire(EPIC_ID, () => outgoing);
    seedDraft();
    const onClient = vi.fn();
    const view = render(
      <FrameSessionTree
        handle={outgoing}
        client={original.client}
        onClient={onClient}
      />,
    );

    try {
      await waitFor(() => {
        expect(
          original.calls.some(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toBe(true);
      });
      typeIntoEditor(composerEditorAt(0), "Commit after handover");
      fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
      await waitFor(() => {
        expect(
          original.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(1);
      });

      expect(
        registry.replaceMounted(EPIC_ID, outgoing, incoming, {
          hostStamp: null,
          ownerIdentityKey: null,
          editsTransferredToReplacement: false,
          poolRecovery: true,
        }),
      ).toBe(true);
      view.rerender(
        <FrameSessionTree
          handle={incoming}
          client={successor.client}
          onClient={onClient}
        />,
      );
      await waitFor(() => {
        expect(
          successor.calls.filter(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toHaveLength(1);
      });
      await act(async () => {
        staleSuccessorRead.resolve({ threads: [] });
        await staleSuccessorRead.promise;
      });
      await waitFor(() => {
        expect(screen.getByTestId("frame-threads").textContent).toBe("none");
      });
      expect(
        original.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(1);
      expect(
        successor.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(0);

      committedThreads = [threadWire("thread-committed")];
      await act(async () => {
        originalReply.resolve({ threadId: "thread-committed" });
        await originalReply.promise;
      });
      const key = commentThreadsQueryKey(
        POOL_HOST_ID,
        {
          epicId: EPIC_ID,
          artifactType: "html",
          artifactId: FRAME_ARTIFACT_ID,
        },
        "peer-test-user",
      );
      await waitFor(() => {
        expect(queryClient.getQueryData(key)).toMatchObject({
          threads: [{ threadId: "thread-committed" }],
        });
        expect(screen.getByTestId("frame-threads").textContent).toBe(
          "thread-committed",
        );
        expect(
          successor.calls.filter(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toHaveLength(2);
      });
      expect(queryClient.getQueryData(key)).toMatchObject({
        threads: [{ threadId: "thread-committed" }],
      });
      expect(onClient).toHaveBeenLastCalledWith(successor.client);
      expect(
        original.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(1);
      expect(
        successor.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(0);

      view.unmount();
      await waitFor(() => {
        expect(
          original.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(1);
        expect(
          successor.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(0);
      });
    } finally {
      view.unmount();
      registry.disposeAll();
    }
  });

  it("does not refresh the successor after the original create is refused", async () => {
    const originalReply = createDeferred<CreateCommentThreadResponse>();
    const staleSuccessorRead = createDeferred<ListCommentThreadsResponse>();
    const original = endpointWithBehavior("computer-peer", true, {
      createThread: () => originalReply.promise,
    });
    const successor = endpointWithBehavior(POOL_HOST_ID, true, {
      listThreads: (requestNumber) =>
        requestNumber === 1 ? staleSuccessorRead.promise : { threads: [] },
    });
    const outgoing = sessionHandle("computer-peer", original.client);
    const incoming = sessionHandle(POOL_HOST_ID, successor.client);
    const registry = getOpenEpicRegistry();
    registry.acquire(EPIC_ID, () => outgoing);
    seedDraft();
    const view = render(
      <FrameSessionTree
        handle={outgoing}
        client={original.client}
        onClient={() => undefined}
      />,
    );

    try {
      await waitFor(() => {
        expect(
          original.calls.some(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toBe(true);
      });
      typeIntoEditor(composerEditorAt(0), "Keep this draft");
      fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
      await waitFor(() => {
        expect(
          original.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(1);
      });

      expect(
        registry.replaceMounted(EPIC_ID, outgoing, incoming, {
          hostStamp: null,
          ownerIdentityKey: null,
          editsTransferredToReplacement: false,
          poolRecovery: true,
        }),
      ).toBe(true);
      view.rerender(
        <FrameSessionTree
          handle={incoming}
          client={successor.client}
          onClient={() => undefined}
        />,
      );
      await waitFor(() => {
        expect(
          successor.calls.filter(
            (call) => call.method === "epic.listCommentThreads",
          ),
        ).toHaveLength(1);
      });
      await act(async () => {
        staleSuccessorRead.resolve({ threads: [] });
        await staleSuccessorRead.promise;
      });
      await waitFor(() => {
        expect(screen.getByTestId("frame-threads").textContent).toBe("none");
      });

      await act(async () => {
        originalReply.reject(new Error("host refused"));
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(screen.getByRole("alert").textContent).toBe("host refused");
      });
      expect(
        successor.calls.filter(
          (call) => call.method === "epic.listCommentThreads",
        ),
      ).toHaveLength(1);
      expect(
        original.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(1);
      expect(
        successor.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(0);

      view.unmount();
      expect(
        original.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(1);
      expect(
        successor.calls.filter(
          (call) => call.method === "epic.createCommentThread",
        ),
      ).toHaveLength(0);
    } finally {
      view.unmount();
      registry.disposeAll();
    }
  });
});
