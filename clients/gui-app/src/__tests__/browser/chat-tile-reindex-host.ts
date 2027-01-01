import { createRunningTurn } from "./running-turn";
import { RecordFingerprintMemo } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  ChatIndexChange,
  ChatLoadRangeRequest,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";

type RecordFactory = (id: string, text: string, at: number) => Message;
interface Options {
  readonly count: number;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly focused: boolean;
  readonly snapshot: (callbacks: ChatStreamCallbacks) => void;
  readonly userMessage: RecordFactory;
  readonly bubbleReply: RecordFactory;
  readonly assistantMessage: RecordFactory;
  readonly show: (value: boolean) => void;
  readonly remount: (instanceId: string | null | undefined) => void;
}

// A host with older bot rules serves the ordinary transcript even when
// the tile requests Focused. Neither the snapshot nor the entries carry
// any Focused metadata.
const fullIndex = new URLSearchParams(location.search).has("fullIndex");
const tailReplies = new URLSearchParams(location.search).get("quietTail");
const quietTail = tailReplies !== null;
function project(
  messages: Message[],
  chatId: string,
  activeTurnId: string | null,
  memo: RecordFingerprintMemo | null,
) {
  const input = { messages, events: [], chatId, activeTurnId };
  const descriptors = projectTranscriptRows(input);
  const { classes, exchangeAgentIds } = focusedRowClasses(
    descriptors,
    messages,
    [],
    null,
  );
  const rows = buildRowSkeleton(input, transcriptPreviewProjection, memo).map(
    (entry, i) => ({
      ...entry,
      ...(fullIndex
        ? {}
        : {
            focusedClass: classes[i],
            focusedExchangeAgentIds: exchangeAgentIds[i]?.slice(),
          }),
    }),
  );
  return { descriptors, rows };
}

// Large silent bodies leave seven in the opening tail and 29 in a
// full range. A few short replies may fit below the silent run.
function quietRow(options: Options, i: number, at: number) {
  const distance = options.count - 1 - i;
  const work = distance < 180 && distance >= Number(tailReplies);
  const make = work ? options.assistantMessage : options.bubbleReply;
  return make(
    "row-" + String(i),
    work ? "x".repeat(35000) : "Transcript line " + String(i),
    at,
  );
}

// The old part of the index is immutable. Avoid making the fixture spend
// the time under test projecting 34,000 old rows again on every reset.
function history(
  options: Options,
  dense: boolean,
  workerHistory: boolean,
  workerSteer: boolean,
) {
  const at = Date.now() - options.count * 100 - 60000;
  const stride = dense ? 1 : 6;
  const pendingImage = new URLSearchParams(location.search).has("pendingImage");
  const messages = Array.from({ length: options.count }, (_, i) => {
    // Focused can show dozens of ordinals in one screen because work
    // between sends appears only in Detailed.
    const distance = options.count - 1 - i;
    if (quietTail) return quietRow(options, i, at + i * 100);
    let make = options.userMessage;
    // The worker case opens on a reply followed by the next question.
    if (workerSteer && distance < 286) {
      if (distance === 1) make = options.assistantMessage;
    } else if (workerHistory && distance < 64) {
      if (distance === 63 || distance === 1) make = options.bubbleReply;
      else if (distance > 1 && distance < 62) make = options.assistantMessage;
    } else if (distance < 500) {
      if (distance % stride !== 0) make = options.assistantMessage;
      else if (distance % (2 * stride) === 0) make = options.bubbleReply;
    }
    return make(
      "row-" + String(i),
      pendingImage && i === 683
        ? "![Held photo](https://example.invalid/reopen.png)"
        : "Transcript line " + String(i),
      at + i * 100,
    );
  });
  const { rows, descriptors } = project(messages, options.chatId, null, null);
  if (rows.length !== options.count)
    throw new Error("Expected one row per historical message");
  return { messages, rows, descriptors: [...descriptors] };
}

export function runningTurn(
  turnId: string,
  userMessageId: string,
  now: number,
): ChatActiveTurn {
  return {
    turnId,
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    status: "running",
    harnessId: "claude",
    model: "claude-sonnet-4-5",
    profileId: null,
    userMessageId,
    startedAt: now,
    updatedAt: now,
    reasoningEffort: null,
    serviceTier: null,
  };
}

export function createResetHost(options: Options) {
  const { epicId, chatId } = options;
  const common = { epicId, chatId, hasBinaryPayload: false as const };
  const params = new URLSearchParams(location.search);
  const splitAtEnd = params.has("splitAtEnd");
  const workerHistory = params.has("workerHistory");
  const { messages, rows, descriptors } = history(
    options,
    splitAtEnd,
    workerHistory,
    params.has("workerSteer"),
  );
  let lookup = buildTranscriptRecordLookup(messages, []);
  const subscribers = new Map<ChatStreamCallbacks, boolean>();
  let epoch = 1;
  let stream = 0;
  const parkHistory = params.has("parkHistory");
  let blocked = quietTail || parkHistory;
  const pages: number[][] = [];
  let pending = 0;
  let peak = 0;
  let turnNumber = 0;
  const trace: string[][] = [];
  function transcript() {
    const handle = __getChatSessionRegistryForTests().peek(
      epicId,
      chatId,
      options.hostId,
    );
    const store =
      handle?.transcripts?.storeOf(options.focused ? "focused" : "detailed") ??
      handle?.store;
    return store?.getState().transcriptWindow;
  }
  function coordinate() {
    const window = transcript();
    return window
      ? [
          window.epoch,
          window.rowCount,
          window.invalidated,
          window.skeletonComplete,
          window.indexRevision,
        ]
      : [];
  }
  let requests: (() => void)[] = [];
  let snapshotCount = 0;
  let through = 0;
  let sentId: string | null = null;
  let actionId: string | null = null;
  let gap = false;
  let lostChunk = false;
  let rangesHeld = 0;
  let activeTurn: ChatActiveTurn | null = null;
  let waiting = false;
  const suffixMode = params.has("suffix");
  let pendingRecovery = false;
  const log: string[] = [];
  function answer(
    callbacks: ChatStreamCallbacks,
    request: ChatLoadRangeRequest,
  ) {
    if (quietTail) pending--;
    if (!subscribers.has(callbacks)) return;
    if (request.epoch !== epoch) return;
    const slice = sliceTranscriptRange(descriptors, lookup, request, null);
    const frame: Parameters<ChatStreamCallbacks["onRange"]>[0] = {
      ...common,
      kind: "range",
      range: {
        ...slice,
        requestId: request.requestId,
        epoch,
        rowIds: [...slice.rowIds],
        incompleteRowIds: [...slice.incompleteRowIds],
        messages: [...slice.messages],
        events: [...slice.events],
      },
    };
    if (turn && subscribers.get(callbacks) === options.focused) {
      turn.capture(request, () => {
        if (subscribers.has(callbacks)) callbacks.onRange(frame);
      });
    } else callbacks.onRange(frame);
  }
  function replaceTail() {
    const start = options.count - 12;
    const tail = project(
      messages.slice(start),
      chatId,
      activeTurn?.turnId ?? null,
      null,
    );
    rows.splice(start, rows.length - start, ...tail.rows);
    descriptors.splice(start, descriptors.length - start, ...tail.descriptors);
    lookup = buildTranscriptRecordLookup(messages, []);
  }
  function chunk(from: number, to: number) {
    for (const callbacks of [...subscribers.keys()])
      callbacks.onSkeletonChunk({
        ...common,
        kind: "skeletonChunk",
        chunk: {
          epoch,
          fromOrdinal: from,
          entries: rows.slice(from, to),
          isFinal: to === rows.length,
        },
      });
    through = to;
  }
  // The warm split starts with 21 loaded bodies. The suffix renames
  // the last assistant and adds the already accepted person message.
  const suffixStart = splitAtEnd ? options.count - 1 : options.count;
  function tailSize(bridge: boolean) {
    if (params.has("twoViews") && epoch === 1) return options.count;
    if (parkHistory) return 180;
    if (quietTail) return 7 + Number(tailReplies);
    if (params.has("workerSteer")) return 286;
    if (workerHistory) return 64;
    if (!splitAtEnd) return 4;
    return bridge ? 2 : 21;
  }
  function indexSuffix(bridge: boolean, start: number) {
    // Only the cold worker case needs a preview. Replacements have the
    // previous index to draw from.
    const preview = workerHistory && epoch === 1;
    if (!suffixMode && !preview) return {};
    const fromOrdinal = bridge
      ? suffixStart
      : Math.max(0, start - (preview ? 0 : 4));
    return {
      indexSuffix: {
        base: bridge ? { epoch: epoch - 1, indexRevision: 0 } : null,
        fromOrdinal,
        entries: rows.slice(fromOrdinal),
        indexRevision: 0,
      },
    };
  }
  function snapshot(
    receiver: ChatStreamCallbacks | undefined,
    bridge: boolean,
    aux: { revision: number; start: number } | undefined,
  ) {
    if (!receiver && !aux) {
      snapshotCount++;
      through = 0;
    }
    const runningTail =
      turn &&
      sliceTranscriptTail(descriptors, lookup, TRANSCRIPT_TAIL_MAX_BYTES, null);
    const start =
      runningTail?.fromOrdinal ?? aux?.start ?? rows.length - tailSize(bridge);
    const suffix = indexSuffix(bridge, start);
    trace.push(rows.slice(-5).map((r) => r.rowId));
    const tail =
      runningTail ??
      sliceTranscriptRange(
        descriptors,
        lookup,
        { fromOrdinal: start, toOrdinal: rows.length - 1, maxBytes: 1000000 },
        null,
      );
    log.push("snapshot " + String(epoch));
    for (const [callbacks, focused] of [...subscribers]) {
      if (receiver && receiver !== callbacks) continue;
      options.snapshot({
        ...callbacks,
        onConnectionStatus: () => undefined,
        onSnapshot(frame) {
          const { messages: _m, events: _e, ...chat } = frame.snapshot.chat;
          callbacks.onWindowedSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat,
              backgroundItems: [],
              accumulatedFileChangeCount: 0,
              activeTurn,
              runStatus: activeTurn ? "running" : "idle",
              turnInProgress: !!activeTurn,
              transcriptEpoch: epoch,
              rowCount: rows.length,
              indexRevision:
                turn?.revision ?? aux?.revision ?? (bridge ? 0 : null),
              ...suffix,
              ...(focused && !fullIndex
                ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
                : {}),
              tail: {
                fromOrdinal: start,
                rowIds: [...tail.rowIds],
                incompleteRowIds: [...tail.incompleteRowIds],
                messages:
                  aux && (aux.revision >= 2 || (silent && !fullIndex))
                    ? tail.messages.filter((m) => m.messageId !== "row-93")
                    : [...tail.messages],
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
        },
      });
    }
    if (aux) return;
    if (bridge) {
      through = rows.length;
      return;
    }
    if (!receiver) {
      chunk(0, Math.min(rows.length, 1000));
      return;
    }
    // A new subscription gets the current prefix, without restarting
    // the other subscription or changing its position in the script.
    for (let from = 0; from < through; from += 2000) {
      const to = Math.min(from + 2000, through);
      receiver.onSkeletonChunk({
        ...common,
        kind: "skeletonChunk",
        chunk: {
          epoch,
          fromOrdinal: from,
          entries: rows.slice(from, to),
          isFinal: to === rows.length,
        },
      });
    }
  }
  function reset() {
    blocked = true;
    waiting = true;
    epoch++;
    gap = false;
    stream++;
    if (suffixMode) {
      waiting = false;
      log.push("suffix " + String(epoch));
      snapshot(undefined, true, undefined);
      return;
    }
    log.push("reset " + String(epoch));
    for (const callbacks of [...subscribers.keys()])
      callbacks.onIndexChanged({
        ...common,
        kind: "indexChanged",
        epoch,
        rowCount: rows.length,
        indexRevision: 0,
        changes: [{ type: "reindexed" }],
      });
  }
  async function finish(delivery: "burst" | "frame") {
    const tag = stream;
    const from = through;
    const pieces = Math.ceil((rows.length - from) / 2000);
    const omitted = lostChunk ? Math.floor(pieces / 2) : 0;
    for (let i = 1; i <= pieces; i++) {
      // Paint every chunk of the interrupted rebuild. Setup and gap recovery
      // send the same chunks in a burst, still painting before the final one.
      if (delivery === "frame" || i === omitted || i === pieces)
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => window.setTimeout(resolve, 0));
        });
      if (tag !== stream) return;
      if (i === omitted) {
        gap = true;
        through += 2000;
        log.push("omitted middle chunk");
      } else chunk(through, Math.min(rows.length, through + 2000));
    }
    lostChunk = false;
    if (gap) return;
    blocked = false;
    const release = requests;
    requests = [];
    for (const reply of release) reply();
  }
  function reconnect() {
    for (const callbacks of [...subscribers.keys()])
      callbacks.onConnectionStatus("reconnecting", null, null, null);
    stream++;
    blocked = true;
    lostChunk = true;

    window.setTimeout(() => {
      for (const callbacks of [...subscribers.keys()])
        callbacks.onConnectionStatus("open", null, null, null);
      snapshot(undefined, false, undefined);
    }, 100);
  }
  function accept() {
    if (!sentId || !actionId) throw new Error("Expected a composer send");
    const message = options.userMessage(sentId, "Reset check", Date.now());
    if (message.role !== "user" || message.message.kind !== "user")
      throw new Error("Expected user record");
    for (const callbacks of [...subscribers.keys()])
      callbacks.onActionAck({
        ...common,
        kind: "actionAck",
        clientActionId: actionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    for (const callbacks of [...subscribers.keys()])
      callbacks.onMessageAccepted({
        ...common,
        kind: "messageAccepted",
        message: { ...message, message: message.message },
      });
    messages.push(message);
    replaceTail();
    reset();
  }
  function beginReply() {
    const now = Date.now();
    const user = messages.findLast((m) => m.role === "user");
    if (!user) throw new Error("Missing user message");
    turnNumber++;
    const base = options.bubbleReply(
      "live-" + String(turnNumber),
      "Running start " + String(turnNumber),
      now,
    );
    if (base.role !== "assistant") throw new Error("Expected assistant");
    const turnId = "turn:draft-" + String(turnNumber);
    activeTurn = runningTurn(turnId, user.messageId, now);
    for (const callbacks of [...subscribers.keys()])
      callbacks.onTurnStateChanged({
        ...common,
        kind: "turnStateChanged",
        runStatus: "running",
        activeTurn,
        turnInProgress: true,
        sendWouldQueue: false,
      });
    messages.push({ ...base, turnId });
    replaceTail();
    reset();
  }
  function providerKey() {
    const current = messages.at(-1);
    if (!activeTurn || current?.role !== "assistant")
      throw new Error("Expected draft");
    activeTurn = { ...activeTurn, turnId: "turn-" + String(turnNumber) };
    messages[messages.length - 1] = { ...current, turnId: activeTurn.turnId };
    for (const callbacks of [...subscribers.keys()])
      callbacks.onTurnStateChanged({
        ...common,
        kind: "turnStateChanged",
        runStatus: "running",
        activeTurn,
        turnInProgress: true,
        sendWouldQueue: false,
      });
    replaceTail();
    reset();
  }
  function startSplit() {
    epoch = 0;
    blocked = true;
    const last = options.count - 1;
    activeTurn = runningTurn(
      "row-" + String(last) + "-turn",
      "row-" + String(last - 1),
      runningAt,
    );
    replaceTail();
    driver.start();
  }
  let acceptedSteer: Message | null = null;
  function publishSteer(user: Message) {
    if (user.role !== "user" || user.message.kind !== "user")
      throw new Error("Expected a steer");
    for (const callbacks of [...subscribers.keys()])
      callbacks.onMessageAccepted({
        ...common,
        kind: "messageAccepted",
        message: { ...user, message: user.message },
      });
  }
  function acceptSteer() {
    acceptedSteer = options.userMessage(
      "incoming",
      "Incoming steer",
      Date.now(),
    );
    publishSteer(acceptedSteer);
  }
  function split() {
    const current = messages.at(-1);
    const timestamp = Date.now();
    const user =
      acceptedSteer ??
      options.userMessage("incoming", "Incoming steer", timestamp);
    if (
      current?.role !== "assistant" ||
      user.role !== "user" ||
      user.message.kind !== "user"
    )
      throw new Error("Missing running turn");
    const steer = {
      type: "steer.submitted" as const,
      blockId: "steer",
      timestamp,
      queueItemId: "queue",
      messageId: user.messageId,
      content: user.message.content,
      mode: "safe_point" as const,
      sender: null,
    };
    messages[messages.length - 1] = {
      ...current,
      blocks: accumulateEvent(current.blocks, steer),
    };
    for (const callbacks of [...subscribers.keys()])
      callbacks.onBlockDelta({ ...common, kind: "blockDelta", event: steer });
    messages.push(user);
    if (!acceptedSteer) publishSteer(user);
    // This send creates the second slice. It travels on the live stream
    // as well as in the snapshot that later names its row.
    if (!splitAtEnd) delta(0);
    replaceTail();
    reset();
  }
  function settle() {
    const assistant = messages.at(-2);
    const incoming = messages.at(-1);
    if (
      !activeTurn ||
      assistant?.role !== "assistant" ||
      incoming?.role !== "user"
    )
      throw new Error("Missing split");
    const { turnId } = activeTurn;
    const timestamp = Date.now();
    for (const callbacks of [...subscribers.keys()])
      callbacks.onBlockDelta({
        ...common,
        kind: "blockDelta",
        event: { type: "turn.completed", blockId: turnId, timestamp, turnId },
      });
    messages[messages.length - 2] = {
      ...assistant,
      blocks: assistant.blocks.filter((b) => b.type !== "steer"),
    };
    activeTurn = null;
    for (const callbacks of [...subscribers.keys()])
      callbacks.onTurnStateChanged({
        ...common,
        kind: "turnStateChanged",
        runStatus: "idle",
        activeTurn,
        turnInProgress: false,
        sendWouldQueue: false,
      });
    const before = rows.length;
    replaceTail();
    if (rows.length !== before - 1)
      throw new Error(
        "Expected 4 to 3 at settle: " +
          JSON.stringify(rows.slice(-5).map((r) => r.rowId)),
      );
    reset();
  }
  function delta(index: number) {
    const i = messages.findLastIndex((m) => m.role === "assistant");
    const record = messages[i];
    if (record.role !== "assistant") throw new Error("Missing active reply");
    const timestamp = Date.now();
    const blockId = "status-" + String(index);
    const toolName = "mcp__traycer_a2a__traycer_send_message";
    const agentMessageSend = {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message:
        index === 0 ? "Running after steer" : "Progress " + String(index),
      responseId: null,
      expectReply: false,
    };
    const events = [
      {
        type: "text.delta" as const,
        blockId: "update-" + String(index),
        delta: "Working " + String(index),
        timestamp,
      },
      {
        type: "tool_call.started" as const,
        blockId,
        timestamp,
        toolName,
        input: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: agentMessageSend.message,
        },
        agentMessageSend,
      },
      {
        type: "tool_call.completed" as const,
        blockId,
        timestamp: timestamp + 1,
        toolName,
        agentMessageSend,
        imageResults: [],
      },
    ];
    let blocks = record.blocks;
    for (const event of events) {
      blocks = accumulateEvent(blocks, event);
      for (const callbacks of [...subscribers.keys()])
        callbacks.onBlockDelta({ ...common, kind: "blockDelta", event });
    }
    messages[i] = { ...record, blocks };
  }
  function runningRow(i: number, revision: number) {
    if (i === 93 && revision >= 3) {
      const record = options.assistantMessage("row-93", "", runningAt + i);
      if (record.role !== "assistant") throw new Error("Expected an assistant");
      return { ...record, blocks: [] };
    }
    const make = i % 2 === 0 ? options.userMessage : options.bubbleReply;
    return make(
      "row-" + String(i),
      "Line " + String(i) + " v" + String(revision),
      runningAt + i,
    );
  }
  const runningAt = Date.now() - 1000;
  const silent = params.has("silentWorker");
  function startRunning() {
    epoch = 0;
    for (let i = 84; i < 94; i++) messages[i] = runningRow(i, 0);
    if (silent) messages[93] = runningRow(93, 3);
    activeTurn = runningTurn("row-93-turn", "row-92", runningAt + 93);
    replaceTail();
    if (silent && !fullIndex)
      rows[93] = { ...rows[93], focusedClass: "pending" };
    driver.start();
  }
  function endSilent() {
    activeTurn = null;
    for (const cb of subscribers.keys())
      cb.onTurnStateChanged({
        ...common,
        kind: "turnStateChanged",
        runStatus: "idle",
        activeTurn: null,
        turnInProgress: false,
      });
    blocked = true;
    snapshot(undefined, false, { revision: 0, start: 93 });
  }
  // Publish the auxiliary tail at the held revision, followed by the new
  // index metadata. The last assistant is listed but silent in Focused.
  function publishRunning(revision: 1 | 2 | 3 | 4) {
    blocked = revision >= 3;
    const ordinal = revision === 4 ? 92 : 93;
    messages[ordinal] = runningRow(ordinal, revision);
    replaceTail();
    rows[93] = { ...rows[93], byteLength: 0, focusedClass: "none" };
    snapshot(undefined, false, {
      revision: revision - 1,
      start: blocked ? ordinal : 0,
    });
    updateRunning(ordinal, revision);
  }
  function updateRunning(ordinal: number, revision: number) {
    const entries = [{ ordinal, entry: rows[ordinal] }];
    for (const callbacks of subscribers.keys())
      callbacks.onIndexChanged({
        ...common,
        kind: "indexChanged",
        epoch,
        rowCount: rows.length,
        indexRevision: revision,
        changes: [{ type: "updated", entries }],
      });
  }
  // A prompt steers a silent running turn. Its next piece arrives as a
  // body first, then an index append, without replacing the earlier seats.
  function workerPiece(append: boolean) {
    const assistant = messages.at(-2);
    const user = messages.at(-1);
    if (
      assistant?.role !== "assistant" ||
      user?.role !== "user" ||
      user.message.kind !== "user"
    )
      throw new Error("Missing worker steer");
    const timestamp = user.timestamp;
    const after = {
      type: "tool_call.started" as const,
      blockId: "after",
      timestamp: timestamp + 10,
      toolName: "Read",
      agentMessageSend: null,
    };
    const blocks = append
      ? accumulateEvent(assistant.blocks, after)
      : accumulateEvent(assistant.blocks, {
          type: "steer.submitted",
          blockId: "steer",
          timestamp,
          queueItemId: "queue",
          messageId: user.messageId,
          content: user.message.content,
          mode: "safe_point",
          sender: null,
        });
    messages[messages.length - 2] = { ...assistant, blocks };
    activeTurn = runningTurn(
      assistant.turnId ?? "",
      "row-" + String(options.count - 3),
      assistant.timestamp,
    );
    replaceTail();
    if (!fullIndex)
      for (let i = options.count - 2; i < rows.length; i++)
        rows[i] = { ...rows[i], focusedClass: "pending" };
    if (!append) driver.start();
    else {
      if (params.has("livePiece"))
        for (const callbacks of subscribers.keys())
          callbacks.onBlockDelta({
            ...common,
            kind: "blockDelta",
            event: after,
          });
      snapshot(undefined, false, { revision: 0, start: options.count - 2 });
    }
  }
  let holdOlder = false;
  let olderAnswer: (() => void) | null = null;
  const driver = {
    insertAfterReaders() {
      for (const at of [300, 100]) {
        messages.splice(
          at + 1,
          0,
          options.userMessage(
            "added-" + String(at),
            "Inserted after " + String(at),
            messages[at].timestamp + 1,
          ),
        );
      }
      refreshTurn();
      reset();
    },
    holdOlderPage() {
      holdOlder = true;
    },
    olderPageHeld: () => olderAnswer !== null,
    releaseOlderPage() {
      if (!olderAnswer) throw new Error("No older page to release");
      const release = olderAnswer;
      olderAnswer = null;
      release();
    },
    replaceVisibleQuestion(ordinal: number) {
      const message = messages[ordinal];
      if (message.role !== "user") throw new Error("Expected a question");
      messages[ordinal] = options.userMessage(
        message.messageId,
        "Changed question",
        message.timestamp,
      );
      refreshTurn();
      snapshot(undefined, false, { revision: 0, start: ordinal });
      updateRunning(ordinal, 1);
    },
    workerPiece,
    indexPiece() {
      for (const callbacks of subscribers.keys())
        callbacks.onIndexChanged({
          ...common,
          kind: "indexChanged",
          epoch,
          rowCount: rows.length,
          indexRevision: 1,
          changes: [{ type: "appended", entries: rows.slice(-1) }],
        });
    },
    startRunning,
    endSilent,
    hideSilent() {
      if (!fullIndex)
        rows[93] = { ...rows[93], focusedClass: "none", byteLength: 0 };
      updateRunning(93, 1);
    },
    startSplit,
    acceptSteer,
    publishRunning,
    reconnect,
    accept,
    beginReply,
    providerKey,
    split,
    delta,
    settle,
    start() {
      for (const callbacks of [...subscribers.keys()])
        callbacks.onConnectionStatus("open", null, null, null);
      snapshot(undefined, false, undefined);
    },
    retains(rowId: string) {
      const ordinal = rows.findIndex((row) => row.rowId === rowId);
      return transcript()?.carriedSkeleton[ordinal]?.rowId === rowId;
    },
    reset,
    finish,
    show: options.show,
    remount: () => options.remount(undefined),
    mount: options.remount,
    state: () => ({
      epoch,
      through,
      count: rows.length,
      snapshotCount,
      pages,
      peak,
      held: requests.length,
      sentId,
      log,
      rangesHeld,
      trace,
      index: coordinate(),
    }),
  };
  function refreshTurn() {
    const current = project(
      messages,
      chatId,
      activeTurn?.turnId ?? null,
      new RecordFingerprintMemo(),
    );
    rows.splice(0, rows.length, ...current.rows);
    descriptors.splice(0, descriptors.length, ...current.descriptors);
    lookup = buildTranscriptRecordLookup(messages, []);
    through = rows.length;
  }

  const turn = params.has("runningTurn")
    ? createRunningTurn({
        userMessage: options.userMessage,
        assistantMessage: options.assistantMessage,
        messages,
        accept: publishSteer,
        start(id, prompt, at) {
          activeTurn = runningTurn(id, prompt, at);
          refreshTurn();
          driver.start();
        },
        delta(event) {
          for (const cb of subscribers.keys())
            cb.onBlockDelta({ ...common, kind: "blockDelta", event });
        },
        update(indexRevision, ordinals) {
          const prior = rows.slice();
          refreshTurn();
          const changes: ChatIndexChange[] = [];
          const changed =
            ordinals ??
            prior.flatMap((entry, i) =>
              entry.bodyDigest !== rows[i].bodyDigest ? [i] : [],
            );
          if (changed.length)
            changes.push({
              type: "updated",
              entries: changed.map((ordinal) => ({
                ordinal,
                entry: rows[ordinal],
              })),
            });
          if (rows.length > prior.length)
            changes.push({
              type: "appended",
              entries: rows.slice(prior.length),
            });
          for (const cb of subscribers.keys())
            cb.onIndexChanged({
              ...common,
              kind: "indexChanged",
              epoch,
              rowCount: rows.length,
              indexRevision,
              changes,
            });
        },
      })
    : null;
  return {
    runningAt,
    lastTime: rows[rows.length - 1].createdAt,
    attach(cb: ChatStreamCallbacks) {
      const focused =
        subscribers.size === 0 ? options.focused : !options.focused;
      subscribers.set(cb, focused);
      log.push("attach " + String(focused));
      Object.assign(window, { __resetTile: driver });
      if (turn)
        Object.assign(window, {
          __runningTurn: {
            ...turn.controls,
            state() {
              const records = transcript()?.records.messages;
              function record(id: string) {
                const m = records?.get(id)?.record;
                if (m?.role !== "assistant") return null;
                const text = m.blocks.find((b) => b.blockId === "after-s-3");
                return {
                  length: m.blocks.length,
                  text: text?.type === "text" ? text.text : null,
                  tokens: m.usage?.totalTokens,
                };
              }
              return {
                chatId,
                count: rows.length,
                whole: record("new-turn"),
                continuation: record("new-turn:cont:2"),
              };
            },
          },
        });
      if (snapshotCount > 0)
        window.setTimeout(() => {
          if (!subscribers.has(cb)) return;
          cb.onConnectionStatus("open", null, null, null);
          snapshot(cb, false, undefined);
        }, 0);
    },
    detach(cb: ChatStreamCallbacks) {
      subscribers.delete(cb);
      log.push("detach");
    },
    sent(frame: { messageId: string; clientActionId: string }) {
      sentId = frame.messageId;
      actionId = frame.clientActionId;
    },
    range(cb: ChatStreamCallbacks, request: ChatLoadRangeRequest) {
      if (workerHistory && epoch === 1 && through === rows.length)
        pages.push([request.fromOrdinal, request.toOrdinal]);
      if (holdOlder && subscribers.get(cb) && request.fromOrdinal < 400) {
        holdOlder = false;
        olderAnswer = () => answer(cb, request);
        return;
      }
      if (quietTail) {
        pages.push([request.fromOrdinal, request.toOrdinal]);
        pending++;
        peak = Math.max(peak, pending);
      }
      if (blocked) {
        if (
          parkHistory ||
          (params.has("twoViews") && transcript()?.skeletonComplete)
        )
          pages.push([request.fromOrdinal, request.toOrdinal]);
        rangesHeld++;
        requests.push(() => answer(cb, request));
      } else if (turn && subscribers.get(cb) === options.focused) {
        // Freeze this reply before an index update can change the records.
        // Only delivery to the window under test may be delayed.
        answer(cb, request);
      } else window.setTimeout(() => answer(cb, request), 0);
    },
    resnapshot() {
      if (suffixMode) log.push("resnapshot for suffix");
      if (gap) {
        if (pendingRecovery) return;
        pendingRecovery = true;
        log.push("requested gap recovery");
        window.setTimeout(() => {
          pendingRecovery = false;
          gap = false;
          stream++;
          snapshot(undefined, false, undefined);
        }, 30);
        return;
      }
      if (!waiting) return;
      waiting = false;
      window.setTimeout(() => snapshot(undefined, false, undefined), 150);
    },
  };
}
