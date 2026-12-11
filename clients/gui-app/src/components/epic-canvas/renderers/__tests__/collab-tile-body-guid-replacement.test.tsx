/**
 * The renderer half of a full body replacement: a mounted artifact editor
 * carries an offline local edit across a fresh GUID seed, then binds to that
 * new Y.Doc so peer edits and coverage belong to the replacement authority.
 * The store and lane are real; only unrelated tile surfaces and the final DOM
 * host for Tiptap are reduced.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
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
import { artifactSubscribeServerFrameSchemaV10 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type {
  RuntimeWorkerCallKind,
  RuntimeWorkerCallRequest,
  RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicSyncPillState } from "@/lib/epic-selectors";
import { createAppQueryClient } from "@/lib/query-client";
import {
  installTestOwedBodyWorkOwner,
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { CollabTileBody } from "../collab-tile-body";
import { renderTile } from "../tile-render";

const { editorObserved, popoverCrash } = vi.hoisted(() => ({
  editorObserved: vi.fn(),
  popoverCrash: { enabled: false },
}));

const ARTIFACT = "artifact-guid-replacement";
const TEST_ID = "collab-tile";
const EPOCH = "epoch-restart";

vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    EditorContent: (props: { readonly editor: Editor | null }) => {
      editorObserved(props.editor);
      return (
        <div
          data-testid="editor-content"
          data-editor-text={props.editor?.getText() ?? ""}
        />
      );
    },
  };
});

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicCommentsHaveNoUsableRoom: () => false,
  };
});

vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => {
    if (popoverCrash.enabled) throw new Error("simulated hover render crash");
    return null;
  },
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
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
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
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

vi.mock("@/components/hosts/sandbox-tile-state-frame", () => ({
  SandboxTileStateFrame: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("@/components/hosts/sandbox-wake-on-tile-open", () => ({
  SandboxWakeOnTileOpen: () => null,
}));
vi.mock("@/components/epic-canvas/tab-host-provider", () => ({
  TabHostProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-scope", () => ({
  TileFindScope: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("@/components/epic-canvas/tile-minimap/tile-minimap-scope", () => ({
  TileMinimapScope: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("@/lib/links/link-target-provider", () => ({
  LinkTargetProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("../browser-sessions-provider", () => ({
  BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("@/hooks/identity/use-host-team-people", () => ({
  HostTeamPeopleProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("../artifact-version-history", () => ({
  ArtifactVersionHistoryEntryPoint: () => null,
}));

vi.mock("../browser-session-tile", () => ({ BrowserSessionTile: () => null }));
vi.mock("../chat-tile", () => ({ ChatTile: () => null }));
vi.mock("../object-artifact-tile", () => ({ ObjectArtifactTile: () => null }));
vi.mock("../review-tile", () => ({ ReviewTile: () => null }));
vi.mock("../story-tile", () => ({ StoryTile: () => null }));
vi.mock("../terminal-tile", () => ({ TerminalTile: () => null }));
vi.mock("../ticket-tile", () => ({ TicketTile: () => null }));
vi.mock("../workspace-file-tile", () => ({ WorkspaceFileTile: () => null }));
vi.mock("../git-diff-tile", () => ({ GitDiffTile: () => null }));
vi.mock("../snapshot-diff-tile", () => ({ SnapshotDiffTile: () => null }));
vi.mock("../managed-command-output-tile", () => ({
  ManagedCommandOutputTile: () => null,
}));
vi.mock("../comm-graph-tile", () => ({ CommGraphTile: () => null }));
vi.mock("../deleted-artifacts-tile", () => ({
  DeletedArtifactsTile: () => null,
}));
vi.mock("../published-chat-tile", () => ({ PublishedChatTile: () => null }));
vi.mock("../pr-detail-tile", () => ({ PrDetailTile: () => null }));
vi.mock("../pr-diff-tile", () => ({ PrDiffTile: () => null }));
vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => null,
}));
vi.mock("@/components/simulator-tile/simulator-tile", () => ({
  SimulatorTile: () => null,
}));

function statusSnapshot(): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: EPOCH,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

function stateSnapshot(position: number): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: EPOCH,
    basis: "cold",
    position,
    reconciledWithCloud: true,
    artifactRecords: [
      {
        kind: "spec",
        id: ARTIFACT,
        folderName: "Restart witness",
        title: "Restart witness",
        createdAt: 1,
        updatedAt: 1,
        createdManually: false,
        parentId: null,
        revision: position,
      },
    ],
    deletedArtifacts: [],
    commentThreads: [],
    roleClaims: { revision: position, claims: [] },
    epicMeta: {
      revision: position,
      meta: { title: "Renderer restart witness", updatedAt: 1 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

interface BodyWrite {
  readonly docGuid: string;
  readonly update: Uint8Array;
}

interface MaterializeReplyHold {
  wasHeld(): boolean;
  release(): void;
}

interface GuidReplacementRig {
  readonly handle: OpenedStoreForTest;
  announceEpoch(): Promise<void>;
  seed(authority: Y.Doc, docGuid: string): Promise<void>;
  disconnect(): Promise<void>;
  disconnectBodyOnly(): Promise<void>;
  recoverRecords(): Promise<void>;
  recoverBodyTransport(): Promise<void>;
  holdMaterializeReply(docGuid: string): MaterializeReplyHold;
  settle(): Promise<void>;
  writes(): readonly BodyWrite[];
  bodyCallbacks(): ArtifactStreamCallbacks;
  subscribeCount(): number;
  applyAndAcknowledgeLatest(authority: Y.Doc): Promise<void>;
  deliverPeerEdit(
    authority: Y.Doc,
    docGuid: string,
    text: string,
  ): Promise<void>;
  deliverPeerUpdate(
    authority: Y.Doc,
    docGuid: string,
    update: Uint8Array,
  ): Promise<void>;
}

function createGuidReplacementRig(): GuidReplacementRig {
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  let bodyCallbacks: ArtifactStreamCallbacks | null = null;
  const bodyCallbackHistory: ArtifactStreamCallbacks[] = [];
  let subscribes = 0;
  let stateSnapshotPosition = 0;
  const bodyWrites: BodyWrite[] = [];
  const statusFactory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    statusCallbacks = callbacks;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    stateCallbacks = callbacks;
    return { close: () => undefined };
  };
  const artifactFactory: ArtifactStreamClientFactory = ({ callbacks }) => {
    subscribes += 1;
    bodyCallbacks = callbacks;
    bodyCallbackHistory.push(callbacks);
    return {
      applyUpdate: (docGuid, update) => bodyWrites.push({ docGuid, update }),
      awareness: () => undefined,
      close: () => undefined,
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
    epicId: "epic-collab-tile-guid-replacement",
    userId: null,
    factories: {
      streamClientFactory: () => {
        throw new Error("the legacy stream must not open on the lane arm");
      },
      laneSelection,
    },
    writeCommand: null,
  });
  installTestOwedBodyWorkOwner(handle);

  function liveStatus(): EpicStatusStreamCallbacks {
    if (statusCallbacks === null) throw new Error("no status client");
    return statusCallbacks;
  }
  function liveState(): EpicStateStreamCallbacks {
    if (stateCallbacks === null) throw new Error("no records client");
    return stateCallbacks;
  }
  function liveBody(): ArtifactStreamCallbacks {
    if (bodyCallbacks === null) throw new Error("no artifact body client");
    return bodyCallbacks;
  }
  async function settle(): Promise<void> {
    await handle.flush();
    await handle.flush();
  }

  async function deliverPeerUpdate(
    docGuid: string,
    update: Uint8Array,
  ): Promise<void> {
    const parsed = artifactSubscribeServerFrameSchemaV10.parse({
      kind: "docUpdate",
      hasBinaryPayload: true,
      authorityEpoch: EPOCH,
      artifactId: ARTIFACT,
      docGuid,
    });
    if (parsed.kind !== "docUpdate")
      throw new Error("expected a docUpdate frame");
    await act(async () => {
      liveBody().onDocUpdate(parsed, update);
      await settle();
    });
  }

  return {
    handle,
    async announceEpoch(): Promise<void> {
      await act(async () => {
        liveStatus().onConnectionStatus("open", null, null, null);
        liveState().onConnectionStatus("open", null, null, null);
        liveStatus().onSnapshot(statusSnapshot(), true);
        liveState().onSnapshot(stateSnapshot(++stateSnapshotPosition));
        await settle();
      });
    },
    async seed(authority: Y.Doc, docGuid: string): Promise<void> {
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid,
        stateVectorBase64: encodeDocStateVectorBase64(authority),
      });
      if (parsed.kind !== "doc") throw new Error("expected a doc frame");
      await act(async () => {
        liveBody().onDoc(parsed, Y.encodeStateAsUpdate(authority));
        await settle();
      });
    },
    async disconnect(): Promise<void> {
      await act(async () => {
        liveStatus().onConnectionStatus("reconnecting", null, null, null);
        liveState().onConnectionStatus("reconnecting", null, null, null);
        liveBody().onConnectionStatus("reconnecting", null, null, null);
        await settle();
      });
    },
    async disconnectBodyOnly(): Promise<void> {
      await act(async () => {
        liveBody().onConnectionStatus("reconnecting", null, null, null);
        await settle();
      });
    },
    async recoverRecords(): Promise<void> {
      await act(async () => {
        liveStatus().onConnectionStatus("open", null, null, null);
        liveState().onConnectionStatus("open", null, null, null);
        liveStatus().onSnapshot(statusSnapshot(), true);
        liveState().onSnapshot(stateSnapshot(++stateSnapshotPosition));
        await settle();
      });
    },
    async recoverBodyTransport(): Promise<void> {
      await act(async () => {
        liveBody().onConnectionStatus("open", null, null, null);
        await settle();
      });
    },
    holdMaterializeReply(docGuid: string): MaterializeReplyHold {
      const originalCall = handle.workerPort.call.bind(handle.workerPort);
      let releaseGate: () => void = () => undefined;
      let intercepted = false;
      let released = false;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      handle.workerPort.call = async <K extends RuntimeWorkerCallKind>(
        kind: K,
        request: RuntimeWorkerCallRequest<K>,
        transfer: readonly ArrayBuffer[],
      ): Promise<RuntimeWorkerCallResponse<K>> => {
        const response = await originalCall(kind, request, transfer);
        if (
          !intercepted &&
          kind === "body/materialize" &&
          (response as RuntimeWorkerCallResponse<"body/materialize">)
            .docGuid === docGuid
        ) {
          intercepted = true;
          await gate;
        }
        return response;
      };
      return {
        wasHeld: () => intercepted,
        release(): void {
          if (released) return;
          released = true;
          handle.workerPort.call = originalCall;
          releaseGate();
        },
      };
    },
    async settle(): Promise<void> {
      await act(async () => {
        await settle();
      });
    },
    writes: () => bodyWrites,
    bodyCallbacks: () => {
      const callbacks = bodyCallbackHistory.at(-1);
      if (callbacks === undefined) throw new Error("no artifact subscription");
      return callbacks;
    },
    subscribeCount: () => subscribes,
    async applyAndAcknowledgeLatest(authority: Y.Doc): Promise<void> {
      const write = bodyWrites.at(-1);
      if (write === undefined) throw new Error("no body write to acknowledge");
      Y.applyUpdate(authority, write.update);
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "docAck",
        hasBinaryPayload: false,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid: "guid-2",
        coverageStateVectorBase64: encodeDocStateVectorBase64(authority),
      });
      if (parsed.kind !== "docAck") throw new Error("expected a docAck frame");
      await act(async () => {
        liveBody().onDocAck(parsed);
        await settle();
      });
    },
    async deliverPeerEdit(
      authority: Y.Doc,
      docGuid: string,
      textToInsert: string,
    ): Promise<void> {
      const fragment = authority.getXmlFragment(
        artifactBodyFragmentName(ARTIFACT),
      );
      const beforeEdit = Y.encodeStateVector(authority);
      const paragraph = fragment.get(0);
      if (!(paragraph instanceof Y.XmlElement)) {
        throw new Error("expected the seeded paragraph");
      }
      const text = paragraph.get(0);
      if (!(text instanceof Y.XmlText))
        throw new Error("expected paragraph text");
      text.insert(text.length, textToInsert);
      await deliverPeerUpdate(
        docGuid,
        Y.encodeStateAsUpdate(authority, beforeEdit),
      );
    },
    async deliverPeerUpdate(
      authority: Y.Doc,
      docGuid: string,
      update: Uint8Array,
    ): Promise<void> {
      Y.applyUpdate(authority, update);
      await deliverPeerUpdate(docGuid, update);
    },
  };
}

function makeAuthority(content: string): Y.Doc {
  const authority = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(content)]);
  authority
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
    .insert(0, [paragraph]);
  return authority;
}

function appendAuthorityText(authority: Y.Doc, content: string): void {
  const paragraph = authority
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
    .get(0);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the authority paragraph");
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText))
    throw new Error("expected the authority text");
  text.insert(text.length, content);
}

const NODE: EpicNodeRef = {
  id: ARTIFACT,
  type: "spec",
  name: "Restart witness",
  instanceId: "tile-guid-replacement",
  hostId: "host-1",
};

function SyncPillStateProbe(): ReactElement {
  return (
    <div data-testid="sync-pill-state" data-state={useEpicSyncPillState()} />
  );
}

function canvasTileElement(
  handle: OpenedStoreForTest,
  queryClient: QueryClient,
): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <SyncPillStateProbe />
        <div data-testid="sibling-tile">sibling remains mounted</div>
        {renderTile({
          node: NODE,
          viewTabId: "view-1",
          tileId: "tile-1",
          epicId: handle.epicId,
          isActive: true,
        })}
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

function tileElement(
  handle: OpenedStoreForTest,
  queryClient: QueryClient,
): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <CollabTileBody
          node={NODE}
          viewTabId="view-1"
          tileId="tile-1"
          isActive
          testId={TEST_ID}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

function currentEditor(): Editor {
  const editor: unknown = editorObserved.mock.calls.at(-1)?.[0];
  if (!(editor instanceof Editor)) {
    throw new Error("expected the renderer to mount its Tiptap editor");
  }
  return editor;
}

function editorParagraphTexts(editor: Editor): string[] {
  return Array.from(
    { length: editor.state.doc.childCount },
    (_, index) => editor.state.doc.child(index).textContent,
  );
}

describe("CollabTileBody after a fresh body GUID is seeded", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    cleanup();
    editorObserved.mockClear();
    popoverCrash.enabled = false;
    for (const handle of opened.splice(0)) handle.dispose();
  });

  it("rebinds the mounted editor and replays its offline edit against the new authority", async () => {
    const rig = createGuidReplacementRig();
    opened.push(rig.handle);
    await rig.announceEpoch();
    const queryClient = createAppQueryClient();
    render(tileElement(rig.handle, queryClient));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });

    const oldAuthority = makeAuthority("base");
    await rig.seed(oldAuthority, "guid-1");
    await waitFor(() => expect(currentEditor().getText()).toContain("base"));
    const firstEditor = currentEditor();
    const firstFragment = rig.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT);
    if (firstFragment?.doc === null || firstFragment === null) {
      throw new Error("expected the renderer's initial document");
    }
    const oldDoc = firstFragment.doc;

    await rig.disconnect();
    await act(async () => {
      firstEditor.commands.insertContent(" typed while reconnecting");
      await rig.handle.flush();
      await rig.handle.flush();
    });
    expect(firstEditor.getText()).toContain("typed while reconnecting");
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);

    await rig.recoverRecords();
    await rig.recoverBodyTransport();

    const replacementAuthority = makeAuthority("base");
    expect(replacementAuthority.clientID).not.toBe(oldAuthority.clientID);
    const writeCountBeforeSeed = rig.writes().length;
    await rig.seed(replacementAuthority, "guid-2");

    const activeFragment = rig.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT);
    if (activeFragment?.doc === null || activeFragment === null) {
      throw new Error("expected the replacement body to be resident");
    }
    expect(activeFragment.doc).not.toBe(oldDoc);
    await waitFor(() => {
      expect(currentEditor()).not.toBe(firstEditor);
      expect(currentEditor().getText()).toContain("typed while reconnecting");
    });
    expect(screen.getByTestId("editor-content").dataset.editorText).toContain(
      "typed while reconnecting",
    );

    const replayedWrites = rig.writes().slice(writeCountBeforeSeed);
    expect(replayedWrites).toHaveLength(1);
    const replayed = replayedWrites[0];
    expect(replayed.docGuid).toBe("guid-2");
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);
    expect(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    ).not.toContain("typed while reconnecting");

    await rig.applyAndAcknowledgeLatest(replacementAuthority);
    expect(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    ).toContain("typed while reconnecting");
    expect(rig.handle.store.getState().isDirty).toBe(false);
    expect(rig.handle.isClean()).toBe(true);

    const activeEditor = currentEditor();
    const activeText = activeEditor.getText();
    const oldParagraph = oldDoc
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
      .get(0);
    if (!(oldParagraph instanceof Y.XmlElement)) {
      throw new Error("expected the old document paragraph");
    }
    const oldText = oldParagraph.get(0);
    if (!(oldText instanceof Y.XmlText)) {
      throw new Error("expected the old document text");
    }
    oldText.insert(oldText.length, " stale old document update");
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });
    expect(currentEditor()).toBe(activeEditor);
    expect(currentEditor().getText()).toBe(activeText);
    expect(rig.writes()).toHaveLength(writeCountBeforeSeed + 1);

    await rig.deliverPeerEdit(replacementAuthority, "guid-2", " peer edit");
    await waitFor(() =>
      expect(currentEditor().getText()).toContain("peer edit"),
    );
    expect(currentEditor()).not.toBe(firstEditor);
    expect(currentEditor().getText()).toContain("typed while reconnecting");
    expect(screen.getByTestId("editor-content")).toBeTruthy();
  });
});

describe("refused old-GUID body updates across a refresh", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    cleanup();
    editorObserved.mockClear();
    for (const handle of opened.splice(0)) handle.dispose();
  });

  it("keeps both causally linked typed edits in order across a changed seed after refusal", async () => {
    const rig = createGuidReplacementRig();
    opened.push(rig.handle);
    await rig.announceEpoch();
    const queryClient = createAppQueryClient();
    render(tileElement(rig.handle, queryClient));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });

    await rig.seed(makeAuthority("base"), "guid-1");
    await waitFor(() => expect(currentEditor().getText()).toBe("base"));
    const editor = currentEditor();
    const originalCall = rig.handle.workerPort.call.bind(rig.handle.workerPort);
    let refuseFirstOldGuidUpdate = true;
    let captureLaterUpdate = false;
    type LaterCall = {
      readonly sequence: number;
      readonly kind: RuntimeWorkerCallResponse<"body/update">["outcome"]["kind"];
    };
    let markRefused: (sequence: number) => void = () => undefined;
    let markLater: (result: LaterCall) => void = () => undefined;
    const refused = new Promise<number>((resolve) => {
      markRefused = resolve;
    });
    const later = new Promise<LaterCall>((resolve) => {
      markLater = resolve;
    });

    rig.handle.workerPort.call = async <K extends RuntimeWorkerCallKind>(
      kind: K,
      request: RuntimeWorkerCallRequest<K>,
      transfer: readonly ArrayBuffer[],
    ): Promise<RuntimeWorkerCallResponse<K>> => {
      if (kind === "body/update") {
        const bodyRequest = request as RuntimeWorkerCallRequest<"body/update">;
        if (bodyRequest.docGuid === "guid-1" && refuseFirstOldGuidUpdate) {
          refuseFirstOldGuidUpdate = false;
          markRefused(bodyRequest.localSequence);
          const answer: RuntimeWorkerCallResponse<"body/update"> = {
            outcome: { kind: "dropped", reason: "fixture refusal" },
            admission: { kind: "refused" },
          };
          return answer;
        }
        const answer = await originalCall(kind, request, transfer);
        if (bodyRequest.docGuid === "guid-1" && captureLaterUpdate) {
          markLater({
            sequence: bodyRequest.localSequence,
            kind: (answer as RuntimeWorkerCallResponse<"body/update">).outcome
              .kind,
          });
        }
        return answer;
      }
      return originalCall(kind, request, transfer);
    };

    try {
      await act(async () => {
        editor.commands.setTextSelection(editor.state.doc.content.size);
        editor.commands.insertContent(" refused");
        await rig.handle.flush();
        await rig.handle.flush();
      });
      const refusedSequence = await refused;
      await rig.settle();
      expect(rig.handle.store.getState().isDirty).toBe(true);

      captureLaterUpdate = true;
      await act(async () => {
        editor.commands.setTextSelection(editor.state.doc.content.size);
        editor.commands.insertContent(" accepted");
        await rig.handle.flush();
        await rig.handle.flush();
      });
      const laterCall = await later;
      await rig.settle();
      expect(laterCall.sequence).toBeGreaterThan(refusedSequence);
      expect(laterCall.kind).toBe("dropped");
      expect(rig.handle.store.getState().isDirty).toBe(true);
      expect(editor.getText()).toBe("base refused accepted");
    } finally {
      rig.handle.workerPort.call = originalCall;
    }

    await rig.disconnect();
    await rig.recoverRecords();
    await rig.recoverBodyTransport();
    const replacementAuthority = makeAuthority("server base");
    const writeCountBeforeSeed = rig.writes().length;
    await rig.seed(replacementAuthority, "guid-2");

    await waitFor(() => {
      expect(editorParagraphTexts(currentEditor())).toEqual([
        "server base",
        "base refused accepted",
      ]);
    });
    expect(currentEditor()).not.toBe(editor);
    const replayedWrites = rig.writes().slice(writeCountBeforeSeed);
    expect(replayedWrites).toHaveLength(1);
    expect(replayedWrites[0]?.docGuid).toBe("guid-2");
    const beforeAck = JSON.stringify(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    );
    expect(beforeAck).not.toContain("refused");
    expect(beforeAck).not.toContain("accepted");

    expect(rig.handle.store.getState().isDirty).toBe(true);
    await rig.applyAndAcknowledgeLatest(replacementAuthority);
    expect(rig.handle.store.getState().isDirty).toBe(false);
    const afterAck = JSON.stringify(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    );
    expect(afterAck.match(/refused/g)).toHaveLength(1);
    expect(afterAck.match(/accepted/g)).toHaveLength(1);
    expect(afterAck).toContain("base refused accepted");
    expect(editorParagraphTexts(currentEditor())).toEqual([
      "server base",
      "base refused accepted",
    ]);
  });
});

describe("body-only reconnect with a mounted editor", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    cleanup();
    editorObserved.mockClear();
    for (const handle of opened.splice(0)) handle.dispose();
  });

  it.each([
    "seed before transport opens",
    "transport opens before seed",
  ] as const)(
    "keeps typing writable and deduplicates a peer-covered edit (%s)",
    async (recoveryOrder) => {
      const rig = createGuidReplacementRig();
      opened.push(rig.handle);
      await rig.announceEpoch();
      const queryClient = createAppQueryClient();
      render(canvasTileElement(rig.handle, queryClient));
      await act(async () => {
        await rig.handle.flush();
        await rig.handle.flush();
      });

      const originalAuthority = makeAuthority("base");
      await rig.seed(originalAuthority, "guid-1");
      await waitFor(() => expect(currentEditor().getText()).toBe("base"));
      const firstEditor = currentEditor();

      await rig.disconnectBodyOnly();
      expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
        "reconnecting",
      );
      const originalFragment = rig.handle.store
        .getState()
        .getArtifactFragment(ARTIFACT);
      if (originalFragment?.doc === null || originalFragment === null) {
        throw new Error("expected the original body document");
      }
      const beforeLocalEdit = Y.encodeStateVector(originalFragment.doc);
      await act(async () => {
        firstEditor.commands.setTextSelection(
          firstEditor.state.doc.content.size,
        );
        firstEditor.commands.insertContent(" typed while reconnecting");
        await rig.handle.flush();
        await rig.handle.flush();
      });
      expect(firstEditor.getText()).toBe("base typed while reconnecting");
      const authoredEdit = Y.encodeStateAsUpdate(
        originalFragment.doc,
        beforeLocalEdit,
      );
      expect(rig.handle.store.getState().isDirty).toBe(true);
      expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
        "reconnecting",
      );

      const writesBeforeFreshBody = rig.writes().length;
      const replacementAuthority = new Y.Doc();
      Y.applyUpdate(
        replacementAuthority,
        Y.encodeStateAsUpdate(originalAuthority),
      );
      const replyHold = rig.holdMaterializeReply("guid-2");
      try {
        if (recoveryOrder === "transport opens before seed") {
          await rig.recoverBodyTransport();
          expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
            "reconnecting",
          );
        }

        await rig.seed(replacementAuthority, "guid-2");
        if (recoveryOrder === "seed before transport opens") {
          expect(replyHold.wasHeld()).toBe(false);
          await rig.recoverBodyTransport();
        }
        expect(replyHold.wasHeld()).toBe(true);
        expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
          "reconnecting",
        );

        // The worker has encoded guid-2 and attached its observer, while main
        // is still waiting to install that materialize reply. The peer update
        // carries the authored edit plus a separate edit made after receiving
        // it, so replaying only local bytes cannot create the peer text.
        const peerState = new Y.Doc();
        Y.applyUpdate(peerState, Y.encodeStateAsUpdate(originalAuthority));
        Y.applyUpdate(peerState, authoredEdit);
        const beforePeerSuffix = Y.encodeStateVector(peerState);
        appendAuthorityText(peerState, " peer suffix");
        const peerFrameUpdate = Y.mergeUpdates([
          authoredEdit,
          Y.encodeStateAsUpdate(peerState, beforePeerSuffix),
        ]);
        peerState.destroy();
        await rig.deliverPeerUpdate(
          replacementAuthority,
          "guid-2",
          peerFrameUpdate,
        );
        replyHold.release();
        await rig.settle();

        await waitFor(() =>
          expect(currentEditor().getText()).toBe(
            "base typed while reconnecting peer suffix",
          ),
        );
        expect(currentEditor()).not.toBe(firstEditor);
        expect(screen.getByTestId("editor-content").dataset.editorText).toBe(
          "base typed while reconnecting peer suffix",
        );
        await waitFor(() =>
          expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
            "connected",
          ),
        );
        // The peer's guid-2 update already covers the local edit, so installing
        // the staged reply and reopening transport must not send replay bytes.
        expect(rig.writes().slice(writesBeforeFreshBody)).toEqual([]);
      } finally {
        replyHold.release();
      }
    },
  );
});

describe("Reload through renderTile body demand", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    cleanup();
    editorObserved.mockClear();
    popoverCrash.enabled = false;
    for (const handle of opened.splice(0)) handle.dispose();
  });

  function rigUnderTest(): GuidReplacementRig {
    const rig = createGuidReplacementRig();
    opened.push(rig.handle);
    return rig;
  }

  it("keeps a transport-recovered body reconnecting through Reload until a seed", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const queryClient = createAppQueryClient();
    const view = render(canvasTileElement(rig.handle, queryClient));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });
    const authority = makeAuthority("before crash");
    await rig.seed(authority, "guid-1");
    await waitFor(() =>
      expect(currentEditor().getText()).toContain("before crash"),
    );

    const initialCallbacks = rig.bodyCallbacks();
    const initialSubscribeCount = rig.subscribeCount();
    await rig.disconnect();
    popoverCrash.enabled = true;
    view.rerender(canvasTileElement(rig.handle, queryClient));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByTestId("sibling-tile").textContent).toContain(
      "sibling remains mounted",
    );

    await rig.recoverRecords();
    await rig.recoverBodyTransport();
    popoverCrash.enabled = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(rig.subscribeCount()).toBe(initialSubscribeCount + 1);
    expect(rig.bodyCallbacks()).not.toBe(initialCallbacks);
    expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
      "reconnecting",
    );
    expect(screen.getByTestId("sibling-tile").textContent).toContain(
      "sibling remains mounted",
    );

    appendAuthorityText(authority, " after retry");
    await rig.seed(authority, "guid-1");
    await waitFor(() =>
      expect(currentEditor().getText()).toContain("after retry"),
    );
  });

  it("reuses a healthy lingering attachment on Reload", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const queryClient = createAppQueryClient();
    const view = render(canvasTileElement(rig.handle, queryClient));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });
    await rig.seed(makeAuthority("healthy body"), "guid-1");
    await waitFor(() =>
      expect(currentEditor().getText()).toContain("healthy body"),
    );
    const initialEditor = currentEditor();

    const healthyCallbacks = rig.bodyCallbacks();
    const healthySubscribeCount = rig.subscribeCount();
    popoverCrash.enabled = true;
    view.rerender(canvasTileElement(rig.handle, queryClient));
    expect(screen.getByRole("alert")).toBeTruthy();
    popoverCrash.enabled = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });

    await waitFor(() => {
      expect(currentEditor()).not.toBe(initialEditor);
      expect(currentEditor().getText()).toContain("healthy body");
    });
    expect(rig.subscribeCount()).toBe(healthySubscribeCount);
    expect(rig.bodyCallbacks()).toBe(healthyCallbacks);
    expect(screen.getByTestId("sibling-tile").textContent).toContain(
      "sibling remains mounted",
    );
  });
});
