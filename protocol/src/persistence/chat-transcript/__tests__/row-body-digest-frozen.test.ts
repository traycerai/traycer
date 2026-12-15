import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { chatEventSchema } from "@traycer/protocol/persistence/epic/chat-events";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { transcriptRowBodyDigests } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { TRANSCRIPT_FOLD_STATE_VERSION } from "@traycer/protocol/persistence/chat-transcript/row-projection-fold-state";

/**
 * A row's stored body digest is a hash of the records AS THE DECODER RETURNS
 * THEM, so it moves whenever the decode of an old stored record moves: a field
 * a schema now defaults, a key it reorders, a block shape it normalizes. The
 * fold-state stamp is what makes a host throw away the digests of the build
 * that wrote them, so the two have to change together.
 *
 * The records below are frozen stored JSON, written the way older builds wrote
 * them (a tool call with no `sandbox`, a file change with no `request`, an
 * approval with no `request`, ...). They go through the production decoders and
 * the production digest. The stamp and the digests are pinned side by side:
 * a digest that changes without the stamp leaves stored rows that never
 * refresh.
 */

const AGENT = {
  type: "agent",
  harnessId: "claude",
  agentId: "agent-1",
  displayName: null,
  reply: { expectsReply: false },
  inReplyTo: null,
};

function base(blockId: string, type: string): Record<string, unknown> {
  return { blockId, status: "completed", timestamp: 3, type };
}

const FROZEN_BLOCKS: readonly Record<string, unknown>[] = [
  { ...base("b-text", "text"), text: "words", providerNotice: null },
  { ...base("b-reasoning", "reasoning"), content: "thinking" },
  // Written before `sandbox`, `request`, `feedbackDraft` and the other stamps.
  { ...base("b-tool", "tool_call"), toolName: "Read", error: null },
  // Stamps written before `slack` and `targetHostOffline` existed.
  {
    ...base("b-tool-stamped", "tool_call"),
    toolName: "traycer_send_message",
    error: null,
    agentMessageDelivery: {
      targetHostId: "host-2",
      eventId: "ev-1",
      state: "queued",
    },
    botSendReceipt: {
      conversationId: "conv-1",
      messageId: "msg-1",
      requestId: null,
      kind: "reply",
    },
    artifact: {
      artifactId: "art-1",
      title: "Page",
      manifest: { files: {}, capturedAt: 1 },
      originChatId: "chat-1",
    },
    mcpApp: {
      server: "srv",
      tool: "tool",
      resourceUri: "ui://app",
      snapshot: { path: "files/mcp-apps/app.html", sha256: "a".repeat(64) },
      csp: null,
      permissions: [],
      prefersBorder: false,
      toolInput: {},
      toolResult: { content: [] },
      source: {
        originChatId: "chat-1",
        harnessId: "claude",
        nativeSessionId: "native-1",
        serverKey: "b".repeat(64),
      },
      modelContext: null,
    },
    feedbackDraft: {
      category: "suggestion",
      toolName: null,
      goal: "goal",
      observed: "observed",
      suggestion: null,
      suggestDiagnostics: false,
      state: "pending",
      decidedAt: null,
      failureReason: null,
    },
  },
  {
    ...base("b-file", "file_change"),
    filePath: "a.ts",
    operation: "edit",
    diffSource: "none",
    reason: "snapshot",
  },
  {
    ...base("b-command", "command"),
    command: "echo ok",
    cwd: null,
    exitCode: 0,
  },
  {
    ...base("b-subagent", "subagent"),
    name: "helper",
    task: "look into it",
    progressUpdates: [],
    result: null,
  },
  {
    ...base("b-approval", "approval"),
    toolName: "Bash",
    description: null,
    decision: null,
  },
  { ...base("b-todo", "todo"), items: [] },
  {
    ...base("b-plan", "plan"),
    planStatus: "ready",
    planId: "plan-1",
    harnessId: "claude",
    source: {
      harnessId: "claude",
      sessionId: null,
      turnId: null,
      kind: "agent",
    },
    title: null,
    summary: null,
    markdownPreview: "",
    fullContentRef: null,
    steps: [],
    actions: [],
    approvalId: null,
    supersededByPlanId: null,
    metadata: null,
  },
  {
    ...base("b-error", "error"),
    message: "boom",
    recoverable: true,
    code: null,
  },
  {
    ...base("b-compaction", "compaction"),
    trigger: "auto",
    preTokens: null,
    postTokens: null,
    durationMs: null,
    summary: null,
    error: null,
  },
  {
    ...base("b-resume", "autonomous_resume"),
    deliveryPlacement: null,
    // A trigger written before `conversationMessage`, `mcp`, `live` and the rest.
    triggers: [
      { kind: "command", title: "build", status: "completed", summary: "ok" },
    ],
    wakeTriggers: [],
  },
  {
    ...base("b-steer", "steer"),
    queueItemId: "q-1",
    messageId: "m-steered",
    content: { type: "doc" },
    mode: "safe_point",
    sender: null,
  },
  {
    ...base("b-interview", "interview"),
    toolName: null,
    title: null,
    description: null,
    questions: [],
    answers: [],
    error: null,
    metadata: null,
  },
  {
    ...base("b-artifact", "artifact_operation"),
    operation: "create",
    kind: "html",
    artifactId: "art-1",
    title: "Page",
    beforeHash: null,
    afterHash: null,
  },
  { ...base("b-tail", "text"), text: "after the steer", providerNotice: null },
];

const FROZEN_MESSAGES: readonly Record<string, unknown>[] = [
  {
    role: "user",
    messageId: "m-user",
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "doc" } },
    timestamp: 1,
    sessionAnchor: null,
  },
  {
    role: "assistant",
    messageId: "m-assistant",
    sender: AGENT,
    blocks: FROZEN_BLOCKS,
    startedAt: 2,
    timestamp: 20,
    turnId: "t-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    // Entries written before `width` and `height` existed.
    imageResolutions: [
      { source: "a.png", canonicalSource: "a.png", state: "blocked" },
      {
        source: "b.png",
        canonicalSource: "b.png",
        state: "resolved",
        attachmentHash: "c".repeat(64),
        mediaType: "image/png",
      },
    ],
  },
  {
    role: "user",
    messageId: "m-steered",
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "doc" } },
    timestamp: 4,
    sessionAnchor: null,
  },
];

function frozenEvent(
  eventId: string,
  type: string,
  timestamp: number,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    eventId,
    type,
    timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
    ...fields,
  };
}

const FROZEN_EVENTS: readonly Record<string, unknown>[] = [
  frozenEvent("e-started", "turn.started", 2, { turnId: "t-1" }),
  frozenEvent("e-completed", "turn.completed", 21, { turnId: "t-1" }),
  frozenEvent("e-stopped", "turn.stopped", 22, {
    turnId: "t-2",
    messageId: "m-user",
    message: "Stop requested by owner.",
  }),
  frozenEvent("e-fork", "chat.forked", 5, {
    metadata: { sourceChatId: "c", sourceHostId: "h" },
  }),
  frozenEvent("e-anchor", "send.failed", 6, {
    message: "could not send",
    metadata: { notificationAnchor: true },
  }),
  frozenEvent("e-imported", "chat.imported", 7, {
    metadata: {
      sourceProvider: "claude",
      nativeSessionId: "native-1",
      importedAt: 7,
      sourceCwd: "/repo",
    },
  }),
  frozenEvent("e-denial", "approval.denied", 8, {
    metadata: {
      autoJudge: { attendanceReason: "agent-created", rule: "r", reason: "x" },
    },
  }),
  frozenEvent("e-notice", "permission.blocked", 9, {
    message: "The judge is unavailable.",
    metadata: { autoJudge: "unavailable" },
  }),
  frozenEvent("e-setup-1", "setup.creating", 10, {
    metadata: { workspacePath: "/repo" },
  }),
  frozenEvent("e-setup-2", "setup.running", 11, {
    metadata: { workspacePath: "/repo" },
  }),
  frozenEvent("e-setup-3", "setup.succeeded", 12, {
    metadata: { workspacePath: "/repo" },
  }),
];

type FrozenEntry = {
  readonly digests: Readonly<Record<string, string>>;
  /** `recordByteLength` of every decoded record, which budgets a range. */
  readonly recordBytes: Readonly<Record<string, number>>;
};

/**
 * What the production decode, digest and record lengths answered for the
 * records above, per fold-state stamp. An entry is history: never edit one.
 * A change to the derivation adds the entry for the new stamp.
 */
const FROZEN_BY_VERSION: Readonly<Record<number, FrozenEntry>> = {
  4: {
    digests: {
      "assistant:t-1:part:0": "107in9x0z2j6xz",
      "assistant:t-1:part:1": "zfy9rv1iupeih",
      "assistant:t-2": "1yhbaz80dn01c4",
      "auto-judge-notice:e-notice": "e94oe20hiqc92",
      "auto-judge-unattended-denial:e-denial": "1sarmah1yf7pmb",
      "chat-event:e-anchor": "dd3t6h1mgqbep",
      "forked-chat-link:e-fork": "2suhra0nv7uam",
      "imported-chat-marker:e-imported": "15z7bxb1jnl5xp",
      "m-steered": "1gh20su1c6t4bu",
      "m-user": "tyinuz03mfmr7",
      "setup-card:chat-1:0:10": "17zlbgw1jj4icc",
    },
    recordBytes: {
      "m-user": 186,
      "m-assistant": 5476,
      "m-steered": 189,
      "e-started": 227,
      "e-completed": 232,
      "e-stopped": 254,
      "e-fork": 257,
      "e-anchor": 259,
      "e-imported": 315,
      "e-denial": 298,
      "e-notice": 277,
      "e-setup-1": 250,
      "e-setup-2": 249,
      "e-setup-3": 251,
    },
  },
};

/**
 * SHA-256 of `JSON.stringify(FROZEN_BY_VERSION)`, pinned apart from the map it
 * protects. Adding the entry for a new stamp changes it; editing an entry that
 * is already there should never be what changes it.
 */
const FROZEN_HISTORY_SHA256 =
  "f4b17c7f99e32ecbfb61d4fc1628002c76bd601faafa07b990b859bbd6261259";

function derivedEntry(): FrozenEntry {
  const messages = FROZEN_MESSAGES.map((record) => messageSchema.parse(record));
  const events = FROZEN_EVENTS.map((record) => chatEventSchema.parse(record));
  const rows = projectTranscriptRows({
    messages,
    events,
    activeTurnId: null,
    chatId: "chat-1",
  });
  return {
    digests: Object.fromEntries(
      transcriptRowBodyDigests(rows, { messages, events }),
    ),
    recordBytes: Object.fromEntries([
      ...messages.map((m) => [m.messageId, recordByteLength(m)] as const),
      ...events.map((e) => [e.eventId, recordByteLength(e)] as const),
    ]),
  };
}

describe("stored row digests against the fold-state stamp", () => {
  it("freezes the stamp, the row digests and the record lengths together", () => {
    expect(
      derivedEntry(),
      "A row body digest, a decoded record or its length changed. Bump " +
        "TRANSCRIPT_FOLD_STATE_VERSION in row-projection-fold-state.ts, so " +
        "hosts discard what an older build stored, then ADD an entry to " +
        "FROZEN_BY_VERSION keyed by the new stamp and refresh " +
        "FROZEN_HISTORY_SHA256. Never edit an older entry.",
    ).toEqual(FROZEN_BY_VERSION[TRANSCRIPT_FOLD_STATE_VERSION]);
  });

  it("keeps every earlier entry as it was frozen", () => {
    expect(
      createHash("sha256")
        .update(JSON.stringify(FROZEN_BY_VERSION))
        .digest("hex"),
      "An entry of FROZEN_BY_VERSION changed. Entries are history: add only " +
        "the entry for a new stamp, then refresh FROZEN_HISTORY_SHA256.",
    ).toBe(FROZEN_HISTORY_SHA256);
  });
});
