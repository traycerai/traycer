import { Editor } from "@tiptap/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { createStore } from "zustand/vanilla";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { CommentThreadCard } from "@/components/comments/comment-thread-card";
import {
  clearCommentEditorRegistryForTests,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import {
  registerShownSurface,
  showTiles,
} from "@/lib/comments/__tests__/comment-tile-test-support";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { NO_INDEX_WRITES } from "@/stores/epics/artifact-index/index-write-overlay";
import { EMPTY_TREE_SLICE } from "@/stores/epics/open-epic/types";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { AUTOMATIC_BODY_EDIT_META } from "@/editor-core/automatic-body-edit";
import { scanThreadAnchorsFromDoc } from "@/lib/comments/comment-filter-utils";
import {
  useAnchorPositionsStore,
  useArtifactAnchorPositions,
} from "@/stores/comments/anchor-positions-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { pendingDraft } from "@/lib/comments/__tests__/pending-comment-test-support";
import { useCollabTileEditor } from "../use-collab-tile-editor";
import {
  useRepairCommentHighlights,
  type StaleCommentRead,
} from "../use-repair-comment-highlights";
import { CollabTileBody } from "../collab-tile-body";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type OpenEpicState,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { appLogger } from "@/lib/logger";
import { seedArtifactTitleHeading } from "../artifact-editor-seed";

type BodyStoreState = Pick<
  OpenEpicState,
  | "accessLost"
  | "epicDeleted"
  | "artifacts"
  | "deletedArtifacts"
  | "artifactRooms"
  | "isArtifactBodyReconnecting"
  | "tree"
  | "indexWrites"
> &
  // What a press on a mark asks of the task before it opens the thread.
  Partial<
    Pick<
      OpenEpicState,
      "hostTransportStatus" | "permissionRole" | "getArtifactBodyAvailability"
    >
  >;

function createBodyStore() {
  return createStore<BodyStoreState>(() => ({
    accessLost: false,
    epicDeleted: null,
    artifacts: { byId: {}, allIds: [] },
    deletedArtifacts: { byId: {}, allIds: [] },
    artifactRooms: { stateByArtifactId: {}, bodySyncingByArtifactId: {} },
    isArtifactBodyReconnecting: () => false,
    tree: EMPTY_TREE_SLICE,
    indexWrites: NO_INDEX_WRITES,
  }));
}

interface BodyThreadQueryReadResult {
  readonly data:
    | {
        readonly threads: readonly CommentThreadWire[];
        readonly requestedAt: number;
      }
    | undefined;
  readonly dataUpdatedAt: number;
  readonly isSuccess: boolean;
  readonly isStale: boolean;
  readonly isPlaceholderData: boolean;
}

interface BodyThreadQueryState {
  readonly data: BodyThreadQueryReadResult["data"];
  readonly dataUpdatedAt: number;
  readonly isSuccess: boolean;
  readonly isStale: boolean;
  readonly isPlaceholderData: boolean;
  readonly refetch: StaleCommentRead["refetch"];
}

interface PendingCommentRead {
  readonly promise: Promise<BodyThreadQueryReadResult>;
  readonly resolve: (result: BodyThreadQueryReadResult) => void;
}

function createDeferredCommentRefetch() {
  const pending: PendingCommentRead[] = [];
  const refetch = vi.fn((_options: { readonly cancelRefetch: false }) => {
    let resolveRead = (_result: BodyThreadQueryReadResult): void => {
      throw new Error("comment read promise was not initialized");
    };
    const promise = new Promise<BodyThreadQueryReadResult>((resolve) => {
      resolveRead = resolve;
    });
    pending.push({ promise, resolve: resolveRead });
    return promise;
  });
  return { pending, refetch };
}

const bodyFixture = vi.hoisted(() => ({
  fragment: null as import("yjs").XmlFragment | null,
  awareness: null as import("y-protocols/awareness").Awareness | null,
  threads: null as CommentThreadWire[] | null,
  syncing: false,
  store: null as import("zustand/vanilla").StoreApi<BodyStoreState> | null,
  editor: null as import("@tiptap/core").Editor | null,
  residentStore: null as OpenEpicStoreHandle | null,
  laneDroppedAt: null as number | null,
  /** Draws the comment highlights, which the repair cases leave out. */
  decorated: false,
  queryHash: "comment-query-default",
  query: {
    data: undefined as BodyThreadQueryState["data"],
    dataUpdatedAt: 0,
    isSuccess: false,
    isStale: true,
    isPlaceholderData: true,
    refetch: () =>
      Promise.resolve({
        data: undefined,
        dataUpdatedAt: 0,
        isSuccess: false,
        isStale: true,
        isPlaceholderData: true,
      }),
  } as BodyThreadQueryState,
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQueryEntryHash: () => bodyFixture.queryHash,
  };
});

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useChildIdsOf: () => [],
    useEpicArtifactBodyAvailability: () => "ready",
    useEpicArtifactBodyAwareness: () => bodyFixture.awareness,
    useEpicArtifactBodySubscribeAnswered: () => true,
    useEpicArtifactBodySyncing: () => bodyFixture.syncing,
    useEpicArtifactFragment: () => bodyFixture.fragment,
    useEpicCommentsHaveNoUsableRoom: () => false,
    useEpicPermissionRole: () => "owner",
    useEpicShown: () => true,
    useOpenEpicId: () => EPIC_ID,
  };
});
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => bodyFixture.residentStore,
  useOpenEpicHandle: () =>
    bodyFixture.residentStore ?? { store: bodyFixture.store, epicId: EPIC_ID },
}));
vi.mock("@/hooks/comments/use-lane-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-lane-comment-threads")
    >();
  return {
    ...actual,
    useEpicLaneCommentThreads: () => bodyFixture.threads,
    useEpicLaneCommentThreadsDroppedAt: () => bodyFixture.laneDroppedAt,
  };
});
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => bodyFixture.query,
  };
});
// The hover popover is real: it hears a press on a mark in the text.
vi.mock("@/components/comments", async () => {
  const { ThreadAnchorHoverPopover } =
    await import("@/components/comments/thread-anchor-hover-popover");
  return { FloatingDraftPopover: () => null, ThreadAnchorHoverPopover };
});
vi.mock("@/components/layout/shell/mobile-drawer-history-gate", () => ({
  MobileDrawerVisibleTilePaintReporter: () => null,
}));
vi.mock("@/components/sync/syncing-sweep-bar", () => ({
  SyncingSweepBar: () => null,
}));
vi.mock("@/editor-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/editor-core")>();
  return {
    ...actual,
    applyCommentDecorationSnapshot: (
      ...args: Parameters<typeof actual.applyCommentDecorationSnapshot>
    ) => {
      if (bodyFixture.decorated) actual.applyCommentDecorationSnapshot(...args);
    },
    ArtifactLinkPopover: () => null,
    ArtifactToolbar: () => null,
    updateArtifactToolbarPosition: () => undefined,
  };
});
vi.mock("@/components/epic-canvas/renderers/artifact-child-index", () => ({
  ArtifactChildIndex: () => null,
}));
vi.mock("@/hooks/host/use-load-deadline", () => ({
  useLoadDeadline: () => false,
}));
vi.mock("@/lib/layout-overrides", () => ({
  useArrangementValue: () => undefined,
  useReadingWidthStyle: () => ({ className: "", maxWidth: "100%" }),
  useRegionShown: () => false,
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("@/hooks/host/use-tab-host-client", async () => {
  const { use } = await import("react");
  const { EpicSessionHostClientContext: sessionClient } =
    await import("@/lib/registries/epic-session-registry");
  return { useTabHostClient: () => use(sessionClient) };
});
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/scroll/use-native-div-scroll-restoration", () => ({
  useNativeDivScrollRestoration: () => ({
    scrollContainerRef: () => undefined,
    onScroll: () => undefined,
  }),
}));
vi.mock("@/lib/comments/comment-editor-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/comments/comment-editor-registry")
    >();
  return {
    ...actual,
    registerCommentEditor: (
      args: Parameters<typeof actual.registerCommentEditor>[0],
    ) => {
      bodyFixture.editor = args.editor ?? null;
      const unregister = actual.registerCommentEditor(args);
      return () => {
        bodyFixture.editor = null;
        unregister();
      };
    },
  };
});
vi.mock("@/lib/comments/start-comment-draft", () => ({
  startCommentDraft: () => ({ started: false }),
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
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

vi.mock("@/hooks/comments/use-comment-thread-mutations", () => ({
  useDeleteCommentForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useDeleteCommentThreadForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useEditCommentForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useReplyToCommentThreadForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useSetCommentThreadResolvedForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
}));

const EPIC_ID = "epic-repair-highlight";
const ARTIFACT_ID = "artifact-repair-highlight";
const USER = deriveCollabUser({
  userName: "Tester",
  email: "tester@example.invalid",
});
const QUOTE = "a saved comment quote with enough length";
const NODE: EpicNodeRef = {
  id: ARTIFACT_ID,
  instanceId: "instance-repair-highlight",
  type: "spec",
  name: "Spec",
  hostId: "host-repair-highlight",
};

interface CollaborationDocument {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
}

function makeDocument(paragraphs: readonly string[]): CollaborationDocument {
  return makeDocumentWithFragment(paragraphs, "default");
}

function makeDocumentWithCodeBlock(
  paragraphText: string,
  codeText: string,
): CollaborationDocument {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const fragment = doc.getXmlFragment("default");
  const seeder = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user: USER,
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  });
  seeder.commands.setContent({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: paragraphText }],
      },
      {
        type: "codeBlock",
        content: [{ type: "text", text: codeText }],
      },
    ],
  });
  seeder.destroy();
  return { doc, awareness };
}

function makeDocumentWithFragment(
  paragraphs: readonly string[],
  fragmentName: string,
): CollaborationDocument {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const fragment = doc.getXmlFragment(fragmentName);
  const seeder = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user: USER,
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  });
  seeder.commands.setContent({
    type: "doc",
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  });
  seeder.destroy();
  return { doc, awareness };
}

function makeMermaidDocument(quote: string): CollaborationDocument {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const fragment = doc.getXmlFragment("default");
  const seeder = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user: USER,
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  });
  seeder.commands.setContent({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: quote }] },
      { type: "mermaidBlock", attrs: { code: "" } },
    ],
  });
  seeder.destroy();
  return { doc, awareness };
}

function seedThreadAnchor(
  collaboration: CollaborationDocument,
  threadId: string,
  from: number,
  to: number,
): void {
  const fragment = collaboration.doc.getXmlFragment("default");
  const seeder = new Editor({
    extensions: buildArtifactExtensions({
      doc: collaboration.doc,
      fragment,
      awareness: collaboration.awareness,
      user: USER,
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  });
  seeder.view.dispatch(
    seeder.state.tr.addMark(
      from,
      to,
      seeder.schema.marks.threadAnchor.create({ threadId }),
    ),
  );
  seeder.destroy();
}

function appendUserText(editor: Editor, text: string): void {
  editor.commands.insertContentAt(editor.state.doc.content.size - 1, text);
}

function makeRemoteTextUpdate(collaboration: CollaborationDocument): {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  readonly update: Uint8Array;
} {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(collaboration.doc));
  const awareness = new Awareness(doc);
  const fragment = doc.getXmlFragment("default");
  const editor = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user: USER,
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  });
  appendUserText(editor, " remote");
  editor.destroy();
  return { doc, awareness, update: Y.encodeStateAsUpdate(doc) };
}

interface ResidentStoreFixture {
  readonly handle: OpenEpicStoreHandle;
  readonly fragment: Y.XmlFragment;
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  readonly pendingBodyUpdateCallIds: number[];
  respondBodyUpdateDropped(): void;
  dispose(): void;
}

async function openResidentStore(
  initialUpdate: Uint8Array,
): Promise<ResidentStoreFixture> {
  const pair = createFakeBridgePair("sync");
  const docGuid = `guid-${ARTIFACT_ID}`;
  const attachment = "comment-repair-attachment";
  const pendingBodyUpdateCallIds: number[] = [];
  const unsubscribe = pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    const { callId, call } = message;
    if (call.kind === "body/materialize") {
      pair.worker.post(
        {
          frame: "result",
          callId,
          result: {
            outcome: "ok",
            value: {
              docKey: call.request.artifactId,
              update: initialUpdate,
              docGuid,
              hold: "comment-repair-hold",
              attachment,
              seedMode: "full",
              hostStateVector: null,
              awarenessFrames: [],
            },
          },
        },
        [],
      );
    } else if (call.kind === "body/update") {
      pendingBodyUpdateCallIds.push(callId);
    }
  });
  const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
  const binding: EpicRuntimeBinding = {
    port: main,
    command: () => undefined,
    awarenessOut: () => undefined,
    currentUser: () => undefined,
    detach: () => undefined,
    dispose: () => undefined,
  };
  const handle = createOpenEpicStore({
    epicId: EPIC_ID,
    userId: null,
    hostId: "test-host",
    onWakeTransport: () => undefined,
    runtime: binding,
    accounting: createProcessBackedAccountingPort({
      hostId: "test-host",
      epicId: EPIC_ID,
      environment: createRendererRuntimeEnvironment(),
    }),
  });
  handle.projection.apply(
    {
      installedArm: "lanes",
      permissionRole: "owner",
      artifactRooms: {
        stateByArtifactId: { [ARTIFACT_ID]: "ready" },
        bodySyncingByArtifactId: {},
        docGuidByArtifactId: { [ARTIFACT_ID]: docGuid },
        attachmentByArtifactId: { [ARTIFACT_ID]: attachment },
      },
    },
    1,
  );
  const lease = handle.store
    .getState()
    .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
  await lease.resident;
  const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
  if (fragment === null || fragment.doc === null) {
    throw new Error("resident artifact body did not become available");
  }
  const doc = fragment.doc;
  const awareness = new Awareness(doc);

  return {
    handle,
    fragment,
    doc,
    awareness,
    pendingBodyUpdateCallIds,
    respondBodyUpdateDropped(): void {
      const callId = pendingBodyUpdateCallIds.shift();
      if (callId === undefined)
        throw new Error("no body/update call is pending");
      pair.worker.post(
        {
          frame: "result",
          callId,
          result: {
            outcome: "ok",
            value: {
              outcome: { kind: "dropped", reason: "not applied" },
              admission: { kind: "refused" },
            },
          },
        },
        [],
      );
    },
    dispose(): void {
      awareness.destroy();
      lease.release();
      handle.dispose();
      main.dispose();
      unsubscribe();
    },
  };
}

function thread(
  quotedText: string,
  resolved: boolean,
  threadId: string,
): CommentThreadWire {
  return {
    threadId,
    resolved,
    createdAt: 1,
    comments: [],
    data: { createdByUserId: "user-placeholder", quotedText },
  };
}

function mountEditor(
  collaboration: CollaborationDocument,
  editable: boolean,
  threads: readonly CommentThreadWire[] | null,
  repair: boolean,
) {
  return renderHook(() => {
    const editor = useCollabTileEditor({
      ...collaboration,
      fragment: collaboration.doc.getXmlFragment("default"),
      editable,
      user: USER,
      onCommentShortcut: null,
      anchorScope: { epicId: EPIC_ID, artifactId: ARTIFACT_ID },
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    });
    useRepairCommentHighlights({
      editor,
      fragment: collaboration.doc.getXmlFragment("default"),
      threads: repair ? threads : null,
      editable,
    });
    return editor;
  });
}

function StoredThreadCard({ item }: { readonly item: CommentThreadWire }) {
  const anchors = useArtifactAnchorPositions(EPIC_ID, ARTIFACT_ID);
  return (
    <CommentThreadCard
      epicId={EPIC_ID}
      hostClient={null}
      artifactType="spec"
      artifactId={ARTIFACT_ID}
      thread={item}
      pinNumber={null}
      currentUserId={null}
      canModerate={false}
      isExpanded={false}
      hasAnchor={anchors.positions.has(item.threadId)}
      onExpandedChange={() => undefined}
      onActivateAnchor={() => undefined}
    />
  );
}

function renderRepairTile(tileId: string) {
  return render(
    <CollabTileBody
      node={NODE}
      viewTabId={tileId}
      tileId={tileId}
      isActive
      testId={tileId}
    />,
  );
}

function markedRanges(
  editor: Editor,
  threadId: string,
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  editor.state.doc.descendants((node, position) => {
    if (
      node.isText &&
      node.marks.some(
        (mark) =>
          mark.type.name === "threadAnchor" && mark.attrs.threadId === threadId,
      )
    ) {
      ranges.push([position, position + node.nodeSize]);
    }
  });
  return ranges;
}

function mermaidCode(editor: Editor): string | undefined {
  let code: string | undefined;
  editor.state.doc.descendants((node) => {
    if (
      node.type.name === "mermaidBlock" &&
      typeof node.attrs.code === "string"
    ) {
      code = node.attrs.code;
    }
  });
  return code;
}

afterEach(() => {
  cleanup();
  bodyFixture.syncing = false;
  bodyFixture.laneDroppedAt = null;
  bodyFixture.decorated = false;
  usePendingCommentStore.getState().clear();
  bodyFixture.query = {
    data: undefined,
    dataUpdatedAt: 0,
    isSuccess: false,
    isStale: true,
    isPlaceholderData: true,
    refetch: () =>
      Promise.resolve({
        data: undefined,
        dataUpdatedAt: 0,
        isSuccess: false,
        isStale: true,
        isPlaceholderData: true,
      }),
  };
  useAnchorPositionsStore.getState().clearForArtifact(EPIC_ID, ARTIFACT_ID);
});

describe("repairing saved comment highlights", () => {
  it("resumes comment highlight repair after the body catches up", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([`before ${QUOTE} after`]);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = [item];
    bodyFixture.syncing = true;
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    const tile = (active: boolean) => (
      <CollabTileBody
        node={NODE}
        viewTabId="view-sync-repair"
        tileId="tile-sync-repair"
        isActive={active}
        testId="sync-repair"
      />
    );
    const body = render(tile(true));
    try {
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, " while-syncing"));
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      bodyFixture.syncing = false;
      body.rerender(tile(true));
      act(() => appendUserText(editor, " after-sync"));
      await waitFor(() =>
        expect(screen.queryByText("Anchor missing")).toBeNull(),
      );
    } finally {
      body.unmount();
      card.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("repairs only after an own text edit, then leaves the mark through undo", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([`before ${QUOTE} after`]);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = [item];
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;

    try {
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      const body = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-repair-highlight"
          tileId="tile-repair-highlight"
          isActive
          testId="collab-repair-highlight"
        />,
      );
      unmountBody = body.unmount;

      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => {
        editor.commands.setTextSelection({ from: 1, to: 2 });
      });
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => {
        editor.view.dispatch(
          editor.state.tr
            .insertText(" ignored", editor.state.doc.content.size - 1)
            .setMeta("addToHistory", false),
        );
      });
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => {
        editor.view.dispatch(
          editor.state.tr
            .insertText(" automatic", editor.state.doc.content.size - 1)
            .setMeta(AUTOMATIC_BODY_EDIT_META, true),
        );
      });
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      const remote = makeRemoteTextUpdate(collaboration);
      try {
        act(() => Y.applyUpdate(collaboration.doc, remote.update));
        await waitFor(() => expect(editor.getText()).toContain("remote"));
      } finally {
        remote.awareness.destroy();
        remote.doc.destroy();
      }
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => appendUserText(editor, "!"));
      await waitFor(() => {
        expect(screen.queryByText("Anchor missing")).toBeNull();
      });
      expect(
        useAnchorPositionsStore
          .getState()
          .mapByKey[`${EPIC_ID}::${ARTIFACT_ID}`]?.positions.get(item.threadId),
      ).toBe(8);
      act(() => {
        expect(editor.commands.undo()).toBe(true);
      });
      expect(screen.queryByText("Anchor missing")).toBeNull();
      expect(editor.getText()).not.toContain("!");
      expect(markedRanges(editor, item.threadId)).toHaveLength(1);
    } finally {
      unmountBody?.();
      card.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("ignores empty Mermaid initialization until a person edits the body", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeMermaidDocument(QUOTE);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = [item];
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    const queryClient = new QueryClient();
    let unmountBody: (() => void) | undefined;
    vi.useFakeTimers();

    try {
      const body = render(
        <QueryClientProvider client={queryClient}>
          <CollabTileBody
            node={NODE}
            viewTabId="view-mermaid-auto-edit"
            tileId="tile-mermaid-auto-edit"
            isActive
            testId="collab-mermaid-auto-edit"
          />
        </QueryClientProvider>,
      );
      unmountBody = body.unmount;
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(mermaidCode(editor)).toBe("graph TD\n  A --> B");
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => {
        editor.commands.insertContentAt(1 + QUOTE.length, "!");
      });
      expect(screen.queryByText("Anchor missing")).toBeNull();
      expect(markedRanges(editor, item.threadId)).toHaveLength(1);
    } finally {
      unmountBody?.();
      card.unmount();
      queryClient.clear();
      vi.useRealTimers();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("waits for late lane threads after a cold editor opens with an empty list", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([`before ${QUOTE} after`]);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = [];
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;

    try {
      const body = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-cold-repair-highlight"
          tileId="tile-cold-repair-highlight"
          isActive
          testId="collab-cold-repair-highlight"
        />,
      );
      unmountBody = body.unmount;
      expect(screen.getByTestId("collab-cold-repair-highlight")).toBeTruthy();
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, " before-threads"));
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      bodyFixture.threads = [item];
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="view-cold-repair-highlight"
          tileId="tile-cold-repair-highlight"
          isActive
          testId="collab-cold-repair-highlight"
        />,
      );

      expect(screen.getByText("Anchor missing")).toBeTruthy();
      act(() => appendUserText(editor, " after-threads"));
      await waitFor(() =>
        expect(screen.queryByText("Anchor missing")).toBeNull(),
      );
      expect(
        useAnchorPositionsStore
          .getState()
          .mapByKey[`${EPIC_ID}::${ARTIFACT_ID}`]?.positions.get(item.threadId),
      ).toBe(8);
    } finally {
      unmountBody?.();
      card.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("repairs a newly eligible thread after an older nonempty lane list", async () => {
    const olderItem = thread("quote from an older thread", false, "thread-old");
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([`before ${QUOTE} after`]);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = [olderItem];
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;

    try {
      const body = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-older-lane-repair"
          tileId="tile-older-lane-repair"
          isActive
          testId="collab-older-lane-repair"
        />,
      );
      unmountBody = body.unmount;
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => appendUserText(editor, " first edit"));
      expect(markedRanges(editor, item.threadId)).toHaveLength(0);
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      bodyFixture.threads = [olderItem, item];
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="view-older-lane-repair"
          tileId="tile-older-lane-repair"
          isActive
          testId="collab-older-lane-repair"
        />,
      );
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => appendUserText(editor, " second edit"));
      await waitFor(() =>
        expect(screen.queryByText("Anchor missing")).toBeNull(),
      );
      expect(markedRanges(editor, item.threadId)).toHaveLength(1);
    } finally {
      unmountBody?.();
      card.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("refreshes an empty stale poll only after an edit and retries a failed read", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([`before ${QUOTE} after`]);
    const deferredReads = createDeferredCommentRefetch();
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = null;
    bodyFixture.laneDroppedAt = 1;
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;

    try {
      const body = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-stale-poll-repair"
          tileId="tile-stale-poll-repair"
          isActive
          testId="collab-stale-poll-repair"
        />,
      );
      unmountBody = body.unmount;
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      bodyFixture.query = {
        data: undefined,
        dataUpdatedAt: 0,
        isSuccess: false,
        isStale: true,
        isPlaceholderData: true,
        refetch: deferredReads.refetch,
      };
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="view-stale-poll-repair"
          tileId="tile-stale-poll-repair"
          isActive
          testId="collab-stale-poll-repair"
        />,
      );
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      expect(deferredReads.refetch).not.toHaveBeenCalled();

      bodyFixture.query = {
        data: { threads: [], requestedAt: 2 },
        dataUpdatedAt: 2,
        isSuccess: true,
        isStale: true,
        isPlaceholderData: false,
        refetch: deferredReads.refetch,
      };
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="view-stale-poll-repair"
          tileId="tile-stale-poll-repair"
          isActive
          testId="collab-stale-poll-repair"
        />,
      );
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      expect(deferredReads.refetch).not.toHaveBeenCalled();

      act(() => appendUserText(editor, " first edit"));
      expect(deferredReads.refetch).toHaveBeenCalledOnce();
      expect(deferredReads.refetch).toHaveBeenCalledWith({
        cancelRefetch: false,
      });
      act(() => appendUserText(editor, " repeated edit"));
      expect(deferredReads.refetch).toHaveBeenCalledOnce();
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      const failRead = deferredReads.pending[0];
      await act(async () => {
        failRead.resolve({
          data: undefined,
          dataUpdatedAt: 2,
          isSuccess: false,
          isStale: true,
          isPlaceholderData: false,
        });
        await failRead.promise;
      });
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => appendUserText(editor, " retry edit"));
      expect(deferredReads.refetch).toHaveBeenCalledTimes(2);
      expect(deferredReads.refetch).toHaveBeenLastCalledWith({
        cancelRefetch: false,
      });
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      const successfulRead = deferredReads.pending[1];
      bodyFixture.query = {
        data: { threads: [item], requestedAt: 3 },
        dataUpdatedAt: 3,
        isSuccess: true,
        isStale: false,
        isPlaceholderData: false,
        refetch: deferredReads.refetch,
      };
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="view-stale-poll-repair"
          tileId="tile-stale-poll-repair"
          isActive
          testId="collab-stale-poll-repair"
        />,
      );
      await act(async () => {
        successfulRead.resolve({
          data: { threads: [item], requestedAt: 3 },
          dataUpdatedAt: 3,
          isSuccess: true,
          isStale: false,
          isPlaceholderData: false,
        });
        await successfulRead.promise;
      });
      await waitFor(() =>
        expect(screen.queryByText("Anchor missing")).toBeNull(),
      );
      expect(markedRanges(editor, item.threadId)).toHaveLength(1);
      expect(deferredReads.refetch).toHaveBeenCalledTimes(2);
    } finally {
      unmountBody?.();
      card.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("does not write when a fresh idle query publication adds a thread", () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([QUOTE]);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = null;
    bodyFixture.laneDroppedAt = 1;
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;
    const updates: Uint8Array[] = [];
    const recordUpdate = (update: Uint8Array) => updates.push(update);

    try {
      const body = renderRepairTile("tile-idle-query-publication");
      unmountBody = body.unmount;
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      collaboration.doc.on("update", recordUpdate);

      bodyFixture.query = {
        data: { threads: [item], requestedAt: 2 },
        dataUpdatedAt: 2,
        isSuccess: true,
        isStale: false,
        isPlaceholderData: false,
        refetch: bodyFixture.query.refetch,
      };
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="tile-idle-query-publication"
          tileId="tile-idle-query-publication"
          isActive
          testId="tile-idle-query-publication"
        />,
      );

      expect(screen.getByText("Anchor missing")).toBeTruthy();
      expect(markedRanges(editor, item.threadId)).toHaveLength(0);
      expect(updates).toHaveLength(0);
    } finally {
      unmountBody?.();
      card.unmount();
      collaboration.doc.off("update", recordUpdate);
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("uses the recovered lane list after a stale unresolved poll completes", async () => {
    const staleItem = thread(QUOTE, false, "thread-stale");
    const liveItem = thread("a newly live comment quote", false, "thread-live");
    const collaboration = makeDocument([
      `${QUOTE} and a newly live comment quote`,
    ]);
    const deferredReads = createDeferredCommentRefetch();
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = null;
    bodyFixture.laneDroppedAt = 1;
    bodyFixture.store = createBodyStore();
    bodyFixture.query = {
      data: { threads: [staleItem], requestedAt: 2 },
      dataUpdatedAt: 2,
      isSuccess: true,
      isStale: true,
      isPlaceholderData: false,
      refetch: deferredReads.refetch,
    };
    const staleCard = render(<StoredThreadCard item={staleItem} />);
    const liveCard = render(<StoredThreadCard item={liveItem} />);
    let unmountBody: (() => void) | undefined;

    try {
      const body = renderRepairTile("tile-recovered-lane-authority");
      unmountBody = body.unmount;
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(screen.getAllByText("Anchor missing")).toHaveLength(2);

      act(() => appendUserText(editor, " edit"));
      expect(deferredReads.refetch).toHaveBeenCalledOnce();

      bodyFixture.laneDroppedAt = null;
      bodyFixture.threads = [{ ...staleItem, resolved: true }, liveItem];
      bodyFixture.query = {
        data: { threads: [staleItem], requestedAt: 3 },
        dataUpdatedAt: 3,
        isSuccess: true,
        isStale: false,
        isPlaceholderData: false,
        refetch: deferredReads.refetch,
      };
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="tile-recovered-lane-authority"
          tileId="tile-recovered-lane-authority"
          isActive
          testId="tile-recovered-lane-authority"
        />,
      );
      expect(screen.getAllByText("Anchor missing")).toHaveLength(2);

      const pendingRead = deferredReads.pending[0];
      await act(async () => {
        pendingRead.resolve({
          data: { threads: [staleItem], requestedAt: 3 },
          dataUpdatedAt: 3,
          isSuccess: true,
          isStale: false,
          isPlaceholderData: false,
        });
        await pendingRead.promise;
      });

      await waitFor(() =>
        expect(markedRanges(editor, liveItem.threadId)).toHaveLength(1),
      );
      expect(markedRanges(editor, staleItem.threadId)).toHaveLength(0);
      expect(screen.getAllByText("Anchor missing")).toHaveLength(1);
    } finally {
      unmountBody?.();
      staleCard.unmount();
      liveCard.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("uses a newer current poll instead of the held stale response", async () => {
    const staleItem = thread(QUOTE, false, "thread-stale");
    const collaboration = makeDocument([QUOTE]);
    const deferredReads = createDeferredCommentRefetch();
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = null;
    bodyFixture.laneDroppedAt = 1;
    bodyFixture.store = createBodyStore();
    bodyFixture.query = {
      data: { threads: [staleItem], requestedAt: 2 },
      dataUpdatedAt: 2,
      isSuccess: true,
      isStale: true,
      isPlaceholderData: false,
      refetch: deferredReads.refetch,
    };
    const card = render(<StoredThreadCard item={staleItem} />);
    let unmountBody: (() => void) | undefined;

    try {
      const body = renderRepairTile("tile-newer-poll-authority");
      unmountBody = body.unmount;
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      act(() => appendUserText(editor, " edit"));
      expect(deferredReads.refetch).toHaveBeenCalledOnce();

      const updatedItem = { ...staleItem, resolved: true };
      bodyFixture.query = {
        data: { threads: [updatedItem], requestedAt: 3 },
        dataUpdatedAt: 3,
        isSuccess: true,
        isStale: false,
        isPlaceholderData: false,
        refetch: deferredReads.refetch,
      };
      body.rerender(
        <CollabTileBody
          node={NODE}
          viewTabId="tile-newer-poll-authority"
          tileId="tile-newer-poll-authority"
          isActive
          testId="tile-newer-poll-authority"
        />,
      );
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      const pendingRead = deferredReads.pending[0];
      await act(async () => {
        pendingRead.resolve({
          data: { threads: [staleItem], requestedAt: 3 },
          dataUpdatedAt: 3,
          isSuccess: true,
          isStale: false,
          isPlaceholderData: false,
        });
        await pendingRead.promise;
      });

      expect(screen.getByText("Anchor missing")).toBeTruthy();
      expect(markedRanges(editor, staleItem.threadId)).toHaveLength(0);
    } finally {
      unmountBody?.();
      card.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("does not spend the repair pass on title seeding, then repairs user text", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    bodyFixture.fragment = doc.getXmlFragment("default");
    bodyFixture.awareness = awareness;
    bodyFixture.threads = [item];
    bodyFixture.store = createBodyStore();
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;

    try {
      const body = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-title-seed-repair"
          tileId="tile-title-seed-repair"
          isActive
          testId="collab-title-seed-repair"
        />,
      );
      unmountBody = body.unmount;
      await waitFor(() => expect(bodyFixture.editor).not.toBeNull());
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");

      expect(seedArtifactTitleHeading(editor)).toBe(true);
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      act(() => appendUserText(editor, QUOTE));
      await waitFor(() =>
        expect(screen.queryByText("Anchor missing")).toBeNull(),
      );
      expect(markedRanges(editor, item.threadId)).toHaveLength(1);

      act(() => appendUserText(editor, "!"));
      act(() => {
        expect(editor.commands.undo()).toBe(true);
      });
      expect(markedRanges(editor, item.threadId)).toHaveLength(1);
      expect(editor.state.doc.firstChild?.type.name).toBe("heading");
    } finally {
      unmountBody?.();
      card.unmount();
      awareness.destroy();
      doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it("keeps a resident body clean on idle close and dirties it on an ordinary edit", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocumentWithFragment(
      [`before ${QUOTE} after`],
      artifactBodyFragmentName(ARTIFACT_ID),
    );
    const resident = await openResidentStore(
      Y.encodeStateAsUpdate(collaboration.doc),
    );
    collaboration.awareness.destroy();
    collaboration.doc.destroy();
    bodyFixture.fragment = resident.fragment;
    bodyFixture.awareness = resident.awareness;
    bodyFixture.threads = [item];
    bodyFixture.store = null;
    bodyFixture.residentStore = resident.handle;
    const updates: Uint8Array[] = [];
    const recordUpdate = (update: Uint8Array) => updates.push(update);
    resident.doc.on("update", recordUpdate);
    const errorSpy = vi.spyOn(appLogger, "error").mockImplementation(() => {});
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;

    try {
      expect(resident.handle.store.getState().isDirty).toBe(false);
      const body = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-clean-close-repair"
          tileId="tile-clean-close-repair"
          isActive
          testId="collab-clean-close-repair"
        />,
      );
      unmountBody = body.unmount;
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      expect(bodyFixture.editor).not.toBeNull();
      expect(updates).toHaveLength(0);
      expect(resident.pendingBodyUpdateCallIds).toHaveLength(0);
      expect(resident.handle.store.getState().isDirty).toBe(false);

      unmountBody();
      unmountBody = undefined;
      expect(updates).toHaveLength(0);
      expect(resident.pendingBodyUpdateCallIds).toHaveLength(0);
      expect(resident.handle.store.getState().isDirty).toBe(false);
      expect(screen.getByText("Anchor missing")).toBeTruthy();

      const reopened = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-clean-close-control"
          tileId="tile-clean-close-control"
          isActive
          testId="collab-clean-close-control"
        />,
      );
      unmountBody = reopened.unmount;
      await waitFor(() => expect(bodyFixture.editor).not.toBeNull());
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(editor.isEditable).toBe(true);
      act(() => appendUserText(editor, "!"));
      await waitFor(() =>
        expect(screen.queryByText("Anchor missing")).toBeNull(),
      );
      expect(updates.length).toBeGreaterThan(0);
      expect(resident.pendingBodyUpdateCallIds.length).toBeGreaterThan(0);

      while (resident.pendingBodyUpdateCallIds.length > 0) {
        resident.respondBodyUpdateDropped();
      }
      await waitFor(() => {
        expect(resident.handle.store.getState().isDirty).toBe(true);
      });
    } finally {
      unmountBody?.();
      card.unmount();
      resident.doc.off("update", recordUpdate);
      resident.dispose();
      errorSpy.mockRestore();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
      bodyFixture.residentStore = null;
    }
  });

  it("does not retry after a nonempty thread attempt on the same fragment", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([QUOTE]);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");

      act(() => appendUserText(editor, "!"));
      expect(markedRanges(editor, item.threadId)).toHaveLength(1);

      act(() => {
        editor.view.dispatch(
          editor.state.tr.removeMark(
            1,
            1 + QUOTE.length,
            editor.schema.marks.threadAnchor,
          ),
        );
      });
      expect(markedRanges(editor, item.threadId)).toHaveLength(0);

      act(() => appendUserText(editor, "!"));
      mounted.rerender();
      expect(markedRanges(editor, item.threadId)).toHaveLength(0);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it("keeps an existing mark on different words instead of adding the quote", async () => {
    const existingWords = "existing words";
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([`${QUOTE} ${existingWords}`]);
    const from = QUOTE.length + 2;
    seedThreadAnchor(
      collaboration,
      item.threadId,
      from,
      from + existingWords.length,
    );
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      expect(markedRanges(editor, item.threadId)).toEqual([
        [from, from + existingWords.length],
      ]);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it.each([
    { label: "one character", quote: "I", text: "I" },
    { label: "two characters", quote: "OK", text: "OK" },
    { label: "seven characters", quote: "comment", text: "comment" },
  ])("repairs a $label whole-word quote", async ({ quote, text }) => {
    const item = thread(quote, false, "thread-repair");
    const collaboration = makeDocument([text]);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      expect(markedRanges(editor, item.threadId)).toEqual([
        [1, 1 + quote.length],
      ]);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it("repairs the standalone quote and ignores the same letters inside BOOK", async () => {
    const text = "BOOK then OK!";
    const quote = "OK";
    const item = thread(quote, false, "thread-repair");
    const collaboration = makeDocument([text]);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      const standalonePosition = text.lastIndexOf(quote) + 1;
      expect(markedRanges(editor, item.threadId)).toEqual([
        [standalonePosition, standalonePosition + quote.length],
      ]);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it.each([
    { label: "a preceding Unicode letter", text: "𐐀OK" },
    { label: "a following Unicode letter", text: "OK𐐀" },
    { label: "a preceding non-Latin digit", text: "٢OK" },
    { label: "a following non-Latin digit", text: "OK٢" },
  ])("rejects OK beside $label", async ({ text }) => {
    const item = thread("OK", false, "thread-repair");
    const collaboration = makeDocument([text]);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      expect(markedRanges(editor, item.threadId)).toEqual([]);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it.each([
    { label: "a leading punctuation edge", quote: "!OK", text: "x!OK" },
    { label: "a trailing punctuation edge", quote: "OK!", text: "OK!x" },
  ])("does not require a word boundary at $label", async ({ quote, text }) => {
    const item = thread(quote, false, "thread-repair");
    const collaboration = makeDocument([text]);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      const from = text.indexOf(quote) + 1;
      expect(markedRanges(editor, item.threadId)).toEqual([
        [from, from + quote.length],
      ]);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it.each(["", " \t "])("does not repair a blank quote %j", async (quote) => {
    const item = thread(quote, false, "thread-repair");
    const collaboration = makeDocument(["some body text"]);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      expect(markedRanges(editor, item.threadId)).toEqual([]);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it.each([
    {
      label: "two overlapping occurrences",
      paragraphs: ["a".repeat(17)],
      quote: "a".repeat(16),
      resolved: false,
      editable: true,
    },
    {
      label: "two separate occurrences",
      paragraphs: [`${QUOTE} between ${QUOTE}`],
      quote: QUOTE,
      resolved: false,
      editable: true,
    },
    {
      label: "OK contained only in BOOK",
      paragraphs: ["BOOK"],
      quote: "OK",
      resolved: false,
      editable: true,
    },
    {
      label: "two whole-word short occurrences",
      paragraphs: ["OK then OK"],
      quote: "OK",
      resolved: false,
      editable: true,
    },
    {
      label: "a quote ending in a supplementary letter inside a word",
      paragraphs: ["A𐐀X"],
      quote: "A𐐀",
      resolved: false,
      editable: true,
    },
    {
      label: "a leading Unicode letter",
      paragraphs: ["𐐀OK"],
      quote: "OK",
      resolved: false,
      editable: true,
    },
    {
      label: "a trailing Unicode letter",
      paragraphs: ["OK𐐀"],
      quote: "OK",
      resolved: false,
      editable: true,
    },
    {
      label: "a leading non-Latin digit",
      paragraphs: ["٢OK"],
      quote: "OK",
      resolved: false,
      editable: true,
    },
    {
      label: "a trailing non-Latin digit",
      paragraphs: ["OK٢"],
      quote: "OK",
      resolved: false,
      editable: true,
    },
    {
      label: "text changed since the comment was saved",
      paragraphs: ["the old sentence was replaced by this new one"],
      quote: QUOTE,
      resolved: false,
      editable: true,
    },
    {
      label: "a resolved thread",
      paragraphs: [QUOTE],
      quote: QUOTE,
      resolved: true,
      editable: true,
    },
    {
      label: "a read-only editor",
      paragraphs: [QUOTE],
      quote: QUOTE,
      resolved: false,
      editable: false,
    },
    {
      label: "a quote split across paragraphs",
      paragraphs: ["a saved comment", "quote with enough length"],
      quote: "a saved comment quote with enough length",
      resolved: false,
      editable: true,
    },
  ])("does not repair $label", async (scenario) => {
    const item = thread(scenario.quote, scenario.resolved, "thread-repair");
    const collaboration = makeDocument(scenario.paragraphs);
    const mounted = mountEditor(collaboration, scenario.editable, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      if (scenario.editable) {
        act(() => appendUserText(editor, "!"));
      } else {
        act(() =>
          editor.view.dispatch(
            editor.state.tr.insertText("!", editor.state.doc.content.size - 1),
          ),
        );
      }
      expect(
        scanThreadAnchorsFromDoc(editor.state.doc).positions.has(item.threadId),
      ).toBe(false);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it("converges simultaneous repairs from two Yjs peers to one anchor", async () => {
    const seeded = makeDocument([`before ${QUOTE} after`]);
    const update = Y.encodeStateAsUpdate(seeded.doc);
    const leftDoc = new Y.Doc();
    const rightDoc = new Y.Doc();
    Y.applyUpdate(leftDoc, update);
    Y.applyUpdate(rightDoc, update);
    seeded.awareness.destroy();
    seeded.doc.destroy();
    const left = { doc: leftDoc, awareness: new Awareness(leftDoc) };
    const right = { doc: rightDoc, awareness: new Awareness(rightDoc) };
    const item = thread(QUOTE, false, "thread-repair");
    const leftEditor = mountEditor(left, true, [item], true);
    const rightEditor = mountEditor(right, true, [item], true);

    try {
      await waitFor(() => {
        expect(leftEditor.result.current).not.toBeNull();
        expect(rightEditor.result.current).not.toBeNull();
      });
      const leftInstance = leftEditor.result.current;
      const rightInstance = rightEditor.result.current;
      if (leftInstance === null || rightInstance === null) {
        throw new Error("both collaboration editors must mount");
      }
      act(() => {
        appendUserText(leftInstance, " left");
        appendUserText(rightInstance, " right");
      });
      await waitFor(() => {
        expect(markedRanges(leftInstance, item.threadId)).toHaveLength(1);
        expect(markedRanges(rightInstance, item.threadId)).toHaveLength(1);
      });

      const leftUpdate = Y.encodeStateAsUpdate(left.doc);
      const rightUpdate = Y.encodeStateAsUpdate(right.doc);
      act(() => {
        Y.applyUpdate(left.doc, rightUpdate);
        Y.applyUpdate(right.doc, leftUpdate);
      });

      await waitFor(() => {
        expect(markedRanges(leftInstance, item.threadId)).toHaveLength(1);
        expect(markedRanges(rightInstance, item.threadId)).toHaveLength(1);
        expect(
          scanThreadAnchorsFromDoc(leftInstance.state.doc).positions.get(
            item.threadId,
          ),
        ).toBe(
          scanThreadAnchorsFromDoc(rightInstance.state.doc).positions.get(
            item.threadId,
          ),
        );
      });
    } finally {
      leftEditor.unmount();
      rightEditor.unmount();
      left.awareness.destroy();
      right.awareness.destroy();
      left.doc.destroy();
      right.doc.destroy();
    }
  });

  it("keeps a repeated quote missing when one occurrence is in a code block", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocumentWithCodeBlock(QUOTE, QUOTE);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      expect(markedRanges(editor, item.threadId)).toHaveLength(0);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it("leaves a quote missing when it appears only in a code block", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocumentWithCodeBlock("ordinary prose", QUOTE);
    const mounted = mountEditor(collaboration, true, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      act(() => appendUserText(editor, "!"));
      expect(markedRanges(editor, item.threadId)).toHaveLength(0);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });
});

describe("saved comment highlights while the thread list loads", () => {
  it("stay beside a pending comment, until the loaded list lacks their thread", () => {
    const collaboration = makeDocument(["listed", "unlisted", "pending"]);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = null;
    bodyFixture.decorated = true;
    bodyFixture.store = createBodyStore();
    const pending = thread("pending", false, "thread-pending");
    usePendingCommentStore.getState().add({
      request: {
        epicId: EPIC_ID,
        artifactType: "spec",
        artifactId: ARTIFACT_ID,
        content: { type: "doc" },
        quotedText: "pending",
        anchor: { kind: "artifact" },
        ids: { threadId: pending.threadId, commentId: "comment-pending" },
      },
      thread: pending,
      draft: pendingDraft({}),
      status: { state: "saving" },
    });
    const tile = (active: boolean) => (
      <CollabTileBody
        node={NODE}
        viewTabId="view-loading"
        tileId="tile-loading"
        isActive={active}
        testId="loading"
      />
    );
    const body = render(tile(true));
    try {
      const editor = bodyFixture.editor;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      const highlighted = () =>
        Array.from(
          editor.view.dom.querySelectorAll("[data-comment-anchor]"),
          (anchor) => anchor.textContent,
        );
      act(() => {
        const { tr, schema } = editor.state;
        editor.state.doc.descendants((node, pos) => {
          if (!node.isText) return;
          tr.addMark(
            pos,
            pos + node.nodeSize,
            schema.marks.threadAnchor.create({
              threadId: `thread-${node.text}`,
            }),
          );
        });
        editor.view.dispatch(tr);
      });
      expect(highlighted()).toEqual(["listed", "unlisted", "pending"]);

      bodyFixture.threads = [thread("listed", false, "thread-listed")];
      body.rerender(tile(false));

      expect(highlighted()).toEqual(["listed", "pending"]);
    } finally {
      body.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });
});

describe("an opened thread's place in two Markdown tiles", () => {
  it("is left to the named tile until that tile's editor is there", async () => {
    const collaboration = makeDocument([`before ${QUOTE} after`]);
    seedThreadAnchor(collaboration, "thread-two-tiles", 1, 7);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = [thread(QUOTE, false, "thread-two-tiles")];
    bodyFixture.store = createBodyStore();
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    const tile = (instanceId: string) =>
      render(
        <CollabTileBody
          node={{ ...NODE, instanceId }}
          viewTabId="view-two-tiles"
          tileId={instanceId}
          isActive
          testId={instanceId}
        />,
      );
    try {
      showTiles("view-two-tiles", ["tile-front", "tile-behind"], "tile-front");
      tile("tile-behind");
      scroll.mockClear();

      act(() => {
        useCommentThreadsStore
          .getState()
          .setActiveThread(EPIC_ID, "thread-two-tiles");
        requestCommentThreadAnchorReveal(
          {
            epicId: EPIC_ID,
            artifactId: ARTIFACT_ID,
            viewTabId: "view-two-tiles",
            tileInstanceId: "tile-front",
          },
          "thread-two-tiles",
        );
      });
      expect(scroll).not.toHaveBeenCalled();
      const front = tile("tile-front");

      await waitFor(() => expect(scroll).toHaveBeenCalled());
      expect(
        scroll.mock.contexts.map(
          (element) =>
            element instanceof Node && front.container.contains(element),
        ),
      ).toEqual([true]);
    } finally {
      cleanup();
      clearCommentEditorRegistryForTests();
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);
      scroll.mockRestore();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
      bodyFixture.editor = null;
    }
  });

  it.each([
    { holds: "another artifact", artifactInA: "another-artifact" },
    { holds: "the same artifact", artifactInA: ARTIFACT_ID },
  ])(
    "shows a pressed mark's place in its own tile, with $holds in the tile in front",
    ({ artifactInA }) => {
      const collaboration = makeDocument([`before ${QUOTE} after`]);
      seedThreadAnchor(collaboration, "thread-two-tiles", 1, 7);
      bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
      bodyFixture.awareness = collaboration.awareness;
      bodyFixture.threads = [thread(QUOTE, false, "thread-two-tiles")];
      bodyFixture.store = createBodyStore();
      bodyFixture.store.setState({
        hostTransportStatus: "open",
        permissionRole: "owner",
        getArtifactBodyAvailability: () => "ready",
        artifacts: {
          byId: {
            [ARTIFACT_ID]: {
              id: ARTIFACT_ID,
              kind: "spec",
              title: "Spec",
              folderName: "spec",
              parentId: null,
              artifactRoomId: null,
              createdAt: 0,
              updatedAt: 0,
              status: null,
              createdManually: true,
            },
          },
          allIds: [ARTIFACT_ID],
        },
      });
      const scroll = vi
        .spyOn(HTMLElement.prototype, "scrollIntoView")
        .mockImplementation(() => undefined);
      try {
        showTiles("view-two-tiles", ["A", "B"], "A");
        const inA = vi.fn(() => true);
        registerShownSurface(
          { epicId: EPIC_ID, artifactId: artifactInA, tileInstanceId: "A" },
          inA,
        );
        const pressed = render(
          <CollabTileBody
            node={{ ...NODE, instanceId: "B" }}
            viewTabId="view-two-tiles"
            tileId="B"
            isActive
            testId="B"
          />,
        );
        const mark = pressed.container.querySelector(
          '[data-thread-id="thread-two-tiles"]',
        );
        if (mark === null) throw new Error("no mark in the text");
        scroll.mockClear();

        fireEvent.pointerDown(mark, { pointerType: "touch" });
        fireEvent.click(mark);

        expect(
          scroll.mock.contexts.map(
            (element) =>
              element instanceof Node && pressed.container.contains(element),
          ),
        ).toEqual([true]);
        expect(inA).not.toHaveBeenCalled();
      } finally {
        cleanup();
        clearCommentEditorRegistryForTests();
        useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);
        scroll.mockRestore();
        collaboration.awareness.destroy();
        collaboration.doc.destroy();
        bodyFixture.fragment = null;
        bodyFixture.awareness = null;
        bodyFixture.threads = null;
        bodyFixture.store = null;
        bodyFixture.editor = null;
      }
    },
  );
});
