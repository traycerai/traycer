import { localHostCredential } from "@/lib/host/test-support/local-host-credential";
/**
 * A mounted CollabTileBody owns a document lease. These tests deliver host
 * frames through the real store and worker so that the rendered status,
 * editable fragment, outgoing writes and acknowledgements agree.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor as waitForCondition,
  type RenderResult,
} from "@testing-library/react";
import { Editor as TiptapEditor } from "@tiptap/core";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { ArtifactImagePrepareRefusal } from "@/hooks/artifacts/use-artifact-image-operations";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { DesktopDialogHost } from "@/components/layout/dialogs/desktop-dialog-host";
import * as desktopUpdates from "@/hooks/runner/use-desktop-app-updates";
import { requestAppUpdateInstall } from "@/lib/app-update/request-app-update-install";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { deleteDatabaseWhenClosed } from "@/lib/composer/__tests__/fake-idb";
import {
  HELD_BODY_JOURNAL_DB_NAME,
  heldBodyJournal,
} from "@/lib/persist/held-body-journal";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import type { ComponentProps, ReactElement } from "react";
import type { DesktopAppUpdatesBridge } from "@/lib/windows/types";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { Editor } from "@tiptap/react";
import { Fragment, Slice } from "@tiptap/pm/model";
import { CellSelection } from "@tiptap/pm/tables";
import {
  clipboard as pageClipboard,
  page,
  table,
} from "@/editor-core/links/__tests__/artifact-clipboard-support";
import { NodeSelection, type Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type {
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type {
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import {
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV13,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  installTestOwedBodyWorkOwner,
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RestoredRendererEdit } from "@/stores/epics/open-epic/runtime/worker/named-body-obligations";
import { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import { HELD_BODY_RESTORE_HOLD_MS } from "@/stores/epics/open-epic/held-body-restore-hold";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  EpicSessionPresentationContext,
  getOpenEpicRegistry,
  handleHostClients,
} from "@/lib/registries/epic-session-registry";
import { useEpicSyncPillState } from "@/lib/epic-selectors";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import {
  useCommentThreadsStore,
  type DraftRange,
} from "@/stores/comments/comment-threads-store";
import {
  composerEditorAt,
  composerEditors,
  createDeferred,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { appLogger } from "@/lib/logger";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { CLOUD_LINK_GRACE_MS } from "../../panels/use-cloud-link-grace";
import { CollabTileBody } from "../collab-tile-body";
import type { EditorHandoff } from "../use-collab-tile-editor";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({ signIn: vi.fn() }),
}));

const TEST_ID = "collab-tile";
const EPOCH = "epoch-1";
const TEST_USER_ID = "handover-test-user";
const EPIC_ID = "epic-collab-tile-reconnect";
const fixture = vi.hoisted(() => ({
  mountDraftPopover: false,
  mountToolbar: false,
  mountThreadProbe: false,
  activateThread: vi.fn(),
  moving: false,
  commentsUnavailable: false,
  queryHash: "reconnect-query",
}));
const renderedEditors = new Set<Editor>();

function latestBodyEditor(): Editor | undefined {
  return [...renderedEditors].reverse().find((editor) => {
    const attributes = editor.options.editorProps.attributes;
    if (typeof attributes !== "object") return true;
    return attributes["data-slot"] !== "comment-composer-editor";
  });
}

function expectRetainedComposerText(args: {
  readonly draft: DraftRange | null;
  readonly draftId: string;
  readonly from: number;
  readonly to: number;
  readonly quotedText: string;
}): void {
  const { draft, draftId, from, to, quotedText } = args;
  if (draft === null) throw new Error("the hidden draft must remain stored");
  expect(draft).toMatchObject({
    draftId,
    from,
    to,
    quotedText,
    composer: { dirty: true },
  });
  const content = draft.composer?.content;
  if (content === null || content === undefined)
    throw new Error("the hidden draft composer must retain its typed text");
  expect(JSON.stringify(content)).toContain("Unsent words survive handover");
}

// Worker replies and mock calls need not mutate the DOM. Recheck them
// promptly instead of taking the default 50 ms poll for every handoff.
function waitFor<T>(check: () => T | Promise<T>): Promise<T> {
  return waitForCondition(check, { interval: 5 });
}

vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    EditorContent: (props: ComponentProps<typeof actual.EditorContent>) => {
      const { editor, ...contentProps } = props;
      if (editor === null) {
        return (
          <div
            {...contentProps}
            data-testid="editor-content"
            data-editor-ready="false"
          />
        );
      }
      renderedEditors.add(editor);
      const attributes = editor.options.editorProps.attributes;
      const isComposer =
        typeof attributes === "object" &&
        attributes["data-slot"] === "comment-composer-editor";
      return (
        <actual.EditorContent
          {...contentProps}
          editor={editor}
          data-testid={isComposer ? undefined : "editor-content"}
          data-editor-ready="true"
        />
      );
    },
  };
});

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    // The four body selectors (`useEpicArtifactFragment`,
    // `useEpicArtifactBodyAwareness`, `useEpicArtifactBodyAvailability`,
    // `useEpicArtifactBodySubscribeAnswered`) are LEFT REAL - see the header.
    // Comment-room durability is unrelated; this suite never seeds or asserts
    // on it. Snapshot readiness comes from the real records lane below.
    useEpicCommentsHaveNoUsableRoom: () => fixture.commentsUnavailable,
  };
});

vi.mock("@/components/comments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/comments")>();
  return {
    ...actual,
    FloatingDraftPopover: (
      props: ComponentProps<typeof actual.FloatingDraftPopover>,
    ) =>
      fixture.mountDraftPopover ? (
        <actual.FloatingDraftPopover {...props} />
      ) : null,
    ThreadAnchorHoverPopover: (
      props: ComponentProps<typeof actual.ThreadAnchorHoverPopover>,
    ) =>
      fixture.mountThreadProbe ? (
        <button
          type="button"
          disabled={props.blocked}
          onClick={() => {
            if (props.canInteract?.() !== false)
              props.onActivateThread("existing-thread");
          }}
        >
          Open existing thread
        </button>
      ) : null,
  };
});
vi.mock("@/editor-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/editor-core")>();
  return {
    ...actual,
    applyCommentDecorationSnapshot: () => undefined,
    ArtifactLinkPopover: () => null,
    ArtifactToolbar: (
      props: React.ComponentProps<typeof actual.ArtifactToolbar>,
    ) => (fixture.mountToolbar ? <actual.ArtifactToolbar {...props} /> : null),
    deriveCollabUser: () => ({ name: "Guest", color: "#000" }),
    updateArtifactToolbarPosition: () => undefined,
  };
});
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => fixture.activateThread,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => ({
      data: undefined,
      dataUpdatedAt: 0,
    }),
  };
});
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQueryEntryHash: () => fixture.queryHash,
  };
});
vi.mock("@/hooks/comments/use-mention-collaborators", () => ({
  useMentionCollaboratorsForClient: () => [],
}));
vi.mock("@/lib/epics/use-epic-draft-guard", () => ({
  useEpicDraftGuard: () => undefined,
}));
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", async () => {
  const { use } = await import("react");
  const { EpicSessionHostClientContext: sessionClient } =
    await import("@/lib/registries/epic-session-registry");
  return { useTabHostClient: () => use(sessionClient) };
});
// The selection bar's Send to reads the tab's host context beside this hook.
vi.mock(
  "@/components/epic-canvas/hooks/use-tab-host-id",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/hooks/use-tab-host-id")
    >()),
    useTabHostId: () => "host-1",
  }),
);
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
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
const imagePasteHandlers = vi.hoisted(() => ({
  onPaste: vi.fn(),
  onDrop: vi.fn(),
  onDragOver: vi.fn(),
  onDragEnter: vi.fn(),
  onDragLeave: vi.fn(),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve([...paths]),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
/**
 * jsdom has no `ClipboardEvent`; ProseMirror's `pasteHTML` constructs a bare
 * one, so the fixture supplies the browser's shape: an `Event` carrying
 * `clipboardData` (null when none is given).
 */
class FixtureClipboardEvent extends Event {
  readonly clipboardData: DataTransfer | null;
  constructor(type: string, init: ClipboardEventInit | undefined) {
    super(type, init);
    this.clipboardData = init?.clipboardData ?? null;
  }
}
beforeEach(() => {
  if (typeof globalThis.ClipboardEvent === "undefined")
    Object.defineProperty(globalThis, "ClipboardEvent", {
      configurable: true,
      writable: true,
      value: FixtureClipboardEvent,
    });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, "ClipboardEvent");
});
const realImagePaste = vi.hoisted(() => ({ enabled: false }));
const imageOperations = vi.hoisted(() => ({
  prepareBytes:
    vi.fn<(client: unknown, bytes: Uint8Array) => Promise<unknown>>(),
  prepareRemote: vi.fn(),
  commit:
    vi.fn<
      (
        client: unknown,
        artifactId: string,
        operationId: string,
        attempt: number,
      ) => Promise<unknown>
    >(),
  abort:
    vi.fn<
      (
        client: unknown,
        artifactId: string,
        operationId: string,
      ) => Promise<unknown>
    >(),
}));
vi.mock(
  "@/hooks/artifacts/use-artifact-image-operations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/artifacts/use-artifact-image-operations")
    >()),
    useArtifactImageOperations: () => ({
      supported: true,
      ...imageOperations,
    }),
  }),
);
const reportableErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));
vi.mock(
  "@/hooks/artifacts/use-artifact-image-paste",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/artifacts/use-artifact-image-paste")
      >();
    return {
      ...actual,
      useArtifactImagePaste: (
        editor: Editor | null,
        epicId: string,
        artifactId: string,
        readiness: {
          readonly canInsert: () => boolean;
          readonly subscribe: (listener: () => void) => () => void;
        },
      ) =>
        realImagePaste.enabled
          ? actual.useArtifactImagePaste(editor, epicId, artifactId, readiness)
          : { supported: true, paste: imagePasteHandlers },
    };
  },
);

function statusSnapshot(
  permissionRole: "editor" | "viewer" | "owner",
  cloudSyncStatus: "connected" | "disconnected",
): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: EPOCH,
    securityEpoch: 1,
    permissionRole,
    cloudSyncStatus,
    durability: "cloud",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

function stateSnapshot(): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch: EPOCH,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: { revision: 0, meta: { title: "Task", updatedAt: 1000 } },
    // The task lists the artifact whose body the tile shows: with no row its
    // writer would not come back from a read-only room.
    artifactRecords: [
      {
        kind: "spec",
        id: "artifact-a",
        folderName: "Synthetic",
        title: "Synthetic",
        createdAt: 1,
        updatedAt: 1,
        createdManually: false,
        parentId: null,
        revision: 0,
      },
    ],
    deletedArtifacts: [],
    commentThreads: [],
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

interface BodyRig {
  readonly handle: OpenedStoreForTest;
  readonly firstBodyWrite: Promise<void>;
  readonly outboundWrites: readonly {
    readonly artifactId: string;
    readonly docGuid: string;
    readonly update: Uint8Array;
  }[];
  bodyAdapterOpenCount(artifactId: string): number;
  bodyAdapterCloseCount(artifactId: string): number;
  replayOutboundWrites(artifactId: string, startIndex: number): string;
  applyAndAcknowledgeFirstWrite(artifactId: string): Promise<void>;
  applyAndAcknowledgeNewestWrite(artifactId: string): Promise<void>;
  readBodyAfterOutboundWrites(
    artifactId: string,
    startIndex: number,
  ): ReplayedBody;
  /**
   * The status lane names a new authority epoch ahead of its records. Later
   * records and body frames are that epoch's.
   */
  nameNewEpoch(authorityEpoch: string): Promise<void>;
  /** The status lane names the epoch bodies attach under. */
  announceEpoch(permissionRole: "editor" | "viewer" | "owner"): Promise<void>;
  /** The host reports that it has no connection to the cloud, and serves on. */
  cloudAway(): Promise<void>;
  holdTransport(): Promise<void>;
  disconnect(artifactId: string): Promise<void>;
  recoverRecords(): Promise<void>;
  recoverBodyTransport(artifactId: string): Promise<void>;
  /** The host reports a non-terminal `unavailable` on the lane that is open. */
  deliverUnavailable(artifactId: string, terminal: boolean): Promise<void>;
  /** The host serves this body on the lane that is open. */
  seedDoc(
    artifactId: string,
    docGuid: string,
    readOnly: boolean,
  ): Promise<void>;
  seedDocWithThreadAnchor(
    artifactId: string,
    docGuid: string,
    readOnly: boolean,
    threadId: string,
  ): Promise<void>;
  deliverDocUpdate(
    artifactId: string,
    docGuid: string,
    update: Uint8Array,
  ): Promise<void>;
}

interface ReplayedBody {
  readonly text: string;
  readonly anchors: ReadonlyArray<{
    readonly threadId: string;
    readonly text: string;
    readonly from: number;
    readonly to: number;
  }>;
}

interface PreparedHandover {
  readonly draft: DraftRange;
  readonly originalText: string;
  readonly queryClient: QueryClient;
  readonly quote: string;
  readonly rangeEnd: number;
  readonly rangeStart: number;
  readonly receivingClient: HostClient<HostRpcRegistry>;
  readonly submitted: CreateCommentThreadRequest[];
}

interface HostBodySeed {
  readonly docGuid: string;
  readonly update: Uint8Array;
  readonly stateVectorBase64: string;
}

function createBodyRig(
  hostSeeds: Map<string, HostBodySeed>,
  userId: string | null,
): BodyRig {
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  let authorityEpoch = EPOCH;
  // Captured PER ARTIFACT ID: a tile that switches artifacts opens a SECOND
  // lane for the new id, and seeding/refusing has to reach the right one.
  const bodyCallbacksByArtifactId = new Map<string, ArtifactStreamCallbacks>();
  const bodyAdapterOpenCounts = new Map<string, number>();
  const bodyAdapterCloseCounts = new Map<string, number>();
  const firstBodyWrite = Promise.withResolvers<void>();
  const outboundWrites: {
    artifactId: string;
    docGuid: string;
    update: Uint8Array;
  }[] = [];
  const statusFactory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    statusCallbacks = callbacks;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    stateCallbacks = callbacks;
    return { close: () => undefined };
  };
  const artifactFactory: ArtifactStreamClientFactory = (request) => {
    bodyCallbacksByArtifactId.set(request.artifactId, request.callbacks);
    bodyAdapterOpenCounts.set(
      request.artifactId,
      (bodyAdapterOpenCounts.get(request.artifactId) ?? 0) + 1,
    );
    return {
      applyUpdate: (docGuid, update) => {
        outboundWrites.push({
          artifactId: request.artifactId,
          docGuid,
          update: update.slice(),
        });
        firstBodyWrite.resolve();
      },
      awareness: () => undefined,
      close: () => {
        bodyAdapterCloseCounts.set(
          request.artifactId,
          (bodyAdapterCloseCounts.get(request.artifactId) ?? 0) + 1,
        );
      },
    };
  };

  const laneSelection: EpicLaneSelectionSources = {
    support: () => "supported",
    subscribeSupport: () => () => {},
    unaries: absentLaneUnaries(),
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };

  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId,
    factories: {
      laneSelection,
    },
    writeCommand: null,
  });

  function liveStatus(): EpicStatusStreamCallbacks {
    if (statusCallbacks === null) throw new Error("no status client");
    return statusCallbacks;
  }

  function liveState(): EpicStateStreamCallbacks {
    if (stateCallbacks === null) throw new Error("no state client");
    return stateCallbacks;
  }

  function currentStatus(
    permissionRole: "editor" | "viewer" | "owner",
    cloudSyncStatus: "connected" | "disconnected",
  ): EpicStatusSnapshotFrame {
    return {
      ...statusSnapshot(permissionRole, cloudSyncStatus),
      authorityEpoch,
    };
  }

  function currentState(): EpicStateSnapshotFrame {
    return { ...stateSnapshot(), authorityEpoch };
  }

  function liveBody(artifactId: string): ArtifactStreamCallbacks {
    const callbacks = bodyCallbacksByArtifactId.get(artifactId);
    if (callbacks === undefined) {
      throw new Error(`no body lane was opened for ${artifactId}`);
    }
    // A closed lane drops every frame it is sent: a host's frame cannot reach it.
    if (
      (bodyAdapterCloseCounts.get(artifactId) ?? 0) >=
      (bodyAdapterOpenCounts.get(artifactId) ?? 0)
    ) {
      throw new Error(`the body lane for ${artifactId} is closed`);
    }
    return callbacks;
  }

  // Two drains, for the same reason the lease-survival and refusal-recovery
  // suites name theirs: a delivery can cause another - the projection lands
  // on the first drain, and the re-materialize (or invalidate) it triggers is
  // queued behind it.
  async function settle(): Promise<void> {
    await handle.flush();
    await handle.flush();
  }

  async function deliverDoc(
    artifactId: string,
    docGuid: string,
    readOnly: boolean,
    threadId: string | null,
  ): Promise<void> {
    const existingSeed = hostSeeds.get(artifactId);
    const seed =
      existingSeed !== undefined && existingSeed.docGuid === docGuid
        ? existingSeed
        : (() => {
            const donor = new Y.Doc();
            const fragmentName = artifactBodyFragmentName(artifactId);
            if (threadId === null) {
              const paragraph = new Y.XmlElement("paragraph");
              paragraph.insert(0, [new Y.XmlText("hello")]);
              donor.getXmlFragment(fragmentName).insert(0, [paragraph]);
            } else {
              const awareness = new Awareness(donor);
              const seeder = new TiptapEditor({
                extensions: buildArtifactExtensions({
                  doc: donor,
                  fragment: donor.getXmlFragment(fragmentName),
                  awareness,
                  user: deriveCollabUser({
                    userName: "Tester",
                    email: "tester@example.invalid",
                  }),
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
                    content: [
                      {
                        type: "text",
                        text: "hello",
                        marks: [
                          {
                            type: "threadAnchor",
                            attrs: { threadId },
                          },
                        ],
                      },
                    ],
                  },
                ],
              });
              seeder.destroy();
              awareness.destroy();
            }
            const created = {
              docGuid,
              update: Y.encodeStateAsUpdate(donor),
              stateVectorBase64: encodeDocStateVectorBase64(donor),
            };
            donor.destroy();
            hostSeeds.set(artifactId, created);
            return created;
          })();
    const parsed = artifactSubscribeServerFrameSchemaV13.parse({
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch,
      artifactId,
      docGuid,
      stateVectorBase64: seed.stateVectorBase64,
      ...(readOnly ? { readOnly: true } : {}),
    });
    if (parsed.kind !== "doc") {
      throw new Error(`expected a doc frame, got ${parsed.kind}`);
    }
    await act(async () => {
      liveBody(artifactId).onDoc(parsed, seed.update.slice());
      await settle();
    });
  }

  async function applyAndAcknowledgeWrite(
    artifactId: string,
    write: BodyRig["outboundWrites"][number] | undefined,
  ): Promise<void> {
    if (write === undefined) throw new Error("no body write to acknowledge");
    const seed = hostSeeds.get(artifactId);
    if (seed === undefined) throw new Error("the body must have a host seed");
    if (seed.docGuid !== write.docGuid) {
      throw new Error("the body write must match the host seed GUID");
    }
    const authority = new Y.Doc();
    try {
      Y.applyUpdate(authority, seed.update);
      Y.applyUpdate(authority, write.update);
      hostSeeds.set(artifactId, {
        docGuid: write.docGuid,
        update: Y.encodeStateAsUpdate(authority),
        stateVectorBase64: encodeDocStateVectorBase64(authority),
      });
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "docAck",
        hasBinaryPayload: false,
        authorityEpoch,
        artifactId,
        docGuid: write.docGuid,
        coverageStateVectorBase64: encodeDocStateVectorBase64(authority),
      });
      if (parsed.kind !== "docAck") {
        throw new Error("expected a docAck frame");
      }
      await act(async () => {
        liveBody(artifactId).onDocAck(parsed);
        await settle();
      });
    } finally {
      authority.destroy();
    }
  }

  function replayBodyAfterOutboundWrites(
    artifactId: string,
    startIndex: number,
  ): Y.Doc {
    const seed = hostSeeds.get(artifactId);
    if (seed === undefined) throw new Error("the body must have a host seed");
    const replay = new Y.Doc();
    Y.applyUpdate(replay, seed.update);
    for (const write of outboundWrites.slice(startIndex)) {
      if (write.artifactId === artifactId) Y.applyUpdate(replay, write.update);
    }
    return replay;
  }

  return {
    handle,
    outboundWrites,
    firstBodyWrite: firstBodyWrite.promise,
    bodyAdapterOpenCount(artifactId): number {
      return bodyAdapterOpenCounts.get(artifactId) ?? 0;
    },
    bodyAdapterCloseCount(artifactId): number {
      return bodyAdapterCloseCounts.get(artifactId) ?? 0;
    },
    replayOutboundWrites(artifactId, startIndex): string {
      const replay = replayBodyAfterOutboundWrites(artifactId, startIndex);
      try {
        return replay
          .getXmlFragment(artifactBodyFragmentName(artifactId))
          .toJSON();
      } finally {
        replay.destroy();
      }
    },
    readBodyAfterOutboundWrites(artifactId, startIndex): ReplayedBody {
      const replay = replayBodyAfterOutboundWrites(artifactId, startIndex);
      const awareness = new Awareness(replay);
      let projectedEditor: TiptapEditor | null = null;
      try {
        const fragment = replay.getXmlFragment(
          artifactBodyFragmentName(artifactId),
        );
        projectedEditor = new TiptapEditor({
          extensions: buildArtifactExtensions({
            doc: replay,
            fragment,
            awareness,
            user: deriveCollabUser({
              userName: "Tester",
              email: "tester@example.invalid",
            }),
            onCommentShortcut: null,
            placeholderText: "Write here",
            titlePlaceholderText: "Untitled",
          }),
        });
        const anchors: Array<ReplayedBody["anchors"][number]> = [];
        projectedEditor.state.doc.descendants((node, from) => {
          if (!node.isText) return;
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
        return { text: projectedEditor.state.doc.textContent, anchors };
      } finally {
        projectedEditor?.destroy();
        awareness.destroy();
        replay.destroy();
      }
    },
    applyAndAcknowledgeFirstWrite(artifactId): Promise<void> {
      return applyAndAcknowledgeWrite(
        artifactId,
        outboundWrites.find((write) => write.artifactId === artifactId),
      );
    },
    applyAndAcknowledgeNewestWrite(artifactId): Promise<void> {
      return applyAndAcknowledgeWrite(
        artifactId,
        outboundWrites.findLast((write) => write.artifactId === artifactId),
      );
    },
    async nameNewEpoch(nextEpoch): Promise<void> {
      authorityEpoch = nextEpoch;
      await act(async () => {
        liveStatus().onSnapshot(currentStatus("editor", "connected"), true);
        await settle();
      });
    },
    async announceEpoch(permissionRole): Promise<void> {
      await act(async () => {
        liveStatus().onConnectionStatus("open", null, null, null);
        liveState().onConnectionStatus("open", null, null, null);
        liveStatus().onSnapshot(
          currentStatus(permissionRole, "connected"),
          true,
        );
        liveState().onSnapshot(currentState());
        await settle();
      });
    },
    async cloudAway(): Promise<void> {
      await act(async () => {
        liveStatus().onSnapshot(currentStatus("editor", "disconnected"), true);
        await settle();
      });
    },
    async holdTransport(): Promise<void> {
      await act(async () => {
        liveStatus().onConnectionStatus("reconnecting", null, null, null);
        await settle();
      });
    },
    async deliverUnavailable(
      artifactId: string,
      terminal: boolean,
    ): Promise<void> {
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "unavailable",
        hasBinaryPayload: false,
        authorityEpoch,
        artifactId,
        code: "bodyUnavailable",
        reason: "test",
        terminal,
      });
      if (parsed.kind !== "unavailable") {
        throw new Error(`expected an unavailable frame, got ${parsed.kind}`);
      }
      await act(async () => {
        liveBody(artifactId).onUnavailable(parsed);
        await settle();
      });
    },
    async seedDoc(
      artifactId: string,
      docGuid: string,
      readOnly: boolean,
    ): Promise<void> {
      await deliverDoc(artifactId, docGuid, readOnly, null);
    },
    async seedDocWithThreadAnchor(
      artifactId: string,
      docGuid: string,
      readOnly: boolean,
      threadId: string,
    ): Promise<void> {
      await deliverDoc(artifactId, docGuid, readOnly, threadId);
    },
    async disconnect(artifactId: string): Promise<void> {
      await act(async () => {
        liveStatus().onConnectionStatus("reconnecting", null, null, null);
        liveState().onConnectionStatus("reconnecting", null, null, null);
        const body = bodyCallbacksByArtifactId.get(artifactId);
        if (body === undefined)
          throw new Error(`no body lane for ${artifactId}`);
        body.onConnectionStatus("reconnecting", null, null, null);
        await settle();
      });
    },
    async recoverRecords(): Promise<void> {
      await act(async () => {
        liveStatus().onConnectionStatus("open", null, null, null);
        liveState().onConnectionStatus("open", null, null, null);
        liveStatus().onSnapshot(currentStatus("owner", "connected"), true);
        liveState().onSnapshot(currentState());
        await settle();
      });
    },
    async recoverBodyTransport(artifactId: string): Promise<void> {
      await act(async () => {
        const body = bodyCallbacksByArtifactId.get(artifactId);
        if (body === undefined)
          throw new Error(`no body lane for ${artifactId}`);
        body.onConnectionStatus("open", null, null, null);
        await settle();
      });
    },
    async deliverDocUpdate(artifactId, docGuid, update): Promise<void> {
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "docUpdate",
        hasBinaryPayload: true,
        authorityEpoch,
        artifactId,
        docGuid,
      });
      if (parsed.kind !== "docUpdate") {
        throw new Error(`expected a docUpdate frame, got ${parsed.kind}`);
      }
      await act(async () => {
        liveBody(artifactId).onDocUpdate(parsed, update.slice());
        await settle();
      });
    },
  };
}

function makeBodySeed(docGuid: string, text: string): HostBodySeed {
  const donor = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  donor
    .getXmlFragment(artifactBodyFragmentName(NODE_A.id))
    .insert(0, [paragraph]);
  const seed = {
    docGuid,
    update: Y.encodeStateAsUpdate(donor),
    stateVectorBase64: encodeDocStateVectorBase64(donor),
  };
  donor.destroy();
  return seed;
}

function makeWholeBodyReplacementUpdate(
  seed: HostBodySeed,
  artifactId: string,
  text: string,
): Uint8Array {
  const base = new Y.Doc();
  const donor = new Y.Doc();
  try {
    Y.applyUpdate(base, seed.update);
    Y.applyUpdate(donor, seed.update);
    const body = donor.getXmlFragment(artifactBodyFragmentName(artifactId));
    body.delete(0, body.length);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    body.insert(0, [paragraph]);
    return Y.encodeStateAsUpdate(donor, Y.encodeStateVector(base));
  } finally {
    base.destroy();
    donor.destroy();
  }
}

function applyUpdateToBodySeed(
  seed: HostBodySeed,
  update: Uint8Array,
): HostBodySeed {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, seed.update);
    Y.applyUpdate(doc, update);
    return {
      docGuid: seed.docGuid,
      update: Y.encodeStateAsUpdate(doc),
      stateVectorBase64: encodeDocStateVectorBase64(doc),
    };
  } finally {
    doc.destroy();
  }
}

function makeImageBodySeed(docGuid: string, src: string): HostBodySeed {
  const donor = new Y.Doc();
  const image = new Y.XmlElement("image");
  image.setAttribute("src", src);
  image.setAttribute("alt", "");
  image.setAttribute("attachmentHash", "a".repeat(64));
  image.setAttribute("mediaType", "image/png");
  donor.getXmlFragment(artifactBodyFragmentName(NODE_A.id)).insert(0, [image]);
  const seed = {
    docGuid,
    update: Y.encodeStateAsUpdate(donor),
    stateVectorBase64: encodeDocStateVectorBase64(donor),
  };
  donor.destroy();
  return seed;
}

/** Whether the handover clients' servers hold the pasted image's bytes. */
const attachmentOnServers = { held: false };

function handoverClient(
  hostId: string,
  onCreate: ((request: CreateCommentThreadRequest) => void) | undefined,
  reply: Promise<CreateCommentThreadResponse> | undefined,
  userId: string | undefined,
): HostClient<HostRpcRegistry> {
  const requesterUserId = userId ?? TEST_USER_ID;
  const entry = { ...mockLocalHostEntry, hostId };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (candidate) => (candidate === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {
        "epic.createCommentThread": (request) => {
          onCreate?.(request);
          return (
            reply ?? { threadId: "thread-handover", commentId: "comment-1" }
          );
        },
        "epic.fetchArtifactAttachment": () =>
          attachmentOnServers.held
            ? { ok: true, bytesBase64: "AQID", mediaType: "image/png" }
            : { ok: false, reason: "missing" },
      },
    }),
  });
  const client = spine.createRequester(entry);
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-test",
      identity: {
        userId: requesterUserId,
        username: requesterUserId,
        providerHandle: null,
      },
    }),
  );
  return client;
}

const NODE_A: EpicNodeRef = {
  id: "artifact-a",
  type: "workspace-file",
  name: "notes-a.md",
  instanceId: "instance-a",
  hostId: "host-1",
  workspacePath: "/workspace",
  filePath: "notes-a.md",
};

const COMMENT_NODE_A: EpicNodeRef = { ...NODE_A, type: "spec" };

const NODE_B: EpicNodeRef = {
  id: "artifact-b",
  type: "workspace-file",
  name: "notes-b.md",
  instanceId: "instance-b",
  hostId: "host-1",
  workspacePath: "/workspace",
  filePath: "notes-b.md",
};

const TWO_PANE_NODE_A: EpicNodeRef = {
  id: "artifact-two-pane",
  type: "spec",
  name: "Shared spec",
  instanceId: "instance-pane-a",
  hostId: "host-1",
};

const TWO_PANE_NODE_B: EpicNodeRef = {
  ...TWO_PANE_NODE_A,
  instanceId: "instance-pane-b",
};

function SyncPillStateProbe(): ReactElement {
  return (
    <div data-testid="sync-pill-state" data-state={useEpicSyncPillState()} />
  );
}

function tileElement(
  handle: OpenedStoreForTest,
  node: EpicNodeRef,
  client: HostClient<HostRpcRegistry> | null | undefined,
): ReactElement {
  return (
    <EpicSessionHostClientContext.Provider value={client ?? null}>
      <EpicSessionContext.Provider value={handle}>
        <EpicSessionPresentationContext.Provider
          value={
            fixture.moving
              ? {
                  kind: "establishing",
                  targetHostId: null,
                  originalHostId: null,
                  retry: () => {},
                  openOnOriginalHost: () => {},
                }
              : null
          }
        >
          <CollabTileBody
            node={node}
            viewTabId="view-1"
            tileId="tile-1"
            isActive
            testId={TEST_ID}
          />
        </EpicSessionPresentationContext.Provider>
      </EpicSessionContext.Provider>
    </EpicSessionHostClientContext.Provider>
  );
}

function twoPaneTileElement(
  handle: OpenedStoreForTest,
  node: EpicNodeRef,
  paneId: string,
): ReactElement {
  return (
    <EpicSessionContext.Provider value={handle}>
      <SyncPillStateProbe />
      <CollabTileBody
        node={node}
        viewTabId={`view-${paneId}`}
        tileId={`tile-${paneId}`}
        isActive
        testId={`collab-tile-${paneId}`}
      />
    </EpicSessionContext.Provider>
  );
}

function insertParagraphAtStart(body: Y.XmlFragment, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  body.insert(0, [paragraph]);
}

/**
 * Lets a lease change (a fresh mount, or a rerender that swaps `node.id`)
 * cross the pipe: `useEpicArtifactBodyLease`'s layout effect calls
 * `acquireArtifactBodyLease` synchronously, but the attach itself is a worker
 * round trip that only advances on `flush()`.
 */
async function settleLeaseAttach(handle: OpenedStoreForTest): Promise<void> {
  await act(async () => {
    await handle.flush();
    await handle.flush();
  });
}

async function mountTile(
  handle: OpenedStoreForTest,
  node: EpicNodeRef,
): Promise<RenderResult> {
  const result = render(tileElement(handle, node, null));
  await settleLeaseAttach(handle);
  return result;
}

interface BodyTextReplacement {
  readonly previousText: string;
  readonly nextText: string;
}

interface BodyTextReplacementArgs {
  readonly editor: Editor;
  readonly bodyDoc: Y.Doc;
  readonly replacement: BodyTextReplacement;
  readonly rangeStart: number;
  readonly rangeEnd: number;
  readonly originalText: string;
}

interface BodyProjectionWitness {
  readonly mappedFrom: number;
  readonly mappedTo: number;
}

async function applyBodyTextReplacement({
  editor,
  bodyDoc,
  replacement,
  rangeStart,
  rangeEnd,
  originalText,
}: BodyTextReplacementArgs): Promise<BodyProjectionWitness> {
  const originalDocSize = editor.state.doc.content.size;
  const observedTransactions: Transaction[] = [];
  editor.on("transaction", ({ transaction }) => {
    if (transaction.docChanged) observedTransactions.push(transaction);
  });
  const donor = new Y.Doc();
  try {
    Y.applyUpdate(donor, Y.encodeStateAsUpdate(bodyDoc));
    const paragraph = donor
      .getXmlFragment(artifactBodyFragmentName(NODE_A.id))
      .get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("the seeded body paragraph must be an XML element");
    const textNode = paragraph.get(0);
    if (!(textNode instanceof Y.XmlText))
      throw new Error("the seeded body paragraph must contain text");
    const replacementOffset = originalText.indexOf(replacement.previousText);
    textNode.delete(replacementOffset, replacement.previousText.length);
    textNode.insert(replacementOffset, replacement.nextText);
    const update = Y.encodeStateAsUpdate(donor, Y.encodeStateVector(bodyDoc));
    act(() => Y.applyUpdate(bodyDoc, update));
  } finally {
    donor.destroy();
  }
  await waitFor(() => expect(observedTransactions).toHaveLength(1));
  const transaction = observedTransactions[0];
  expect(transaction.getMeta(ySyncPluginKey)).not.toBeUndefined();
  expect(transaction.steps.map((step) => step.constructor.name)).toEqual([
    "ReplaceStep",
  ]);
  expect(transaction.doc.content.size).toBe(originalDocSize);
  expect(editor.state.doc.textContent).toBe(
    originalText.replace(replacement.previousText, replacement.nextText),
  );
  return {
    mappedFrom: transaction.mapping.map(rangeStart, 1),
    mappedTo: transaction.mapping.map(rangeEnd, -1),
  };
}

async function applyRemoteBodyMutation(
  editor: Editor,
  bodyDoc: Y.Doc,
  artifactId: string,
  mutate: (body: Y.XmlFragment) => void,
): Promise<void> {
  const observedTransactions: Transaction[] = [];
  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    if (transaction.docChanged) observedTransactions.push(transaction);
  };
  editor.on("transaction", onTransaction);
  const base = new Y.Doc();
  const donor = new Y.Doc();
  try {
    Y.applyUpdate(base, Y.encodeStateAsUpdate(bodyDoc));
    Y.applyUpdate(donor, Y.encodeStateAsUpdate(bodyDoc));
    mutate(donor.getXmlFragment(artifactBodyFragmentName(artifactId)));
    const update = Y.encodeStateAsUpdate(donor, Y.encodeStateVector(base));
    act(() => Y.applyUpdate(bodyDoc, update));
  } finally {
    base.destroy();
    donor.destroy();
  }
  try {
    await waitFor(() => expect(observedTransactions).toHaveLength(1));
    expect(
      observedTransactions[0]?.getMeta(ySyncPluginKey),
    ).not.toBeUndefined();
  } finally {
    editor.off("transaction", onTransaction);
  }
}

async function replaceImageAtom(
  editor: Editor,
  bodyDoc: Y.Doc,
  rangeStart: number,
  rangeEnd: number,
): Promise<void> {
  const originalDocSize = editor.state.doc.content.size;
  const previousNode = editor.state.doc.nodeAt(rangeStart);
  expect(previousNode?.type.name).toBe("image");
  expect(editor.state.doc.textBetween(rangeStart, rangeEnd, " ")).toBe("");
  const observedTransactions: Transaction[] = [];
  editor.on("transaction", ({ transaction }) => {
    if (transaction.docChanged) observedTransactions.push(transaction);
  });
  const donor = new Y.Doc();
  try {
    Y.applyUpdate(donor, Y.encodeStateAsUpdate(bodyDoc));
    const fragment = donor.getXmlFragment(artifactBodyFragmentName(NODE_A.id));
    const imageIndex = fragment
      .toArray()
      .findIndex(
        (child) => child instanceof Y.XmlElement && child.nodeName === "image",
      );
    if (imageIndex === -1)
      throw new Error("the body must contain an image atom");
    fragment.delete(imageIndex, 1);
    const replacement = new Y.XmlElement("image");
    replacement.setAttribute("src", "images/replacement.png");
    replacement.setAttribute("alt", "");
    replacement.setAttribute("attachmentHash", "b".repeat(64));
    replacement.setAttribute("mediaType", "image/png");
    fragment.insert(imageIndex, [replacement]);
    const update = Y.encodeStateAsUpdate(donor, Y.encodeStateVector(bodyDoc));
    act(() => Y.applyUpdate(bodyDoc, update));
  } finally {
    donor.destroy();
  }
  await waitFor(() => expect(observedTransactions).toHaveLength(1));
  const transaction = observedTransactions[0];
  expect(transaction.getMeta(ySyncPluginKey)).not.toBeUndefined();
  expect(transaction.steps.map((step) => step.constructor.name)).toEqual([
    "ReplaceStep",
  ]);
  expect(transaction.doc.content.size).toBe(originalDocSize);
  expect(transaction.before.textBetween(rangeStart, rangeEnd, " ")).toBe("");
  expect(transaction.doc.textBetween(rangeStart, rangeEnd, " ")).toBe("");
  const replacementNode = transaction.doc.nodeAt(rangeStart);
  expect(replacementNode?.type.name).toBe("image");
  expect(replacementNode?.attrs.src).not.toBe(previousNode?.attrs.src);
}

describe("CollabTileBody reconnect copy (real store, fake transport)", () => {
  const opened: OpenedStoreForTest[] = [];
  const registries: OpenEpicSessionRegistry[] = [];

  afterEach(() => {
    fixture.mountDraftPopover = false;
    fixture.mountToolbar = false;
    fixture.mountThreadProbe = false;
    fixture.activateThread.mockReset();
    fixture.moving = false;
    fixture.commentsUnavailable = false;
    cleanup();
    renderedEditors.clear();
    for (const handle of opened.splice(0)) handle.dispose();
    for (const registry of registries.splice(0)) registry.disposeAll();
    useCommentThreadsStore.setState({ draftByEpicId: {} });
    useAuthStore.getState().setSignedOut();
  });

  beforeEach(() => {
    useAuthStore.getState().setSignedIn(
      {
        userId: TEST_USER_ID,
        userName: "Handover Test",
        email: "handover@example.test",
      },
      { userId: TEST_USER_ID, username: TEST_USER_ID },
      [],
    );
  });

  function rigUnderTest(): BodyRig {
    return rigUnderTestWithSeeds(new Map());
  }

  function rigUnderTestWithSeeds(
    hostSeeds: Map<string, HostBodySeed>,
  ): BodyRig {
    const rig = createBodyRig(hostSeeds, null);
    installTestOwedBodyWorkOwner(rig.handle);
    opened.push(rig.handle);
    return rig;
  }

  async function prepareLiveDraft(
    from: string,
    to: string,
    reply: Promise<CreateCommentThreadResponse> | undefined,
  ): Promise<PreparedHandover> {
    const quote = "quoted words";
    const originalText = `The quoted words remain visible here! ${"x".repeat(302)}`;
    expect(originalText).toHaveLength(340);
    const outgoingSeed = makeBodySeed("handover-seed", originalText);
    const outgoing = rigUnderTestWithSeeds(
      new Map([[NODE_A.id, outgoingSeed]]),
    );
    const queryClient = createAppQueryClient();
    const submitted: CreateCommentThreadRequest[] = [];
    const receivingClient = handoverClient(
      to,
      (request) => {
        submitted.push(request);
      },
      reply,
      undefined,
    );
    fixture.mountDraftPopover = true;
    await outgoing.announceEpoch("editor");
    const outgoingView = render(
      <QueryClientProvider client={queryClient}>
        {tileElement(
          outgoing.handle,
          COMMENT_NODE_A,
          handoverClient(from, undefined, undefined, undefined),
        )}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(outgoing.handle);
    await outgoing.seedDoc(NODE_A.id, "handover-seed", false);
    const outgoingEditor = latestBodyEditor();
    const bodyFragment = outgoing.handle.store
      .getState()
      .getArtifactFragment(NODE_A.id);
    if (outgoingEditor === undefined || bodyFragment === null)
      throw new Error("the real body editor and document must be mounted");
    const bodyDoc = bodyFragment.doc;
    if (bodyDoc === null)
      throw new Error("the body fragment must own a live document");

    const rangeStart = originalText.indexOf(quote) + 1;
    const rangeEnd = rangeStart + quote.length;
    outgoingEditor.commands.setTextSelection({
      from: rangeStart,
      to: rangeEnd,
    });
    const { startCommentDraft } = await vi.importActual<
      typeof import("@/lib/comments/start-comment-draft")
    >("@/lib/comments/start-comment-draft");
    const startResult = startCommentDraft(
      outgoingEditor,
      {
        epicId: EPIC_ID,
        tabId: "view-1",
        tileId: "tile-1",
        artifactId: NODE_A.id,
        bodyDoc,
      },
      useCommentThreadsStore.getState().setDraft,
    );
    if (!startResult.started || startResult.draft === null)
      throw new Error("the outgoing selected quote must start a real draft");
    const draft = startResult.draft;
    await waitFor(() => expect(composerEditors()).toHaveLength(1));
    typeIntoEditor(composerEditorAt(0), "Unsent words survive handover");
    expect(composerEditorAt(0).getText()).toBe("Unsent words survive handover");

    const projection = await applyBodyTextReplacement({
      editor: outgoingEditor,
      bodyDoc,
      replacement: { previousText: "here!", nextText: "there" },
      rangeStart,
      rangeEnd,
      originalText,
    });
    expect(projection.mappedFrom).toBeGreaterThanOrEqual(projection.mappedTo);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({
      draftId: draft.draftId,
      from: rangeStart,
      to: rangeEnd,
      quotedText: quote,
    });
    outgoingView.unmount();
    expect(screen.queryByTestId("editor-content")).toBeNull();

    return {
      draft,
      originalText,
      queryClient,
      quote,
      rangeEnd,
      rangeStart,
      receivingClient,
      submitted,
    };
  }

  async function mountReceivingTile(
    args: Pick<PreparedHandover, "queryClient" | "receivingClient">,
    seed: HostBodySeed,
  ): Promise<{ readonly rig: BodyRig; readonly view: RenderResult }> {
    const rig = rigUnderTestWithSeeds(new Map([[NODE_A.id, seed]]));
    await rig.announceEpoch("editor");
    const view = render(
      <QueryClientProvider client={args.queryClient}>
        {tileElement(rig.handle, COMMENT_NODE_A, args.receivingClient)}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(rig.handle);
    await rig.seedDoc(NODE_A.id, seed.docGuid, false);
    return { rig, view };
  }

  async function prepareBoundDraft(originalText: string) {
    const quote = "quoted words";
    const rangeStart = originalText.lastIndexOf(quote) + 1;
    const rangeEnd = rangeStart + quote.length;
    const seed = makeBodySeed("bound-draft-seed", originalText);
    const rig = rigUnderTestWithSeeds(new Map([[NODE_A.id, seed]]));
    const queryClient = createAppQueryClient();
    const submitted: CreateCommentThreadRequest[] = [];
    const client = handoverClient(
      "pool",
      (request) => {
        submitted.push(request);
      },
      undefined,
      undefined,
    );
    fixture.mountDraftPopover = true;
    const handoff: { current: EditorHandoff | null } = { current: null };
    Object.assign(rig.handle, {
      registerBodyEditorInstall: (
        _artifactId: string,
        value: EditorHandoff,
      ) => {
        handoff.current = value;
        return () => {
          handoff.current = null;
        };
      },
    });
    await rig.announceEpoch("editor");
    const view = render(
      <QueryClientProvider client={queryClient}>
        {tileElement(rig.handle, COMMENT_NODE_A, client)}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(rig.handle);
    await rig.seedDoc(NODE_A.id, seed.docGuid, false);
    const editor = latestBodyEditor();
    const bodyFragment = rig.handle.store
      .getState()
      .getArtifactFragment(NODE_A.id);
    if (editor === undefined || bodyFragment === null)
      throw new Error("the bound body editor and document must be mounted");
    const bodyDoc = bodyFragment.doc;
    if (bodyDoc === null)
      throw new Error("the body fragment must own a live document");
    editor.commands.setTextSelection({ from: rangeStart, to: rangeEnd });
    const { startCommentDraft } = await vi.importActual<
      typeof import("@/lib/comments/start-comment-draft")
    >("@/lib/comments/start-comment-draft");
    const result = startCommentDraft(
      editor,
      {
        epicId: EPIC_ID,
        tabId: "view-1",
        tileId: "tile-1",
        artifactId: NODE_A.id,
        bodyDoc,
      },
      useCommentThreadsStore.getState().setDraft,
    );
    if (!result.started || result.draft === null)
      throw new Error("the selected quote must start a real comment draft");
    const draft = result.draft;
    await waitFor(() => expect(composerEditors()).toHaveLength(1));
    typeIntoEditor(composerEditorAt(0), "Unsent words stay attached");
    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 3 });
    });
    expect(editor.state.selection.from).toBe(1);
    expect(editor.state.selection.to).toBe(3);
    return {
      handoff,
      bodyDoc,
      draft,
      editor,
      quote,
      rangeEnd,
      rangeStart,
      submitted,
      view,
      rig,
      queryClient,
      client,
    };
  }

  it("retains the composer when the successor updates before prop adoption", async () => {
    const args = await prepareBoundDraft("quoted words");
    const seed = makeBodySeed("synthetic-before-props", "quoted words");
    const receiving = rigUnderTestWithSeeds(new Map([[NODE_A.id, seed]]));
    await receiving.announceEpoch("editor");
    const release = receiving.handle.store
      .getState()
      .acquireArtifactBodyLease(NODE_A.id);
    try {
      await settleLeaseAttach(receiving.handle);
      await receiving.seedDoc(NODE_A.id, seed.docGuid, false);
      const fragment = receiving.handle.store
        .getState()
        .getArtifactFragment(NODE_A.id);
      const awareness = receiving.handle.store
        .getState()
        .getArtifactBodyAwareness(NODE_A.id);
      const doc = fragment?.doc ?? null;
      const handoff = args.handoff.current;
      if (
        doc === null ||
        fragment === null ||
        awareness === null ||
        handoff === null
      )
        throw new Error("Missing successor");
      const composer = composerEditorAt(0);
      const prepared = handoff.prepareInstall({ doc, fragment, awareness });
      if (prepared === null) throw new Error("Successor refused");
      act(() => {
        prepared.install();
        expect(
          useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
        ).not.toBeNull();
        const peer = new Y.XmlElement("paragraph");
        peer.insert(0, [new Y.XmlText("Synthetic peer addition")]);
        fragment.push([peer]);
        expect(
          useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
        ).not.toBeNull();
      });
      expect(composerEditorAt(0)).toBe(composer);
      act(() => {
        args.view.rerender(
          <QueryClientProvider client={args.queryClient}>
            {tileElement(receiving.handle, COMMENT_NODE_A, args.client)}
          </QueryClientProvider>,
        );
      });
      expect(composerEditorAt(0)).toBe(composer);
      expect(composer.getText()).toBe("Unsent words stay attached");
    } finally {
      release();
    }
  });

  it("retained handoff never reanchors a deleted duplicate quote onto the other occurrence", async () => {
    const args = await prepareBoundDraft("quoted words, then quoted words");
    const seed = makeBodySeed(
      "synthetic-successor",
      "quoted words, then changed words",
    );
    const receiving = rigUnderTestWithSeeds(new Map([[NODE_A.id, seed]]));
    await receiving.announceEpoch("editor");
    const release = receiving.handle.store
      .getState()
      .acquireArtifactBodyLease(NODE_A.id);
    try {
      await settleLeaseAttach(receiving.handle);
      await receiving.seedDoc(NODE_A.id, seed.docGuid, false);
      const { getArtifactFragment, getArtifactBodyAwareness } =
        receiving.handle.store.getState();
      const fragment = getArtifactFragment(NODE_A.id);
      const awareness = getArtifactBodyAwareness(NODE_A.id);
      const doc = fragment?.doc ?? null;
      if (doc === null || fragment === null || awareness === null)
        throw new Error("Successor fixture has no body");
      if (args.handoff.current === null)
        throw new Error("Handoff unregistered");
      const prepared = args.handoff.current.prepareInstall({
        doc,
        fragment,
        awareness,
      });
      if (prepared === null) throw new Error("Successor was refused");

      act(() => {
        prepared.install();
        const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
        expect(draft?.bodyDoc === args.bodyDoc).toBe(true);
        expect(draft?.from).toBe(args.rangeStart);
        args.view.rerender(
          <QueryClientProvider client={args.queryClient}>
            {tileElement(receiving.handle, COMMENT_NODE_A, args.client)}
          </QueryClientProvider>,
        );
      });
      expect(latestBodyEditor()).toBe(args.editor);
      const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
      expect(draft?.draftId).toBe(args.draft.draftId);
      expect(JSON.stringify(draft?.composer?.content)).toContain(
        "Unsent words stay attached",
      );
      expect({
        boundToSuccessor: draft?.bodyDoc === doc,
        from: draft?.from,
      }).toEqual({ boundToSuccessor: false, from: args.rangeStart });
    } finally {
      release();
    }
  });

  it("fallback never reanchors a deleted duplicate quote onto the other occurrence", async () => {
    const args = await prepareBoundDraft("quoted words, then quoted words");
    const seed = makeBodySeed(
      "synthetic-successor",
      "quoted words, then changed words",
    );
    const receiving = rigUnderTestWithSeeds(new Map([[NODE_A.id, seed]]));
    await receiving.announceEpoch("editor");
    const release = receiving.handle.store
      .getState()
      .acquireArtifactBodyLease(NODE_A.id);
    try {
      await settleLeaseAttach(receiving.handle);
      await receiving.seedDoc(NODE_A.id, seed.docGuid, false);
      const { getArtifactFragment, getArtifactBodyAwareness } =
        receiving.handle.store.getState();
      const fragment = getArtifactFragment(NODE_A.id);
      const awareness = getArtifactBodyAwareness(NODE_A.id);
      const doc = fragment?.doc ?? null;
      if (doc === null || fragment === null || awareness === null)
        throw new Error("Successor fixture has no body");
      if (args.handoff.current === null)
        throw new Error("Handoff unregistered");
      const prepared = args.handoff.current.prepareInstall({
        doc,
        fragment,
        awareness,
      });
      if (prepared === null) throw new Error("Successor was refused");

      const rejectInstall = vi
        .spyOn(args.editor.view, "updateState")
        .mockImplementationOnce(() => {
          throw new Error("Synthetic view installation fault");
        });
      act(() => {
        try {
          prepared.install();
        } catch (error) {
          prepared.fallback(error);
        }
        rejectInstall.mockRestore();
        const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
        expect(draft?.bodyDoc === args.bodyDoc).toBe(true);
        expect(draft?.from).toBe(args.rangeStart);
        args.view.rerender(
          <QueryClientProvider client={args.queryClient}>
            {tileElement(receiving.handle, COMMENT_NODE_A, args.client)}
          </QueryClientProvider>,
        );
      });
      await waitFor(() => {
        expect(latestBodyEditor()).not.toBe(args.editor);
        expect(latestBodyEditor()?.getText()).toBe(
          "quoted words, then changed words",
        );
      });
      const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
      expect(draft?.draftId).toBe(args.draft.draftId);
      expect(JSON.stringify(draft?.composer?.content)).toContain(
        "Unsent words stay attached",
      );
      expect({
        boundToSuccessor: draft?.bodyDoc === doc,
        from: draft?.from,
      }).toEqual({ boundToSuccessor: false, from: args.rangeStart });
    } finally {
      release();
    }
  });

  it("retains an open composer during a move and clears it on positive loss", async () => {
    const args = await prepareBoundDraft(
      "The quoted words remain visible here!",
    );
    const composer = composerEditorAt(0);
    fixture.moving = true;
    fixture.commentsUnavailable = true;
    args.view.rerender(
      <QueryClientProvider client={args.queryClient}>
        {tileElement(args.rig.handle, COMMENT_NODE_A, args.client)}
      </QueryClientProvider>,
    );
    expect(latestBodyEditor()).toBe(args.editor);
    expect(composerEditorAt(0)).toBe(composer);
    expect(composer.getText()).toBe("Unsent words stay attached");
    await args.rig.seedDoc(NODE_A.id, "bound-draft-seed", true);
    expect(useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]).toBeNull();
    expect(composerEditors()).toHaveLength(0);
  });

  it("offers sign-in before the text arrives and leaves a bound editor intact", async () => {
    const computer = localHostCredential("host-1");
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    const queryClient = createAppQueryClient();
    onTestFinished(() => queryClient.clear());
    render(
      <QueryClientProvider client={queryClient}>
        {tileElement(rig.handle, COMMENT_NODE_A, null)}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(rig.handle);
    computer.report("needs-reauth", false);
    expect(
      screen.getByText("Sign in again to open this document."),
    ).toBeTruthy();
    await rig.seedDoc(COMMENT_NODE_A.id, "text", true);
    expect(screen.queryByText("Sign in again")).toBeNull();
    const editor = latestBodyEditor();
    expect(editor).toBeDefined();
    computer.report("active", false);
    computer.report("needs-reauth", false);
    expect(latestBodyEditor()).toBe(editor);
  });

  it("a cold first open reported retrying keeps the skeleton, never a reconnect sentence", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    await mountTile(rig.handle, NODE_A);

    // THE EDGE. Nothing has been seeded yet - this is the FIRST answer the
    // tile gets, and it must not read as a lost connection.
    await rig.deliverUnavailable(NODE_A.id, false);

    const loading = screen.getByTestId(`${TEST_ID}-loading`);
    expect(loading.dataset.bodyBoundOnce).toBe("false");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/reconnect/i)).toBeNull();
  });

  it.each([
    { from: "computer", to: "pool" },
    { from: "pool", to: "computer" },
  ])(
    "restores a same-size live draft from $from on $to and submits the saved quote",
    async ({ from, to }) => {
      const args = await prepareLiveDraft(from, to, undefined);
      const currentText = args.originalText.replace("here!", "there");
      const { view } = await mountReceivingTile(
        args,
        makeBodySeed("handover-seed", currentText),
      );
      const editor = latestBodyEditor();
      if (editor === undefined)
        throw new Error("the receiving body editor must be mounted");
      await waitFor(() => {
        expect(composerEditors()).toHaveLength(1);
        expect(composerEditorAt(0).getText()).toBe(
          "Unsent words survive handover",
        );
        expect(editor.state.selection.from).toBe(args.rangeStart);
        expect(editor.state.selection.to).toBe(args.rangeEnd);
      });
      expect(editor.view.hasFocus()).toBe(false);
      expect(editor.state.doc.textBetween(args.rangeStart, args.rangeEnd)).toBe(
        args.quote,
      );

      fireEvent.click(screen.getByRole("button", { name: "Comment" }));
      await waitFor(() => {
        expect(args.submitted).toHaveLength(1);
        expect(args.submitted[0]?.quotedText).toBe(args.quote);
        expect(
          editor.state.doc.rangeHasMark(
            args.rangeStart,
            args.rangeEnd,
            editor.schema.marks.threadAnchor,
          ),
        ).toBe(true);
      });
      const anchoredText = editor.state.doc.textBetween(
        args.rangeStart,
        args.rangeEnd,
      );
      expect(anchoredText).toBe(args.quote);
      const anchor = editor.schema.marks.threadAnchor;
      const marks: string[] = [];
      editor.state.doc.nodesBetween(args.rangeStart, args.rangeEnd, (node) => {
        for (const mark of node.marks) {
          const threadId: unknown = mark.attrs.threadId;
          if (mark.type === anchor && typeof threadId === "string")
            marks.push(threadId);
        }
      });
      expect(marks).toContain("thread-handover");
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
      ).toBeNull();
      view.unmount();
    },
  );

  it("replays the mapped quote anchor to the host after a held create reply", async () => {
    const answer = createDeferred<CreateCommentThreadResponse>();
    const args = await prepareLiveDraft("computer", "pool", answer.promise);
    const currentText = args.originalText.replace("here!", "there");
    const { rig, view } = await mountReceivingTile(
      args,
      makeBodySeed("handover-seed", currentText),
    );
    const editor = latestBodyEditor();
    if (editor === undefined)
      throw new Error("the receiving body editor must be mounted");
    const writesBeforeSubmit = rig.outboundWrites.length;

    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(args.submitted).toHaveLength(1));
    expect(args.submitted[0]?.quotedText).toBe(args.quote);

    const insertedPrefix = "Well, ";
    act(() => {
      editor.commands.insertContentAt(1, insertedPrefix);
    });
    const mappedFrom = args.rangeStart + insertedPrefix.length;
    const mappedTo = args.rangeEnd + insertedPrefix.length;
    await settleLeaseAttach(rig.handle);
    expect(editor.state.doc.textBetween(mappedFrom, mappedTo)).toBe(args.quote);
    expect(
      editor.state.doc.rangeHasMark(
        mappedFrom,
        mappedTo,
        editor.schema.marks.threadAnchor,
      ),
    ).toBe(false);
    expect(rig.outboundWrites).toHaveLength(writesBeforeSubmit + 1);
    await rig.applyAndAcknowledgeFirstWrite(NODE_A.id);
    const writesAfterPrefixAck = rig.outboundWrites.length;
    expect(
      rig.readBodyAfterOutboundWrites(NODE_A.id, writesAfterPrefixAck),
    ).toMatchObject({ text: `${insertedPrefix}${currentText}`, anchors: [] });

    answer.resolve({ threadId: "thread-held-remap", commentId: "comment-1" });
    await waitFor(() => {
      expect(
        editor.state.doc.rangeHasMark(
          mappedFrom,
          mappedTo,
          editor.schema.marks.threadAnchor,
        ),
      ).toBe(true);
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
      ).toBeNull();
    });
    await settleLeaseAttach(rig.handle);
    await waitFor(() =>
      expect(rig.outboundWrites).toHaveLength(writesAfterPrefixAck + 1),
    );

    expect(
      rig.readBodyAfterOutboundWrites(NODE_A.id, writesAfterPrefixAck),
    ).toEqual({
      text: `${insertedPrefix}${currentText}`,
      anchors: [
        {
          threadId: "thread-held-remap",
          text: args.quote,
          from: mappedFrom,
          to: mappedTo,
        },
      ],
    });
    view.unmount();
  });

  it("keeps a hidden draft across an older shorter seed and restores it when a Yjs projection contains the quote", async () => {
    const args = await prepareLiveDraft("computer", "pool", undefined);
    const staleText = args.originalText.replace("quoted ", "");
    const staleSeed = makeBodySeed("handover-seed", staleText);
    const { rig, view } = await mountReceivingTile(args, staleSeed);
    const editor = latestBodyEditor();
    if (editor === undefined)
      throw new Error("the receiving body editor must be mounted");
    expect(editor.state.doc.textContent).toBe(staleText);
    expect(composerEditors()).toHaveLength(0);
    expectRetainedComposerText({
      draft: useCommentThreadsStore.getState().draftByEpicId[EPIC_ID] ?? null,
      draftId: args.draft.draftId,
      from: args.rangeStart,
      to: args.rangeEnd,
      quotedText: args.quote,
    });

    const mismatchUpdate = makeWholeBodyReplacementUpdate(
      staleSeed,
      NODE_A.id,
      staleText.replace("visible", "still"),
    );
    await rig.deliverDocUpdate(NODE_A.id, staleSeed.docGuid, mismatchUpdate);
    const mismatchSeed = applyUpdateToBodySeed(staleSeed, mismatchUpdate);
    expect(composerEditors()).toHaveLength(0);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({
      draftId: args.draft.draftId,
      from: args.rangeStart,
      to: args.rangeEnd,
      quotedText: args.quote,
    });

    const matchingUpdate = makeWholeBodyReplacementUpdate(
      mismatchSeed,
      NODE_A.id,
      args.originalText.replace("here!", "there"),
    );
    await rig.deliverDocUpdate(NODE_A.id, mismatchSeed.docGuid, matchingUpdate);
    await waitFor(() => {
      expect(composerEditors()).toHaveLength(1);
      expect(composerEditorAt(0).getText()).toBe(
        "Unsent words survive handover",
      );
      expect(editor.state.selection.from).toBe(args.rangeStart);
      expect(editor.state.selection.to).toBe(args.rangeEnd);
    });
    expect(editor.view.hasFocus()).toBe(false);
    expect(editor.state.doc.textBetween(args.rangeStart, args.rangeEnd)).toBe(
      args.quote,
    );
    view.unmount();
  });

  it("restores a hidden comment draft during install without rebuilding or writing either body", async () => {
    const args = await prepareLiveDraft("computer", "pool", undefined);
    const staleText = args.originalText.replace("quoted ", "");
    const staleSeed = makeBodySeed("stale-draft", staleText);
    const rig = rigUnderTestWithSeeds(new Map([[NODE_A.id, staleSeed]]));
    const registration: { current: EditorHandoff | null } = { current: null };
    Object.assign(rig.handle, {
      registerBodyEditorInstall: (
        _artifactId: string,
        handoff: EditorHandoff,
      ) => {
        registration.current = handoff;
        return () => {
          registration.current = null;
        };
      },
    });
    await rig.announceEpoch("editor");
    const view = render(
      <QueryClientProvider client={args.queryClient}>
        {tileElement(rig.handle, COMMENT_NODE_A, args.receivingClient)}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(rig.handle);
    await rig.seedDoc(NODE_A.id, staleSeed.docGuid, false);
    const editor = latestBodyEditor();
    const outgoing =
      rig.handle.store.getState().getArtifactFragment(NODE_A.id)?.doc ?? null;
    const handoff = registration.current;
    if (editor === undefined || outgoing === null || handoff === null)
      throw new Error("Expected a mounted editor with a registered handoff");
    expect(editor.getText()).toBe(staleText);
    expect(composerEditors()).toHaveLength(0);

    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(artifactBodyFragmentName(NODE_A.id));
    Y.applyUpdate(
      doc,
      makeBodySeed("restored-draft", args.originalText).update,
    );
    const awareness = new Awareness(doc);
    const outgoingWrite = vi.fn();
    const successorWrite = vi.fn();
    outgoing.on("update", outgoingWrite);
    doc.on("update", successorWrite);
    try {
      expect(handoff.drain()).toBe(true);
      const prepared = handoff.prepareInstall({ doc, fragment, awareness });
      if (prepared === null) throw new Error("Successor was refused");
      const successorTransaction = vi.fn();
      doc.on("afterTransaction", successorTransaction);
      try {
        act(() => {
          try {
            prepared.install();
          } catch (error) {
            prepared.fallback(error);
            throw error;
          }
        });
      } finally {
        doc.off("afterTransaction", successorTransaction);
      }
      expect(successorTransaction).toHaveBeenCalled();
      expect(successorWrite).not.toHaveBeenCalled();
      expect(outgoingWrite).not.toHaveBeenCalled();
      expect(latestBodyEditor()).toBe(editor);
      expect(handoff.ownsBinding({ doc, fragment, awareness })).toBe(true);
      expect([editor.state.selection.from, editor.state.selection.to]).toEqual([
        args.rangeStart,
        args.rangeEnd,
      ]);
      expect(composerEditorAt(0).getText()).toBe(
        "Unsent words survive handover",
      );
    } finally {
      view.unmount();
      outgoing.off("update", outgoingWrite);
      awareness.destroy();
      doc.destroy();
    }
  });

  it("keeps an unmatched replacement hidden until an own body edit retires the draft", async () => {
    const args = await prepareLiveDraft("pool", "computer", undefined);
    const staleText = args.originalText.replace("quoted ", "");
    const { view } = await mountReceivingTile(
      args,
      makeBodySeed("handover-seed", staleText),
    );
    const editor = latestBodyEditor();
    if (editor === undefined)
      throw new Error("the receiving body editor must be mounted");
    expect(editor.state.doc.textContent).toBe(staleText);
    expect(composerEditors()).toHaveLength(0);
    expectRetainedComposerText({
      draft: useCommentThreadsStore.getState().draftByEpicId[EPIC_ID] ?? null,
      draftId: args.draft.draftId,
      from: args.rangeStart,
      to: args.rangeEnd,
      quotedText: args.quote,
    });

    act(() => {
      editor.commands.insertContent("local edit");
    });
    await waitFor(() => {
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
      ).toBeNull();
      expect(composerEditors()).toHaveLength(0);
    });
    view.unmount();
  });

  it("retires a hidden draft when the receiving body is terminally unavailable", async () => {
    const args = await prepareLiveDraft("pool", "computer", undefined);
    const staleText = args.originalText.replace("quoted ", "");
    const { rig, view } = await mountReceivingTile(
      args,
      makeBodySeed("handover-seed", staleText),
    );
    expect(composerEditors()).toHaveLength(0);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({
      draftId: args.draft.draftId,
      quotedText: args.quote,
    });

    await rig.deliverUnavailable(NODE_A.id, true);
    await waitFor(() => {
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
      ).toBeNull();
    });
    view.unmount();
  });

  it("retires a hidden draft on sign-out after its tile unmounts while the epic stays open", async () => {
    const args = await prepareLiveDraft("pool", "computer", undefined);
    const staleText = args.originalText.replace("quoted ", "");
    const { rig, view } = await mountReceivingTile(
      args,
      makeBodySeed("handover-seed", staleText),
    );
    expect(composerEditors()).toHaveLength(0);
    expectRetainedComposerText({
      draft: useCommentThreadsStore.getState().draftByEpicId[EPIC_ID] ?? null,
      draftId: args.draft.draftId,
      from: args.rangeStart,
      to: args.rangeEnd,
      quotedText: args.quote,
    });

    view.unmount();
    expect(rig.handle.store.getState().epicId).toBe(EPIC_ID);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({ draftId: args.draft.draftId });

    useAuthStore.getState().setSignedOut();

    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toBeUndefined();
    expect(rig.handle.store.getState().epicId).toBe(EPIC_ID);
  });

  function paragraphText(body: Y.XmlFragment): Y.XmlText {
    const paragraph = body.get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected paragraph");
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("expected text");
    return text;
  }

  it("tracks a remote insert before the quote independently of the editor selection and submits the shifted range", async () => {
    const args = await prepareBoundDraft(
      "The quoted words remain visible here!",
    );
    const insertText = "A remote prefix ";
    await applyRemoteBodyMutation(
      args.editor,
      args.bodyDoc,
      NODE_A.id,
      (body) => {
        const text = paragraphText(body);
        text.insert("The ".length, insertText);
      },
    );

    const from = args.rangeStart + insertText.length;
    const to = args.rangeEnd + insertText.length;
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
    ).toMatchObject({
      from,
      to,
      quotedText: args.quote,
    });
    expect(args.editor.state.doc.textBetween(from, to)).toBe(args.quote);
    expect(args.editor.state.selection.from).toBe(1);
    expect(args.editor.state.selection.to).toBe(3);
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => {
      expect(args.submitted).toHaveLength(1);
      expect(args.submitted[0]?.quotedText).toBe(args.quote);
      expect(
        args.editor.state.doc.rangeHasMark(
          from,
          to,
          args.editor.schema.marks.threadAnchor,
        ),
      ).toBe(true);
    });
    expect(args.editor.state.doc.textBetween(from, to)).toBe(args.quote);
    args.view.unmount();
  });

  it("still posts to the original words when a peer types at the end", async () => {
    const args = await prepareBoundDraft(
      "The quoted words remain visible here!",
    );
    await applyRemoteBodyMutation(
      args.editor,
      args.bodyDoc,
      NODE_A.id,
      (body) => {
        paragraphText(body).insert(
          "The quoted words".length,
          " appended remotely",
        );
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(args.submitted).toHaveLength(1));
    expect(args.submitted[0]?.quotedText).toBe(args.quote);
    await waitFor(() =>
      expect(
        args.editor.state.doc.rangeHasMark(
          args.rangeStart,
          args.rangeStart + args.quote.length,
          args.editor.schema.marks.threadAnchor,
        ),
      ).toBe(true),
    );
    args.view.unmount();
  });

  function expectCopyOnly(submitted: CreateCommentThreadRequest[]) {
    expect(composerEditorAt(0).getText()).toBe("Unsent words stay attached");
    expect(
      screen.getByRole("dialog", { name: "New comment" }).textContent,
    ).toContain('"quoted words"');
    expect(screen.getByText(/Copy your comment/)).toBeTruthy();
    const button = screen.getByRole("button", { name: "Comment" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(submitted).toEqual([]);
  }

  it("keeps a blocked comment across a fresh editor and further typing", async () => {
    const args = await prepareBoundDraft("quoted words");
    act(() => {
      args.editor.commands.deleteRange({
        from: args.rangeStart,
        to: args.rangeEnd,
      });
    });
    expectCopyOnly(args.submitted);
    args.view.unmount();
    const next = await mountReceivingTile(
      { queryClient: args.queryClient, receivingClient: args.client },
      makeBodySeed("fresh-editor", "other plans"),
    );
    expectCopyOnly(args.submitted);
    const editor = latestBodyEditor();
    if (!editor || editor === args.editor)
      throw new Error("missing fresh editor");
    act(() => {
      editor.commands.insertContentAt(1, "!");
    });
    expectCopyOnly(args.submitted);
    next.view.unmount();
  });

  it("keeps a blocked comment in view when the window shrinks", async ({
    onTestFinished,
  }) => {
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockReturnValue(900);
    const width = vi
      .spyOn(Element.prototype, "clientWidth", "get")
      .mockReturnValue(900);
    onTestFinished(() => {
      height.mockRestore();
      width.mockRestore();
    });
    const args = await prepareBoundDraft("quoted words");
    const box = screen.getByRole("dialog", { name: "New comment" });
    Object.defineProperty(box, "offsetHeight", { value: 120 });
    vi.spyOn(args.editor.view, "coordsAtPos").mockReturnValue({
      top: 550,
      bottom: 572,
      left: 20,
      right: 20,
    });
    const top = () => Number(/, (-?\d+)px,/.exec(box.style.transform)?.[1]);
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(top()).toBeGreaterThan(350));
    act(() => {
      args.editor.commands.deleteRange({
        from: args.rangeStart,
        to: args.rangeEnd,
      });
    });
    expectCopyOnly(args.submitted);
    height.mockReturnValue(350);
    fireEvent(window, new Event("resize"));
    await waitFor(() =>
      expect(top() + box.offsetHeight).toBeLessThanOrEqual(350),
    );
    expect(top()).toBeGreaterThanOrEqual(0);
    args.view.unmount();
  });

  it.each(["inside", "whole quote", "word by word"])(
    "keeps the comment for copying after local changes (%s)",
    async (change) => {
      const args = await prepareBoundDraft(
        "The quoted words remain visible here!",
      );
      const from = args.rangeStart;
      const to = from + args.quote.length;
      act(() => {
        if (change === "inside")
          args.editor.commands.insertContentAt(from + 6, "-changed");
        else if (change === "whole quote")
          args.editor.commands.insertContentAt({ from, to }, "other plans");
        else {
          args.editor.commands.insertContentAt({ from: to - 5, to }, "plans");
          args.editor.commands.insertContentAt({ from, to: from + 6 }, "other");
        }
      });
      expectCopyOnly(args.submitted);
      args.view.unmount();
    },
  );

  it.each([
    "inside",
    "partial deletion",
    "quote",
    "paragraph",
    "replacement",
    "only space left",
    "one update",
    "three updates",
  ])(
    "keeps the comment for copying after a peer changes the quote (%s)",
    async (change) => {
      const args = await prepareBoundDraft(
        "The quoted words remain visible here!",
      );
      const remote = (changeBody: (body: Y.XmlFragment) => void) =>
        applyRemoteBodyMutation(
          args.editor,
          args.bodyDoc,
          NODE_A.id,
          changeBody,
        );
      const from = "The ".length;
      const insert = (text: Y.XmlText) => text.insert(from + 6, "other plans");
      const removeEnd = (text: Y.XmlText) =>
        text.delete(from + "quotedother plans".length, 6);
      if (change === "three updates") {
        await remote((body) => insert(paragraphText(body)));
        await remote((body) => removeEnd(paragraphText(body)));
        await remote((body) => paragraphText(body).delete(from, 6));
      } else {
        await remote((body) => {
          if (change === "paragraph") return body.delete(0, body.length);
          const text = paragraphText(body);
          if (change === "inside") return insert(text);
          if (change === "partial deletion") return text.delete(from, 7);
          if (change === "one update") {
            insert(text);
            removeEnd(text);
            return text.delete(from, 6);
          }
          if (change === "only space left") {
            text.delete(from + 7, 5);
            text.insert(from + 6, "other");
            return text.delete(from, 6);
          }
          text.delete(from, args.quote.length);
          if (change === "replacement") text.insert(from, "other words");
        });
      }
      expectCopyOnly(args.submitted);
      args.view.unmount();
    },
  );

  it("keeps the text of an HTML-only image paste while image insertion is held", async () => {
    const rig = rigUnderTestWithSeeds(
      new Map([[NODE_A.id, makeBodySeed("held-html-paste", "")]]),
    );
    await rig.announceEpoch("editor");
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        {tileElement(
          rig.handle,
          COMMENT_NODE_A,
          handoverClient("pool-html", undefined, undefined, undefined),
        )}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(rig.handle);
    await rig.seedDoc(NODE_A.id, "held-html-paste", false);
    const editor = latestBodyEditor();
    if (editor === undefined)
      throw new Error("the body editor must be mounted");
    act(() => {
      rig.handle.store.setState((state) => ({
        artifactRooms: {
          ...state.artifactRooms,
          reconnectingByArtifactId: {
            ...state.artifactRooms.reconnectingByArtifactId,
            [NODE_A.id]: true,
          },
        },
      }));
    });
    const html =
      '<p>kept <strong>words</strong></p><img src="https://example.test/x.png">';
    const data: Record<string, string> = { "text/html": html };
    const transfer = {
      files: [],
      items: [],
      types: ["text/html"],
      getData: (type: string) => data[type] ?? "",
    };
    const target = screen.getByTestId("editor-content");
    const notPrevented = fireEvent.paste(target, { clipboardData: transfer });
    expect(notPrevented).toBe(false);
    expect(editor.state.doc.textContent).toBe("kept words");
    const marks: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.isText && node.text === "words")
        marks.push(...node.marks.map((mark) => mark.type.name));
    });
    expect(marks).toEqual(["bold"]);
    // The image hook's paste handler (the Prepare entry) is never reached.
    // The hook is mocked here, so this proves no hook call, not no RPC.
    expect(imagePasteHandlers.onPaste).not.toHaveBeenCalled();
    let images = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === "image") images += 1;
    });
    expect(images).toBe(0);
  });

  describe("with the real image paste hook", () => {
    const tinyPng = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      ),
      (c) => c.charCodeAt(0),
    );

    function clipboard(
      flavors: Record<string, string>,
      files: ReadonlyArray<File>,
    ) {
      return {
        files,
        types: [
          ...Object.keys(flavors),
          ...(files.length > 0 ? ["Files"] : []),
        ],
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
        })),
        getData: (type: string) => flavors[type] ?? "",
      };
    }

    function setReconnecting(rig: BodyRig, reconnecting: boolean): void {
      act(() => {
        rig.handle.store.setState((state) => ({
          artifactRooms: {
            ...state.artifactRooms,
            reconnectingByArtifactId: {
              ...state.artifactRooms.reconnectingByArtifactId,
              [NODE_A.id]: reconnecting ? true : undefined,
            },
          },
        }));
      });
    }

    function nodeNames(editor: Editor): string[] {
      const names: string[] = [];
      editor.state.doc.descendants((node) => {
        names.push(node.type.name);
      });
      return names;
    }

    async function mountBody(text: string): Promise<{
      readonly rig: BodyRig;
      readonly editor: Editor;
    }> {
      realImagePaste.enabled = true;
      imageOperations.prepareBytes.mockReset();
      imageOperations.prepareRemote.mockReset();
      const rig = rigUnderTestWithSeeds(
        new Map([[NODE_A.id, makeBodySeed("real-hook-paste", text)]]),
      );
      await rig.announceEpoch("editor");
      render(
        <QueryClientProvider client={createAppQueryClient()}>
          {tileElement(
            rig.handle,
            COMMENT_NODE_A,
            handoverClient("pool-real-hook", undefined, undefined, undefined),
          )}
        </QueryClientProvider>,
      );
      await settleLeaseAttach(rig.handle);
      await rig.seedDoc(NODE_A.id, "real-hook-paste", false);
      const editor = latestBodyEditor();
      if (editor === undefined)
        throw new Error("the body editor must be mounted");
      return { rig, editor };
    }

    afterEach(() => {
      realImagePaste.enabled = false;
    });

    describe("a held paste that carries no text of its own", () => {
      const IMAGE_URL = "https://example.test/test.png";

      async function mountHeldSentence() {
        const mounted = await mountBody("keep this text");
        setReconnecting(mounted.rig, true);
        return mounted;
      }

      function paste(html: string): boolean {
        return fireEvent.paste(screen.getByTestId("editor-content"), {
          clipboardData: clipboard({ "text/html": html }, []),
        });
      }

      it.each([
        { label: "a bare image", html: `<img src="${IMAGE_URL}">` },
        {
          label: "an image in its own paragraph",
          html: `<p><img src="${IMAGE_URL}"></p>`,
        },
        {
          label: "an image with a trailing line break",
          html: `<p><img src="${IMAGE_URL}"><br></p>`,
        },
        {
          label: "an image copied from a table cell",
          html: `<table data-pm-slice="1 1 -3 [&quot;table&quot;,null,&quot;tableRow&quot;,null]"><tbody><tr><td><p><img src="${IMAGE_URL}"></p></td></tr></tbody></table>`,
        },
      ])(
        "leaves the text and the selected word alone for $label",
        async ({ html }) => {
          const { editor } = await mountHeldSentence();
          editor.commands.setTextSelection({ from: 6, to: 10 });
          expect(editor.state.doc.textBetween(6, 10)).toBe("this");

          expect(paste(html)).toBe(false);

          expect(editor.state.doc.textContent).toBe("keep this text");
          expect(editor.state.doc.childCount).toBe(1);
          expect(editor.state.selection.from).toBe(6);
          expect(editor.state.selection.to).toBe(10);
          expect(nodeNames(editor)).not.toContain("image");
          expect(imageOperations.prepareBytes).not.toHaveBeenCalled();
          expect(imageOperations.prepareRemote).not.toHaveBeenCalled();
        },
      );

      it("inserts only the text of a mixed text and image paste over the selected word", async () => {
        const { editor } = await mountHeldSentence();
        editor.commands.setTextSelection({ from: 6, to: 10 });

        expect(paste(`<p>new <img src="${IMAGE_URL}"></p>`)).toBe(false);

        expect(editor.state.doc.textContent).toBe("keep new text");
        expect(editor.state.doc.childCount).toBe(1);
        expect(nodeNames(editor)).not.toContain("image");
        expect(imageOperations.prepareBytes).not.toHaveBeenCalled();
      });

      it("keeps a non-text node that comes with the image", async () => {
        const { editor } = await mountHeldSentence();
        editor.commands.setTextSelection({ from: 6, to: 10 });

        expect(paste(`<hr><img src="${IMAGE_URL}">`)).toBe(false);

        expect(nodeNames(editor)).toContain("horizontalRule");
        expect(nodeNames(editor)).not.toContain("image");
        expect(imageOperations.prepareBytes).not.toHaveBeenCalled();
      });

      it("adds no paragraph when an image-only paste meets a collapsed cursor", async () => {
        const { editor } = await mountHeldSentence();
        editor.commands.setTextSelection(6);

        expect(paste(`<img src="${IMAGE_URL}">`)).toBe(false);

        expect(editor.state.doc.textContent).toBe("keep this text");
        expect(editor.state.doc.childCount).toBe(1);
        expect(editor.state.selection.from).toBe(6);
        expect(editor.state.selection.to).toBe(6);
        expect(imageOperations.prepareBytes).not.toHaveBeenCalled();
      });
    });

    const clipboardPicture = {
      type: "image",
      attrs: {
        src: "images/shot.png",
        attachmentHash: "b".repeat(64),
        mediaType: "image/png",
      },
    };

    it.each(["writable", "read-only"] as const)(
      "refuses a cross-task drop on a %s page before Tiptap can delete the source",
      async (mode) => {
        const { editor: target, rig } = await mountBody("keep this text");
        if (mode === "read-only")
          await rig.seedDoc(NODE_A.id, "real-hook-paste", true);
        expect(target.isEditable).toBe(mode === "writable");
        const source = page("another-task");
        const container = document.createElement("div");
        document.body.append(container);
        container.append(source.view.dom);
        onTestFinished(() => container.remove());
        source.commands.setContent({
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "moving" }] },
            clipboardPicture,
          ],
        });
        source.commands.selectAll();
        const before = source.getJSON();
        const targetBefore = target.getJSON();
        const dataTransfer = pageClipboard().data;
        using _start = vi
          .spyOn(source.view, "posAtCoords")
          .mockReturnValue({ pos: 1, inside: 0 });
        using _end = vi
          .spyOn(target.view, "posAtCoords")
          .mockReturnValue({ pos: 1, inside: 0 });
        reportableErrorToast.mockClear();
        vi.useFakeTimers();
        try {
          fireEvent.dragStart(source.view.dom, { dataTransfer });
          fireEvent.drop(target.view.dom, { dataTransfer });
          fireEvent.dragEnd(source.view.dom, { dataTransfer });
          // Tiptap schedules source deletion ten milliseconds after an external drop.
          act(() => {
            vi.advanceTimersByTime(15);
          });
          expect(source.getJSON()).toEqual(before);
          expect(target.getJSON()).toEqual(targetBefore);
          expect(reportableErrorToast).toHaveBeenCalledOnce();
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it.each(["cell", "text"] as const)(
      "keeps the selected %s when another task's picture leaves only empty blocks",
      async (kind) => {
        const { editor: target } = await mountBody("keep this text");
        const source = page("another-task");
        const clip = pageClipboard();
        if (kind === "cell") {
          source.commands.setContent(table([clipboardPicture]));
          target.commands.setContent(
            "<table><tbody><tr><td>keep</td></tr></tbody></table>",
          );
          for (const editor of [source, target]) {
            editor.view.dispatch(
              editor.state.tr.setSelection(
                CellSelection.create(editor.state.doc, 2),
              ),
            );
          }
        } else {
          source.commands.setContent({
            type: "doc",
            content: [clipboardPicture, { type: "paragraph" }],
          });
          source.commands.selectAll();
          target.commands.setTextSelection({ from: 6, to: 10 });
        }
        const before = target.state;
        clip.send(source, "copy");
        reportableErrorToast.mockClear();
        clip.send(target, "paste");
        expect(reportableErrorToast).toHaveBeenCalledOnce();
        expect(target.state.doc.eq(before.doc)).toBe(true);
        expect(target.state.selection.eq(before.selection)).toBe(true);
      },
    );

    it.each(["paste", "drop"] as const)(
      "keeps a picture from this task on %s while its server moves",
      async (gesture) => {
        const { rig, editor } = await mountBody("");
        setReconnecting(rig, true);
        const picture = editor.schema.nodes.image.create(
          clipboardPicture.attrs,
        );
        const { dom, text } = editor.view.serializeForClipboard(
          new Slice(Fragment.from(picture), 0, 0),
        );
        const data = clipboard(
          { "text/html": dom.innerHTML, "text/plain": text },
          [],
        );
        if (gesture === "paste") {
          fireEvent.paste(editor.view.dom, { clipboardData: data });
        } else {
          using _hit = vi
            .spyOn(editor.view, "posAtCoords")
            .mockReturnValue({ pos: 1, inside: 0 });
          fireEvent.drop(editor.view.dom, { dataTransfer: data });
        }
        expect(editor.getJSON().content).toContainEqual(picture.toJSON());
        expect(imageOperations.prepareBytes).not.toHaveBeenCalled();
        expect(imageOperations.prepareRemote).not.toHaveBeenCalled();
      },
    );

    it("keeps formatted list text and never reaches Prepare for a held HTML-only image paste", async () => {
      const { rig, editor } = await mountBody("");
      setReconnecting(rig, true);
      const html =
        '<p>lead <strong>bold</strong></p><ul><li><p>one</p></li><li><p>two</p></li></ul><img src="https://example.test/x.png">';
      const notPrevented = fireEvent.paste(
        screen.getByTestId("editor-content"),
        {
          clipboardData: clipboard({ "text/html": html }, []),
        },
      );
      expect(notPrevented).toBe(false);
      expect(editor.state.doc.textContent).toBe("lead boldonetwo");
      expect(nodeNames(editor)).toEqual(
        expect.arrayContaining(["bulletList", "listItem"]),
      );
      expect(nodeNames(editor)).not.toContain("image");
      let boldText = "";
      editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((mark) => mark.type.name === "bold"))
          boldText += node.text;
      });
      expect(boldText).toBe("bold");
      expect(imageOperations.prepareBytes).not.toHaveBeenCalled();
      expect(imageOperations.prepareRemote).not.toHaveBeenCalled();
    });

    it("reaches Prepare for an admitted image and keeps normal formatted paste once writable", async () => {
      const { rig, editor } = await mountBody("");
      imageOperations.prepareBytes.mockReturnValue(
        new Promise(() => undefined),
      );
      // The rig seeds only the body; a writable tile also needs the artifact
      // row the server-readiness check resolves.
      act(() => {
        rig.handle.store.setState({
          artifacts: {
            byId: {
              [NODE_A.id]: {
                id: NODE_A.id,
                kind: "spec",
                title: "notes-a",
                folderName: "",
                parentId: null,
                artifactRoomId: null,
                createdAt: 0,
                updatedAt: 0,
                status: null,
                createdManually: true,
              },
            },
            allIds: [NODE_A.id],
          },
        });
      });
      setReconnecting(rig, false);
      const target = screen.getByTestId("editor-content");
      const image = new File([tinyPng], "shot.png", { type: "image/png" });
      fireEvent.paste(target, { clipboardData: clipboard({}, [image]) });
      await waitFor(() =>
        expect(imageOperations.prepareBytes).toHaveBeenCalledTimes(1),
      );

      act(() => {
        editor.commands.focus();
      });
      fireEvent.paste(editor.view.dom, {
        clipboardData: clipboard(
          { "text/html": "<p>plain <strong>formatted</strong></p>" },
          [],
        ),
      });
      expect(editor.state.doc.textContent).toContain("plain formatted");
      let boldText = "";
      editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((mark) => mark.type.name === "bold"))
          boldText += node.text;
      });
      expect(boldText).toBe("formatted");
      expect(imageOperations.prepareBytes).toHaveBeenCalledTimes(1);
    });

    describe("an image pasted while the task moves between servers", () => {
      const ARTIFACT_ROW = {
        id: NODE_A.id,
        kind: "spec" as const,
        title: "notes-a",
        folderName: "",
        parentId: null,
        artifactRoomId: null,
        createdAt: 0,
        updatedAt: 0,
        status: null,
        createdManually: true,
      };

      interface Deferred<T> {
        readonly promise: Promise<T>;
        readonly resolve: (value: T) => void;
      }
      function deferred<T>(): Deferred<T> {
        let resolve: (value: T) => void = () => undefined;
        const promise = new Promise<T>((r) => {
          resolve = r;
        });
        return { promise, resolve };
      }

      function preparation(operationId: string) {
        return {
          ok: true as const,
          operationId,
          src: "images/shot.png",
          attachmentHash: "b".repeat(64),
          mediaType: "image/png",
        };
      }

      const plainSeed = (): HostBodySeed =>
        makeBodySeed("real-hook-paste", "hello world");

      /** "hello world", then an image another paste committed earlier. */
      function seedWithCommittedImage(): HostBodySeed {
        const donor = new Y.Doc();
        const body = donor.getXmlFragment(artifactBodyFragmentName(NODE_A.id));
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText("hello world")]);
        const image = new Y.XmlElement("image");
        image.setAttribute("src", "images/shot.png");
        image.setAttribute("alt", "shot.png");
        image.setAttribute("attachmentHash", "b".repeat(64));
        image.setAttribute("mediaType", "image/png");
        body.insert(0, [paragraph, image]);
        const seed = {
          docGuid: "real-hook-paste",
          update: Y.encodeStateAsUpdate(donor),
          stateVectorBase64: encodeDocStateVectorBase64(donor),
        };
        donor.destroy();
        return seed;
      }

      interface Prepare {
        readonly server: string;
        readonly reconnecting: boolean;
        readonly bytes: Uint8Array;
      }

      async function mountMovable(seed: HostBodySeed) {
        reportableErrorToast.mockReset();
        imageOperations.commit.mockReset();
        imageOperations.abort.mockReset();
        realImagePaste.enabled = true;
        attachmentOnServers.held = false;
        for (const server of ["server-a", "server-b"])
          recordNegotiatedHostManifest(server, {
            "epic.fetchArtifactAttachment": { major: 1, minor: 1 },
          });
        imageOperations.prepareBytes.mockReset();
        // Keep the session client addressable from the registered handle after
        // the editor tile closes.
        const rig = createBodyRig(new Map([[NODE_A.id, seed]]), TEST_USER_ID);
        installTestOwedBodyWorkOwner(rig.handle);
        opened.push(rig.handle);
        await rig.announceEpoch("editor");
        const queryClient = createAppQueryClient();
        const clientA = handoverClient(
          "server-a",
          undefined,
          undefined,
          undefined,
        );
        const clientB = handoverClient(
          "server-b",
          undefined,
          undefined,
          undefined,
        );
        const registry = getOpenEpicRegistry();
        const controller = getEpicSessionController();
        const notifications = new Set<() => void>();
        const holdTask = vi
          .spyOn(controller, "holdOwedWrite")
          .mockReturnValue(() => undefined);
        const subscribe = vi
          .spyOn(controller, "subscribe")
          .mockImplementation((listener) => {
            notifications.add(listener);
            return () => notifications.delete(listener);
          });
        onTestFinished(() => {
          holdTask.mockRestore();
          subscribe.mockRestore();
        });
        registry.acquireMounted(EPIC_ID, () => rig.handle);
        handleHostClients.set(rig.handle, clientA);
        onTestFinished(() => registry.disposeAll());
        const view = render(
          <QueryClientProvider client={queryClient}>
            {tileElement(rig.handle, COMMENT_NODE_A, clientA)}
          </QueryClientProvider>,
        );
        await settleLeaseAttach(rig.handle);
        await rig.seedDoc(NODE_A.id, "real-hook-paste", false);
        const body = latestBodyEditor();
        if (body === undefined)
          throw new Error("the body editor must be mounted");
        act(() => {
          rig.handle.store.setState({
            artifacts: {
              byId: { [NODE_A.id]: ARTIFACT_ROW },
              allIds: [NODE_A.id],
            },
          });
        });
        setReconnecting(rig, false);
        const serverOf = (client: unknown): string =>
          client === clientA ? "server-a" : "server-b";
        const prepares: Prepare[] = [];
        const prepareReplies = new Map<string, Deferred<unknown>>();
        let prepareCount = 0;
        imageOperations.prepareBytes.mockImplementation(
          (client: unknown, bytes: Uint8Array) => {
            const server = serverOf(client);
            prepares.push({
              server,
              reconnecting:
                rig.handle.store.getState().artifactRooms
                  .reconnectingByArtifactId?.[NODE_A.id] === true,
              bytes,
            });
            const held = prepareReplies.get(server);
            prepareCount += 1;
            return (
              held?.promise ??
              Promise.resolve(preparation(`op-${server}-${prepareCount}`))
            );
          },
        );
        imageOperations.commit.mockResolvedValue({ committed: true });
        imageOperations.abort.mockResolvedValue(undefined);
        const move = (): void => {
          handleHostClients.set(rig.handle, clientB);
          setReconnecting(rig, true);
          view.rerender(
            <QueryClientProvider client={queryClient}>
              {tileElement(rig.handle, COMMENT_NODE_A, clientB)}
            </QueryClientProvider>,
          );
        };
        const endMove = (): void => setReconnecting(rig, false);
        // The move, with no tile left to re-render: only the session changes.
        const moveSession = (client: HostClient<HostRpcRegistry>): void => {
          handleHostClients.set(rig.handle, client);
          setReconnecting(rig, true);
          setReconnecting(rig, false);
          for (const notify of [...notifications]) notify();
        };
        const notifyController = (): void => {
          for (const notify of [...notifications]) notify();
        };
        const pasteImages = (files: ReadonlyArray<File>): void => {
          fireEvent.paste(screen.getByTestId("editor-content"), {
            clipboardData: clipboard({}, files),
          });
        };
        const pasteImage = (): void => {
          pasteImages([new File([tinyPng], "shot.png", { type: "image/png" })]);
        };
        const dropImage = (): boolean =>
          fireEvent.drop(screen.getByTestId("editor-content"), {
            dataTransfer: clipboard({}, [
              new File([tinyPng], "shot.png", { type: "image/png" }),
            ]),
          });
        return {
          rig,
          editor: body,
          view,
          clientA,
          clientB,
          prepares,
          prepareReplies,
          move,
          endMove,
          moveSession,
          notifyController,
          pasteImage,
          pasteImages,
          dropImage,
          holdTask,
          subscribe,
        };
      }

      interface ImageInBody {
        readonly src: string;
        readonly textBefore: string;
      }

      function images(editor: Editor): ImageInBody[] {
        const found: ImageInBody[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "image")
            found.push({
              src: String(node.attrs.src),
              textBefore: editor.state.doc.textBetween(0, pos, "|"),
            });
        });
        return found;
      }

      /** The images of the body the session holds, with or without a tile. */
      function sessionImages(m: { readonly rig: BodyRig }): ImageInBody[] {
        const body = m.rig.handle.store
          .getState()
          .getArtifactFragment(NODE_A.id);
        if (body === null) return [];
        const found: ImageInBody[] = [];
        const walk = (parent: Y.XmlFragment | Y.XmlElement): void => {
          for (const child of parent.toArray()) {
            if (!(child instanceof Y.XmlElement)) continue;
            if (child.nodeName === "image") {
              found.push({
                src: String(child.getAttribute("src")),
                textBefore: "",
              });
            }
            walk(child);
          }
        };
        walk(body);
        return found;
      }

      it("an image pasted while the reconnecting strip shows is inserted at the paste position once the move ends, and committed on the new server", async () => {
        const m = await mountMovable(plainSeed());
        m.editor.commands.setTextSelection(6);
        m.move();
        m.pasteImage();
        m.endMove();

        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledWith(
            m.clientB,
            NODE_A.id,
            expect.any(String),
            0,
          ),
        );
        expect(m.prepares.map((p) => [p.server, p.reconnecting])).toEqual([
          ["server-b", false],
        ]);
        expect(imageOperations.commit).toHaveBeenCalledTimes(1);
        expect(images(m.editor)).toMatchObject([
          { src: "images/shot.png", textBefore: "hello" },
        ]);
      });

      it("an image dropped while the reconnecting strip shows is inserted once the move ends, and committed on the new server", async () => {
        const m = await mountMovable(plainSeed());
        m.editor.commands.setTextSelection(6);
        m.move();
        expect(m.dropImage()).toBe(false);
        m.endMove();

        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(1),
        );
        expect(m.prepares.map((p) => [p.server, p.reconnecting])).toEqual([
          ["server-b", false],
        ]);
        expect(images(m.editor)).toMatchObject([
          { src: "images/shot.png", textBefore: "hello" },
        ]);
      });

      it.each(["paste", "drop"] as const)(
        "takes a %s while the host has no connection to the cloud",
        async (gesture) => {
          const m = await mountMovable(plainSeed());
          await m.rig.cloudAway();
          expect(m.rig.handle.store.getState().cloudSyncStatus).toBe(
            "disconnected",
          );
          m.editor.commands.setTextSelection(6);
          if (gesture === "paste") m.pasteImage();
          else m.dropImage();

          await waitFor(() =>
            expect(imageOperations.commit).toHaveBeenCalledTimes(1),
          );
          expect(m.prepares.map((p) => p.server)).toEqual(["server-a"]);
          expect(images(m.editor)).toMatchObject([
            { src: "images/shot.png", textBefore: "hello" },
          ]);
          expect(reportableErrorToast).not.toHaveBeenCalled();
        },
      );

      async function mountJournaledBody(seed: HostBodySeed) {
        const m = await mountMovable(seed);
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        // Vitest runs these in reverse order, even when the test times out.
        onTestFinished(() => {
          vi.unstubAllGlobals();
        });
        onTestFinished(() => {
          if (vi.isFakeTimers()) vi.useRealTimers();
          return deleteDatabaseWhenClosed(HELD_BODY_JOURNAL_DB_NAME);
        });
        m.holdTask.mockRestore();
        return m;
      }

      function mountQuitPrompt() {
        const handlers: { quit: ((request: unknown) => void) | null } = {
          quit: null,
        };
        const respondToQuitRequest = vi.fn(() => Promise.resolve());
        vi.stubGlobal("runnerHost", {
          appLifecycle: {
            setUnsyncedEditsSnapshot: vi.fn(() => Promise.resolve()),
            acknowledgeQuitRequest: vi.fn(() => Promise.resolve()),
            respondToQuitRequest,
            onQuitRequested: (handler: (request: unknown) => void) => {
              handlers.quit = handler;
              return { dispose: () => undefined };
            },
            onQuitRequestWithdrawn: () => ({ dispose: () => undefined }),
          },
        });
        render(<QuitInterceptBridge />);
        const ask = (requestId: string, snapshot: readonly unknown[]): void => {
          const quit = handlers.quit;
          if (!quit) throw new Error("Quit listener was not mounted");
          act(() => quit({ requestId, kind: "quit", snapshot }));
        };
        return { ask, respondToQuitRequest };
      }

      // Each test has its own database. The journal emits stored after the
      // transaction commits, including when an ACK removes the last cut.
      async function waitForJournalCommit(
        signal: AbortSignal,
        change: () => void | Promise<void>,
      ) {
        const stored = Promise.withResolvers<void>();
        const unsubscribe = heldBodyJournal.observe({
          writerReleased: () => undefined,
          cleared: () => undefined,
          faulted: () => undefined,
          stored: () => stored.resolve(),
        });
        try {
          await act(async () => {
            await untilAborted(Promise.all([change(), stored.promise]), signal);
          });
        } finally {
          unsubscribe();
        }
      }

      async function finishPaste(
        signal: AbortSignal,
        finish: Deferred<unknown>,
      ) {
        const registry = getOpenEpicRegistry();
        const ordinaryWorkDone = Promise.withResolvers<void>();
        const unsubscribe = registry.subscribe(() => {
          if (registry.getUnsyncedEdits().length === 0)
            ordinaryWorkDone.resolve();
        });
        try {
          await act(async () => {
            finish.resolve({ committed: true });
            await untilAborted(ordinaryWorkDone.promise, signal);
          });
        } finally {
          unsubscribe();
        }
      }

      it("keeps an image cut in the exit snapshot until the real paste Finish settles, then proceeds with the journaled copy on disk", async ({
        signal,
      }) => {
        const m = await mountJournaledBody(plainSeed());
        const finish = deferred<unknown>();
        imageOperations.commit.mockReturnValueOnce(finish.promise);

        const { ask, respondToQuitRequest } = mountQuitPrompt();

        await waitForJournalCommit(signal, m.pasteImage);
        expect(imageOperations.commit).toHaveBeenCalledTimes(1);
        expect(
          m.rig.handle.readOwedBodyCuts?.(NODE_A.id).length ?? 0,
        ).toBeGreaterThan(0);
        expect(await journalKeys()).toHaveLength(1);
        expect(images(m.editor)).toHaveLength(1);
        const snapshot = getOpenEpicRegistry().getUnsyncedEdits();
        expect(snapshot).toEqual([
          expect.objectContaining({ epicId: EPIC_ID, isDirty: true }),
        ]);
        ask("image-cut", snapshot);
        expect(screen.getByTestId("quit-intercept-dialog")).toBeTruthy();

        await finishPaste(signal, finish);
        await m.rig.firstBodyWrite;
        expect(getOpenEpicRegistry().getUnsyncedEdits()).toEqual([]);
        expect(m.rig.outboundWrites).toHaveLength(1);
        // Once paste Finish settles, the body cut is durably stored in the
        // device journal so Quit proceeds immediately without waiting on host ack.
        expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
        expect(respondToQuitRequest).toHaveBeenCalledWith({
          requestId: "image-cut",
          decision: "proceed",
        });
        expect(await journalKeys()).toHaveLength(1);
        await waitForJournalCommit(signal, () =>
          m.rig.applyAndAcknowledgeFirstWrite(NODE_A.id),
        );
        expect(await journalKeys()).toEqual([]);
      });

      it("treats offline words stored in heldBodyJournal as clean for Quit and syncs them on reconnect", async ({
        signal,
      }) => {
        const seed = plainSeed();
        const m = await mountJournaledBody(seed);
        const registry = getOpenEpicRegistry();
        const { ask, respondToQuitRequest } = mountQuitPrompt();

        await m.rig.disconnect(NODE_A.id);
        const words = "typed offline";
        await waitForJournalCommit(signal, async () => {
          m.editor.commands.insertContent(words);
          await m.rig.handle.flush();
        });
        const keys = await journalKeys();
        expect(keys).toHaveLength(1);
        expect(registry.getUnsyncedEdits()).toEqual([]);

        ask("offline", registry.getUnsyncedEdits());
        expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
        expect(respondToQuitRequest).toHaveBeenCalledExactlyOnceWith({
          requestId: "offline",
          decision: "proceed",
        });
        expect(m.editor.state.doc.textContent).toContain(words);
        expect(await journalKeys()).toEqual(keys);

        await m.rig.recoverRecords();
        await m.rig.recoverBodyTransport(NODE_A.id);
        await m.rig.seedDoc(NODE_A.id, seed.docGuid, false);
        await m.rig.firstBodyWrite;
        expect(m.rig.replayOutboundWrites(NODE_A.id, 0)).toContain(words);
        await waitForJournalCommit(signal, () =>
          m.rig.applyAndAcknowledgeFirstWrite(NODE_A.id),
        );
        expect(await journalKeys()).toEqual([]);
      });

      it("lists an outstanding image Finish for update Restart, then installs after it settles", async () => {
        const m = await mountMovable(plainSeed());
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        m.holdTask.mockRestore();
        const finish = deferred<unknown>();
        imageOperations.commit.mockReturnValueOnce(finish.promise);

        const installUpdate = vi.fn<DesktopAppUpdatesBridge["installUpdate"]>();
        const bridge: DesktopAppUpdatesBridge = {
          installUpdate,
          getSnapshot: vi.fn(),
          checkForUpdates: vi.fn(),
          setAllowPrerelease: vi.fn(),
          downloadUpdate: vi.fn(),
          resolveCompatRecovery: vi.fn(),
          onChange: vi.fn(),
        };
        const idle = renderHook(desktopUpdates.useDesktopAppUpdates);
        const updater = vi
          .spyOn(desktopUpdates, "useDesktopAppUpdates")
          .mockReturnValue({ ...idle.result.current, bridge });
        idle.unmount();
        const dialogHost = render(
          <TestRouterProvider>
            <DesktopDialogHost />
          </TestRouterProvider>,
        );
        try {
          m.pasteImage();
          await waitFor(() =>
            expect(imageOperations.commit).toHaveBeenCalled(),
          );
          await waitFor(() =>
            expect(
              m.rig.handle.readOwedBodyCuts?.(NODE_A.id).length ?? 0,
            ).toBeGreaterThan(0),
          );
          await waitFor(async () =>
            expect(await journalKeys()).toHaveLength(1),
          );

          await requestAppUpdateInstall(bridge);
          expect(useDesktopDialogStore.getState().activeDialog).toBe(
            "update-unsynced-confirm",
          );
          expect(
            await screen.findByText(
              "1 task has changes that are not saved. Installing restarts Traycer and discards them: Task.",
            ),
          ).toBeTruthy();
          expect(
            useDesktopDialogStore
              .getState()
              .updateUnsyncedEpics.map((row) => row.epicId),
          ).toEqual([EPIC_ID]);
          expect(installUpdate).not.toHaveBeenCalled();

          act(() => finish.resolve({ committed: true }));
          await waitFor(() =>
            expect(getOpenEpicRegistry().getUnsyncedEdits()).toEqual([]),
          );
          useDesktopDialogStore.getState().close();
          await requestAppUpdateInstall(bridge);
          await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(1));
          expect(useDesktopDialogStore.getState().activeDialog).toBeNull();
          await waitFor(() => expect(m.rig.outboundWrites).toHaveLength(1));
          await m.rig.applyAndAcknowledgeFirstWrite(NODE_A.id);
        } finally {
          dialogHost.unmount();
          updater.mockRestore();
          m.view.unmount();
          await deleteDatabaseWhenClosed(HELD_BODY_JOURNAL_DB_NAME);
          vi.unstubAllGlobals();
        }
      });

      it("a move during preparation aborts the old operation and commits on the new server; one image", async () => {
        const m = await mountMovable(plainSeed());
        const heldOnA = deferred<unknown>();
        m.prepareReplies.set("server-a", heldOnA);
        m.pasteImage();
        await waitFor(() => expect(m.prepares).toHaveLength(1));
        m.move();
        m.endMove();
        heldOnA.resolve(preparation("op-a"));

        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledWith(
            m.clientB,
            NODE_A.id,
            expect.any(String),
            0,
          ),
        );
        expect(imageOperations.abort).toHaveBeenCalledWith(
          m.clientA,
          NODE_A.id,
          "op-a",
        );
        expect(m.prepares.map((p) => p.server)).toEqual([
          "server-a",
          "server-b",
        ]);
        expect(m.prepares[1].bytes).toEqual(m.prepares[0].bytes);
        expect(imageOperations.commit).toHaveBeenCalledTimes(1);
        expect(images(m.editor)).toHaveLength(1);
      });

      // While only server A has been called, comparing against server B
      // makes Vitest build a diff of both clients and their RPC registries.
      async function expectSuccessorCommit(
        client: HostClient<HostRpcRegistry>,
      ) {
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(2),
        );
        expect(imageOperations.commit).toHaveBeenNthCalledWith(
          2,
          client,
          NODE_A.id,
          "op-server-b-2",
          0,
        );
      }

      it("a move after insertion but before commit leaves the node in place and commits the same bytes on the new server", async () => {
        const m = await mountMovable(plainSeed());
        const heldCommit = deferred<unknown>();
        imageOperations.commit.mockImplementation((client: unknown) =>
          client === m.clientA
            ? heldCommit.promise
            : Promise.resolve({ committed: true }),
        );
        m.pasteImage();
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledWith(
            m.clientA,
            NODE_A.id,
            "op-server-a-1",
            0,
          ),
        );
        const before = images(m.editor);
        expect(before).toHaveLength(1);
        m.move();
        m.endMove();
        heldCommit.resolve({
          status: "unknown-operation",
        });

        await expectSuccessorCommit(m.clientB);
        expect(m.prepares.map((p) => p.server)).toEqual([
          "server-a",
          "server-b",
        ]);
        expect(m.prepares[1].bytes).toEqual(m.prepares[0].bytes);
        expect(images(m.editor)).toMatchObject([
          { src: before[0].src, textBefore: before[0].textBefore },
        ]);
      });

      it("keeps two pastes of the same picture as two nodes and commits each write", async () => {
        const m = await mountMovable(plainSeed());
        m.editor.commands.setTextSelection(1);
        m.move();
        m.pasteImage();
        m.editor.commands.setTextSelection(1);
        m.pasteImage();
        m.endMove();

        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(2),
        );
        expect(images(m.editor)).toHaveLength(2);
        expect(m.prepares).toHaveLength(2);
        expect(m.prepares[0].bytes).toEqual(m.prepares[1].bytes);
      });

      it("keeps a pasted picture through a temporary server error and commits it after recovery", async () => {
        const m = await mountMovable(plainSeed());
        imageOperations.commit
          .mockRejectedValueOnce(new Error("temporary server failure"))
          .mockResolvedValue({ committed: true });
        m.pasteImage();
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledWith(
            m.clientA,
            NODE_A.id,
            expect.any(String),
            0,
          ),
        );
        m.move();
        m.endMove();

        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenLastCalledWith(
            m.clientB,
            NODE_A.id,
            expect.any(String),
            0,
          ),
        );
        expect(images(m.editor)).toHaveLength(1);
        expect(m.prepares.map((entry) => entry.server)).toEqual([
          "server-a",
          "server-b",
        ]);
        expect(reportableErrorToast).not.toHaveBeenCalled();
      });

      it("finishes an inserted picture on the successor after its tile closes", async () => {
        const m = await mountMovable(plainSeed());
        const oldFinish = Promise.withResolvers<unknown>();
        imageOperations.commit.mockImplementation((client: unknown) =>
          client === m.clientA
            ? oldFinish.promise
            : Promise.resolve({ committed: true }),
        );
        m.pasteImage();
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledWith(
            m.clientA,
            NODE_A.id,
            expect.any(String),
            0,
          ),
        );
        expect(images(m.editor)).toHaveLength(1);

        m.view.unmount();
        m.moveSession(m.clientB);
        oldFinish.reject(new Error("connection lost"));

        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenLastCalledWith(
            m.clientB,
            NODE_A.id,
            expect.any(String),
            0,
          ),
        );
        expect(sessionImages(m)).toHaveLength(1);
        expect(reportableErrorToast).not.toHaveBeenCalled();
      });

      it("finishes both accepted files after one paste when the tile closes", async () => {
        const m = await mountMovable(plainSeed());
        const oldFinishes = [
          Promise.withResolvers<unknown>(),
          Promise.withResolvers<unknown>(),
        ];
        let oldFinishCount = 0;
        imageOperations.commit.mockImplementation((client: unknown) => {
          if (client === m.clientA)
            return oldFinishes[oldFinishCount++].promise;
          return Promise.resolve({ committed: true });
        });
        m.pasteImages([
          new File([tinyPng], "first.png", { type: "image/png" }),
          new File([tinyPng], "second.png", { type: "image/png" }),
        ]);
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(2),
        );
        // The settlement's own pin follows the task's index session, and has
        // subscribed by now; only the retry loop's wait is counted below.
        const subscribedBeforeClose = m.subscribe.mock.calls.length;
        m.view.unmount();
        for (const finish of oldFinishes)
          finish.reject(new Error("connection lost"));
        await waitFor(() =>
          expect(m.subscribe).toHaveBeenCalledTimes(subscribedBeforeClose + 1),
        );
        // A change with nothing to retry on wakes the wait, which keeps its
        // one subscription.
        m.notifyController();
        m.moveSession(m.clientB);

        await waitFor(() =>
          expect(
            imageOperations.commit.mock.calls.filter(
              ([client]) => client === m.clientB,
            ),
          ).toHaveLength(2),
        );
        expect(sessionImages(m)).toHaveLength(2);
        expect(m.holdTask).toHaveBeenCalledTimes(1);
        expect(m.subscribe).toHaveBeenCalledTimes(subscribedBeforeClose + 1);
      });

      it("does not send the image to a successor after sign-in changes", async () => {
        const m = await mountMovable(plainSeed());
        const oldFinish = Promise.withResolvers<unknown>();
        const released = vi.fn();
        m.holdTask.mockReturnValue(released);
        const otherAccount = handoverClient(
          "server-b",
          undefined,
          undefined,
          "other-account",
        );
        imageOperations.commit.mockImplementation((client: unknown) =>
          client === m.clientA
            ? oldFinish.promise
            : Promise.resolve({ committed: true }),
        );
        m.pasteImage();
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(1),
        );
        m.view.unmount();
        useAuthStore.getState().setSignedIn(
          {
            userId: "other-account",
            userName: "Other account",
            email: "other@example.test",
          },
          { userId: "other-account", username: "other-account" },
          [],
        );
        m.moveSession(otherAccount);
        oldFinish.reject(new Error("connection lost"));
        await waitFor(() => expect(released).toHaveBeenCalledTimes(1));

        expect(imageOperations.prepareBytes.mock.calls).toHaveLength(1);
        expect(imageOperations.commit.mock.calls).toHaveLength(1);
        expect(imageOperations.prepareBytes.mock.calls[0][0]).toBe(m.clientA);
        expect(imageOperations.commit.mock.calls[0][0]).toBe(m.clientA);
      });

      it("retries a closed tile's read-only Finish after the same session reconnects", async () => {
        const m = await mountMovable(plainSeed());
        const firstFinish = Promise.withResolvers<unknown>();
        const readOnly = HostRpcError.fromWireEnvelope(
          { code: "E_EPIC_READ_ONLY", message: "This task is read-only." },
          "finish-image-read-only",
          "epic.finishArtifactImage",
        );
        markTargetAnswer(readOnly);
        imageOperations.commit
          .mockReturnValueOnce(firstFinish.promise)
          .mockResolvedValue({ committed: true });
        m.pasteImage();
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(1),
        );
        vi.useFakeTimers();
        m.view.unmount();
        firstFinish.reject(readOnly);

        setReconnecting(m.rig, true);
        setReconnecting(m.rig, false);
        m.notifyController();
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
          await vi.advanceTimersByTimeAsync(10_000);
        });
        vi.useRealTimers();

        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(2),
        );
        expect(imageOperations.commit).toHaveBeenLastCalledWith(
          m.clientA,
          NODE_A.id,
          expect.any(String),
          0,
        );
        expect(sessionImages(m)).toHaveLength(1);
        expect(reportableErrorToast).not.toHaveBeenCalled();
      });

      /**
       * The tile pasted the image and then went away: it closed, or the
       * least-recently-used surface was evicted while its session stayed warm.
       * The first commit is still in flight when the tile goes, and the task
       * moves before it answers.
       */
      async function pasteThenLoseTheTile(release: () => void) {
        const m = await mountMovable(plainSeed());
        const heldCommit = deferred<unknown>();
        imageOperations.commit.mockImplementation((client: unknown) =>
          client === m.clientA
            ? heldCommit.promise
            : Promise.resolve({ committed: true }),
        );
        m.pasteImage();
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledWith(
            m.clientA,
            NODE_A.id,
            "op-server-a-1",
            0,
          ),
        );
        m.view.unmount();
        release();
        m.moveSession(m.clientB);
        heldCommit.resolve({ status: "unknown-operation" });
        return m;
      }

      it("the tile unmounts while the image waits for the move; the move completes, the image is committed on the new server and stays", async () => {
        const m = await pasteThenLoseTheTile(() => undefined);

        await expectSuccessorCommit(m.clientB);
        expect(m.prepares.map((p) => p.server)).toEqual([
          "server-a",
          "server-b",
        ]);
        expect(m.prepares[1].bytes).toEqual(m.prepares[0].bytes);
        expect(sessionImages(m)).toHaveLength(1);
        expect(reportableErrorToast).not.toHaveBeenCalled();
      });

      it.each([
        ["no bytes on the server", false, 0],
        ["the bytes on the server", true, 2],
      ] as const)(
        "a refusal after a move, with %s, removes every image at its src, including one committed earlier elsewhere, only when the server holds none",
        async (_name, held, remaining) => {
          const m = await mountMovable(seedWithCommittedImage());
          attachmentOnServers.held = held;
          // Preparing the same bytes on the new server refuses the picture.
          const original = imageOperations.prepareBytes.getMockImplementation();
          imageOperations.prepareBytes.mockImplementation((client, bytes) =>
            client === m.clientB
              ? Promise.reject(
                  new ArtifactImagePrepareRefusal(
                    "invalid-image",
                    "The image could not be read.",
                  ),
                )
              : (original?.(client, bytes) ??
                Promise.reject(new Error("no prepare"))),
          );
          const heldCommit = deferred<unknown>();
          imageOperations.commit.mockImplementation((client: unknown) =>
            client === m.clientA
              ? heldCommit.promise
              : Promise.resolve({ committed: true }),
          );
          m.editor.commands.setTextSelection(1);
          m.pasteImage();
          await waitFor(() =>
            expect(imageOperations.commit).toHaveBeenCalledWith(
              m.clientA,
              NODE_A.id,
              "op-server-a-1",
              0,
            ),
          );
          expect(images(m.editor)).toHaveLength(2);
          m.move();
          m.endMove();
          heldCommit.resolve({ status: "unknown-operation" });

          await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
          expect(reportableErrorToast).toHaveBeenCalledTimes(1);
          expect(reportableErrorToast).toHaveBeenCalledWith(
            "Couldn't add the image to this artifact.",
            expect.anything(),
            expect.anything(),
          );
          expect(images(m.editor)).toHaveLength(remaining);
        },
      );

      it("removes two pending pictures when task access is lost and shows one notice", async () => {
        const m = await mountMovable(plainSeed());
        for (const id of ["a", "c"])
          imageOperations.prepareBytes.mockResolvedValueOnce({
            ...preparation(`op-${id}`),
            attachmentHash: id.repeat(64),
            src: `images/${id}.png`,
          });
        const finish = Promise.withResolvers<unknown>();
        imageOperations.commit.mockReturnValue(finish.promise);
        const secondImage = Uint8Array.from(
          atob(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC",
          ),
          (c) => c.charCodeAt(0),
        );
        m.pasteImages([
          new File([tinyPng], "first.png", { type: "image/png" }),
          new File([secondImage], "second.png", { type: "image/png" }),
        ]);
        await waitFor(() =>
          expect(imageOperations.commit).toHaveBeenCalledTimes(2),
        );
        expect(images(m.editor)).toHaveLength(2);
        expect(images(m.editor).map((image) => image.src)).toEqual([
          "images/a.png",
          "images/c.png",
        ]);

        m.rig.handle.store.setState({ accessLost: true });
        finish.reject(new Error("task access lost"));

        await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
        expect(reportableErrorToast).toHaveBeenCalledTimes(1);
        expect(images(m.editor)).toEqual([]);
      });

      it("closing the tile during the wait inserts nothing and aborts the operation", async () => {
        const m = await mountMovable(plainSeed());
        const heldOnA = deferred<unknown>();
        m.prepareReplies.set("server-a", heldOnA);
        m.pasteImage();
        await waitFor(() => expect(m.prepares).toHaveLength(1));
        m.move();
        heldOnA.resolve(preparation("op-a"));
        await waitFor(() =>
          expect(imageOperations.abort).toHaveBeenCalledWith(
            m.clientA,
            NODE_A.id,
            "op-a",
          ),
        );

        m.view.unmount();
        m.endMove();
        await settleLeaseAttach(m.rig.handle);

        expect(images(m.editor)).toEqual([]);
        expect(m.prepares.map((p) => p.server)).toEqual(["server-a"]);
        expect(imageOperations.commit).not.toHaveBeenCalled();
        expect(imageOperations.abort).toHaveBeenCalledTimes(1);
      });
    });
  });

  it("clears a textless node-selection draft when its image atom is replaced", async () => {
    fixture.mountDraftPopover = true;
    const hostSeed = makeImageBodySeed(
      "textless-selection",
      "images/original.png",
    );
    const rig = rigUnderTestWithSeeds(new Map([[NODE_A.id, hostSeed]]));
    const client = handoverClient(
      "pool-textless",
      undefined,
      undefined,
      undefined,
    );
    await rig.announceEpoch("editor");
    const view = render(
      <QueryClientProvider client={createAppQueryClient()}>
        {tileElement(rig.handle, COMMENT_NODE_A, client)}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(rig.handle);
    await rig.seedDoc(NODE_A.id, "textless-selection", false);
    const editor = latestBodyEditor();
    const bodyFragment = rig.handle.store
      .getState()
      .getArtifactFragment(NODE_A.id);
    if (editor === undefined || bodyFragment === null)
      throw new Error("the image body editor and fragment must be mounted");
    const bodyDoc = bodyFragment.doc;
    if (bodyDoc === null)
      throw new Error("the image fragment must own a live document");

    const imagePositions: number[] = [];
    editor.state.doc.descendants((node, position) => {
      if (node.type.name === "image") imagePositions.push(position);
    });
    expect(imagePositions).toHaveLength(1);
    const imagePosition = imagePositions.at(0);
    if (imagePosition === undefined)
      throw new Error("the image atom must have an editor position");
    editor.commands.setNodeSelection(imagePosition);
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    const { startCommentDraft } = await vi.importActual<
      typeof import("@/lib/comments/start-comment-draft")
    >("@/lib/comments/start-comment-draft");
    const result = startCommentDraft(
      editor,
      {
        epicId: EPIC_ID,
        tabId: "view-1",
        tileId: "tile-1",
        artifactId: NODE_A.id,
        bodyDoc,
      },
      useCommentThreadsStore.getState().setDraft,
    );
    expect(result.started).toBe(true);
    const draft = result.draft;
    if (draft === null) throw new Error("the NodeSelection draft must exist");
    expect(draft.quotedText).toBe("");
    expect(draft.from).toBe(imagePosition);
    expect(editor.state.doc.nodeAt(draft.from)?.type.name).toBe("image");
    expect(editor.state.doc.textBetween(draft.from, draft.to, " ")).toBe("");
    await waitFor(() => expect(composerEditors()).toHaveLength(1));

    await replaceImageAtom(editor, bodyDoc, draft.from, draft.to);
    await waitFor(() => {
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
      ).toBeNull();
      expect(composerEditors()).toHaveLength(0);
    });
    view.unmount();
  });

  it("keeps the editor and saves typing through a nonterminal body reconnect", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    const editor = latestBodyEditor();
    const state = rig.handle.store.getState();
    const fragment = state.getArtifactFragment(NODE_A.id);
    const attachment = state.artifactRooms.attachmentByArtifactId?.[NODE_A.id];
    if (!editor || !fragment || attachment === undefined)
      throw new Error("Expected the editor bound to the first attachment");

    await rig.deliverUnavailable(NODE_A.id, false);
    expect(rig.handle.store.getState().hostTransportStatus).toBe("open");
    expect(screen.getByRole("status").textContent).toBe(
      "Reconnecting to this document…",
    );
    expect(latestBodyEditor()).toBe(editor);
    expect(rig.handle.store.getState().getArtifactFragment(NODE_A.id)).toBe(
      fragment,
    );
    act(() => {
      editor.commands.insertContentAt(1, "still here, ");
    });
    await settleLeaseAttach(rig.handle);
    expect(editor.getText()).toBe("still here, hello");
    expect(rig.outboundWrites).toHaveLength(0);

    await rig.seedDoc(NODE_A.id, "guid-1", false);
    const rebound =
      rig.handle.store.getState().artifactRooms.attachmentByArtifactId?.[
        NODE_A.id
      ];
    expect(rebound).toBeDefined();
    expect(rebound).not.toBe(attachment);
    expect(latestBodyEditor()).toBe(editor);
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(rig.outboundWrites).toHaveLength(1));
    expect(rig.handle.store.getState().isDirty).toBe(true);
    await rig.applyAndAcknowledgeFirstWrite(NODE_A.id);
    expect(rig.readBodyAfterOutboundWrites(NODE_A.id, 1).text).toBe(
      "still here, hello",
    );
    await waitFor(() =>
      expect(rig.handle.store.getState().isDirty).toBe(false),
    );
    expect(rig.outboundWrites).toHaveLength(1);
  });

  describe("words typed while the connection is away", () => {
    const RECONNECTING = "Reconnecting to this document…";
    const UNSAVED = "Your latest changes aren't saved yet.";

    afterEach(() => {
      vi.useRealTimers();
    });

    async function mountThenLoseTheConnection() {
      const rig = rigUnderTest();
      await rig.announceEpoch("editor");
      await mountTile(rig.handle, NODE_A);
      await rig.seedDoc(NODE_A.id, "guid-1", false);
      const editor = latestBodyEditor();
      if (editor === undefined) throw new Error("Expected the mounted editor");
      // The in-process worker's frames move on timers of their own.
      // Tick every millisecond so a zero-delay frame doesn't have to wait
      // for the default 20 ms clock tick. The grace period is advanced below.
      vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1 });
      await rig.disconnect(NODE_A.id);
      expect(screen.getByRole("status").textContent).toBe(RECONNECTING);
      return { rig, editor };
    }

    async function type(rig: BodyRig, editor: Editor, text: string) {
      act(() => {
        editor.commands.insertContentAt(1, text);
      });
      await settleLeaseAttach(rig.handle);
    }

    async function wait(ms: number) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    async function reconnect(rig: BodyRig) {
      await rig.recoverRecords();
      await rig.recoverBodyTransport(NODE_A.id);
      await rig.seedDoc(NODE_A.id, "guid-1", false);
    }

    function expectOpenForTyping(editor: Editor) {
      expect(latestBodyEditor()).toBe(editor);
      expect(editor.isEditable).toBe(true);
      expect(editor.view.dom.getAttribute("contenteditable")).toBe("true");
    }

    it("says they aren't saved once the connection is away for long, until the server has them", async () => {
      const { rig, editor } = await mountThenLoseTheConnection();
      await type(rig, editor, "still here, ");
      await wait(CLOUD_LINK_GRACE_MS - 5_000);
      expect(screen.getByRole("status").textContent).toBe(RECONNECTING);
      expectOpenForTyping(editor);

      await wait(5_000);
      expect(screen.getByRole("status").textContent).toBe(UNSAVED);
      // A person reads this one: it is no label for assistive tech only.
      expect(screen.getByText(UNSAVED).closest(".sr-only")).toBeNull();
      expectOpenForTyping(editor);
      await type(rig, editor, "and ");

      // The connection is back, and the server has not confirmed the words.
      await reconnect(rig);
      await wait(1_000);
      expect(rig.outboundWrites).toHaveLength(1);
      expect(screen.getByRole("status").textContent).toBe(UNSAVED);
      expectOpenForTyping(editor);

      await rig.applyAndAcknowledgeFirstWrite(NODE_A.id);
      expect(screen.queryByRole("status")).toBeNull();
      expectOpenForTyping(editor);
      expect(editor.getText()).toBe("and still here, hello");
    });

    it("says nothing about a shorter drop, however late the server confirms them", async () => {
      const { rig, editor } = await mountThenLoseTheConnection();
      await type(rig, editor, "still here, ");
      await wait(CLOUD_LINK_GRACE_MS - 5_000);
      await reconnect(rig);
      await wait(CLOUD_LINK_GRACE_MS);
      expect(rig.outboundWrites).toHaveLength(1);
      expect(screen.queryByRole("status")).toBeNull();
      expectOpenForTyping(editor);
    });

    it("says nothing about saving when nothing was typed, however long the drop", async () => {
      const { rig, editor } = await mountThenLoseTheConnection();
      await wait(CLOUD_LINK_GRACE_MS);
      expect(screen.getByRole("status").textContent).toBe(RECONNECTING);
      await reconnect(rig);
      expect(screen.queryByRole("status")).toBeNull();
      await wait(CLOUD_LINK_GRACE_MS);
      expect(screen.queryByRole("status")).toBeNull();
      expectOpenForTyping(editor);
    });

    it("says nothing about saving in a long drop until something is typed", async () => {
      const { rig, editor } = await mountThenLoseTheConnection();
      await wait(CLOUD_LINK_GRACE_MS);
      expect(screen.getByRole("status").textContent).toBe(RECONNECTING);
      expect(screen.queryByText(UNSAVED)).toBeNull();
      expectOpenForTyping(editor);

      await type(rig, editor, "still here, ");
      expect(screen.getByRole("status").textContent).toBe(UNSAVED);
    });
  });

  it("takes the editor off the page after a fresh snapshot is asked for", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    const editor = latestBodyEditor();
    if (editor === undefined) throw new Error("Expected the mounted editor");
    const surface = editor.view.dom;
    expect(surface.isConnected).toBe(true);

    await act(async () => {
      rig.handle.store.getState().requestFreshSnapshot();
      await rig.handle.flush();
      await rig.handle.flush();
    });

    expect(rig.handle.store.getState().snapshotLoaded).toBe(false);
    expect(surface.isConnected).toBe(false);
  });

  it("keeps the editor, its focus and every typed word through a new authority epoch named ahead of its records", async () => {
    // With a signed-in user an open document swaps the session instead of
    // loading again in place.
    useAuthStore.getState().setSignedOut();
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    const editor = latestBodyEditor();
    if (editor === undefined) throw new Error("Expected the mounted editor");
    const surface = editor.view.dom;
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection(1);
    });
    const type = async (word: string) => {
      act(() => {
        editor.commands.insertContent(word);
      });
      await settleLeaseAttach(rig.handle);
    };
    const expectSameEditor = () => {
      expect(latestBodyEditor()).toBe(editor);
      expect(screen.getByTestId("editor-content").contains(surface)).toBe(true);
      expect(document.activeElement).toBe(surface);
    };

    await type("before ");
    await rig.applyAndAcknowledgeFirstWrite(NODE_A.id);

    await rig.nameNewEpoch("epoch-2");
    expect(rig.handle.store.getState().snapshotLoaded).toBe(false);
    expectSameEditor();
    await type("during ");
    expect(editor.getText()).toBe("before during hello");

    await rig.announceEpoch("editor");
    await settleLeaseAttach(rig.handle);
    // The body lane was closed and reopened under the new epoch.
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    expectSameEditor();
    // One body write is in flight at a time, so the words typed in the gap are
    // acknowledged before the next ones can be sent.
    await waitFor(() =>
      expect(rig.replayOutboundWrites(NODE_A.id, 0)).toBe(
        "<paragraph>before during hello</paragraph>",
      ),
    );
    await rig.applyAndAcknowledgeNewestWrite(NODE_A.id);
    await type("after ");

    expect(editor.getText()).toBe("before during after hello");
    await waitFor(() =>
      expect(rig.replayOutboundWrites(NODE_A.id, 0)).toBe(
        "<paragraph>before during after hello</paragraph>",
      ),
    );
  });

  it("keeps a shared anchor when one of two panes closes without a document change", async () => {
    const rigA = rigUnderTest();
    const rigB = rigUnderTest();
    await rigA.announceEpoch("editor");
    await rigB.announceEpoch("editor");
    const anchorKey = `${EPIC_ID}::${TWO_PANE_NODE_A.id}`;
    // Read the sidebar's value after each change. Tiptap can recreate the
    // reporter while mounting a view, before the editor is ready.
    const sharedAnchor = () =>
      useAnchorPositionsStore
        .getState()
        .mapByKey[anchorKey].positions.get("thread-shared");

    const paneA = render(
      twoPaneTileElement(rigA.handle, TWO_PANE_NODE_A, "pane-a"),
    );
    let paneB: RenderResult | undefined;

    try {
      await settleLeaseAttach(rigA.handle);
      await rigA.seedDocWithThreadAnchor(
        TWO_PANE_NODE_A.id,
        "guid-two-pane-anchor-a",
        false,
        "thread-shared",
      );
      await screen.findByTestId("editor-content");
      expect(sharedAnchor()).toBe(1);

      const bodyA = rigA.handle.store
        .getState()
        .getArtifactFragment(TWO_PANE_NODE_A.id);
      if (bodyA === null || bodyA.doc === null) {
        throw new Error("pane A's seeded body should be resident");
      }
      const paneADoc = bodyA.doc;
      await act(async () => {
        insertParagraphAtStart(bodyA, "shift");
        await settleLeaseAttach(rigA.handle);
      });
      expect(sharedAnchor()).toBe(8);

      paneB = render(
        twoPaneTileElement(rigB.handle, TWO_PANE_NODE_B, "pane-b"),
      );
      await settleLeaseAttach(rigB.handle);
      await rigB.seedDocWithThreadAnchor(
        TWO_PANE_NODE_B.id,
        "guid-two-pane-anchor-b",
        false,
        "thread-shared",
      );
      await waitFor(() =>
        expect(screen.getAllByTestId("editor-content")).toHaveLength(2),
      );
      const paneEditors = [...renderedEditors];
      expect(paneEditors).toHaveLength(2);
      expect(paneEditors.every((editor) => !editor.isDestroyed)).toBe(true);
      expect(sharedAnchor()).toBe(1);

      const bodyB = rigB.handle.store
        .getState()
        .getArtifactFragment(TWO_PANE_NODE_B.id);
      if (bodyB === null || bodyB.doc === null) {
        throw new Error("pane B's seeded body should be resident");
      }
      const paneBDoc = bodyB.doc;
      await act(async () => {
        insertParagraphAtStart(bodyA, "more");
        await settleLeaseAttach(rigA.handle);
      });
      expect(sharedAnchor()).toBe(14);

      const paneAStateVector = Y.encodeStateVector(paneADoc);
      const paneBStateVector = Y.encodeStateVector(paneBDoc);
      paneA.unmount();

      expect(screen.getAllByTestId("editor-content")).toHaveLength(1);
      await waitFor(() =>
        expect(paneEditors.filter((editor) => editor.isDestroyed)).toHaveLength(
          1,
        ),
      );
      expect(paneEditors.filter((editor) => editor.isDestroyed)).toHaveLength(
        1,
      );
      expect(paneEditors.filter((editor) => !editor.isDestroyed)).toHaveLength(
        1,
      );
      const mapByKey = useAnchorPositionsStore.getState().mapByKey;
      expect(Object.hasOwn(mapByKey, anchorKey)).toBe(true);
      expect(mapByKey[anchorKey].positions).toEqual(
        new Map([["thread-shared", 1]]),
      );
      expect(Y.encodeStateVector(paneADoc)).toEqual(paneAStateVector);
      expect(Y.encodeStateVector(paneBDoc)).toEqual(paneBStateVector);
    } finally {
      paneA.unmount();
      paneB?.unmount();
    }
  });

  it("a different artifact does not inherit the previous one's bound-once history", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    const result = await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    expect(screen.getByTestId("editor-content")).toBeTruthy();

    // A prop change on the SAME mounted component - not a store poke, so a
    // plain `rerender()` is the right tool here.
    result.rerender(tileElement(rig.handle, NODE_B, null));
    await settleLeaseAttach(rig.handle);

    await rig.deliverUnavailable(NODE_B.id, false);

    const loading = screen.getByTestId(`${TEST_ID}-loading`);
    expect(loading.dataset.bodyBoundOnce).toBe("false");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/reconnect/i)).toBeNull();
  });

  it("replays same-GUID edits queued while read-only once the body becomes writable", async () => {
    const rig = createBodyRig(new Map(), TEST_USER_ID);
    opened.push(rig.handle);
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    registries.push(registry);
    registry.acquireMounted(EPIC_ID, () => rig.handle);
    await rig.announceEpoch("editor");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-1", false);

    const editorContent = screen.getByTestId("editor-content");
    expect(editorContent.dataset.editorReady).toBe("true");
    expect(
      editorContent
        .querySelector("[data-artifact-editor]")
        ?.getAttribute("contenteditable"),
    ).toBe("true");

    const body = rig.handle.store.getState().getArtifactFragment(NODE_A.id);
    if (body === null) throw new Error("the seeded body should be resident");
    const localParagraph = new Y.XmlElement("paragraph");
    localParagraph.insert(0, [new Y.XmlText("local edit")]);
    body.insert(body.length, [localParagraph]);
    await settleLeaseAttach(rig.handle);
    expect(rig.outboundWrites).toHaveLength(1);
    await rig.applyAndAcknowledgeFirstWrite(NODE_A.id);
    expect(
      rig.replayOutboundWrites(NODE_A.id, rig.outboundWrites.length),
    ).toContain("local edit");

    const writesBeforeMarkedSeed = rig.outboundWrites.length;
    await rig.seedDoc(NODE_A.id, "guid-1", true);

    expect(screen.getByTestId("editor-content").dataset.editorReady).toBe(
      "true",
    );
    expect(latestBodyEditor()?.isEditable).toBe(false);
    expect(rig.outboundWrites).toHaveLength(writesBeforeMarkedSeed);

    const queuedParagraph = new Y.XmlElement("paragraph");
    queuedParagraph.insert(0, [new Y.XmlText("queued edit")]);
    body.insert(body.length, [queuedParagraph]);
    await settleLeaseAttach(rig.handle);
    expect(rig.outboundWrites).toHaveLength(writesBeforeMarkedSeed);

    const writesBeforeWritableSeed = rig.outboundWrites.length;
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    expect(latestBodyEditor()?.isEditable).toBe(true);
    expect(rig.outboundWrites).toHaveLength(writesBeforeWritableSeed + 1);
    const visibleEditor = screen.getByTestId("editor-content");
    expect(visibleEditor.textContent).toContain("local edit");
    expect(visibleEditor.textContent).toContain("queued edit");
    const reconciledBody = rig.replayOutboundWrites(
      NODE_A.id,
      writesBeforeWritableSeed,
    );
    expect(reconciledBody).toContain("local edit");
    expect(reconciledBody).toContain("queued edit");
    expect(reconciledBody.match(/local edit/g)).toHaveLength(1);
    expect(reconciledBody.match(/queued edit/g)).toHaveLength(1);
  });

  it("holds an edit made before a reattached body's first marked seed on the same materialized replica", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    const initialLease = rig.handle.store
      .getState()
      .acquireResidentArtifactBodyLease(NODE_A.id, "immediate");
    await settleLeaseAttach(rig.handle);
    expect(rig.bodyAdapterOpenCount(NODE_A.id)).toBe(1);
    await rig.seedDoc(NODE_A.id, "guid-reattach", false);
    await initialLease.resident;
    const materializedBody = rig.handle.store
      .getState()
      .getArtifactFragment(NODE_A.id);
    if (materializedBody === null)
      throw new Error("the original body should be resident");
    const originalBodyJson = materializedBody.toJSON();
    const writesBeforeReattach = rig.outboundWrites.length;

    initialLease.release();
    await settleLeaseAttach(rig.handle);
    expect(rig.bodyAdapterCloseCount(NODE_A.id)).toBe(1);

    await mountTile(rig.handle, NODE_A);
    expect(rig.bodyAdapterOpenCount(NODE_A.id)).toBe(2);
    expect(
      rig.handle.store.getState().getArtifactFragment(NODE_A.id),
    ).toBeNull();
    await rig.seedDoc(NODE_A.id, "guid-reattach", false);
    const restoredBody = rig.handle.store
      .getState()
      .getArtifactFragment(NODE_A.id);
    if (restoredBody === null)
      throw new Error("the remounted body should be resident");
    expect(restoredBody.toJSON()).toEqual(originalBodyJson);
    expect(screen.getByTestId("editor-content").dataset.editorReady).toBe(
      "true",
    );

    await rig.disconnect(NODE_A.id);
    const queuedParagraph = new Y.XmlElement("paragraph");
    queuedParagraph.insert(0, [new Y.XmlText("queued before marked seed")]);
    restoredBody.insert(restoredBody.length, [queuedParagraph]);
    await settleLeaseAttach(rig.handle);
    expect(rig.outboundWrites).toHaveLength(writesBeforeReattach);

    await rig.recoverRecords();
    await rig.recoverBodyTransport(NODE_A.id);
    await rig.seedDoc(NODE_A.id, "guid-reattach", true);

    expect(screen.getByTestId("editor-content").textContent).toContain(
      "queued before marked seed",
    );
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(screen.getByTestId("editor-content").dataset.editorReady).toBe(
      "true",
    );
    expect(latestBodyEditor()?.isEditable).toBe(false);
    expect(rig.outboundWrites).toHaveLength(writesBeforeReattach);
  });

  it("keeps the retired Viewer alias editable when unmarked and read-only only while marked", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("viewer");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-viewer", false);

    const editorContent = screen.getByTestId("editor-content");
    expect(editorContent.dataset.editorReady).toBe("true");
    expect(
      editorContent
        .querySelector("[data-artifact-editor]")
        ?.getAttribute("contenteditable"),
    ).toBe("true");

    await rig.seedDoc(NODE_A.id, "guid-viewer", true);
    expect(latestBodyEditor()?.isEditable).toBe(false);
    await rig.seedDoc(NODE_A.id, "guid-viewer", false);
    expect(latestBodyEditor()?.isEditable).toBe(true);
    expect(rig.outboundWrites).toHaveLength(0);
  });

  it("keeps an Owner editable when unmarked and locks it when the body is marked", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("owner");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-owner", false);

    expect(latestBodyEditor()?.isEditable).toBe(true);
    await rig.seedDoc(NODE_A.id, "guid-owner", true);
    expect(latestBodyEditor()?.isEditable).toBe(false);
    expect(rig.outboundWrites).toHaveLength(0);
  });

  it("preserves pending outgoing body edits when a repointed handle accepts a marked same-guid seed", async () => {
    const sharedSeeds = new Map<string, HostBodySeed>();
    const outgoing = createBodyRig(sharedSeeds, null);
    const incoming = createBodyRig(sharedSeeds, null);
    opened.push(outgoing.handle, incoming.handle);
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    registries.push(registry);

    await outgoing.announceEpoch("editor");
    const surface = await mountTile(outgoing.handle, NODE_A);
    await outgoing.seedDoc(NODE_A.id, "guid-repoint", false);
    const outgoingBody = outgoing.handle.store
      .getState()
      .getArtifactFragment(NODE_A.id);
    if (outgoingBody === null) {
      throw new Error("the outgoing same-guid body should be resident");
    }
    const retainedParagraph = new Y.XmlElement("paragraph");
    retainedParagraph.insert(0, [new Y.XmlText("outgoing local edit")]);
    outgoingBody.insert(outgoingBody.length, [retainedParagraph]);
    await settleLeaseAttach(outgoing.handle);
    expect(outgoing.outboundWrites.length).toBeGreaterThan(0);
    expect(outgoing.handle.mountedBodyOwesUnacknowledgedWork?.(NODE_A.id)).toBe(
      true,
    );

    await outgoing.holdTransport();
    expect(outgoing.handle.store.getState().isDirty).toBe(true);
    registry.acquireMounted(EPIC_ID, () => outgoing.handle);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    expect(
      registry.replaceMounted(EPIC_ID, outgoing.handle, incoming.handle, {
        hostStamp: "host-a",
        ownerIdentityKey: "owner-a",
      }),
    ).toBe(true);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
    const retainedQuitRows = registry.getUnsyncedEdits();
    expect(retainedQuitRows).toMatchObject([{ epicId: EPIC_ID }]);
    const outgoingWritesAtRepoint = outgoing.outboundWrites.length;

    await incoming.announceEpoch("editor");
    surface.rerender(tileElement(incoming.handle, NODE_A, null));
    await settleLeaseAttach(incoming.handle);
    await incoming.seedDoc(NODE_A.id, "guid-repoint", true);

    const incomingEditor = screen.getByTestId("editor-content");
    expect(incomingEditor.dataset.editorReady).toBe("true");
    expect(
      incomingEditor
        .querySelector("[data-artifact-editor]")
        ?.getAttribute("contenteditable"),
    ).toBe("false");
    expect(incoming.outboundWrites).toHaveLength(0);
    expect(
      incoming.handle.store.getState().retainedUnsyncedEdits,
    ).toMatchObject({
      liveIsDirty: false,
    });
    expect(outgoing.handle.store.getState().isDirty).toBe(true);
    expect(outgoing.outboundWrites).toHaveLength(outgoingWritesAtRepoint);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
    expect(registry.getUnsyncedEdits()).toEqual(retainedQuitRows);
    const retainedBody = outgoing.handle.store
      .getState()
      .getArtifactFragment(NODE_A.id);
    expect(JSON.stringify(retainedBody?.toJSON())).toContain(
      "outgoing local edit",
    );
  });
  it("retained toolbar cannot write after the real lane marks its tile read-only", async () => {
    fixture.mountToolbar = true;
    fixture.mountThreadProbe = true;
    const seed = makeBodySeed("synthetic-read-only-seed", "Alpha target");
    const rig = rigUnderTestWithSeeds(new Map([[NODE_A.id, seed]]));
    const queryClient = createAppQueryClient();
    fixture.mountDraftPopover = true;
    await rig.announceEpoch("owner");
    render(
      <QueryClientProvider client={queryClient}>
        {tileElement(rig.handle, COMMENT_NODE_A, null)}
      </QueryClientProvider>,
    );
    await settleLeaseAttach(rig.handle);
    await rig.seedDoc(NODE_A.id, seed.docGuid, false);
    const editor = latestBodyEditor();
    const fragment = rig.handle.store.getState().getArtifactFragment(NODE_A.id);
    if (editor === undefined || fragment === null)
      throw new Error("Missing live editor");
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    const bold = await screen.findByRole("button", { name: "Bold" });
    expect(bold.isConnected).toBe(true);
    const before = fragment.toJSON();
    await rig.seedDoc(NODE_A.id, seed.docGuid, true);
    expect(latestBodyEditor()).toBe(editor);
    expect(editor.view.dom.getAttribute("contenteditable")).toBe("false");
    const openThread = screen.getByRole("button", {
      name: "Open existing thread",
    });
    expect(openThread.hasAttribute("disabled")).toBe(false);
    fireEvent.click(openThread);
    expect(fixture.activateThread).toHaveBeenCalledWith("existing-thread");
    if (bold.isConnected) fireEvent.click(bold);
    expect(fragment.toJSON()).toBe(before);
  });

  function loggedMessages(spy: { mock: { calls: unknown[][] } }): unknown[] {
    return spy.mock.calls.map((call) => call[0]);
  }

  /** The host's replay of a second writer's paragraph, as a complete state and as a diff missing its base. */
  function hostHistories(base: HostBodySeed): {
    readonly complete: HostBodySeed;
    readonly incomplete: HostBodySeed;
  } {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base.update);
      const baseVector = Y.encodeStateVector(doc);
      insertParagraphAtStart(
        doc.getXmlFragment(artifactBodyFragmentName(NODE_A.id)),
        "remote",
      );
      const stateVectorBase64 = encodeDocStateVectorBase64(doc);
      return {
        complete: {
          docGuid: base.docGuid,
          update: Y.encodeStateAsUpdate(doc),
          stateVectorBase64,
        },
        incomplete: {
          docGuid: base.docGuid,
          update: Y.encodeStateAsUpdate(doc, baseVector),
          stateVectorBase64,
        },
      };
    } finally {
      doc.destroy();
    }
  }

  it("keeps typing owed without a send, then places it once on a proof move with the complete history", async () => {
    const base = makeBodySeed("guid-1", "hello");
    const hostSeeds = new Map([[NODE_A.id, base]]);
    const { complete, incomplete } = hostHistories(base);
    const rig = createBodyRig(hostSeeds, TEST_USER_ID);
    opened.push(rig.handle);
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    registries.push(registry);
    registry.acquireMounted(EPIC_ID, () => rig.handle);
    const refusals = vi.spyOn(appLogger, "error").mockImplementation(() => {});
    onTestFinished(() => refusals.mockRestore());
    await rig.announceEpoch("editor");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    const editor = latestBodyEditor();
    if (editor === undefined) throw new Error("Expected the seeded editor");

    await rig.deliverUnavailable(NODE_A.id, false);
    act(() => {
      editor.commands.insertContentAt(1, "one ");
    });
    await settleLeaseAttach(rig.handle);
    expect(rig.outboundWrites).toHaveLength(0);

    hostSeeds.set(NODE_A.id, incomplete);
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    expect(rig.outboundWrites).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe(
      "Reconnecting to this document…",
    );
    expect(latestBodyEditor()).toBe(editor);

    // The port every renderer-to-worker call frame is posted through.
    const workerCalls = vi.spyOn(rig.handle.workerPort, "call");
    onTestFinished(() => workerCalls.mockRestore());
    act(() => {
      editor.commands.insertContentAt(1, "two ");
    });
    await settleLeaseAttach(rig.handle);
    expect(
      workerCalls.mock.calls.filter(([kind]) => kind === "body/update"),
    ).toEqual([]);
    expect(rig.outboundWrites).toHaveLength(0);
    expect(loggedMessages(refusals)).toEqual([
      "[open-epic] body obligation could not advance",
    ]);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(editor.getText()).toBe("two one hello");
    expect(screen.getByTestId("editor-content").textContent).toContain(
      "two one hello",
    );
    expect(registry.getUnsyncedEdits()).toEqual([
      expect.objectContaining({ isDirty: true }),
    ]);

    hostSeeds.set(NODE_A.id, complete);
    await rig.seedDoc(NODE_A.id, "guid-1", false);
    expect(screen.queryByRole("status")).toBeNull();
    expect(latestBodyEditor()).toBe(editor);
    await waitFor(() => expect(rig.outboundWrites).toHaveLength(1));
    await rig.applyAndAcknowledgeFirstWrite(NODE_A.id);
    const saved = rig.readBodyAfterOutboundWrites(NODE_A.id, 1).text;
    expect(saved).toContain("two one hello");
    expect(saved.match(/one/g)).toHaveLength(1);
    expect(saved.match(/two/g)).toHaveLength(1);
    await waitFor(() =>
      expect(rig.handle.store.getState().isDirty).toBe(false),
    );
    expect(rig.outboundWrites).toHaveLength(1);
    expect(loggedMessages(refusals)).not.toContain(
      "[open-epic] body update refused by the runtime worker",
    );
  });

  /**
   * An edit the device kept for the body the rig shows: the body as it is now
   * is its basis, and a paragraph on top of it is the typed word.
   */
  function keptEdit(rig: BodyRig, word: string): RestoredRendererEdit {
    const state = rig.handle.store.getState();
    const fragment = state.getArtifactFragment(NODE_A.id);
    const doc = fragment?.doc ?? null;
    const attachment = state.artifactRooms.attachmentByArtifactId?.[NODE_A.id];
    if (doc === null || attachment === undefined)
      throw new Error("expected the body and its attachment");
    const basis = Y.encodeStateAsUpdate(doc);
    const typed = new Y.Doc();
    Y.applyUpdate(typed, basis);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(word)]);
    typed
      .getXmlFragment(artifactBodyFragmentName(NODE_A.id))
      .insert(0, [paragraph]);
    return {
      source: { docGuid: doc.guid, attachment },
      basis: { update: basis, previous: null },
      update: Y.encodeStateAsUpdate(typed, Y.encodeStateVector(doc)),
    };
  }

  /** The worker's answer to the next body materialize, and every frame after it, is held until the returned call. */
  function holdReinstall(rig: BodyRig): () => void {
    return rig.handle.holdMainFramesFrom(
      (message) =>
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "body/materialize",
    );
  }

  it("a tile turned read-only while a restore window is open stays read-only when the window ends", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-window", false);
    expect(latestBodyEditor()?.isEditable).toBe(true);

    // The window opens: the worker's answer to the reinstall is not delivered.
    const kept = keptEdit(rig, "kept word");
    const answer = holdReinstall(rig);
    const restored = rig.handle.restoreHeldBodyEdits?.(
      NODE_A.id,
      [kept],
      HELD_BODY_RESTORE_HOLD_MS,
    );
    if (restored === undefined) throw new Error("expected the restore");
    expect(latestBodyEditor()?.isEditable).toBe(false);

    // The tile turns read-only for another reason, then the install lands.
    await rig.seedDoc(NODE_A.id, "guid-window", true);
    expect(latestBodyEditor()?.isEditable).toBe(false);
    answer();
    await settleLeaseAttach(rig.handle);
    await expect(restored.placed).resolves.toBe(true);
    expect(latestBodyEditor()?.isEditable).toBe(false);
    expect(screen.getByTestId("editor-content").textContent).toContain(
      "kept word",
    );

    // The host serves the body writable again: the room and the editor follow.
    await rig.seedDoc(NODE_A.id, "guid-window", false);
    expect(
      rig.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
        NODE_A.id
      ] ?? false,
    ).toBe(false);
    expect(latestBodyEditor()?.isEditable).toBe(true);
  });

  it("a tile mounted while a restore window is open takes no typing until the window ends", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch("editor");
    const first = await mountTile(rig.handle, NODE_A);
    await rig.seedDoc(NODE_A.id, "guid-window", false);
    const kept = keptEdit(rig, "kept word");
    first.unmount();

    // The window opens with no tile mounted: the answer to the reinstall waits.
    const answer = holdReinstall(rig);
    const restored = rig.handle.restoreHeldBodyEdits?.(
      NODE_A.id,
      [kept],
      HELD_BODY_RESTORE_HOLD_MS,
    );
    if (restored === undefined) throw new Error("expected the restore");
    render(tileElement(rig.handle, NODE_A, null));
    expect(latestBodyEditor()?.isEditable).toBe(false);

    answer();
    await settleLeaseAttach(rig.handle);
    await expect(restored.placed).resolves.toBe(true);
    expect(latestBodyEditor()?.isEditable).toBe(true);
    expect(screen.getByTestId("editor-content").textContent).toContain(
      "kept word",
    );
  });
});
