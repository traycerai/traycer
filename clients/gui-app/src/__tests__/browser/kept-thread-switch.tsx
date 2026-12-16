import { useMemo, useRef, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  ChatMessages,
  type ChatTranscriptLayoutHandle,
} from "@/components/chat/chat-messages";
import { buildPinnedTodoRenderState } from "@/components/chat/chat-pinned-todos";
import { queuedPromptMessageIds } from "@/components/chat/chat-queue-utils";
import { withholdUnpaintedRows } from "@/components/chat/chat-special-segment";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierOldHistoryContext } from "@/components/courier/courier-skin-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { useChatTileRevealPaintHold } from "@/components/epic-canvas/renderers/chat-tile-reveal-paint-hold";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { useRemeasureMovedSurfaces } from "@/components/epic-canvas/surface-host/use-remeasure-moved-surfaces";
import {
  isTileSurfacePresented,
  type ReadyTileSurfaceEnvironment,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { EpicSurfaceSheets } from "@/components/epic-tabs/epic-surface";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import { foldBackgroundEventRows } from "@/stores/chats/background-event-fold";
import {
  chatActivityIndicator,
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  createChatSessionStore,
  isWindowedTranscript,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { useSurfaceViewStore } from "@/stores/chats/surface-view-store";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { OrdinalRange } from "@/stores/chats/transcript-window";
import {
  BROWSER_STREAM_FLUSH_TIMERS,
  createStreamFlushCoordinator,
} from "@/stores/chats/stream-flush-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { tabItemId, tabRefKey, type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import "@/index.css";

/**
 * KEPT THREAD SWITCH: two task tabs, each a REAL `EpicSurfaceSheets` holding a
 * REAL `TileSurfaceSlot`, under the REAL `StableTileSurfaceHost` plane, whose
 * hosted bodies are the REAL `ChatMessages` on the windowed line, fed by the
 * real chat session store over a host double. The top-level host is a
 * stand-in for `TopLevelTabHost`: the same surface classes (`hidden` for a
 * retained tab) and the production `useRemeasureMovedSurfaces`. The strip
 * buttons switch the active tab inside the click, as the real strip does
 * through `useTabsStore`.
 *
 * The long thread is one turn of `STEPS` text and Read steps, a TypeScript
 * fence every fifth, and an end marker. The host double appends turns to
 * either thread (`__switchProbe.appendTurn`) as the host's append republish
 * does: the bounded snapshot at the held index revision, then the
 * `indexChanged` delta.
 */

const options = new URLSearchParams(window.location.search);
/** `?steps=` sizes the long thread: a test mounts the smallest one its claim needs. */
const STEPS = Number(options.get("steps") ?? 200);
const TAIL_BYTES = 256 * 1024;
const OWNER_ID = "owner-switch";
const HOST_ID = "host-switch";

type ThreadName = "short" | "long";

interface ThreadSpec {
  readonly name: ThreadName;
  readonly epicId: string;
  readonly chatId: string;
  readonly instanceId: string;
  readonly paneId: string;
}

const THREADS: Readonly<Record<ThreadName, ThreadSpec>> = {
  short: {
    name: "short",
    epicId: "epic-short",
    chatId: "chat-short",
    instanceId: "tile-short",
    paneId: "pane-short",
  },
  long: {
    name: "long",
    epicId: "epic-long",
    chatId: "chat-long",
    instanceId: "tile-long",
    paneId: "pane-long",
  },
};

type UserRecord = Extract<Message, { role: "user" }>;
type AssistantRecord = Extract<Message, { role: "assistant" }>;
type Block = AssistantRecord["blocks"][number];

function promptContent(text: string): JsonContent {
  return {
    type: "doc",
    content: text.split("\n\n").map((paragraph) => ({
      type: "paragraph",
      content: [{ type: "text", text: paragraph }],
    })),
  };
}

function userRecord(
  messageId: string,
  text: string,
  timestamp: number,
): UserRecord {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: promptContent(text),
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

function assistantRecord(
  messageId: string,
  turnId: string,
  blocks: Block[],
  timestamp: number,
): AssistantRecord {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks,
    startedAt: timestamp,
    timestamp,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function withText(
  blocks: Block[],
  blockId: string,
  text: string,
  ts: number,
): Block[] {
  return accumulateEvent(
    accumulateEvent(blocks, {
      type: "text.delta",
      blockId,
      timestamp: ts,
      delta: text,
    }),
    { type: "text.completed", blockId, timestamp: ts + 1 },
  );
}

function withRead(
  blocks: Block[],
  blockId: string,
  path: string,
  ts: number,
): Block[] {
  return accumulateEvent(
    accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId,
      timestamp: ts,
      toolName: "Read",
      input: { file_path: path },
      agentMessageSend: null,
    }),
    {
      type: "tool_call.completed",
      blockId,
      timestamp: ts + 1,
      toolName: "Read",
      agentMessageSend: null,
      imageResults: [],
    },
  );
}

function stepText(step: number): string {
  const lead = `Step ${String(step)}: reading the next file and checking how it wires the request through.`;
  if (step % 5 !== 4) return lead;
  return `${lead}\n\n\`\`\`ts\nexport function handler${String(step)}(input: Request): Response {\n  const body = parse(input);\n  if (body.kind === "ping") return ok(body);\n  return route(body, ${String(step)});\n}\n\`\`\``;
}

function a11Records(marker: string, steps: number): Message[] {
  let blocks: Block[] = [];
  let ts = 1_000;
  for (let step = 0; step < steps; step += 1) {
    blocks = withText(blocks, `m1:text-${String(step)}`, stepText(step), ts);
    blocks = withRead(
      blocks,
      `m1:read-${String(step)}`,
      `/repo/src/module-${String(step)}.ts`,
      ts + 2,
    );
    ts += 4;
  }
  blocks = withText(blocks, "m1:text-end", marker, ts);
  return [
    userRecord("m0", "Replay the long task and report the end marker.", 900),
    assistantRecord("m1", "turn-0", blocks, 1_000),
  ];
}

function shortRecords(): Message[] {
  return [
    userRecord("m0", "Seed the short task.", 900),
    assistantRecord(
      "m1",
      "turn-0",
      withText([], "m1:text", "SHORT-SEED-MARKER", 1_000),
      1_000,
    ),
  ];
}

/** The host's side of one chat on the windowed line: snapshot, skeleton, ranges. */
class ThreadHostDouble {
  private callbacks: ChatStreamCallbacks | null = null;
  private readonly epoch = 1;
  /** The subscriber's index revision: `null` until the skeleton stream ends. */
  private indexRevision: number | null = null;
  private skeleton: readonly RowSkeletonEntry[] = [];
  private clock = 2_000_000;
  private appended = 0;
  constructor(
    private readonly spec: ThreadSpec,
    private readonly records: Message[],
  ) {}

  attach(callbacks: ChatStreamCallbacks): void {
    this.callbacks = callbacks;
  }

  private cb(): ChatStreamCallbacks {
    if (this.callbacks === null) throw new Error("the store has no stream");
    return this.callbacks;
  }

  private rows() {
    return projectTranscriptRows({
      messages: this.records,
      events: [],
      activeTurnId: null,
      chatId: this.spec.chatId,
    });
  }

  bootstrap(): void {
    this.cb().onConnectionStatus("open", null, null, null);
    this.indexRevision = null;
    this.sendSnapshot();
    this.skeleton = this.buildSkeleton();
    this.cb().onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: this.spec.epicId,
      chatId: this.spec.chatId,
      chunk: {
        epoch: this.epoch,
        fromOrdinal: 0,
        entries: [...this.skeleton],
        isFinal: true,
      },
    });
    this.indexRevision = 0;
  }

  private buildSkeleton(): readonly RowSkeletonEntry[] {
    return buildRowSkeleton(
      {
        messages: this.records,
        events: [],
        activeTurnId: null,
        chatId: this.spec.chatId,
      },
      transcriptPreviewProjection,
      null,
    );
  }

  /** The bounded snapshot, at the subscriber's CURRENT index revision. */
  private sendSnapshot(): void {
    const rows = this.rows();
    const tail = sliceTranscriptTail(
      rows,
      buildTranscriptRecordLookup(this.records, []),
      TAIL_BYTES,
      null,
    );
    this.cb().onWindowedSnapshot({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: this.spec.epicId,
      chatId: this.spec.chatId,
      snapshot: {
        pendingRequests: [],
        chat: {
          id: this.spec.chatId,
          parentId: null,
          userId: OWNER_ID,
          hostId: HOST_ID,
          title: this.spec.name,
          createdAt: 1,
          updatedAt: 1,
          isTitleEditedByUser: false,
          settings: null,
          archivedAt: null,
          activeSessionChain: null,
          claudePendingWakes: [],
          pinnedUserProviderHandle: null,
        },
        access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
        queue: { status: "idle", items: [] },
        runStatus: this.streaming ? "running" : "idle",
        activeTurn: null,
        ...(this.streaming ? { turnInProgress: true } : {}),
        pendingApprovals: [],
        pendingInterviews: [],
        worktreeBinding: null,
        missingWorktreePaths: [],
        pendingFileEditApprovals: [],
        accumulatedFileChangeCount: 0,
        managedCommands: [],
        heldUpdates: [],
        portForwards: [],
        transcriptEpoch: this.epoch,
        rowCount: rows.length,
        indexRevision: this.indexRevision,
        tail: {
          fromOrdinal: tail.fromOrdinal,
          rowIds: [...tail.rowIds],
          incompleteRowIds: [...tail.incompleteRowIds],
          messages: [...tail.messages],
          events: [...tail.events],
          rowContext: tail.rowContext,
        },
        derived: {
          latestAssistantUsage: null,
          pinnedTodo: null,
          pinnedTaskTodoItems: [],
          latestForkableAssistantMessageId: null,
          restorableSetupInterruption: null,
          interviewAnswerability: [],
          latestAssistantAuthFailureTurnKey: null,
          setupCardWindows: [],
        },
      },
    });
  }

  /** Whether the host's snapshots say a turn is streaming. */
  private streaming = false;

  setStreaming(streaming: boolean): void {
    this.streaming = streaming;
  }

  /** The index delta since the last one: rows past the old length are `appended`. */
  private sendIndexDelta(): void {
    const next = this.buildSkeleton();
    const appended = next.slice(this.skeleton.length);
    this.skeleton = next;
    const revision = (this.indexRevision ?? 0) + 1;
    this.indexRevision = revision;
    this.cb().onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: this.spec.epicId,
      chatId: this.spec.chatId,
      epoch: this.epoch,
      rowCount: next.length,
      indexRevision: revision,
      changes: [{ type: "appended" as const, entries: [...appended] }],
    });
  }

  /** The append republish: snapshot at the held revision, then the delta. */
  private broadcastAppend(): void {
    this.sendSnapshot();
    this.sendIndexDelta();
  }

  /**
   * A whole turn the host writes with no send from this client: the user's
   * message is accepted and appended, then the finished reply is. Returns
   * nothing; the reply's text is `paragraphs` paragraphs ending in `marker`.
   */
  appendTurn(marker: string, paragraphs: number): void {
    this.appended += 1;
    const turn = this.appended;
    const user = userRecord(
      `appended-user-${String(turn)}`,
      `Appended question ${String(turn)}`,
      this.tick(),
    );
    this.records.push(user);
    this.cb().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: this.spec.epicId,
      chatId: this.spec.chatId,
      message: {
        role: "user",
        messageId: user.messageId,
        sender: user.sender,
        message: user.message,
        timestamp: user.timestamp,
        sessionAnchor: null,
      },
    });
    this.broadcastAppend();
    const body = Array.from(
      { length: paragraphs },
      (_unused, paragraph) =>
        `Appended reply ${String(turn)}, paragraph ${String(paragraph + 1)}. ${"The quick brown fox jumps over the lazy dog. ".repeat(6)}`,
    );
    const timestamp = this.tick();
    this.records.push(
      assistantRecord(
        `appended-reply-${String(turn)}`,
        `turn-appended-${String(turn)}`,
        withText(
          [],
          `appended-reply-${String(turn)}:text`,
          [...body, marker].join("\n\n"),
          timestamp,
        ),
        timestamp,
      ),
    );
    this.broadcastAppend();
  }

  private tick(): number {
    this.clock += 1;
    return this.clock;
  }

  loadRange(request: ChatLoadRangeRequest): void {
    window.setTimeout(() => {
      const slice = sliceTranscriptRange(
        this.rows(),
        buildTranscriptRecordLookup(this.records, []),
        {
          fromOrdinal: request.fromOrdinal,
          toOrdinal: request.toOrdinal,
          maxBytes: request.maxBytes,
        },
        null,
      );
      this.cb().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: this.spec.epicId,
        chatId: this.spec.chatId,
        range: {
          requestId: request.requestId,
          epoch: 1,
          fromOrdinal: slice.fromOrdinal,
          rowIds: [...slice.rowIds],
          incompleteRowIds: [...slice.incompleteRowIds],
          messages: [...slice.messages],
          events: [...slice.events],
          rowContext: slice.rowContext,
          reachedStart: slice.reachedStart,
          reachedEnd: slice.reachedEnd,
          ...(slice.truncatedAtOrdinal === undefined
            ? {}
            : { truncatedAtOrdinal: slice.truncatedAtOrdinal }),
        },
      });
    }, 5);
  }
}

interface Thread {
  readonly spec: ThreadSpec;
  readonly handle: ChatSessionStoreHandle;
  readonly host: ThreadHostDouble;
}

const flush = createStreamFlushCoordinator(BROWSER_STREAM_FLUSH_TIMERS);

function openThread(spec: ThreadSpec, records: Message[]): Thread {
  const host = new ThreadHostDouble(spec, records);
  const handle = createChatSessionStore({
    environment: createRendererRuntimeEnvironment(),
    hostId: HOST_ID,
    epicId: spec.epicId,
    chatId: spec.chatId,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: flush,
    streamClientFactory: (_epicId, _chatId, callbacks) => {
      host.attach(callbacks);
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: (request) => host.loadRange(request),
        requestResnapshot: () => host.bootstrap(),
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  host.bootstrap();
  return { spec, handle, host };
}

const LONG_MARKER = "LONG-END-MARKER";
const threads: Readonly<Record<ThreadName, Thread>> = {
  short: openThread(THREADS.short, shortRecords()),
  long: openThread(THREADS.long, a11Records(LONG_MARKER, STEPS)),
};
const threadByChatId = new Map(
  Object.values(threads).map((thread) => [thread.spec.chatId, thread]),
);

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

function chatTile(spec: ThreadSpec): EpicCanvasTileRef {
  return {
    id: spec.chatId,
    instanceId: spec.instanceId,
    type: "chat",
    name: spec.name,
    hostId: HOST_ID,
  };
}

const epicHandles = new Map(
  Object.values(THREADS).map((spec) => {
    const handle = openStoreForTest({
      epicId: spec.epicId,
      userId: null,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    getOpenEpicRegistry().acquire(spec.epicId, () => handle);
    return [spec.epicId, handle] as const;
  }),
);

function epicRef(spec: ThreadSpec): TabRef {
  return { kind: "epic", id: spec.epicId };
}

function seedStores(): void {
  for (const spec of Object.values(THREADS)) {
    useEpicCanvasStore
      .getState()
      .seedEpic(spec.epicId, { tabId: spec.epicId, name: spec.name }, []);
  }
  useEpicCanvasStore.setState((state) => {
    const canvasByTabId = { ...state.canvasByTabId };
    for (const spec of Object.values(THREADS)) {
      const tile = chatTile(spec);
      canvasByTabId[spec.epicId] = {
        root: {
          kind: "pane",
          id: spec.paneId,
          tabInstanceIds: [tile.instanceId],
          activeTabId: tile.instanceId,
          previewTabId: null,
          activationHistory: [tile.instanceId],
        },
        activePaneId: spec.paneId,
        tilesByInstanceId: { [tile.instanceId]: tile },
        sizesByGroupId: {},
      };
    }
    return { canvasByTabId };
  });
  const refs = Object.values(THREADS).map(epicRef);
  const items: StripItem[] = refs.map((ref) => ({
    kind: "tab",
    id: tabItemId(ref),
    ref,
  }));
  useTabsStore.setState({
    version: 2,
    items,
    activeItemId: tabItemId(epicRef(THREADS.short)),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}
seedStores();

function activeThreadName(activeItemId: string | null): ThreadName {
  return activeItemId === tabItemId(epicRef(THREADS.long)) ? "long" : "short";
}

/** The session fields a hidden thread draws from its snapshot, as the chat tile does. */
function selectTranscriptFields(session: ChatSessionState) {
  return {
    transcriptBaselineEpoch: session.transcriptBaselineEpoch,
    transcriptHydrationSequence: session.transcriptHydrationSequence,
    coldRewrittenMessageIds: session.coldRewrittenMessageIds,
    messages: session.messages,
    events: session.events,
    transcriptRowContext: session.transcriptRowContext,
    transcriptWindow: session.transcriptWindow,
    transcriptDerived: session.transcriptDerived,
    liveAssistantMessage: session.liveAssistantMessage,
  };
}

const TRANSCRIPT_VIEW_POLICY = {
  atRest: (session: ChatSessionState): boolean =>
    chatActivityIndicator(session) !== "turn",
  drawsSnapshot: (session: ChatSessionState): boolean => session.snapshotLoaded,
  select: selectTranscriptFields,
};

/** What `ChatTileSessionViewBody` hands `ChatMessages`, for one hosted chat. */
function ThreadBody(props: {
  readonly environment: ReadyTileSurfaceEnvironment;
}): ReactNode {
  const { environment } = props;
  const thread = threadByChatId.get(environment.identity.contentId);
  if (thread === undefined) throw new Error("unknown hosted chat");
  const state = useStore(thread.handle.store);
  const visible = isTileSurfacePresented(environment);
  const view = useSurfaceViewStore(
    thread.handle.store,
    visible,
    TRANSCRIPT_VIEW_POLICY,
  );
  const transcript = useStore(view.store, useShallow(selectTranscriptFields));
  const layoutHandleRef = useRef<ChatTranscriptLayoutHandle | null>(null);
  useChatTileRevealPaintHold({
    instanceId: environment.identity.instanceId,
    epicId: thread.spec.epicId,
    chatId: thread.spec.chatId,
    visible,
    reveal: view.reveal,
    layoutHandleRef,
  });
  const subagentDrillIn = useSubagentDrillIn(state.snapshotLoaded);
  const turnStatus = composerTurnStatus(state.runStatus);
  const workingRowStatus = resolvedTurnStatus(
    { ...state, queueTurnContinuity: false },
    turnStatus,
  );
  const rendered = useRenderedMessages(
    {
      messages: transcript.messages,
      events: transcript.events,
      rowContext: transcript.transcriptRowContext,
      setupCardWindows: transcript.transcriptDerived?.setupCardWindows ?? [],
      pendingUserMessages: state.pendingUserMessages,
      pendingTurn: state.pendingTurn,
      turnObservedAt: state.turnObservedAt,
      queuedPromptMessageIds: queuedPromptMessageIds(state.queue.items),
      withdrawnMessageId: null,
      liveAssistantMessage: transcript.liveAssistantMessage,
      activeTurn: state.activeTurn,
      pendingApprovals: state.pendingApprovals,
      pendingFileEditApprovals: state.pendingFileEditApprovals,
      pendingInterviews: state.pendingInterviews,
      runStatus: workingRowStatus ?? "idle",
      chatWorking: state.runStatus !== "idle",
      epicId: thread.spec.epicId,
      ownerId: thread.spec.chatId,
      ownerKind: "chat",
      viewTabId: environment.placement.viewTabId,
    },
    DISPLAY_CONTEXT,
  );
  const transcriptWindow = isWindowedTranscript(transcript)
    ? transcript.transcriptWindow
    : null;
  const unfolded = useMemo(() => withholdUnpaintedRows(rendered), [rendered]);
  const painted = useMemo(
    () => foldBackgroundEventRows(unfolded, transcriptWindow),
    [unfolded, transcriptWindow],
  );
  const derived = transcript.transcriptDerived;
  const messages = useMemo(
    () =>
      buildPinnedTodoRenderState(
        painted,
        derived === null
          ? { kind: "derive" }
          : {
              kind: "host",
              todo: derived.pinnedTodo,
              taskItems: derived.pinnedTaskTodoItems,
              activeTurnId: null,
            },
      ).messages,
    [painted, derived],
  );
  const reportVisibleRange = (range: OrdinalRange | null): void => {
    thread.handle.store.getState().reportVisibleTranscriptRange(range);
  };
  const reportFindReadOrdinal = (ordinal: number | null): void => {
    thread.handle.store.getState().requestFindReadOrdinal(ordinal);
  };
  return (
    <div className="flex h-full w-full flex-col" data-thread={thread.spec.name}>
      <TileMinimapScope tileInstanceId={environment.identity.instanceId}>
        <ChatMessages
          taskTitle={thread.spec.name}
          taskId={thread.spec.chatId}
          epicId={thread.spec.epicId}
          hostId={null}
          payerHostId={null}
          messages={messages}
          transcriptWindow={transcriptWindow}
          onVisibleOrdinalRangeChange={reportVisibleRange}
          onFindReadOrdinalChange={reportFindReadOrdinal}
          baselineEpoch={transcript.transcriptBaselineEpoch}
          hydrationSequence={transcript.transcriptHydrationSequence}
          coldRewrittenMessageIds={transcript.coldRewrittenMessageIds}
          backgroundItems={state.backgroundItems}
          getMessageActions={noMessageActions}
          nextStepActions={null}
          instanceId={environment.identity.instanceId}
          visible={visible}
          systemOverlayActive={false}
          scrollRequest={null}
          onScrollRequestSettled={null}
          layoutHandleRef={layoutHandleRef}
          composerOverlayHeight={130}
          onReaderMoved={null}
          subagentDrillIn={subagentDrillIn}
        />
      </TileMinimapScope>
    </div>
  );
}

function noMessageActions(): null {
  return null;
}

const DISPLAY_CONTEXT = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: "Sonnet",
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

function renderThreadBody(environment: ReadyTileSurfaceEnvironment): ReactNode {
  const body = <ThreadBody environment={environment} />;
  if (
    environment.identity.instanceId !== THREADS.long.instanceId ||
    !options.has("foldOnly")
  )
    return body;
  // The cut is known before the first post-cut message reaches this snapshot.
  return (
    <CourierOldHistoryContext
      value={{
        version: 1,
        state: "folded",
        messageId: "next-message",
        at: Number.MAX_SAFE_INTEGER,
      }}
    >
      {body}
    </CourierOldHistoryContext>
  );
}

/** The epic sidebar column's width and height, as filler rows. */
function SidebarStandIn(props: { readonly name: string }): ReactNode {
  return (
    <div className="flex w-72 shrink-0 flex-col gap-2 border-e p-3 text-ui-sm">
      {SIDEBAR_ROWS.map((row) => (
        <div key={row} className="truncate">
          {props.name} agent row {row}
        </div>
      ))}
    </div>
  );
}

const SIDEBAR_ROWS = Array.from({ length: 12 }, (_unused, i) => i + 1);

/** One task's surface, laid out as `EpicSurface` lays it out. */
function TaskSurface(props: {
  readonly spec: ThreadSpec;
  readonly visible: boolean;
}): ReactNode {
  const { spec, visible } = props;
  const handle = epicHandles.get(spec.epicId) ?? null;
  return (
    <div
      aria-hidden={!visible}
      data-testid={`top-level-surface-epic-${spec.epicId}`}
      className={cn(
        "absolute inset-y-0 flex h-full min-h-0 min-w-0 flex-col overflow-clip",
        visible && "inset-x-0",
        !visible && "hidden pointer-events-none",
      )}
    >
      <TabSurfaceActivityProvider activity={{ visible, focused: visible }}>
        <SurfacePresentationBoundary visible={visible} focused={visible}>
          <EpicSessionContext value={handle}>
            <EpicSurfaceSheets
              tabId={spec.epicId}
              sidebarSide="left"
              sidebar={<SidebarStandIn name={spec.name} />}
            >
              <div
                data-epic-canvas-frame
                className="min-h-0 flex-1 border border-canvas-border/70"
              >
                <TileSurfaceSlot
                  node={chatTile(spec)}
                  epicId={spec.epicId}
                  paneId={spec.paneId}
                  viewTabId={spec.epicId}
                  tabSelected
                  canvasPaneActive
                />
              </div>
            </EpicSurfaceSheets>
          </EpicSessionContext>
        </SurfacePresentationBoundary>
      </TabSurfaceActivityProvider>
    </div>
  );
}

/** Switches completed: the second animation frame after a strip click. */
let paintedSwitches = 0;

function Strip(): ReactNode {
  const activeItemId = useTabsStore((state) => state.activeItemId);
  const active = activeThreadName(activeItemId);
  return (
    <div className="flex shrink-0 gap-2 border-b p-2">
      {(["short", "long"] as const).map((name) => (
        <button
          key={name}
          type="button"
          data-testid={`strip-${name}`}
          aria-pressed={active === name}
          className={cn(
            "rounded border px-3 py-1",
            active === name && "bg-foreground/8",
          )}
          onClick={() => {
            performance.mark("kept-switch-start");
            useTabsStore.setState({
              activeItemId: tabItemId(epicRef(THREADS[name])),
            });
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                performance.mark("kept-switch-painted");
                paintedSwitches += 1;
              });
            });
          }}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

function usePlacementRemeasure(active: ThreadName): void {
  useRemeasureMovedSurfaces(
    new Map([
      [
        tabRefKey(epicRef(THREADS[active])),
        `${tabRefKey(epicRef(THREADS[active]))}:single`,
      ],
    ]),
  );
}

/** `TopLevelTabHost`'s box and its placement remeasure. */
function TopLevelStandIn(): ReactNode {
  const activeItemId = useTabsStore((state) => state.activeItemId);
  const active = activeThreadName(activeItemId);
  usePlacementRemeasure(active);
  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 overflow-clip"
      data-testid="top-level-tab-host"
    >
      {(["short", "long"] as const).map((name) => (
        <TaskSurface
          key={name}
          spec={THREADS[name]}
          visible={name === active}
        />
      ))}
      <StableTileSurfaceHost renderRecordBody={renderThreadBody} />
    </div>
  );
}

export function Fixture(): ReactElement {
  return (
    <div className="flex h-full w-full flex-col bg-background">
      <Strip />
      <TopLevelStandIn />
    </div>
  );
}

function recordOf(name: ThreadName): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-testid="stable-tile-surface-record-${THREADS[name].instanceId}"]`,
  );
}

function scrollNodeOf(name: ThreadName): HTMLElement | null {
  return (
    recordOf(name)?.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    ) ?? null
  );
}

/** The thread a reader sees: the one whose tab is active. */
function shownName(): ThreadName {
  return activeThreadName(useTabsStore.getState().activeItemId);
}

interface ThreadView {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  /** Distance of the scroll position from the end of the transcript. */
  readonly fromEnd: number;
  /** `following-end` | `free-scrolling` */
  readonly mode: string | null;
  /** The first row the top of the viewport crosses, and its top offset. */
  readonly reading: {
    readonly rowKey: string;
    readonly offset: number;
  } | null;
}

declare global {
  interface Window {
    __switchProbe: {
      readonly ready: () => boolean;
      /** Strip switches that reached their second animation frame. */
      readonly paintedSwitches: () => number;
      readonly shown: () => ThreadName;
      /** The shown thread's scroll view; null while no transcript is mounted there. */
      readonly view: () => ThreadView | null;
      /** A row's top relative to the shown transcript's top, or null when unmounted. */
      readonly rowTop: (rowKey: string) => number | null;
      /** The host appends a turn to a thread, whether it is shown or hidden. */
      readonly appendTurn: (
        name: ThreadName,
        marker: string,
        paragraphs: number,
      ) => void;
      /** The rows the thread's session store holds the index of. */
      readonly rowCount: (name: ThreadName) => number;
      /** Whether the thread's hosted body renders this text. */
      readonly hasText: (name: ThreadName, text: string) => boolean;
      /** A turn the host is streaming: the thread's transcript is then not at rest. */
      readonly setTurn: (name: ThreadName, streaming: boolean) => void;
      /** The thread's record as painted: its computed opacity and whether its paint is held. */
      readonly paint: (name: ThreadName) => {
        readonly opacity: number;
        readonly held: boolean;
      } | null;
    };
  }
}

function rowTopIn(node: HTMLElement, rowKey: string): number | null {
  const row = node.querySelector<HTMLElement>(
    `[data-row-key="${CSS.escape(rowKey)}"]`,
  );
  if (row === null) return null;
  return row.getBoundingClientRect().top - node.getBoundingClientRect().top;
}

window.__switchProbe = {
  ready: () =>
    Object.values(threads).every((thread) => {
      const state = thread.handle.store.getState();
      return state.snapshotLoaded && state.transcriptWindow.skeletonComplete;
    }) &&
    document.querySelector('[data-testid="chat-messages-scroll"]') !== null,
  paintedSwitches: () => paintedSwitches,
  shown: shownName,
  view: () => {
    const node = scrollNodeOf(shownName());
    if (node === null) return null;
    const top = node.getBoundingClientRect().top;
    const first = Array.from(
      node.querySelectorAll<HTMLElement>("[data-row-key]"),
    )
      .filter((row) => row.getBoundingClientRect().bottom > top + 1)
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      )
      .at(0);
    const rowKey = first?.dataset.rowKey ?? null;
    return {
      scrollTop: node.scrollTop,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
      fromEnd: node.scrollHeight - node.clientHeight - node.scrollTop,
      mode: node.dataset.scrollMode ?? null,
      reading:
        first === undefined || rowKey === null
          ? null
          : { rowKey, offset: first.getBoundingClientRect().top - top },
    };
  },
  rowTop: (rowKey) => {
    const node = scrollNodeOf(shownName());
    return node === null ? null : rowTopIn(node, rowKey);
  },
  appendTurn: (name, marker, paragraphs) =>
    threads[name].host.appendTurn(marker, paragraphs),
  rowCount: (name) =>
    threads[name].handle.store.getState().transcriptWindow.rowCount,
  hasText: (name, text) => recordOf(name)?.textContent.includes(text) ?? false,
  setTurn: (name, streaming) => {
    threads[name].host.setStreaming(streaming);
    threads[name].handle.store.setState({
      runStatus: streaming ? "running" : "idle",
      turnInProgress: streaming,
    });
  },
  paint: (name) => {
    const record = recordOf(name);
    if (record === null) return null;
    return {
      opacity: Number(getComputedStyle(record).opacity),
      held: record.hasAttribute("data-paint-held"),
    };
  },
};

const container = document.querySelector("#root");
if (container === null) throw new Error("kept thread switch root missing");
createRoot(container).render(<Fixture />);
