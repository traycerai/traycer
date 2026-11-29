import {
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
import type { CreateCommentThreadRequest } from "@traycer/protocol/host/epic/unary-schemas";
import {
  EpicSessionHostClientContext,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useFrameCommentThreads } from "@/hooks/comments/use-frame-comment-threads";
import { ArtifactAttachmentScopeContext } from "@/lib/attachments/artifact-attachment-scope-context";
import { useArtifactAttachmentScopeValue } from "@/lib/attachments/use-artifact-attachment-scope-value";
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
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { ThreadAnchor } from "@/editor-core/extensions/thread-anchor";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { CanvasFrameEventsContext } from "@/components/canvas-artifact/canvas-surface-context";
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
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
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
vi.mock("@/components/canvas-artifact/use-artboard-edit", () => ({
  useArtboardEdit: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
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

function endpoint(hostId: string, available: boolean): Endpoint {
  const entry = { ...mockLocalHostEntry, hostId };
  const calls: Array<{ method: string; params: unknown }> = [];
  const handlers = available
    ? {
        "epic.listCommentThreads": (params: unknown) => {
          calls.push({ method: "epic.listCommentThreads", params });
          return { threads: [] };
        },
        "epic.createCommentThread": (params: CreateCommentThreadRequest) => {
          calls.push({ method: "epic.createCommentThread", params });
          return { threadId: `thread-${hostId}` };
        },
        "epic.listCollaborators": () => ({
          collaborators: [],
          collaboratorsAvailable: true,
        }),
        "epic.fetchArtifactAttachment": (params: { readonly hash: string }) => {
          fixture.attachmentRequests.push({ hostId, hash: params.hash });
          return {
            ok: true as const,
            bytesBase64: "AQID",
            mediaType: "image/png" as const,
          };
        },
      }
    : {};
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
            <ArtifactAttachmentProbe>{props.children}</ArtifactAttachmentProbe>
          </TabHostContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

const queryClient = createAppQueryClient();

function ArtifactAttachmentProbe(props: { readonly children: ReactNode }) {
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  const scope = useArtifactAttachmentScopeValue(
    EPIC_ID,
    ARTIFACT_ID,
    hostId,
    client,
  );
  return (
    <ArtifactAttachmentScopeContext.Provider value={scope}>
      {props.children}
    </ArtifactAttachmentScopeContext.Provider>
  );
}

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
      fixture.staleClient = endpoint(from, false).client;
      const handle = openStoreForTest({
        epicId: EPIC_ID,
        userId: "peer-test-user",
        factories: { streamClientFactory: () => null, laneSelection: null },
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
      fixture.staleClient = endpoint(from, false).client;
      const handle = openStoreForTest({
        epicId: EPIC_ID,
        userId: "peer-test-user",
        factories: { streamClientFactory: () => null, laneSelection: null },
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

  it("drops a Markdown draft when the replacement body has different text at its saved offsets", async () => {
    const session = endpoint("computer-peer", true);
    fixture.staleClient = endpoint("computer-peer", false).client;
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: "peer-test-user",
      factories: { streamClientFactory: () => null, laneSelection: null },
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
          expect(
            useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
          ).toBeNull();
        });
        expect(screen.queryByRole("button", { name: /^Comment/ })).toBeNull();
        expect(
          session.calls.filter(
            (call) => call.method === "epic.createCommentThread",
          ),
        ).toHaveLength(0);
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
  const threads = useFrameCommentThreads(EPIC_ID, "html-peer-routing", "html");
  props.onClient(client);
  return <div data-testid="frame-threads">{threads?.length ?? 0}</div>;
}

function RenderFrameCommentDraft() {
  const events = useContext(CanvasFrameEventsContext);
  return events?.renderCommentDraft?.() ?? null;
}

function FrameRouteSurface(props: {
  readonly onClient: (client: HostClient<HostRpcRegistry> | null) => void;
}) {
  return (
    <CanvasSelectionProvider
      epicId={EPIC_ID}
      artifactId="html-peer-routing"
      artifactTitle="Frame comments"
      artifactType="html"
      hostId="computer-peer"
      viewTabId="retained-frame"
    >
      <FrameRouteProbe onClient={props.onClient} />
      <RenderFrameCommentDraft />
    </CanvasSelectionProvider>
  );
}

describe("framed comments use the published peer", () => {
  it("lists and creates framed comments through the session client", async () => {
    const session = endpoint(POOL_HOST_ID, true);
    fixture.staleClient = endpoint("computer-peer", false).client;
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: "peer-test-user",
      factories: { streamClientFactory: () => null, laneSelection: null },
      writeCommand: null,
    });
    handle.store.setState({ installedArm: "lanes" });
    handleHostIds.set(handle, POOL_HOST_ID);
    vi.spyOn(crypto, "randomUUID").mockReturnValue("frame-tile");
    const onClient = vi.fn();
    useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
      draftId: "frame-draft",
      tileId: "frame-tile",
      artifactId: "html-peer-routing",
      artifactType: "html",
      anchor: { kind: "artifact" },
      quotedText: "",
      rect: { x: 0, y: 0, width: 20, height: 20 },
      selection: null,
      retargeted: false,
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          <EpicSessionHostClientContext.Provider value={session.client}>
            <TabHostContext.Provider value="computer-peer">
              <FrameRouteSurface onClient={onClient} />
            </TabHostContext.Provider>
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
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
        artifactId: "html-peer-routing",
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
