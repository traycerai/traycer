import { extractPlainTextFromComposerJSONContent } from "@traycer/protocol/common/composer-plain-text";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import {
  chatActionSchema,
  chatSubscribeWindowedClientFrameSchema,
  type ChatActiveTurn,
  type ChatRequest,
  type ChatSubscribeWindowedClientFrame,
  type ChatSubscribeWindowedServerFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  chunkRowSkeleton,
  SKELETON_CHUNK_MAX_BYTES,
  type ChatIndexChange,
  type ChatLocateRowResponse,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  RuntimeApprovalDecision,
  RuntimeEvent,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { judgeInterviewAnswerability } from "@traycer/protocol/persistence/chat-transcript/interview-answerability";
import {
  locateTranscriptRowOrdinal,
  type TranscriptRowLocator,
} from "@traycer/protocol/persistence/chat-transcript/locate-row";
import { contentBlocksById } from "@traycer/protocol/persistence/chat-transcript/pinned-todo-fold";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
  type TranscriptRecordLookup,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ContentBlock } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import type { SampleShells } from "./host/shells";
import {
  activeTurn,
  answerRecord,
  botMessage,
  paragraphs,
  personMessage,
  personRecord,
  sampleSettings,
  sampleUserId,
  sendTool,
  text,
  turnRecord,
  type UserMessage,
} from "./records";
import {
  asksFor,
  decisionEvent,
  holdsTurn,
  settlementOf,
  withInterview,
  withSettlement,
  type DecisionFrame,
  type InterviewFrame,
  type RequestFrame,
  type SampleOpen,
} from "./waits";

export type SampleFrame = ChatSubscribeWindowedServerFrame;
export type SampleViewer = (frame: SampleFrame) => void;
type AckedAction = Extract<SampleFrame, { kind: "actionAck" }>["action"];
type QueuedItem = Extract<
  SampleFrame,
  { kind: "queueChanged" }
>["queue"]["items"][number];
type SendFrame = Extract<ChatSubscribeWindowedClientFrame, { kind: "send" }>;
type QueueFrame = Extract<
  ChatSubscribeWindowedClientFrame,
  { kind: "queueCancel" | "queueEdit" | "queueReorder" | "queueSteerNow" }
>;
type CutFrame = Extract<
  ChatSubscribeWindowedClientFrame,
  { kind: "deleteMessageSuffix" | "editUserMessage" }
>;

/** A turn being answered. Its writer decides what is said and when it ends. */
export interface SampleTurn {
  /** Adds to the answer, as an agent's own words arrive. */
  write(delta: string): void;
  /** Sends the person a whole message, as a bot does. */
  send(message: string): void;
  finish(): void;
}

/** Answers a prompt and returns how to stop answering. */
export type SampleReply = (turn: SampleTurn, prompt: string) => () => void;

export interface SampleChatOptions {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly title: string;
  readonly kind: "bot" | "thread" | "agent";
  readonly createdAt: number;
  history(): readonly Message[];
  readonly reply: SampleReply;
  readonly open: SampleOpen;
  readonly shells?: SampleShells | null;
}

export interface SampleChat {
  attach(viewer: SampleViewer): () => void;
  receive(viewer: SampleViewer, envelope: StreamFrameEnvelope): void;
  locate(target: TranscriptRowLocator): ChatLocateRowResponse;
  /** Stops a running answer. */
  dispose(): void;
}

interface Running {
  readonly turn: ChatActiveTurn;
  blocks: ContentBlock[];
  written: string;
  /** Its record is in the history. */
  stored: boolean;
  echoedAt: number;
  cancel: () => void;
}

interface Index {
  readonly rows: TranscriptRowDescriptor[];
  readonly entries: RowSkeletonEntry[];
}

/** How often the index repeats that the row being written has changed. */
const echoEveryMs = 2000;
const answered = "This was already answered.";
const gone = "This message is no longer waiting.";
const stopped = "The turn was stopped.";

/**
 * One chat, served the way a computer serves it: a snapshot with the newest
 * rows, the whole index, bodies on request, then what each turn does. The app
 * reads it through the same stream client and store as a real one.
 */
export function createSampleChat(options: SampleChatOptions): SampleChat {
  const { epicId, chatId } = options;
  const where = { epicId, chatId, hasBinaryPayload: false } as const;
  const viewers = new Set<SampleViewer>();
  const shells = () => [...(options.shells?.of(epicId, chatId) ?? [])];
  let stopShells: () => void = () => undefined;
  function followShells(): () => void {
    const stop = options.shells?.subscribe((epic, chat) => {
      if (epic !== epicId || chat !== chatId) return;
      for (const viewer of viewers)
        viewer({
          kind: "managedCommandsChanged",
          ...where,
          managedCommands: shells(),
        });
    });
    return stop ?? (() => undefined);
  }
  let changedHere = false;
  let messages: Message[] | null = null;
  let index: Index | null = null;
  let lookup: TranscriptRecordLookup | null = null;
  let revision = 0;
  /** Counts how often the history was cut: places in it start over. */
  let epoch = 1;
  let running: Running | null = null;
  let open = options.open;
  let waiting: QueuedItem[] = (open.queued ?? []).map((words, place) =>
    queuedItem(
      personRecord(`${chatId}:queued-${place}`, Date.now(), paragraphs(words)),
      { settings: sampleSettings, accountContext: DEFAULT_ACCOUNT_CONTEXT },
    ),
  );
  /** Answered requests the agent has not been told about yet. */
  let untold: ChatRequest[] = [];

  function indexOf(records: Message[]): Index {
    const input = {
      messages: records,
      events: [],
      activeTurnId: running?.turn.turnId ?? null,
      chatId,
    };
    return {
      rows: [...projectTranscriptRows(input)],
      entries: [
        ...buildRowSkeleton(
          input,
          extractPlainTextFromComposerJSONContent,
          null,
        ),
      ],
    };
  }
  function held(): Message[] {
    if (messages !== null) return messages;
    messages = [...options.history()];
    if (running === null && (holdsTurn(open) || waiting.length > 0))
      resume(messages);
    return messages;
  }
  /** The newest turn of the history is still running. */
  function resume(history: readonly Message[]): void {
    const newest = history.at(-1);
    if (newest?.role !== "assistant" || newest.turnId === null) return;
    changedHere = true;
    running = {
      turn: activeTurn(
        newest.turnId,
        history.at(-2)?.messageId ?? newest.turnId,
        newest.startedAt ?? newest.timestamp,
      ),
      blocks: [...newest.blocks],
      written: "",
      stored: true,
      echoedAt: newest.timestamp,
      cancel: () => undefined,
    };
  }
  function indexed(): Index {
    index ??= indexOf(held());
    return index;
  }
  function records(): TranscriptRecordLookup {
    if (running !== null) settleRunning();
    lookup ??= buildTranscriptRecordLookup(held(), []);
    return lookup;
  }

  function broadcast(frame: SampleFrame): void {
    for (const viewer of [...viewers]) viewer(frame);
  }
  function changed(changes: ChatIndexChange[]): void {
    revision += 1;
    broadcast({
      kind: "indexChanged",
      ...where,
      epoch,
      rowCount: indexed().rows.length,
      indexRevision: revision,
      changes,
    });
  }
  function append(message: Message): void {
    changedHere = true;
    const all = indexed();
    const added = indexOf([message]);
    held().push(message);
    lookup = null;
    all.rows.push(...added.rows);
    all.entries.push(...added.entries);
    changed([{ type: "appended", entries: added.entries }]);
  }

  function runningRecord(current: Running): Message {
    const { turnId, startedAt } = current.turn;
    return turnRecord(
      turnId,
      startedAt,
      Date.now(),
      current.written === ""
        ? current.blocks
        : [
            ...current.blocks,
            text(`${turnId}:text`, startedAt, current.written),
          ],
    );
  }
  /** Puts a changed record in place of the stored one, and names its rows. */
  function store(record: Message): ChatIndexChange {
    const all = indexed();
    const { rows, entries } = indexOf([record]);
    const at = held().findLastIndex(
      ({ messageId }) => messageId === record.messageId,
    );
    held()[at] = record;
    lookup = null;
    return {
      type: "updated",
      entries: rows.flatMap(({ rowId }, index) => {
        const ordinal = all.rows.findLastIndex((row) => row.rowId === rowId);
        if (ordinal === -1) return [];
        all.rows[ordinal] = rows[index];
        all.entries[ordinal] = entries[index];
        return [{ ordinal, entry: entries[index] }];
      }),
    };
  }
  /** Brings the stored record of the running turn up to what was written. */
  function settleRunning(): void {
    if (running?.stored === true) store(runningRecord(running));
  }
  function echo(current: Running): void {
    current.echoedAt = Date.now();
    if (current.stored) {
      changed([store(runningRecord(current))]);
      return;
    }
    append(runningRecord(current));
    current.stored = true;
  }

  function turnState(): SampleFrame {
    return {
      kind: "turnStateChanged",
      ...where,
      runStatus: running === null ? "idle" : "running",
      activeTurn: running?.turn ?? null,
      turnInProgress: running !== null,
      backgroundItems: [],
    };
  }
  function start(prompt: Message, words: string): void {
    const at = Date.now();
    append(prompt);
    broadcast({ kind: "messageAccepted", ...where, message: userOf(prompt) });
    const turnId = globalThis.crypto.randomUUID();
    const current: Running = {
      turn: activeTurn(turnId, prompt.messageId, at),
      blocks: [],
      written: "",
      stored: false,
      echoedAt: at,
      cancel: () => undefined,
    };
    running = current;
    broadcast(turnState());
    broadcast({
      kind: "blockDelta",
      ...where,
      event: { type: "turn.started", blockId: turnId, timestamp: at, turnId },
    });
    current.cancel = options.reply(writer(current), words);
  }
  function writer(current: Running): SampleTurn {
    const { turnId } = current.turn;
    return {
      write(delta) {
        if (running !== current) return;
        current.written += delta;
        broadcast({
          kind: "blockDelta",
          ...where,
          event: {
            type: "text.delta",
            blockId: `${turnId}:text`,
            timestamp: Date.now(),
            delta,
          },
        });
        if (!current.stored || Date.now() - current.echoedAt >= echoEveryMs)
          echo(current);
      },
      send(message) {
        if (running !== current) return;
        const at = Date.now();
        const blockId = `${turnId}:send-${current.blocks.length}`;
        current.blocks.push(botMessage(blockId, at, message));
        const event = {
          blockId,
          timestamp: at,
          toolName: sendTool,
          agentMessageSend: personMessage(message),
        };
        broadcast({
          kind: "blockDelta",
          ...where,
          event: { ...event, type: "tool_call.started", startedAt: at },
        });
        broadcast({
          kind: "blockDelta",
          ...where,
          event: { ...event, type: "tool_call.completed", imageResults: [] },
        });
        echo(current);
      },
      finish() {
        if (running !== current) return;
        end(current, "turn.completed");
        proceedToNext();
      },
    };
  }
  function end(
    current: Running,
    type: "turn.completed" | "turn.stopped",
  ): void {
    current.cancel();
    release(current);
    const { turnId } = current.turn;
    const timestamp = Date.now();
    if (current.written !== "")
      broadcast({
        kind: "blockDelta",
        ...where,
        event: { type: "text.completed", blockId: `${turnId}:text`, timestamp },
      });
    broadcast({
      kind: "blockDelta",
      ...where,
      event: { type, blockId: turnId, timestamp, turnId },
    });
    if (current.stored) echo(current);
    running = null;
    broadcast(turnState());
  }
  /** Ends the turn for the person. What waits in the queue stays there. */
  function stop(): void {
    if (running !== null) end(running, "turn.stopped");
    tell();
  }
  function proceedToNext(): void {
    if (tell()) return;
    const next = waiting.at(0);
    if (next !== undefined) begin(next);
  }
  /** Takes a message out of the queue and starts a turn with it. */
  function begin(item: QueuedItem): void {
    waiting = waiting.filter((one) => one !== item);
    queueChanged();
    if (item.kind === "prompt" && item.message.kind === "user")
      ask(item.messageId, item.message.content);
  }
  function ask(messageId: string, content: JsonContent): void {
    start(
      personRecord(messageId, Date.now(), content),
      extractPlainTextFromComposerJSONContent(content),
    );
  }

  /** Applies an event to the running turn, and shows it to whoever watches. */
  function happen(current: Running, event: RuntimeEvent): void {
    current.blocks = accumulateEvent(current.blocks, event);
    broadcast({ kind: "blockDelta", ...where, event });
  }
  /** The turn goes on once nothing in it waits on the person. */
  function proceed(current: Running): void {
    echo(current);
    if (!holdsTurn(open)) current.cancel = options.reply(writer(current), "");
  }
  function resolve(
    current: Running,
    kind: DecisionFrame["kind"],
    approvalId: string,
    decision: RuntimeApprovalDecision,
  ): void {
    const others = (one: { approvalId: string }) =>
      one.approvalId !== approvalId;
    open = {
      ...open,
      approvals: open.approvals.filter(others),
      fileEdits: open.fileEdits.filter(others),
    };
    const block = current.blocks.find(({ blockId }) => blockId === approvalId);
    if (block !== undefined) happen(current, decisionEvent(block, decision));
    broadcast({
      kind:
        kind === "approvalDecision"
          ? "approvalResolved"
          : "fileEditApprovalResolved",
      ...where,
      approvalId,
      decision,
      resolvedAt: Date.now(),
    });
  }
  function decide(viewer: SampleViewer, frame: DecisionFrame): void {
    const { kind, approvalId } = frame;
    const asked = kind === "approvalDecision" ? open.approvals : open.fileEdits;
    const known = asked.some((one) => one.approvalId === approvalId);
    acknowledge(viewer, kind, frame.clientActionId, known ? null : answered);
    if (!known || running === null) return;
    resolve(running, kind, approvalId, frame.decision);
    proceed(running);
  }
  function reply(viewer: SampleViewer, frame: InterviewFrame): void {
    const { blockId } = frame;
    const known = open.interviews.some((one) => one.blockId === blockId);
    acknowledge(
      viewer,
      frame.kind,
      frame.clientActionId,
      known ? null : answered,
    );
    if (!known || running === null) return;
    settleInterview(running, blockId, frame);
    proceed(running);
  }
  /** `frame` is `null` when the turn ended before the person answered. */
  function settleInterview(
    current: Running,
    blockId: string,
    frame: InterviewFrame | null,
  ): void {
    open = {
      ...open,
      interviews: open.interviews.filter((one) => one.blockId !== blockId),
    };
    const settlementId = globalThis.crypto.randomUUID();
    const timestamp = Date.now();
    const settled = {
      settlementId,
      source: "gui" as const,
      diagnostic: null,
      delivery: null,
      timestamp,
    };
    const told = {
      ...where,
      blockId,
      resolvedAt: timestamp,
      settlementId,
      settlementSource: "gui" as const,
      delivery: null,
    };
    if (frame?.kind === "interviewAnswer") {
      const { answers } = frame;
      current.blocks = withInterview(current.blocks, blockId, {
        ...settled,
        outcome: "answered",
        answers,
        draftAnswers: [],
        reason: null,
      });
      broadcast({ kind: "interviewAnswered", ...told, answers });
      return;
    }
    const outcome = frame?.settlement?.outcome ?? "failed";
    const reason = frame?.reason ?? stopped;
    const draftAnswers = frame?.settlement?.draftAnswers ?? [];
    current.blocks = withInterview(current.blocks, blockId, {
      ...settled,
      outcome,
      answers: [],
      draftAnswers,
      reason,
    });
    broadcast({
      kind: "interviewErrored",
      ...told,
      outcome,
      reason,
      draftAnswers,
    });
  }
  /** Lets go of everything an ending turn still waits on. */
  function release(current: Running): void {
    const refusal = { approved: false, reason: stopped };
    for (const { approvalId } of open.approvals)
      resolve(current, "approvalDecision", approvalId, refusal);
    for (const { approvalId } of open.fileEdits)
      resolve(current, "fileEditApprovalDecision", approvalId, refusal);
    for (const { blockId } of open.interviews)
      settleInterview(current, blockId, null);
  }

  function settle(viewer: SampleViewer, frame: RequestFrame): void {
    const { requestId } = frame;
    const asked = open.requests.find(
      ({ id, settlement }) => id === requestId && settlement === null,
    );
    acknowledge(
      viewer,
      frame.kind,
      frame.clientActionId,
      asked === undefined ? answered : null,
    );
    if (asked === undefined) return;
    const settlement = settlementOf(frame);
    const request = { ...asked, settlement };
    open = {
      ...open,
      requests: open.requests.map((one) =>
        one.id === requestId ? request : one,
      ),
    };
    broadcast({ kind: "requestChanged", ...where, request });
    for (const message of held()) {
      if (message.role !== "assistant" || !asksFor(message.blocks, requestId))
        continue;
      const blocks = withSettlement(message.blocks, requestId, settlement);
      changed([store({ ...message, blocks })]);
      break;
    }
    changedHere = true;
    untold = [...untold, request];
    if (running === null) tell();
  }
  /** Gives the agent the oldest answer it has not had, which starts a turn. */
  function tell(): boolean {
    const [next, ...rest] = untold;
    if (next === undefined) return false;
    untold = rest;
    start(answerRecord(next.id, Date.now()), "");
    open = {
      ...open,
      requests: open.requests.filter(({ id }) => id !== next.id),
    };
    broadcast({ kind: "requestClosed", ...where, requestId: next.id });
    return true;
  }

  function queueChanged(): void {
    broadcast({ kind: "queueChanged", ...where, queue: queue() });
  }
  function queue() {
    return { status: "idle" as const, items: [...waiting] };
  }

  function acknowledge(
    viewer: SampleViewer,
    action: AckedAction,
    clientActionId: string,
    refusal: string | null,
  ): void {
    viewer({
      kind: "actionAck",
      ...where,
      clientActionId,
      action,
      status: refusal === null ? "accepted" : "rejected",
      reason: refusal,
      code: null,
      token: null,
      backgroundStopTaskIds: [],
    });
  }
  function take(viewer: SampleViewer, frame: SendFrame): void {
    acknowledge(viewer, frame.kind, frame.clientActionId, null);
    const { content, messageId } = frame;
    const message = personRecord(messageId, Date.now(), content);
    if (personReactionOfContent(content) !== null) {
      append(message);
      broadcast({ kind: "messageAccepted", ...where, message });
      return;
    }
    if (running !== null && frame.deliveryPolicy === "auto") {
      waiting = [...waiting, queuedItem(message, frame)];
      queueChanged();
      return;
    }
    if (running !== null) end(running, "turn.stopped");
    ask(messageId, content);
  }

  /** What the person does to one waiting message. */
  function arrange(viewer: SampleViewer, frame: QueueFrame): void {
    const item = waiting.find(
      ({ queueItemId }) => queueItemId === frame.queueItemId,
    );
    acknowledge(
      viewer,
      frame.kind,
      frame.clientActionId,
      item === undefined ? gone : null,
    );
    if (item === undefined) return;
    if (frame.kind === "queueSteerNow") {
      if (running !== null) end(running, "turn.stopped");
      begin(item);
      return;
    }
    if (frame.kind === "queueEdit") {
      const edited = withContent(item, frame.content);
      waiting = waiting.map((one) => (one === item ? edited : one));
    } else {
      waiting = waiting.filter((one) => one !== item);
      if (frame.kind === "queueReorder") {
        const before = waiting.findIndex(
          ({ queueItemId }) => queueItemId === frame.beforeQueueItemId,
        );
        waiting.splice(before === -1 ? waiting.length : before, 0, item);
      }
    }
    queueChanged();
  }

  /** Takes a message the person sent, and all that follows it, away. */
  function cut(viewer: SampleViewer, frame: CutFrame): void {
    const from =
      frame.kind === "editUserMessage"
        ? frame.targetMessageId
        : frame.fromMessageId;
    const at = held().findIndex(({ messageId }) => messageId === from);
    const refusal =
      running !== null
        ? "Wait for the turn to end."
        : at === -1
          ? "This message is no longer in the chat."
          : null;
    acknowledge(viewer, frame.kind, frame.clientActionId, refusal);
    if (refusal !== null) return;
    const kept = held().slice(0, at);
    const asked = (requestId: string) =>
      kept.some(
        (message) =>
          message.role === "assistant" && asksFor(message.blocks, requestId),
      );
    open = { ...open, requests: open.requests.filter(({ id }) => asked(id)) };
    untold = untold.filter(({ id }) => asked(id));
    messages = kept;
    index = null;
    lookup = null;
    changedHere = true;
    epoch += 1;
    revision = 0;
    for (const one of [...viewers]) snapshot(one);
    if (frame.kind === "editUserMessage") ask(frame.messageId, frame.content);
  }

  function snapshot(viewer: SampleViewer): void {
    const lookedUp = records();
    const { rows, entries } = indexed();
    const tail = sliceTranscriptTail(
      rows,
      lookedUp,
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    viewer({
      kind: "snapshot",
      ...where,
      snapshot: {
        chat: {
          id: chatId,
          parentId: null,
          userId: sampleUserId,
          hostId: options.hostId,
          title: options.title,
          createdAt: options.createdAt,
          updatedAt: Date.now(),
          isTitleEditedByUser: true,
          settings: sampleSettings,
          archivedAt: null,
          activeSessionChain: null,
          claudePendingWakes: [],
          pinnedUserProviderHandle: null,
        },
        access: { role: "owner", ownerUserId: sampleUserId, canAct: true },
        chatRole: { kind: options.kind },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        queue: queue(),
        runStatus: running === null ? "idle" : "running",
        activeTurn: running?.turn ?? null,
        turnInProgress: running !== null,
        pendingApprovals: [...open.approvals],
        pendingInterviews: [...open.interviews],
        pendingRequests: [...open.requests],
        worktreeBinding: null,
        missingWorktreePaths: [],
        pendingFileEditApprovals: [...open.fileEdits],
        accumulatedFileChangeCount: 0,
        managedCommands: shells(),
        heldUpdates: [],
        portForwards: [],
        backgroundItems: [],
        transcriptEpoch: epoch,
        rowCount: rows.length,
        // The whole index follows.
        indexRevision: null,
        tail: {
          fromOrdinal: tail.fromOrdinal,
          rowIds: [...tail.rowIds],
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
          interviewAnswerability: judgeInterviewAnswerability(
            rows,
            contentBlocksById(tail.messages),
            open.interviews.map(({ blockId }) => blockId),
          ),
          latestAssistantAuthFailureTurnKey: null,
          setupCardWindows: [],
        },
      },
    });
    for (const chunk of chunkRowSkeleton(entries, SKELETON_CHUNK_MAX_BYTES))
      viewer({
        kind: "skeletonChunk",
        ...where,
        chunk: {
          epoch,
          fromOrdinal: chunk.fromOrdinal,
          entries: [...chunk.entries],
          isFinal: chunk.isFinal,
        },
      });
  }

  return {
    attach(viewer) {
      if (viewers.size === 0) stopShells = followShells();
      viewers.add(viewer);
      snapshot(viewer);
      return () => {
        viewers.delete(viewer);
        if (viewers.size > 0) return;
        stopShells();
        if (changedHere) return;
        // Read again when the chat is next opened.
        messages = null;
        index = null;
        lookup = null;
      };
    },
    receive(viewer, envelope) {
      const parsed = chatSubscribeWindowedClientFrameSchema.safeParse(envelope);
      if (!parsed.success) return;
      const frame = parsed.data;
      switch (frame.kind) {
        case "ping":
          return;
        case "resnapshot":
          snapshot(viewer);
          return;
        case "loadRange": {
          const { requestId, fromOrdinal, toOrdinal, maxBytes } = frame.request;
          const lookedUp = records();
          const slice = sliceTranscriptRange(
            indexed().rows,
            lookedUp,
            { fromOrdinal, toOrdinal, maxBytes },
            null,
          );
          viewer({
            kind: "range",
            ...where,
            range: {
              requestId,
              epoch,
              fromOrdinal: slice.fromOrdinal,
              rowIds: [...slice.rowIds],
              incompleteRowIds: [...slice.incompleteRowIds],
              messages: [...slice.messages],
              events: [...slice.events],
              rowContext: slice.rowContext,
              reachedStart: slice.reachedStart,
              reachedEnd: slice.reachedEnd,
              truncatedAtOrdinal: slice.truncatedAtOrdinal,
            },
          });
          return;
        }
        case "send":
          take(viewer, frame);
          return;
        case "stop":
        case "requestInterruptNow":
          acknowledge(viewer, frame.kind, frame.clientActionId, null);
          stop();
          return;
        case "deleteMessageSuffix":
        case "editUserMessage":
          cut(viewer, frame);
          return;
        case "approvalDecision":
        case "fileEditApprovalDecision":
          decide(viewer, frame);
          return;
        case "interviewAnswer":
        case "interviewError":
          reply(viewer, frame);
          return;
        case "requestAnswer":
        case "requestDecide":
        case "requestProvideSecret":
        case "requestSecretSaved":
          settle(viewer, frame);
          return;
        case "queueCancel":
        case "queueEdit":
        case "queueReorder":
        case "queueSteerNow":
          arrange(viewer, frame);
          return;
        case "queueSettingsUpdate":
        case "queueSettingsRestamp":
        case "activePermissionModeUpdate":
        case "activeProfileUpdate":
          acknowledge(viewer, frame.kind, frame.clientActionId, null);
          return;
        default: {
          const action = chatActionSchema.safeParse(frame.kind);
          if (action.success && "clientActionId" in frame)
            acknowledge(
              viewer,
              action.data,
              frame.clientActionId,
              "The sample can’t do this.",
            );
        }
      }
    },
    locate(target) {
      const ordinal = locateTranscriptRowOrdinal(
        { rows: indexed().rows, messages: held() },
        target,
      );
      return ordinal === null
        ? { found: false }
        : { found: true, epoch, ordinal };
    },
    dispose() {
      running?.cancel();
      running = null;
      waiting = [];
      viewers.clear();
      stopShells();
    },
  };
}

function userOf(message: Message): Extract<Message, { role: "user" }> {
  if (message.role !== "user") throw new Error("Not a person's message.");
  return message;
}

function queuedItem(
  { messageId, message, sender }: UserMessage,
  { settings, accountContext }: Pick<SendFrame, "settings" | "accountContext">,
): QueuedItem {
  const at = Date.now();
  return {
    kind: "prompt",
    queueItemId: `queued-${messageId}`,
    messageId,
    message,
    sender,
    settings,
    accountContext,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    sentFromHostId: null,
    createdAt: at,
    updatedAt: at,
  };
}

function withContent(item: QueuedItem, content: JsonContent): QueuedItem {
  return item.kind === "prompt" && item.message.kind === "user"
    ? {
        ...item,
        message: { ...item.message, content },
        updatedAt: Date.now(),
      }
    : item;
}
