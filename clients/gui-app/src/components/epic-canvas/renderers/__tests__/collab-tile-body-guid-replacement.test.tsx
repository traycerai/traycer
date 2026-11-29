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
import {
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
vi.mock("@/hooks/comments/use-epic-comment-threads", () => ({
  useEpicCommentThreadsForClient: () => ({ data: undefined, dataUpdatedAt: 0 }),
}));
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
vi.mock("../tui-agent-tile", () => ({ TuiAgentTile: () => null }));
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
  readonly held: Promise<void>;
  release(): void;
}

type ReplayGatePosition = "before-worker" | "after-worker";

interface BodyReplayAttempt {
  readonly request: RuntimeWorkerCallRequest<"body/update">;
  readonly response: RuntimeWorkerCallResponse<"body/update">;
}

interface HeldBodyReplay {
  readonly request: Promise<RuntimeWorkerCallRequest<"body/update">>;
  readonly workerResponse: Promise<RuntimeWorkerCallResponse<"body/update">>;
  readonly replacementMaterialize: Promise<
    RuntimeWorkerCallResponse<"body/materialize">
  >;
  attempts(): readonly BodyReplayAttempt[];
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
  applyAndAcknowledgeLatest(authority: Y.Doc, docGuid: string): Promise<void>;
  deliverPeerEdit(
    authority: Y.Doc,
    docGuid: string,
    text: string,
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
      let notifyHeld: () => void = () => undefined;
      let releaseGate: () => void = () => undefined;
      let intercepted = false;
      let released = false;
      const held = new Promise<void>((resolve) => {
        notifyHeld = resolve;
      });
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
          notifyHeld();
          await gate;
        }
        return response;
      };
      return {
        held,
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
    async applyAndAcknowledgeLatest(
      authority: Y.Doc,
      docGuid: string,
    ): Promise<void> {
      const write = bodyWrites.at(-1);
      if (write === undefined) throw new Error("no body write to acknowledge");
      Y.applyUpdate(authority, write.update);
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "docAck",
        hasBinaryPayload: false,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid,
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
        liveBody().onDocUpdate(
          parsed,
          Y.encodeStateAsUpdate(authority, beforeEdit),
        );
        await settle();
      });
    },
  };
}

/**
 * Hold the zero-byte replay completion for one replacement GUID, either
 * before the real worker sees it or after the worker has answered it. The
 * replacement materialize response is observed after the actual in-process
 * worker has handled it; no replay/retention answer is fabricated here.
 */
function holdZeroByteReplay(
  rig: GuidReplacementRig,
  input: {
    readonly sourceDocGuid: string;
    readonly targetDocGuid: string;
    readonly replacementDocGuid: string;
    readonly position: ReplayGatePosition;
  },
): HeldBodyReplay {
  const originalCall = rig.handle.workerPort.call.bind(rig.handle.workerPort);
  let resolveRequest: (
    request: RuntimeWorkerCallRequest<"body/update">,
  ) => void = () => undefined;
  let resolveWorkerResponse: (
    response: RuntimeWorkerCallResponse<"body/update">,
  ) => void = () => undefined;
  let resolveReplacementMaterialize: (
    response: RuntimeWorkerCallResponse<"body/materialize">,
  ) => void = () => undefined;
  let releaseGate: () => void = () => undefined;
  let intercepted = false;
  let released = false;
  const request = new Promise<RuntimeWorkerCallRequest<"body/update">>(
    (resolve) => {
      resolveRequest = resolve;
    },
  );
  const workerResponse = new Promise<RuntimeWorkerCallResponse<"body/update">>(
    (resolve) => {
      resolveWorkerResponse = resolve;
    },
  );
  const replacementMaterialize = new Promise<
    RuntimeWorkerCallResponse<"body/materialize">
  >((resolve) => {
    resolveReplacementMaterialize = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const replayAttempts: BodyReplayAttempt[] = [];

  rig.handle.workerPort.call = async <K extends RuntimeWorkerCallKind>(
    kind: K,
    callRequest: RuntimeWorkerCallRequest<K>,
    transfer: readonly ArrayBuffer[],
  ): Promise<RuntimeWorkerCallResponse<K>> => {
    if (kind === "body/materialize") {
      const answer = await originalCall(kind, callRequest, transfer);
      const materialized =
        answer as RuntimeWorkerCallResponse<"body/materialize">;
      if (materialized.docGuid === input.replacementDocGuid) {
        resolveReplacementMaterialize(materialized);
      }
      return answer;
    }
    if (kind === "body/update") {
      const bodyRequest =
        callRequest as RuntimeWorkerCallRequest<"body/update">;
      const isHeldReplay =
        !intercepted &&
        bodyRequest.docGuid === input.targetDocGuid &&
        bodyRequest.update.byteLength === 0 &&
        bodyRequest.replay?.sourceDocGuid === input.sourceDocGuid;
      if (isHeldReplay) {
        intercepted = true;
        resolveRequest(bodyRequest);
        if (input.position === "before-worker") await gate;
        const answer = await originalCall(kind, callRequest, transfer);
        const typedAnswer = answer as RuntimeWorkerCallResponse<"body/update">;
        replayAttempts.push({ request: bodyRequest, response: typedAnswer });
        resolveWorkerResponse(typedAnswer);
        if (input.position === "after-worker") await gate;
        return answer;
      }
      const answer = await originalCall(kind, callRequest, transfer);
      if (bodyRequest.replay !== undefined) {
        replayAttempts.push({
          request: bodyRequest,
          response: answer as RuntimeWorkerCallResponse<"body/update">,
        });
      }
      return answer;
    }
    return originalCall(kind, callRequest, transfer);
  };

  return {
    request,
    workerResponse,
    replacementMaterialize,
    attempts: () => replayAttempts,
    release(): void {
      if (released) return;
      released = true;
      rig.handle.workerPort.call = originalCall;
      releaseGate();
    },
  };
}

function plannedReplaySources(
  answer: RuntimeWorkerCallResponse<"body/materialize">,
): readonly string[] {
  return answer.plannedReplay?.kind === "placed"
    ? answer.plannedReplay.plan.inputs.map(({ sourceDocGuid }) => sourceDocGuid)
    : [];
}

function retainedReplaySources(
  answer: RuntimeWorkerCallResponse<"body/materialize">,
): readonly string[] {
  return answer.replay === undefined
    ? []
    : [
        answer.replay.sourceDocGuid,
        ...(answer.replay.retainedSourceDocGuids ?? []),
      ];
}

function completionCoversSource(
  request: RuntimeWorkerCallRequest<"body/update">,
  sourceDocGuid: string,
): boolean {
  return (
    request.replay?.sourceDocGuid === sourceDocGuid ||
    request.replay?.ancestorCuts?.some(
      (cut) => cut.sourceDocGuid === sourceDocGuid,
    ) === true
  );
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

function canvasTileElement(handle: OpenedStoreForTest): ReactElement {
  return (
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
  );
}

function tileElement(handle: OpenedStoreForTest): ReactElement {
  return (
    <EpicSessionContext.Provider value={handle}>
      <CollabTileBody
        node={NODE}
        viewTabId="view-1"
        tileId="tile-1"
        isActive
        testId={TEST_ID}
      />
    </EpicSessionContext.Provider>
  );
}

function currentEditor(): Editor {
  const editor: unknown = editorObserved.mock.calls.at(-1)?.[0];
  if (!(editor instanceof Editor)) {
    throw new Error("expected the renderer to mount its Tiptap editor");
  }
  return editor;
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
    render(tileElement(rig.handle));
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
    if (firstFragment === null || firstFragment.doc === null) {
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
    expect(rig.writes().some((write) => write.docGuid === "guid-1")).toBe(
      false,
    );

    const replacementAuthority = makeAuthority("base");
    expect(replacementAuthority.clientID).not.toBe(oldAuthority.clientID);
    const writeCountBeforeSeed = rig.writes().length;
    await rig.seed(replacementAuthority, "guid-2");

    await waitFor(() => {
      const fragment = rig.handle.store
        .getState()
        .getArtifactFragment(ARTIFACT);
      expect(fragment).not.toBeNull();
      expect(fragment).not.toBeUndefined();
      expect(fragment?.doc).not.toBeNull();
      expect(fragment?.doc).not.toBe(oldDoc);
    });
    const activeFragment = rig.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT);
    if (activeFragment === null || activeFragment.doc === null) {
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

    await waitFor(() =>
      expect(rig.writes().slice(writeCountBeforeSeed)).toHaveLength(1),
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

    await rig.applyAndAcknowledgeLatest(replacementAuthority, "guid-2");
    expect(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    ).toContain("typed while reconnecting");
    await waitFor(() => {
      expect(rig.handle.store.getState().isDirty).toBe(false);
      expect(rig.handle.isClean()).toBe(true);
    });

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

describe("two body replacements racing a replay completion", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    cleanup();
    editorObserved.mockClear();
    for (const handle of opened.splice(0)) handle.dispose();
  });

  async function openWithOneUncoveredEdit(): Promise<{
    readonly rig: GuidReplacementRig;
    readonly authorityWithEdit: Y.Doc;
  }> {
    const rig = createGuidReplacementRig();
    opened.push(rig.handle);
    await rig.announceEpoch();
    render(tileElement(rig.handle));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });

    const sourceAuthority = makeAuthority("base");
    await rig.seed(sourceAuthority, "guid-1");
    await waitFor(() => expect(currentEditor().getText()).toBe("base"));
    const sourceDoc = rig.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT)?.doc;
    if (sourceDoc === null || sourceDoc === undefined) {
      throw new Error("expected the guid-1 document");
    }
    const beforeEdit = Y.encodeStateVector(sourceDoc);
    const editor = currentEditor();
    const writesBeforeLocalEdit = rig.writes().length;
    await act(async () => {
      editor.commands.setTextSelection(editor.state.doc.content.size);
      editor.commands.insertContent(" A-only");
      await rig.handle.flush();
      await rig.handle.flush();
    });
    expect(editor.getText()).toBe("base A-only");
    expect(rig.handle.store.getState().isDirty).toBe(true);
    await waitFor(() =>
      expect(
        rig
          .writes()
          .slice(writesBeforeLocalEdit)
          .filter((write) => write.docGuid === "guid-1").length,
      ).toBeGreaterThan(0),
    );
    const localEdit = Y.encodeStateAsUpdate(sourceDoc, beforeEdit);
    expect(localEdit.byteLength).toBeGreaterThan(0);

    // B's full seed carries the exact Yjs edit from A. The independent C seed
    // below intentionally does not. No docAck is sent for A before either
    // replacement, so the worker's replay source is the only coverage proof.
    const authorityWithEdit = new Y.Doc();
    Y.applyUpdate(authorityWithEdit, Y.encodeStateAsUpdate(sourceAuthority));
    Y.applyUpdate(authorityWithEdit, localEdit);
    expect(
      JSON.stringify(
        authorityWithEdit
          .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
          .toJSON(),
      ),
    ).toContain("A-only");
    return { rig, authorityWithEdit };
  }

  function guid3Writes(rig: GuidReplacementRig): readonly BodyWrite[] {
    return rig.writes().filter((write) => write.docGuid === "guid-3");
  }

  it("replays A to C when B's zero-byte settle reaches the worker after C", async () => {
    const { rig, authorityWithEdit } = await openWithOneUncoveredEdit();
    const editorA = currentEditor();
    const held = holdZeroByteReplay(rig, {
      sourceDocGuid: "guid-1",
      targetDocGuid: "guid-2",
      replacementDocGuid: "guid-3",
      position: "before-worker",
    });
    const authorityWithoutEdit = makeAuthority("base");
    try {
      await rig.seed(authorityWithEdit, "guid-2");
      const bCompletion = await held.request;
      expect(bCompletion.update.byteLength).toBe(0);
      expect(bCompletion.replay?.sourceDocGuid).toBe("guid-1");
      await waitFor(() => {
        expect(currentEditor()).not.toBe(editorA);
        expect(currentEditor().getText()).toBe("base A-only");
      });

      const editorB = currentEditor();
      await rig.seed(authorityWithoutEdit, "guid-3");
      const cMaterialize = await held.replacementMaterialize;
      expect(retainedReplaySources(cMaterialize)).toContain("guid-1");
      expect(cMaterialize.plannedReplay?.kind).toBe("placed");
      expect(plannedReplaySources(cMaterialize)).toContain("guid-1");
      if (cMaterialize.plannedReplay?.kind !== "placed") {
        throw new Error("expected the worker to plan the retained A replay");
      }
      expect(
        cMaterialize.plannedReplay.plan.update?.byteLength,
      ).toBeGreaterThan(0);
      await waitFor(() => {
        expect(currentEditor()).not.toBe(editorB);
        expect(currentEditor().getText()).toBe("base A-only");
        expect(
          held
            .attempts()
            .some(
              ({ request, response }) =>
                request.docGuid === "guid-3" &&
                completionCoversSource(request, "guid-1") &&
                request.update.byteLength > 0 &&
                response.outcome.kind !== "dropped",
            ),
        ).toBe(true);
      });
      await waitFor(() => expect(guid3Writes(rig)).toHaveLength(1));
      expect(
        rig.handle.runtime.readArtifactBodyReplaySource(
          ARTIFACT,
          "guid-1",
          "guid-3",
        ),
      ).not.toBeNull();

      held.release();
      const lateBAnswer = await held.workerResponse;
      expect(lateBAnswer.outcome.kind).toBe("dropped");

      expect(guid3Writes(rig)).toHaveLength(1);
      expect(guid3Writes(rig)[0]?.update.byteLength).toBeGreaterThan(0);
      expect(rig.handle.store.getState().isDirty).toBe(true);
      expect(rig.handle.isClean()).toBe(false);
      expect(
        JSON.stringify(
          authorityWithoutEdit
            .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
            .toJSON(),
        ),
      ).not.toContain("A-only");

      await rig.applyAndAcknowledgeLatest(authorityWithoutEdit, "guid-3");
      const covered = JSON.stringify(
        authorityWithoutEdit
          .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
          .toJSON(),
      );
      expect(covered.match(/A-only/g)).toHaveLength(1);
      expect(currentEditor().getText()).toBe("base A-only");
      await waitFor(() => {
        expect(rig.handle.store.getState().isDirty).toBe(false);
        expect(rig.handle.isClean()).toBe(true);
        expect(
          rig.handle.runtime.readArtifactBodyReplaySource(
            ARTIFACT,
            "guid-1",
            "guid-3",
          ),
        ).toBeNull();
      });
    } finally {
      held.release();
    }
  });

  it("does not replay A as unsaved after B's zero-byte settle was accepted", async () => {
    const { rig, authorityWithEdit } = await openWithOneUncoveredEdit();
    const editorA = currentEditor();
    const held = holdZeroByteReplay(rig, {
      sourceDocGuid: "guid-1",
      targetDocGuid: "guid-2",
      replacementDocGuid: "guid-3",
      position: "after-worker",
    });
    const authorityWithoutEdit = makeAuthority("base");
    try {
      await rig.seed(authorityWithEdit, "guid-2");
      const bCompletion = await held.request;
      expect(bCompletion.update.byteLength).toBe(0);
      expect(bCompletion.replay?.sourceDocGuid).toBe("guid-1");
      const acceptedByWorker = await held.workerResponse;
      expect(acceptedByWorker.outcome.kind).not.toBe("dropped");
      await waitFor(() => {
        expect(currentEditor()).not.toBe(editorA);
        expect(currentEditor().getText()).toBe("base A-only");
      });
      expect(
        rig.handle.runtime.readArtifactBodyReplaySource(
          ARTIFACT,
          "guid-1",
          "guid-2",
        ),
      ).toBeNull();

      const editorB = currentEditor();
      await rig.seed(authorityWithoutEdit, "guid-3");
      const cMaterialize = await held.replacementMaterialize;
      // This is the actual worker's new materialize answer. The worker has
      // accepted B's zero-byte completion, so it cannot retain guid-1 as an
      // uncovered source for C. A clean guid-2 completion is allowed below.
      expect(retainedReplaySources(cMaterialize)).not.toContain("guid-1");
      expect(plannedReplaySources(cMaterialize)).not.toContain("guid-1");
      expect(
        rig.handle.runtime.readArtifactBodyReplaySource(
          ARTIFACT,
          "guid-1",
          "guid-3",
        ),
      ).toBeNull();
      await waitFor(() => {
        expect(currentEditor()).not.toBe(editorB);
        expect(currentEditor().getText()).toBe("base");
      });
      if (cMaterialize.plannedReplay !== undefined) {
        if (cMaterialize.plannedReplay.kind !== "placed") {
          throw new Error("expected the worker to plan the clean guid-2 cut");
        }
        expect(cMaterialize.plannedReplay.plan.update).toBeNull();
        const cleanSource =
          cMaterialize.plannedReplay.plan.completion.sourceDocGuid;
        await waitFor(() => {
          const cleanCompletion = held
            .attempts()
            .find(
              ({ request }) =>
                request.docGuid === "guid-3" &&
                completionCoversSource(request, cleanSource),
            );
          expect(cleanCompletion).toBeDefined();
          expect(cleanCompletion?.request.update.byteLength).toBe(0);
          expect(cleanCompletion?.response.outcome.kind).not.toBe("dropped");
        });
      }

      expect(guid3Writes(rig)).toEqual([]);
      held.release();
      expect(guid3Writes(rig)).toEqual([]);
      expect(currentEditor().getText()).toBe("base");
      await waitFor(() => {
        expect(rig.handle.store.getState().isDirty).toBe(false);
        expect(rig.handle.isClean()).toBe(true);
      });
    } finally {
      held.release();
    }
  });

  it("carries a nonzero staged replay and a later B edit onto C", async () => {
    const { rig } = await openWithOneUncoveredEdit();
    const bAuthority = makeAuthority("base");
    const cAuthority = makeAuthority("base");
    const editorA = currentEditor();
    const writesBeforeB = rig.writes().length;
    await rig.seed(bAuthority, "guid-2");
    await waitFor(() => {
      expect(currentEditor()).not.toBe(editorA);
      expect(currentEditor().getText()).toBe("base A-only");
    });
    await waitFor(() =>
      expect(
        rig
          .writes()
          .slice(writesBeforeB)
          .filter((write) => write.docGuid === "guid-2"),
      ).toHaveLength(1),
    );
    const bReplayWrites = rig
      .writes()
      .slice(writesBeforeB)
      .filter((write) => write.docGuid === "guid-2");
    expect(bReplayWrites).toHaveLength(1);
    expect(bReplayWrites[0]?.update.byteLength).toBeGreaterThan(0);

    const editor = currentEditor();
    await act(async () => {
      editor.commands.setTextSelection(editor.state.doc.content.size);
      editor.commands.insertContent(" B-edit");
      await rig.handle.flush();
      await rig.handle.flush();
    });
    expect(editor.getText()).toBe("base A-only B-edit");

    const writesBeforeC = rig.writes().length;
    const editorB = currentEditor();
    await rig.seed(cAuthority, "guid-3");
    await waitFor(() => {
      expect(currentEditor()).not.toBe(editorB);
      expect(currentEditor().getText()).toBe("base A-only B-edit");
    });
    await waitFor(() =>
      expect(
        rig
          .writes()
          .slice(writesBeforeC)
          .filter((write) => write.docGuid === "guid-3"),
      ).toHaveLength(1),
    );
    const cWrites = rig
      .writes()
      .slice(writesBeforeC)
      .filter((write) => write.docGuid === "guid-3");
    expect(cWrites).toHaveLength(1);
    expect(cWrites[0]?.update.byteLength).toBeGreaterThan(0);
    expect(rig.handle.store.getState().isDirty).toBe(true);

    await rig.applyAndAcknowledgeLatest(cAuthority, "guid-3");
    expect(
      JSON.stringify(
        cAuthority.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
      ).match(/A-only/g),
    ).toHaveLength(1);
    expect(
      JSON.stringify(
        cAuthority.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
      ).match(/B-edit/g),
    ).toHaveLength(1);
    expect(currentEditor().getText()).toBe("base A-only B-edit");
    await waitFor(() =>
      expect(rig.handle.store.getState().isDirty).toBe(false),
    );
  });
});

describe("refused old-GUID body updates across a refresh", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    cleanup();
    editorObserved.mockClear();
    for (const handle of opened.splice(0)) handle.dispose();
  });

  it("keeps a refused earlier edit when a later sequence is accepted across a changed seed", async () => {
    const rig = createGuidReplacementRig();
    opened.push(rig.handle);
    await rig.announceEpoch();
    render(tileElement(rig.handle));
    await act(async () => {
      await rig.handle.flush();
      await rig.handle.flush();
    });

    await rig.seed(makeAuthority("base"), "guid-1");
    await waitFor(() => expect(currentEditor().getText()).toBe("base"));
    const editor = currentEditor();
    const originalCall = rig.handle.workerPort.call.bind(rig.handle.workerPort);
    let refuseFirstOldGuidUpdate = true;
    let captureLaterAcceptedUpdate = false;
    type AcceptedCall = {
      readonly sequence: number;
      readonly kind: RuntimeWorkerCallResponse<"body/update">["outcome"]["kind"];
    };
    let markRefused: (sequence: number) => void = () => undefined;
    let markAccepted: (result: AcceptedCall) => void = () => undefined;
    const refused = new Promise<number>((resolve) => {
      markRefused = resolve;
    });
    const accepted = new Promise<AcceptedCall>((resolve) => {
      markAccepted = resolve;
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
          };
          return answer;
        }
        const answer = await originalCall(kind, request, transfer);
        if (bodyRequest.docGuid === "guid-1" && captureLaterAcceptedUpdate) {
          markAccepted({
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

      captureLaterAcceptedUpdate = true;
      await act(async () => {
        editor.commands.setTextSelection(editor.state.doc.content.size);
        editor.commands.insertContent(" accepted");
        await rig.handle.flush();
        await rig.handle.flush();
      });
      const acceptedCall = await accepted;
      await rig.settle();
      expect(acceptedCall.sequence).toBeGreaterThan(refusedSequence);
      expect(acceptedCall.kind).not.toBe("dropped");
      expect(editor.getText()).toBe("base refused accepted");
    } finally {
      rig.handle.workerPort.call = originalCall;
    }

    await rig.disconnect();
    await rig.recoverRecords();
    await rig.recoverBodyTransport();
    const replacementAuthority = makeAuthority("server base");
    const writeCountBeforeSeed = rig.writes().length;
    const editorBeforeReplacement = currentEditor();
    await rig.seed(replacementAuthority, "guid-2");

    await waitFor(() => {
      expect(currentEditor()).not.toBe(editorBeforeReplacement);
      expect(currentEditor().getText()).toBe("server base refused accepted");
      expect(rig.writes().slice(writeCountBeforeSeed)).toHaveLength(1);
    });
    expect(currentEditor()).not.toBe(editor);
    const replayedWrites = rig.writes().slice(writeCountBeforeSeed);
    expect(replayedWrites[0]?.docGuid).toBe("guid-2");
    const beforeAck = JSON.stringify(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    );
    expect(beforeAck).not.toContain("refused");
    expect(beforeAck).not.toContain("accepted");

    await rig.applyAndAcknowledgeLatest(replacementAuthority, "guid-2");
    const afterAck = JSON.stringify(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    );
    expect(afterAck.match(/refused/g)).toHaveLength(1);
    expect(afterAck.match(/accepted/g)).toHaveLength(1);
    await waitFor(() =>
      expect(currentEditor().getText()).toBe("server base refused accepted"),
    );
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
      render(canvasTileElement(rig.handle));
      await act(async () => {
        await rig.handle.flush();
        await rig.handle.flush();
      });

      await rig.seed(makeAuthority("base"), "guid-1");
      await waitFor(() => expect(currentEditor().getText()).toBe("base"));
      const firstEditor = currentEditor();

      await rig.disconnectBodyOnly();
      expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
        "reconnecting",
      );
      await act(async () => {
        firstEditor.commands.setTextSelection(
          firstEditor.state.doc.content.size,
        );
        firstEditor.commands.insertContent(" typed while reconnecting");
        await rig.handle.flush();
        await rig.handle.flush();
      });
      expect(firstEditor.getText()).toBe("base typed while reconnecting");
      expect(rig.handle.store.getState().isDirty).toBe(true);
      expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
        "reconnecting",
      );

      const writesBeforeFreshBody = rig.writes().length;
      const replacementAuthority = makeAuthority("base");
      const replyHold = rig.holdMaterializeReply("guid-2");
      try {
        if (recoveryOrder === "transport opens before seed") {
          await rig.recoverBodyTransport();
          expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
            "reconnecting",
          );
        }

        await rig.seed(replacementAuthority, "guid-2");
        await replyHold.held;

        // The worker has encoded guid-2 and attached its observer, while main
        // is still waiting to install that materialize reply. A peer independently
        // makes the same edit in this GUID during that gap.
        await rig.deliverPeerEdit(
          replacementAuthority,
          "guid-2",
          " typed while reconnecting",
        );
        replyHold.release();

        await waitFor(() => {
          expect(currentEditor()).not.toBe(firstEditor);
          expect(currentEditor().getText()).toBe(
            "base typed while reconnecting",
          );
        });
        expect(screen.getByTestId("editor-content").dataset.editorText).toBe(
          "base typed while reconnecting",
        );
        // The peer's guid-2 update already covers the local edit, so installing
        // the staged reply must not send duplicate replay bytes.
        expect(rig.writes().slice(writesBeforeFreshBody)).toEqual([]);

        if (recoveryOrder === "seed before transport opens") {
          expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
            "reconnecting",
          );
          await rig.recoverBodyTransport();
        }
        await waitFor(() =>
          expect(screen.getByTestId("sync-pill-state").dataset.state).toBe(
            "connected",
          ),
        );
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
    const view = render(canvasTileElement(rig.handle));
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
    view.rerender(canvasTileElement(rig.handle));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByTestId("sibling-tile").textContent).toContain(
      "sibling remains mounted",
    );

    await rig.recoverRecords();
    await rig.recoverBodyTransport();
    popoverCrash.enabled = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
      expect(rig.subscribeCount()).toBe(initialSubscribeCount + 1);
      expect(rig.bodyCallbacks()).not.toBe(initialCallbacks);
    });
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
    const view = render(canvasTileElement(rig.handle));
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
    view.rerender(canvasTileElement(rig.handle));
    expect(screen.getByRole("alert")).toBeTruthy();
    popoverCrash.enabled = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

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
