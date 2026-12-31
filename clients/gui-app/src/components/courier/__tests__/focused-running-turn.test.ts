import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  RETRY_IN_PROGRESS_ERROR_CODE,
  RETRY_RECOVERED_ERROR_CODE,
} from "@traycer/protocol/host/agent/gui/retry-feedback";
import { chatActiveTurnSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { UNCHECKED_COMMAND_NOTICE_PREFIX } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import {
  settledFocusedPart,
  settledFocusedRows,
} from "@traycer/protocol/persistence/chat-transcript/focused-parts";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { buildPinnedTodoRenderState } from "@/components/chat/chat-pinned-todos";
import { activeTurnChangeRows } from "@/lib/chat/accumulated-change-rows";
import { courierBotDoing } from "@/components/courier/courier-bot-doing";
import {
  courierExchangeOf,
  NO_EXCHANGE_PEERS,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import {
  courierLiftedSendCard,
  courierSegmentQuote,
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";

import {
  drawnView,
  FOCUSED_FIXTURES,
  PEER_SETS,
} from "./support/focused-turn-fixtures";

/**
 * Whether a running turn whose closed parts are sent shortened draws what the
 * whole turn draws: the rows, the working line, the pinned to-do list, the
 * changed files and the reactions, on every prefix of a timeline and every cut of it into parts.
 */

type AssistantRecord = Extract<Message, { readonly role: "assistant" }>;
type UserRecord = Extract<Message, { readonly role: "user" }>;
type Raw = Record<string, unknown>;
type Harness = "claude" | "codex";

type Step =
  | { readonly kind: "add"; readonly block: Raw }
  | { readonly kind: "update"; readonly id: string; readonly patch: Raw }
  | { readonly kind: "event"; readonly event: ChatEvent };

interface Timeline {
  readonly name: string;
  /** Nothing in it waits, so every closed part must settle and drop blocks. */
  readonly settlesAll: boolean;
  readonly harness: Harness;
  readonly steps: readonly Step[];
  readonly users: readonly Message[];
  readonly events: readonly ChatEvent[];
}

const TURN_ID = "t-1";
const PRIVATE_STEPS = "30 private steps and messages to the person";
const PEER_ID = "agent-2";
const OPENING_ID = "m-user-0";
const PEERS: CourierExchangePeers = new Map([[PEER_ID, PEER_ID]]);

const PERSON = { type: "user", userId: "u-1" };

function agent(agentId: string, harnessId: Harness): Raw {
  return {
    type: "agent",
    harnessId,
    agentId,
    displayName: "Bot",
    reply: { expectsReply: false },
    inReplyTo: null,
  };
}

const DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

function userRecord(
  messageId: string,
  sender: "person" | "agent" | "system",
  timestamp: number,
): Message {
  const agentId = sender === "system" ? "traycer:system" : PEER_ID;
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: sender === "person" ? PERSON : agent(agentId, "claude"),
    message:
      sender === "person"
        ? { kind: "user", content: DOC }
        : {
            kind: "agent",
            content: DOC,
            fromAgentId: agentId,
            senderTitle: null,
            senderHarnessId: null,
            reply: { expectsReply: false },
          },
    timestamp,
    sessionAnchor: null,
  });
}

function event(type: string, timestamp: number, extra: Raw): ChatEvent {
  return chatEventSchema.parse({
    eventId: `e-${type}-${String(timestamp)}`,
    type,
    timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: TURN_ID,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Timeline writer
// ---------------------------------------------------------------------------

class Writer {
  private readonly steps: Step[] = [];
  private readonly users: Message[] = [];
  private readonly events: ChatEvent[] = [];
  private clock = 100;
  private seq = 0;

  now(): number {
    this.clock += 10;
    return this.clock;
  }

  id(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${String(this.seq)}`;
  }

  add(type: string, blockId: string, extra: Raw): string {
    const timestamp = this.now();
    this.steps.push({
      kind: "add",
      block: { blockId, type, status: "completed", timestamp, ...extra },
    });
    return blockId;
  }

  update(id: string, patch: Raw): void {
    this.steps.push({ kind: "update", id, patch });
  }

  liveEvent(value: ChatEvent): void {
    this.steps.push({ kind: "event", event: value });
  }

  earlierEvent(value: ChatEvent): void {
    this.events.push(value);
  }

  text(extra: Raw): string {
    return this.add("text", this.id("txt"), {
      text: "PRIVATE-prose",
      providerNotice: null,
      ...extra,
    });
  }

  reasoning(): string {
    return this.add("reasoning", this.id("rsn"), {
      content: "PRIVATE-thinking",
    });
  }

  tool(extra: Raw): string {
    return this.add("tool_call", this.id("tool"), {
      toolName: "Read",
      error: null,
      inputSummary: "PRIVATE-summary",
      ...extra,
    });
  }

  privateSteps(count: number): void {
    for (let index = 0; index < count; index += 1) {
      if (index % 3 === 0) this.reasoning();
      else if (index % 3 === 1) this.text({});
      else this.tool({});
    }
  }

  send(receiverAgentId: string, extra: Raw): string {
    return this.add("tool_call", this.id("send"), {
      toolName: "traycer_send_message",
      error: null,
      agentMessageSend: {
        receiverAgentId,
        message: "hello there",
        responseId: null,
        expectReply: false,
      },
      ...extra,
    });
  }

  steer(sender: "person" | "agent" | "system" | "missing" | "nobody"): void {
    const messageId = this.id("m-steer");
    const from =
      sender === "missing" || sender === "nobody" ? "person" : sender;
    if (sender !== "missing") {
      this.users.push(userRecord(messageId, from, this.clock + 5));
    }
    let blockSender: Raw | null = from === "person" ? PERSON : null;
    if (from === "agent") blockSender = agent(PEER_ID, "claude");
    if (from === "system") blockSender = agent("traycer:system", "claude");
    this.add("steer", this.id("steer"), {
      queueItemId: this.id("q"),
      messageId,
      content: DOC,
      mode: "safe_point",
      sender: sender === "nobody" ? null : blockSender,
    });
  }

  subagent(extra: Raw): string {
    return this.add("subagent", this.id("sub"), {
      name: "helper",
      task: "PRIVATE-task",
      progressUpdates: [],
      result: null,
      spawnToolCallId: null,
      ...extra,
    });
  }

  task(
    toolName: "TaskCreate" | "TaskUpdate",
    taskId: string,
    action: "create" | "update" | "complete",
    status: "pending" | "in_progress" | "completed",
  ): string {
    return this.tool({
      toolName,
      taskTodoItems: [
        {
          id: taskId,
          text: action === "create" ? `task ${taskId}` : null,
          status,
          priority: null,
          activeForm: null,
          action,
        },
      ],
    });
  }

  todo(id: string, texts: readonly string[]): string {
    return this.add("todo", id, {
      items: texts.map((text, index) => ({
        id: `${id}-${String(index)}`,
        text,
        status: "pending",
        priority: null,
        activeForm: null,
      })),
    });
  }

  fileChange(id: string, request: Raw | null, extra: Raw): string {
    return this.add("file_change", id, {
      filePath: "a.ts",
      operation: "edit",
      diffSource: "none",
      reason: "snapshot",
      request,
      ...extra,
    });
  }

  command(extra: Raw): string {
    return this.add("command", this.id("cmd"), {
      command: "PRIVATE-command",
      cwd: null,
      exitCode: 0,
      ...extra,
    });
  }

  /** A finished edit of one file, from one content hash to another. */
  edit(
    filePath: string,
    hashes: { readonly before: string | null; readonly after: string | null },
    extra: Raw,
  ): string {
    return this.fileChange(this.id("fc"), null, {
      filePath,
      diffSource: "snapshot",
      beforeHash: hashes.before,
      afterHash: hashes.after,
      additions: 3,
      deletions: 1,
      ...extra,
    });
  }

  done(name: string, harness: Harness): Timeline {
    return {
      name,
      settlesAll: false,
      harness,
      steps: this.steps,
      users: this.users,
      events: this.events,
    };
  }
}

function writeTimeline(
  name: string,
  harness: Harness,
  body: (w: Writer) => void,
): Timeline {
  const writer = new Writer();
  body(writer);
  return writer.done(name, harness);
}

/** Marks a timeline none of whose parts may be held back. */
function settlingAll(timeline: Timeline): Timeline {
  return { ...timeline, settlesAll: true };
}

const PERMISSION = {
  requestId: "req-perm",
  input: null,
  secret: null,
  settlement: null,
};

const QUESTION = {
  requestId: "req-q",
  input: { title: "Question", fields: [] },
  secret: null,
  settlement: null,
};

const ARTIFACT = {
  artifactId: "art-1",
  title: "Report",
  manifest: { files: {}, capturedAt: 10 },
  originChatId: "chat-1",
};

function notice(noticeKind: string, receipt: Raw | null): Raw {
  return {
    harnessId: "claude",
    noticeKind,
    tone: "warning",
    title: "Notice",
    message: null,
    details: [],
    metadata: null,
    receipt,
  };
}

function artifactOperation(
  w: Writer,
  id: string,
  shape: {
    readonly operation: "create" | "update" | "delete";
    readonly kind: "html" | "spec" | "canvas";
  },
  extra: Raw,
): void {
  w.add("artifact_operation", id, {
    ...shape,
    artifactId: `${shape.kind}-doc`,
    title: "Doc",
    beforeHash: null,
    afterHash: null,
    ...extra,
  });
}

type Filler = "text" | "reasoning" | "command" | "mix";

/**
 * A card that arrives in a later part, timed inside a run of private blocks an
 * earlier part holds between two sends.
 */
function lateCardTimeline(shape: {
  readonly filler: Filler;
  readonly place: "run start" | "mid run" | "run end";
  readonly kind: "html" | "canvas";
}): Timeline {
  const name = `a late ${shape.kind} card at the ${shape.place} of ${shape.filler}`;
  return writeTimeline(name, "claude", (w) => {
    const filler = (index: number): void => {
      const kinds = ["text", "reasoning", "command"] as const;
      const kind = shape.filler === "mix" ? kinds[index % 3] : shape.filler;
      if (kind === "text") w.text({});
      else if (kind === "reasoning") w.reasoning();
      else w.command({});
    };
    w.send("person", {});
    const times = { "run start": w.now(), "mid run": 0, "run end": 0 };
    filler(0);
    filler(1);
    times["mid run"] = w.now();
    filler(2);
    times["run end"] = w.now();
    w.send("person", {});
    w.privateSteps(1);
    artifactOperation(
      w,
      "late",
      { operation: "create", kind: shape.kind },
      { timestamp: times[shape.place] },
    );
    w.privateSteps(1);
  });
}

/** Two cards of a later part, the second from before all an earlier part holds. */
function lateCardPairTimeline(
  name: string,
  earlier: (w: Writer, between: () => void) => void,
): Timeline {
  return writeTimeline(`two late cards around ${name}`, "claude", (w) => {
    const first = w.now();
    let second = 0;
    earlier(w, () => {
      second = w.now();
    });
    [second, first].forEach((timestamp, index) => {
      w.privateSteps(1);
      artifactOperation(
        w,
        `late-${String(index)}`,
        { operation: "create", kind: "html" },
        { timestamp, artifactId: `late-doc-${String(index)}` },
      );
    });
  });
}

function lateCardTimelines(): readonly Timeline[] {
  const fillers = ["text", "reasoning", "command", "mix"] as const;
  return [
    lateCardPairTimeline("two texts", (w, between) => {
      w.text({});
      between();
      w.text({});
    }),
    lateCardPairTimeline("a step and a text", (w, between) => {
      w.command({});
      between();
      w.text({});
    }),
    ...fillers.flatMap((filler) =>
      (["run start", "mid run", "run end"] as const).map((place) =>
        lateCardTimeline({ filler, place, kind: "html" }),
      ),
    ),
    lateCardTimeline({
      filler: "mix",
      place: "mid run",
      kind: "canvas",
    }),
  ];
}

const HAND_TIMELINES: readonly Timeline[] = [
  settlingAll(
    writeTimeline(PRIVATE_STEPS, "claude", (w) => {
      w.privateSteps(10);
      w.send("person", {});
      w.privateSteps(10);
      w.send("person", {});
      w.privateSteps(10);
      w.send("person", {});
      w.reasoning();
    }),
  ),
  settlingAll(
    writeTimeline("steers from every kind of sender", "claude", (w) => {
      for (const sender of [
        "person",
        "agent",
        "system",
        "missing",
        "nobody",
      ] as const) {
        w.privateSteps(3);
        w.steer(sender);
      }
      w.privateSteps(3);
      w.send("person", {});
    }),
  ),
  writeTimeline("a command still running in an early part", "claude", (w) => {
    const command = w.add("command", w.id("cmd"), {
      status: "streaming",
      command: "PRIVATE-command",
      cwd: null,
      exitCode: null,
      backgroundTask: true,
    });
    w.privateSteps(6);
    w.send("person", {});
    w.privateSteps(3);
    w.update(command, { status: "completed", exitCode: 0 });
    w.privateSteps(2);
  }),
  writeTimeline("a running subagent with late children", "claude", (w) => {
    const card = w.subagent({ status: "streaming" });
    w.tool({ parentBlockId: card });
    w.privateSteps(3);
    w.tool({ parentBlockId: card });
    w.send("person", { parentBlockId: card });
    w.steer("person");
    w.tool({ parentBlockId: card });
    w.send("person", { parentBlockId: card });
    w.privateSteps(2);
    w.update(card, { status: "completed", result: "PRIVATE-result" });
  }),
  writeTimeline(
    "a finished subagent whose later child sends",
    "claude",
    (w) => {
      const card = w.subagent({});
      w.privateSteps(4);
      w.send("person", { parentBlockId: card });
      w.privateSteps(3);
    },
  ),
  settlingAll(
    writeTimeline("tasks created across parts", "claude", (w) => {
      w.task("TaskCreate", "a", "create", "pending");
      w.task("TaskCreate", "b", "create", "pending");
      w.privateSteps(2);
      w.task("TaskCreate", "c", "create", "pending");
      w.privateSteps(2);
      w.task("TaskUpdate", "a", "update", "in_progress");
      w.task("TaskUpdate", "a", "complete", "completed");
      w.task("TaskUpdate", "c", "update", "in_progress");
      w.privateSteps(2);
    }),
  ),
  settlingAll(
    writeTimeline("a todo block replaced, cleared and set", "claude", (w) => {
      const list = w.todo("todo-a", ["one"]);
      w.privateSteps(2);
      w.todo("todo-b", ["two", "three"]);
      w.update(list, { status: "completed" });
      w.privateSteps(2);
      w.todo("todo-c", []);
      w.privateSteps(2);
      w.todo("todo-d", ["four"]);
      w.privateSteps(2);
    }),
  ),
  settlingAll(
    writeTimeline("tasks and todos across a steer", "claude", (w) => {
      w.task("TaskCreate", "a", "create", "pending");
      w.todo("todo-a", ["one"]);
      w.steer("person");
      w.task("TaskUpdate", "a", "update", "in_progress");
      w.privateSteps(6);
      w.task("TaskCreate", "b", "create", "pending");
      w.steer("agent");
      w.todo("todo-b", []);
      w.task("TaskUpdate", "b", "complete", "completed");
      w.privateSteps(2);
    }),
  ),
  writeTimeline("a question and an approval", "claude", (w) => {
    w.privateSteps(2);
    const question = w.add("interview", w.id("iv"), {
      status: "streaming",
      toolName: null,
      title: null,
      description: null,
      questions: [],
      answers: [],
      error: null,
      outcome: null,
      metadata: null,
    });
    w.privateSteps(2);
    w.update(question, { status: "completed", outcome: "answered" });
    const approval = w.add("approval", w.id("ap"), {
      status: "streaming",
      toolName: "Bash",
      description: null,
      decision: null,
    });
    w.privateSteps(2);
    w.update(approval, {
      status: "completed",
      decision: { approved: true, reason: null },
    });
    w.privateSteps(2);
  }),
  writeTimeline("a request raised by a tool call", "claude", (w) => {
    const ask = w.tool({ toolName: "Ask", request: QUESTION });
    w.privateSteps(3);
    w.update(ask, {
      request: {
        ...QUESTION,
        settlement: {
          outcome: "answered",
          at: 500,
          by: "owner",
          answers: [],
          note: null,
        },
      },
    });
    w.privateSteps(3);
  }),
  writeTimeline("errors and notices", "claude", (w) => {
    w.privateSteps(2);
    w.add("error", w.id("err"), {
      message: "first",
      recoverable: true,
      code: null,
      failure: null,
    });
    w.privateSteps(2);
    w.add("error", w.id("err"), {
      message: "second",
      recoverable: true,
      code: null,
      failure: { reason: "rate_limit" },
    });
    w.privateSteps(2);
    w.text({
      text: "",
      providerNotice: notice("fallback_settled", {
        causeLabel: "Rate limited",
        steps: [],
      }),
    });
    w.text({
      text: "",
      blockId: `${UNCHECKED_COMMAND_NOTICE_PREFIX}1`,
      providerNotice: notice("harness_message", null),
    });
    w.privateSteps(2);
  }),
  writeTimeline("a codex retry notice", "codex", (w) => {
    w.privateSteps(2);
    const retry = w.add("error", w.id("retry"), {
      message: "Reconnecting 1/3",
      recoverable: true,
      code: RETRY_IN_PROGRESS_ERROR_CODE,
      failure: null,
    });
    w.update(retry, { code: RETRY_RECOVERED_ERROR_CODE });
    w.privateSteps(3);
    w.send("person", {});
  }),
  writeTimeline("sends to a bot", "claude", (w) => {
    w.send(PEER_ID, {});
    w.privateSteps(1);
    w.send(PEER_ID, { status: "errored", error: "refused" });
    w.privateSteps(1);
    w.send(PEER_ID, { status: "interrupted" });
    const queued = w.send(PEER_ID, {
      agentMessageDelivery: {
        targetHostId: "host-2",
        eventId: "ev-1",
        state: "queued",
      },
    });
    w.privateSteps(2);
    const open = w.send(PEER_ID, { status: "streaming" });
    w.privateSteps(2);
    w.update(open, { status: "completed" });
    w.update(queued, {
      agentMessageDelivery: {
        targetHostId: "host-2",
        eventId: "ev-1",
        state: "failed",
      },
    });
    w.privateSteps(1);
  }),
  writeTimeline("an HTML card arriving late", "claude", (w) => {
    w.privateSteps(2);
    const write = w.tool({ toolName: "WriteArtifact", artifact: ARTIFACT });
    const writtenAt = w.now();
    w.send("person", {});
    w.privateSteps(2);
    artifactOperation(
      w,
      "art-card",
      { operation: "create", kind: "html" },
      { timestamp: writtenAt - 1 },
    );
    w.update(write, { status: "completed" });
    w.privateSteps(2);
  }),
  writeTimeline("a late card written during the first call", "claude", (w) => {
    const startedAt = w.now();
    const writtenAt = w.now();
    w.tool({ startedAt });
    w.send("person", {});
    w.privateSteps(1);
    artifactOperation(
      w,
      "art-card",
      { operation: "create", kind: "html" },
      { timestamp: writtenAt },
    );
    w.reasoning();
  }),
  writeTimeline(
    "a card that ends before the call that spawned it",
    "claude",
    (w) => {
      const spawn = w.tool({ toolName: "Agent", status: "streaming" });
      w.privateSteps(1);
      w.subagent({ spawnToolCallId: spawn });
      w.privateSteps(2);
      w.update(spawn, { status: "completed" });
      w.privateSteps(1);
    },
  ),
  settlingAll(
    writeTimeline("plain documents", "claude", (w) => {
      artifactOperation(w, "doc-1", { operation: "create", kind: "spec" }, {});
      w.privateSteps(6);
      artifactOperation(w, "doc-2", { operation: "update", kind: "spec" }, {});
      w.send("person", {});
      artifactOperation(w, "doc-3", { operation: "delete", kind: "spec" }, {});
      w.privateSteps(2);
    }),
  ),
  ...[true, false].map((asking) => {
    const timeline = writeTimeline(
      `three edits under one approval (asking: ${String(asking)})`,
      "claude",
      (w) => {
        w.privateSteps(2);
        w.fileChange("ap-9:file-change:0", asking ? PERMISSION : null, {});
        w.fileChange("ap-9:file-change:1", null, {});
        w.fileChange("ap-9:file-change:2", null, {});
        w.privateSteps(2);
        const edit = w.tool({ toolName: "Edit" });
        w.fileChange(`${edit}:file-change:0`, null, {});
        w.privateSteps(2);
      },
    );
    // An open request is waiting.
    return asking ? timeline : settlingAll(timeline);
  }),
  writeTimeline("reactions, a recovery reply and a resume", "claude", (w) => {
    w.add("autonomous_resume", w.id("resume"), {
      deliveryPlacement: "turn_start",
      triggers: [],
    });
    w.privateSteps(2);
    w.tool({
      toolName: "traycer_react",
      personReaction: { messageId: OPENING_ID, emoji: "\u{1F44D}" },
    });
    w.privateSteps(2);
    const card = w.subagent({});
    w.tool({
      toolName: "traycer_react",
      parentBlockId: card,
      personReaction: { messageId: OPENING_ID, emoji: "\u{2764}\u{FE0F}" },
    });
    w.text({ externalReply: { sendId: "s-1", status: "posted" } });
    w.privateSteps(2);
    w.send("person", {});
  }),
  writeTimeline("changed files", "claude", (w) => {
    w.edit("same.ts", { before: "h1", after: "h2" }, {});
    w.privateSteps(2);
    w.edit("same.ts", { before: "h2", after: "h3" }, {});
    const card = w.subagent({});
    w.edit(
      "under-card.ts",
      { before: "h1", after: "h2" },
      {
        parentBlockId: card,
      },
    );
    w.edit("denied.ts", { before: "h1", after: "h2" }, { reason: "denied" });
    w.privateSteps(2);
    w.edit("no-op.ts", { before: "h1", after: "h2" }, {});
    w.edit("made.ts", { before: null, after: "h1" }, { operation: "create" });
    w.privateSteps(2);
    w.edit("no-op.ts", { before: "h2", after: "h1" }, {});
    w.edit("made.ts", { before: "h1", after: null }, { operation: "delete" });
    w.privateSteps(2);
  }),
  ...(["allowedOnce", "denied"] as const).flatMap((outcome) =>
    [1, 2].map((siblings) =>
      settlingAll(
        writeTimeline(
          `one approval, ${outcome}, ${String(siblings)} sibling edits`,
          "claude",
          (w) => {
            const reason = outcome === "denied" ? "denied" : "snapshot";
            const row = (index: number, request: Raw | null): void => {
              w.fileChange(`ap-7:file-change:${String(index)}`, request, {
                filePath: `f${String(index)}.ts`,
                diffSource: "snapshot",
                beforeHash: "h1",
                afterHash: outcome === "denied" ? "h1" : "h2",
                additions: 2,
                deletions: 1,
                reason,
              });
            };
            w.privateSteps(6);
            row(0, {
              ...PERMISSION,
              settlement: {
                outcome,
                at: 500,
                by: "owner",
                answers: [],
                note: null,
              },
            });
            for (let index = 1; index <= siblings; index += 1) row(index, null);
            w.privateSteps(2);
          },
        ),
      ),
    ),
  ),
  settlingAll(
    writeTimeline("a task created in each part", "claude", (w) => {
      for (const id of ["a", "b", "c"]) {
        w.task("TaskCreate", id, "create", "pending");
        w.privateSteps(2);
      }
    }),
  ),
  settlingAll(
    writeTimeline("a list, an empty list, a task step", "claude", (w) => {
      w.todo("todo-a", ["one"]);
      w.privateSteps(1);
      w.todo("todo-b", []);
      w.privateSteps(1);
      w.task("TaskCreate", "a", "create", "pending");
      w.privateSteps(1);
      w.task("TaskUpdate", "old", "complete", "completed");
      w.privateSteps(1);
    }),
  ),
  settlingAll(
    writeTimeline("a steer between creates", "claude", (w) => {
      w.task("TaskCreate", "a", "create", "pending");
      w.privateSteps(6);
      w.steer("person");
      w.privateSteps(1);
      w.task("TaskCreate", "b", "create", "pending");
      w.privateSteps(1);
    }),
  ),
  ...lateCardTimelines(),
  writeTimeline("a card with children in two parts", "claude", (w) => {
    const card = w.subagent({ status: "streaming" });
    const children = (): void => {
      w.tool({ parentBlockId: card });
      w.send("person", { parentBlockId: card });
      w.send(PEER_ID, { parentBlockId: card });
      w.tool({
        toolName: "WriteArtifact",
        parentBlockId: card,
        artifact: ARTIFACT,
      });
    };
    children();
    w.update(card, { status: "completed", result: "PRIVATE-result" });
    w.privateSteps(2);
    children();
    w.privateSteps(1);
  }),
  writeTimeline("a running card with finished children", "claude", (w) => {
    const card = w.subagent({ status: "streaming" });
    w.privateSteps(2);
    w.tool({ parentBlockId: card });
    w.send("person", { parentBlockId: card });
    w.send(PEER_ID, { parentBlockId: card });
    w.edit("child.ts", { before: "h1", after: "h2" }, { parentBlockId: card });
    w.privateSteps(2);
  }),
  writeTimeline("a steer between a card and its children", "claude", (w) => {
    const card = w.subagent({});
    w.privateSteps(1);
    w.steer("person");
    w.tool({ parentBlockId: card });
    w.send("person", { parentBlockId: card });
    w.send(PEER_ID, { parentBlockId: card });
    w.tool({
      toolName: "WriteArtifact",
      parentBlockId: card,
      artifact: ARTIFACT,
    });
    w.privateSteps(2);
  }),
  ...[false, true].map((settles) =>
    settlingAll(
      writeTimeline(
        `a worktree setup card (${settles ? "creating then done" : "creating"})`,
        "claude",
        (w) => {
          const metadata = {
            workspacePath: "/repo",
            triggeringMessageId: OPENING_ID,
          };
          w.earlierEvent(event("setup.creating", 5, { metadata }));
          w.privateSteps(5);
          if (settles) {
            w.liveEvent(event("setup.succeeded", w.now(), { metadata }));
          }
          w.privateSteps(3);
        },
      ),
    ),
  ),
];

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

const GENERATED_COUNT = 10;
const GENERATED_ACTIONS = 14;

function makeRandom(seed: number): (maxExclusive: number) => number {
  let state = seed >>> 0;
  return (maxExclusive) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * maxExclusive);
  };
}

function generatedTimeline(seed: number): Timeline {
  const random = makeRandom(seed);
  return writeTimeline(`generated seed ${String(seed)}`, "claude", (w) => {
    const open: string[] = [];
    const cards: string[] = [];
    let tasks = 0;
    const actions: ReadonlyArray<() => void> = [
      () => w.privateSteps(1 + random(4)),
      () => w.privateSteps(3),
      () => void w.send("person", {}),
      () => void w.send(PEER_ID, {}),
      () => w.steer(random(2) === 0 ? "person" : "agent"),
      () => {
        open.push(w.tool({ status: "streaming" }));
      },
      () => {
        const id = open.shift();
        if (id !== undefined) w.update(id, { status: "completed" });
      },
      () => {
        cards.push(w.subagent({}));
      },
      () => {
        if (cards.length === 0) return;
        const parentBlockId = cards[random(cards.length)];
        if (random(3) === 0) w.send("person", { parentBlockId });
        else w.tool({ parentBlockId });
      },
      () => {
        tasks += 1;
        w.task("TaskCreate", `g${String(tasks)}`, "create", "pending");
      },
      () => {
        if (tasks === 0) return;
        const id = `g${String(1 + random(tasks))}`;
        w.task("TaskUpdate", id, "complete", "completed");
      },
      () => void w.todo(w.id("todo"), random(3) === 0 ? [] : ["x"]),
      () => {
        const hashes = ["h1", "h2", "h3"];
        const card =
          cards.length > 0 && random(3) === 0
            ? cards[random(cards.length)]
            : null;
        w.edit(
          `file-${String(random(3))}.ts`,
          { before: hashes[random(3)], after: hashes[random(3)] },
          {
            parentBlockId: card,
            reason: random(5) === 0 ? "denied" : "snapshot",
          },
        );
      },
      () => {
        const group = w.id("ap");
        const rows = 2 + random(2);
        for (let index = 0; index < rows; index += 1) {
          w.fileChange(
            `${group}:file-change:${String(index)}`,
            index === 0
              ? {
                  ...PERMISSION,
                  settlement: {
                    outcome: "allowedOnce",
                    at: 500,
                    by: "owner",
                    answers: [],
                    note: null,
                  },
                }
              : null,
            {},
          );
        }
      },
      () =>
        artifactOperation(
          w,
          w.id("card"),
          { operation: "create", kind: random(2) === 0 ? "html" : "canvas" },
          { timestamp: w.now() - 10 * random(8) - 5 },
        ),
      () => void w.command({}),
      () => {
        const card = w.subagent({ status: "streaming" });
        cards.push(card);
        open.push(card);
        w.send(PEER_ID, { parentBlockId: card });
        w.tool({
          toolName: "WriteArtifact",
          parentBlockId: card,
          artifact: ARTIFACT,
        });
      },
      () =>
        artifactOperation(
          w,
          w.id("doc"),
          { operation: "update", kind: "spec" },
          {
            timestamp: w.now() - 35,
          },
        ),
    ];
    for (let index = 0; index < GENERATED_ACTIONS; index += 1) {
      actions[random(actions.length)]();
    }
  });
}

const TIMELINES: readonly Timeline[] = [
  ...HAND_TIMELINES,
  ...Array.from({ length: GENERATED_COUNT }, (_, index) =>
    generatedTimeline(index + 1),
  ),
];

// ---------------------------------------------------------------------------
// Prefixes, parts and rendering
// ---------------------------------------------------------------------------

interface Prefix {
  readonly blocks: readonly Raw[];
  readonly events: readonly ChatEvent[];
  /** The ids this prefix's last step updated in place. */
  readonly updated: string | null;
}

function prefixesOf(timeline: Timeline): readonly Prefix[] {
  const blocks: Raw[] = [];
  const events: ChatEvent[] = [
    ...timeline.events,
    event("turn.started", 50, {}),
  ];
  return timeline.steps.map((step) => {
    if (step.kind === "add") blocks.push(step.block);
    if (step.kind === "event") events.push(step.event);
    if (step.kind === "update") {
      const at = blocks.findIndex((block) => block["blockId"] === step.id);
      if (at === -1) throw new Error(`no block ${step.id} in ${timeline.name}`);
      blocks[at] = { ...blocks[at], ...step.patch };
    }
    return {
      blocks: [...blocks],
      events: [...events],
      updated: step.kind === "update" ? step.id : null,
    };
  });
}

/** A way of cutting: the block indices a new part starts at. */
interface Cutting {
  readonly name: string;
  readonly borders: readonly number[];
}

function cuttingsOf(blockCount: number, seed: number): readonly Cutting[] {
  const all = Array.from({ length: blockCount - 1 }, (_, index) => index + 1);
  const random = makeRandom(seed);
  return [
    ...all.map((border) => ({
      name: `cut at ${String(border)}`,
      borders: [border],
    })),
    { name: "every block its own part", borders: all },
    ...[1, 2, 3].map((round) => ({
      name: `random cut ${String(round)}`,
      borders: all.filter(() => random(4) === 0),
    })),
  ];
}

function recordsOf(
  timeline: Timeline,
  blocks: readonly Raw[],
  borders: readonly number[],
): readonly AssistantRecord[] {
  const starts = [0, ...borders.filter((border) => border < blocks.length)];
  return starts.map((start, part) => {
    const own = blocks.slice(start, starts[part + 1] ?? blocks.length);
    const parsed = messageSchema.parse({
      role: "assistant",
      messageId: part === 0 ? "m-a" : `m-a:cont:${String(part + 1)}`,
      sender: agent("agent-1", timeline.harness),
      blocks: own,
      startedAt: 50,
      timestamp: Number(own[own.length - 1]?.["timestamp"] ?? 50),
      turnId: TURN_ID,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
    if (parsed.role !== "assistant") throw new Error("expected assistant");
    return parsed;
  });
}

function displayContext(): RenderedMessagesDisplayContext {
  // A fresh object each time: the renderer's turn caches hang off it.
  return {
    resolveUserSenderLabel: () => "You",
    resolveUserSenderAvatarUrl: () => null,
    resolveAgentSenderDisplay: () => ({
      senderLabel: "Assistant",
      providerLabel: "Provider",
      modelLabel: null,
    }),
    resolveAgentReasoningLabel: () => null,
    resolveAgentServiceTierLabel: () => null,
    contentBlocksPreview: () => "",
  };
}

const HOST_TODOS = [
  { name: "empty host list", todo: null, taskItems: [] },
  {
    name: "older host list",
    todo: {
      id: "old:task-todo",
      items: [
        {
          id: "old",
          text: "older task",
          status: "pending" as const,
          priority: null,
          activeForm: null,
        },
      ],
    },
    taskItems: [
      {
        id: "old",
        text: "older task",
        status: "pending" as const,
        priority: null,
        activeForm: null,
      },
    ],
  },
];

interface Drawn {
  /** What the chat shows, one string per thing compared. */
  readonly seen: Readonly<Record<string, string>>;
  readonly rowIds: ReadonlyArray<ReadonlySet<string>>;
}

function draw(
  timeline: Timeline,
  prefix: Prefix,
  records: readonly AssistantRecord[],
  phase: "running" | "ended",
): Drawn {
  const running = phase === "running";
  const activeTurnId = running ? TURN_ID : null;
  const input: RenderedMessagesInput = {
    messages: [
      userRecord(OPENING_ID, "person", 10),
      ...timeline.users,
      ...records,
    ],
    events: running
      ? [...prefix.events]
      : [...prefix.events, event("turn.completed", 1_000_000, {})],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: running
      ? chatActiveTurnSchema.parse({
          turnId: TURN_ID,
          status: "running",
          harnessId: timeline.harness,
          model: "model-1",
          userMessageId: OPENING_ID,
          startedAt: 50,
          updatedAt: 50,
        })
      : null,
    runStatus: running ? "running" : "idle",
    setupCardWindows: [],
    epicId: "epic-1",
    ownerId: "chat-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  const context = displayContext();
  const { result, unmount } = renderHook(() =>
    useRenderedMessages(input, context),
  );
  const rendered = result.current;
  unmount();

  const seen: Record<string, string> = {};
  const rowIds = [NO_EXCHANGE_PEERS, PEERS].map((exchangePeers, at) => {
    const rows = projectCourierTranscript({
      exchangePeers,
      messages: rendered,
      judgingApprovalIds: new Set(),
    });
    seen[at === 0 ? "rows (no peer)" : "rows (bot peer)"] = JSON.stringify(
      rows.map((row) => ({
        id: row.id,
        runState: row.runState,
        exchange: courierExchangeOf(row),
        documents: courierDocumentsOf(row),
        segments: row.segments.map((segment) => ({
          id: segment.id,
          kind: segment.kind,
          time: courierSegmentTime(segment),
          lifted: courierLiftedSendCard(segment),
          quote: courierSegmentQuote(segment),
          exchange: courierExchangeOf(segment),
          documents: courierDocumentsOf(segment),
          markdown: segment.kind === "text" ? segment.markdown : null,
        })),
      })),
    );
    return new Set(rows.map((row) => row.id));
  });
  if (running) {
    seen["status"] = courierBotDoing(rendered, TURN_ID, () => "agent");
  } else {
    seen["to-dos (read off the rows)"] = JSON.stringify(
      buildPinnedTodoRenderState(rendered, { kind: "derive" }).todo,
    );
  }
  seen["changed files"] = JSON.stringify(
    activeTurnChangeRows(rendered, activeTurnId),
  );
  for (const host of HOST_TODOS) {
    seen[`to-dos (${host.name})`] = JSON.stringify(
      buildPinnedTodoRenderState(rendered, {
        kind: "host",
        todo: host.todo,
        taskItems: host.taskItems,
        activeTurnId,
      }).todo,
    );
  }
  seen["reactions"] = JSON.stringify(
    pairCourierReactions(rendered),
    (_key, value: unknown) => (value instanceof Map ? [...value] : value),
  );
  return { seen, rowIds };
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

interface Failure {
  readonly size: number;
  readonly report: string;
}

/** The smallest failing chat of each kind of failure. */
type Failures = Map<string, Failure>;

function note(failures: Failures, kind: string, failure: Failure): void {
  const held = failures.get(kind);
  if (held === undefined || failure.size < held.size) {
    failures.set(kind, failure);
  }
}

function describeParts(records: readonly AssistantRecord[]): string {
  return records
    .map((record) =>
      record.blocks
        .map((block) => `${block.blockId}(${block.type},${block.status})`)
        .join(" "),
    )
    .join("\n    | ");
}

function firstDifference(a: string, b: string): string {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  const from = Math.max(0, at - 120);
  return `\n    whole:  …${a.slice(from, at + 160)}\n    served: …${b.slice(from, at + 160)}`;
}

/** The blocks a row draws: its own, and those nested under them. */
function drawnBlocks(
  descriptor: TranscriptRowDescriptor,
  blocks: readonly Raw[],
): ReadonlySet<string> {
  if (descriptor.source.kind !== "assistant-slice") return new Set();
  const own = new Set<string>(descriptor.source.blockIds);
  for (const block of blocks) {
    const parent = block["parentBlockId"];
    if (typeof parent === "string" && own.has(parent)) {
      own.add(String(block["blockId"]));
    }
  }
  return own;
}

function answerText(
  focusedClass: string,
  exchangeAgentIds: readonly string[] | null,
): string {
  return JSON.stringify([focusedClass, exchangeAgentIds]);
}

type HeldRows = Map<
  string,
  { readonly answer: string; readonly blocks: ReadonlySet<string> }
>;

interface Chat {
  readonly timeline: Timeline;
  readonly prefix: Prefix;
  readonly records: readonly AssistantRecord[];
  readonly served: readonly AssistantRecord[];
  readonly settledIds: ReadonlySet<string>;
  readonly at: string;
  readonly size: number;
  readonly whole: Drawn;
}

/** A row once classed keeps its answer, and the answer matches what is drawn. */
function checkClasses(
  chat: Chat,
  run: {
    readonly held: HeldRows;
    readonly steeredUsers: ReadonlyMap<string, UserRecord>;
    readonly failures: Failures;
  },
): void {
  const { timeline, prefix, records, served, settledIds, at, size, whole } =
    chat;
  const { held, steeredUsers, failures } = run;
  const classes = settledFocusedRows({
    turnKey: TURN_ID,
    records: served,
    settledMessageIds: settledIds,
    steeredUsers,
  });
  for (const [rowId, row] of held) {
    const now = classes.get(rowId);
    const answer =
      now === undefined
        ? "gone"
        : answerText(now.focusedClass, now.exchangeAgentIds);
    if (answer !== row.answer) {
      note(failures, "class changed", {
        size,
        report: `${at}: row ${rowId} was ${row.answer}, now ${answer}\n    parts: ${describeParts(records)}`,
      });
    }
  }
  if (classes.size === 0) return;
  const descriptors = projectTranscriptRows({
    messages: [
      userRecord(OPENING_ID, "person", 10),
      ...timeline.users,
      ...records,
    ],
    events: prefix.events,
    activeTurnId: TURN_ID,
    chatId: "chat-1",
  });
  for (const [rowId, row] of classes) {
    const drawnIn = whole.rowIds.filter((ids) => ids.has(rowId)).length;
    if (
      (row.focusedClass === "none" && drawnIn > 0) ||
      (row.focusedClass === "drawn" && drawnIn < whole.rowIds.length)
    ) {
      note(failures, `class ${row.focusedClass} is wrong`, {
        size,
        report: `${at}: row ${rowId}\n    parts: ${describeParts(records)}`,
      });
    }
    const descriptor = descriptors.find((item) => item.rowId === rowId);
    held.set(rowId, {
      answer: answerText(row.focusedClass, row.exchangeAgentIds),
      blocks:
        descriptor === undefined
          ? new Set()
          : drawnBlocks(descriptor, prefix.blocks),
    });
  }
}

function compare(
  chat: {
    readonly at: string;
    readonly size: number;
    readonly records: readonly AssistantRecord[];
    readonly settledIds: ReadonlySet<string>;
  },
  whole: Drawn,
  served: Drawn,
  failures: Failures,
): void {
  for (const [what, value] of Object.entries(whole.seen)) {
    const other = served.seen[what];
    if (other === value) continue;
    note(failures, what, {
      size: chat.size,
      report: `${chat.at}\n    parts: ${describeParts(chat.records)}\n    settled: ${[...chat.settledIds].join(", ")}${firstDifference(value, other)}`,
    });
  }
}

/** A part's shortened record, or `null` for one that is sent whole. */
function servedPart(
  record: AssistantRecord,
  steeredUsers: ReadonlyMap<string, UserRecord>,
): AssistantRecord | null {
  const answer = settledFocusedPart({ record, steeredUsers });
  if (!answer.settled) return null;
  const parsed = messageSchema.parse({
    ...record,
    blocks: answer.copy.blocks,
  });
  if (parsed.role !== "assistant") throw new Error("expected assistant");
  return parsed;
}

/**
 * The turn once it has ended, with no active turn: with the closed parts still
 * served from their copies, and with the last part served from one too.
 */
function checkEnd(
  timeline: Timeline,
  prefix: Prefix,
  cutting: Cutting,
  run: {
    readonly steeredUsers: ReadonlyMap<string, UserRecord>;
    readonly failures: Failures;
  },
): void {
  const records = recordsOf(timeline, prefix.blocks, cutting.borders);
  const whole = draw(timeline, prefix, records, "ended");
  for (const reach of ["closed parts", "every part"] as const) {
    const settledIds = new Set<string>();
    const served = records.map((record, part) => {
      if (reach === "closed parts" && part === records.length - 1) {
        return record;
      }
      const copy = servedPart(record, run.steeredUsers);
      if (copy === null) return record;
      settledIds.add(record.messageId);
      return copy;
    });
    if (settledIds.size === 0) continue;
    const found: Failures = new Map();
    compare(
      {
        at: `${timeline.name}; ${cutting.name}; at the turn's end`,
        size: prefix.blocks.length * 100 + records.length,
        records,
        settledIds,
      },
      whole,
      draw(timeline, prefix, served, "ended"),
      found,
    );
    for (const [what, failure] of found) {
      note(run.failures, `end, ${reach} served: ${what}`, failure);
    }
  }
}

interface Parts {
  closed: number;
  settled: number;
  dropped: number;
}

/**
 * The classes the finished, unreduced turn is given, held against every class
 * a row was given while the turn ran.
 */
function checkFinalClasses(
  timeline: Timeline,
  prefix: Prefix,
  cutting: Cutting,
  run: { readonly held: HeldRows; readonly failures: Failures },
): void {
  if (run.held.size === 0) return;
  const records = recordsOf(timeline, prefix.blocks, cutting.borders);
  const messages = [
    userRecord(OPENING_ID, "person", 10),
    ...timeline.users,
    ...records,
  ];
  const events = [...prefix.events, event("turn.completed", 1_000_000, {})];
  const descriptors = projectTranscriptRows({
    messages,
    events,
    activeTurnId: null,
    chatId: "chat-1",
  });
  const final = focusedRowClasses(descriptors, messages, events, null);
  for (const [rowId, row] of run.held) {
    const at = descriptors.findIndex((item) => item.rowId === rowId);
    const answer =
      at === -1
        ? "gone"
        : answerText(final.classes[at], final.exchangeAgentIds[at]);
    if (answer === row.answer) continue;
    note(run.failures, "class differs at the turn's end", {
      size: prefix.blocks.length * 100 + records.length,
      report: `${timeline.name}; ${cutting.name}: row ${rowId} was ${row.answer}, at the end ${answer}\n    parts: ${describeParts(records)}`,
    });
  }
}

function checkTimeline(
  timeline: Timeline,
  seed: number,
  failures: Failures,
): Parts {
  const parts: Parts = { closed: 0, settled: 0, dropped: 0 };
  const prefixes = prefixesOf(timeline);
  const steeredUsers = new Map(
    timeline.users
      .filter((user): user is UserRecord => user.role === "user")
      .map((user) => [user.messageId, user] as const),
  );
  const blockCount = prefixes[prefixes.length - 1].blocks.length;
  for (const cutting of cuttingsOf(blockCount, seed)) {
    const held: HeldRows = new Map();
    prefixes.forEach((prefix, step) => {
      const updated = prefix.updated;
      if (updated !== null) {
        for (const [rowId, row] of held) {
          if (row.blocks.has(updated)) held.delete(rowId);
        }
      }
      const records = recordsOf(timeline, prefix.blocks, cutting.borders);
      // Nothing is closed, so there is nothing to shorten.
      if (records.length === 1) return;
      const settledIds = new Set<string>();
      const served = records.map((record, part) => {
        if (part === records.length - 1) return record;
        parts.closed += 1;
        const copy = servedPart(record, steeredUsers);
        if (copy === null) return record;
        parts.settled += 1;
        settledIds.add(record.messageId);
        parts.dropped += record.blocks.length - copy.blocks.length;
        return copy;
      });
      const at = `${timeline.name}; ${cutting.name}; after step ${String(step + 1)}`;
      const size = prefix.blocks.length * 100 + records.length;
      // Cuts that fall past this prefix give the same chat.
      const key = `${String(step)}:${String(records.length)}:${records
        .map((record) => record.blocks.length)
        .join(",")}`;
      const whole = drawOnce(timeline, prefix, records, `whole:${key}`);
      if (settledIds.size > 0) {
        compare(
          { at, size, records, settledIds },
          whole,
          drawOnce(timeline, prefix, served, `served:${key}`),
          failures,
        );
      }

      checkClasses(
        { timeline, prefix, records, served, settledIds, at, size, whole },
        { held, steeredUsers, failures },
      );
    });
    checkFinalClasses(timeline, prefixes[prefixes.length - 1], cutting, {
      held,
      failures,
    });
    checkEnd(timeline, prefixes[prefixes.length - 1], cutting, {
      steeredUsers,
      failures,
    });
  }
  drawnChats.clear();
  return parts;
}

const drawnChats = new Map<string, Drawn>();

function drawOnce(
  timeline: Timeline,
  prefix: Prefix,
  records: readonly AssistantRecord[],
  key: string,
): Drawn {
  const held = drawnChats.get(key);
  if (held !== undefined) return held;
  const drawn = draw(timeline, prefix, records, "running");
  drawnChats.set(key, drawn);
  return drawn;
}

describe("a running turn served with its settled parts shortened", () => {
  it.each(TIMELINES.map((timeline, index) => ({ timeline, index })))(
    "draws as the whole turn: $timeline.name",
    ({ timeline, index }) => {
      const failures: Failures = new Map();
      const parts = checkTimeline(timeline, index + 1, failures);
      const report = [...failures]
        .map(([kind, failure]) => `${kind}: ${failure.report}`)
        .join("\n\n");
      expect(report).toBe("");
      if (!timeline.settlesAll) return;
      expect(parts.settled).toBe(parts.closed);
      expect(parts.dropped).toBeGreaterThan(0);
    },
    60_000,
  );
});

describe("the cards of a settled part", () => {
  /** Every assistant record cut into parts of `size` blocks. */
  function cutInto(
    messages: readonly Message[],
    size: number,
  ): readonly Message[] {
    return messages.flatMap((message): readonly Message[] =>
      message.role === "assistant" && message.blocks.length > size
        ? Array.from(
            { length: Math.ceil(message.blocks.length / size) },
            (_, part) => ({
              ...message,
              messageId:
                part === 0
                  ? message.messageId
                  : `${message.messageId}:cont:${String(part + 1)}`,
              blocks: message.blocks.slice(part * size, (part + 1) * size),
            }),
          )
        : [message],
    );
  }

  it.each(FOCUSED_FIXTURES)("draw as the whole ones: $name", (fixture) => {
    const steeredUsers = new Map(
      fixture.messages.flatMap((message) =>
        message.role === "user" ? [[message.messageId, message] as const] : [],
      ),
    );
    for (const size of [1, 2, 3, 5]) {
      const whole = cutInto(fixture.messages, size);
      const served = whole.map((message) =>
        // A converted chat's old turns ended before the chat ran here.
        message.role === "assistant" &&
        (fixture.cut === null || message.timestamp >= fixture.cut)
          ? (servedPart(message, steeredUsers) ?? message)
          : message,
      );
      for (const { peers } of PEER_SETS) {
        const expected = drawnView(whole, fixture.events, peers, fixture.cut);
        const actual = drawnView(served, fixture.events, peers, fixture.cut);
        expect(actual.rows).toEqual(expected.rows);
        expect(actual.marks).toEqual(expected.marks);
      }
    }
  });
});

describe("a row of a running turn the app never loads", () => {
  it("leaves its to-dos and its edits to the turn's last row", () => {
    const timeline = writeTimeline("steered", "claude", (w) => {
      w.task("TaskCreate", "a", "create", "pending");
      w.task("TaskCreate", "b", "create", "pending");
      w.edit("before.ts", { before: "h1", after: "h2" }, {});
      w.steer("person");
      w.task("TaskCreate", "c", "create", "pending");
      w.edit("after.ts", { before: "h3", after: "h4" }, {});
    });
    const prefix = prefixesOf(timeline).at(-1);
    if (prefix === undefined) throw new Error("expected steps");
    const steeredUsers = new Map(
      timeline.users.flatMap((user) =>
        user.role === "user" ? [[user.messageId, user] as const] : [],
      ),
    );
    // The first part ends at the steer, the second is still open.
    const [closed, open] = recordsOf(timeline, prefix.blocks, [4]);
    const copy = servedPart(closed, steeredUsers);
    if (copy === null) throw new Error("expected a settled part");
    const classes = settledFocusedRows({
      turnKey: TURN_ID,
      records: [copy, open],
      settledMessageIds: new Set([copy.messageId]),
      steeredUsers,
    });
    expect(classes.get(`assistant:${TURN_ID}:part:0`)?.focusedClass).toBe(
      "none",
    );

    const messages = [...timeline.users, copy, open];
    const lastRow = projectTranscriptRows({
      messages,
      events: prefix.events,
      activeTurnId: TURN_ID,
      chatId: "chat-1",
    }).filter((row) => row.rowId === `assistant:${TURN_ID}:part:1`);
    const loaded = sliceTranscriptRange(
      lastRow,
      buildTranscriptRecordLookup(messages, prefix.events),
      { fromOrdinal: 0, toOrdinal: 0, maxBytes: 1024 * 1024 },
      null,
    ).messages.flatMap((message) =>
      message.role === "assistant" ? [message] : [],
    );

    const whole = draw(timeline, prefix, [closed, open], "running").seen;
    const seen = draw(timeline, prefix, loaded, "running").seen;
    expect(whole["changed files"]).toContain("before.ts");
    expect(seen["changed files"]).toBe(whole["changed files"]);
    for (const { name } of HOST_TODOS) {
      expect(seen[`to-dos (${name})`]).toBe(whole[`to-dos (${name})`]);
    }
  });
});
