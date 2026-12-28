import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeClientFrameSchema,
  chatSubscribeV170,
  chatSubscribeV171,
  chatSubscribeV172,
  chatSubscribeV173,
  chatSubscribeV174,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeV177,
  chatSubscribeV178,
  chatSubscribeV179,
  chatSubscribeV180,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatClientFrameForVersion,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { snapshotFrame } from "./chat-subscribe-frame-fixtures";

/**
 * `chat.subscribe@1.71`: a `send` may say its words were spoken on a call
 * (`spoken`), and a queued prompt carries the mark on the snapshot's queue and
 * on `queueChanged`. `1.70` and below know neither.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V146 = { major: 1, minor: 46 } as const;
const V170 = { major: 1, minor: 70 } as const;
const V171 = { major: 1, minor: 71 } as const;
const V172 = { major: 1, minor: 72 } as const;
const V173 = { major: 1, minor: 73 } as const;
const V174 = { major: 1, minor: 74 } as const;
const V175 = { major: 1, minor: 75 } as const;
const V176 = { major: 1, minor: 76 };
const V177 = { major: 1, minor: 77 };
const V178 = { major: 1, minor: 78 };

/** The line that brought the mark, and the ones above it, which keep it. */
const MARKED_LINES = [
  { name: "1.71", version: V171, contract: chatSubscribeV171 },
  { name: "1.72", version: V172, contract: chatSubscribeV172 },
  { name: "1.73", version: V173, contract: chatSubscribeV173 },
  { name: "1.74", version: V174, contract: chatSubscribeV174 },
  { name: "1.75", version: V175, contract: chatSubscribeV175 },
  { name: "1.76", version: V176, contract: chatSubscribeV176 },
  { name: "1.77", version: V177, contract: chatSubscribeV177 },
  { name: "1.78", version: V178, contract: chatSubscribeV178 },
  {
    name: "1.79",
    version: { major: 1, minor: 79 },
    contract: chatSubscribeV179,
  },
  {
    name: "1.80",
    version: { major: 1, minor: 80 },
    contract: chatSubscribeV180,
  },
];

const envelope = {
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
} as const;

const settings = {
  harnessId: "codex",
  model: "gpt-5.4",
  permissionMode: "supervised",
  reasoningEffort: "high",
  agentMode: "epic",
} as const;

const typedSend = {
  kind: "send",
  ...envelope,
  clientActionId: "action-1",
  messageId: "message-1",
  content: { type: "doc", content: [] },
  sender: { type: "user", userId: "user-1" },
  settings,
  accountContext: { type: "PERSONAL" },
  browserAnnotations: [],
} as const;

const spokenSend = { ...typedSend, spoken: true } as const;

const worktreeIntent = {
  entries: [
    {
      kind: "worktree",
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "polite-turtle",
        source: "main",
        carryUncommittedChanges: false,
        collision: "random",
        retryIdentity: "retry-1",
      },
      scripts: null,
    },
  ],
};

const typedItem = {
  kind: "prompt",
  queueItemId: "queue-1",
  messageId: "message-1",
  message: {
    kind: "user",
    content: { type: "doc", content: [] },
  },
  sender: { type: "user", userId: "user-1" },
  settings,
  accountContext: { type: "PERSONAL" },
  delivery: "next_turn",
  status: "pending",
  targetTurnId: null,
  steerRequest: null,
  fallbackReason: null,
  createdAt: 1,
  updatedAt: 1,
  worktreeIntent,
};

const spokenItem = { ...typedItem, spoken: true };

const recordSchema = z.record(z.string(), z.unknown());
const queueSchema = z.object({ items: z.array(recordSchema) });

function queueChangedFrame(
  item: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "queueChanged",
    ...envelope,
    queue: { status: "idle", items: [item] },
  };
}

/** The shared snapshot with what the live line requires, queueing `item`. */
function queuedSnapshotFrame(
  item: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  const base = snapshotFrame(undefined);
  return {
    ...base,
    snapshot: {
      ...recordSchema.parse(base.snapshot),
      tail: { fromOrdinal: 0, messages: [], events: [] },
      queue: { status: "idle", items: [item] },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: { value: { version: 1, state: "new" }, revision: 0 },
      environmentSecretsUsable: true,
    },
  };
}

/** The queue object of a server frame, on whichever carrier holds it. */
function queueOf(frame: unknown): unknown {
  const record = recordSchema.parse(frame);
  return record.kind === "snapshot"
    ? recordSchema.parse(record.snapshot).queue
    : record.queue;
}

function queuedItemOf(frame: unknown): Record<string, unknown> {
  return queueSchema.parse(queueOf(frame)).items[0];
}

const CARRIERS = [
  { carrier: "the snapshot's queue", frameOf: queuedSnapshotFrame },
  { carrier: "queueChanged", frameOf: queueChangedFrame },
];

describe("chat.subscribe@1.71: words spoken on a call", () => {
  it("is the registered line, over 1.70's open request", () => {
    expect(line.versions[71].contract).toBe(chatSubscribeV171);
    expect(chatSubscribeV171.openRequestSchema).toBe(
      chatSubscribeV170.openRequestSchema,
    );
  });

  it("reads a send's spoken mark, which 1.70 drops and false cannot say", () => {
    expect(chatSubscribeV171.clientFrameSchema.parse(spokenSend)).toMatchObject(
      { spoken: true },
    );

    const older = chatSubscribeV170.clientFrameSchema.parse(spokenSend);
    expect(older).not.toHaveProperty("spoken");
    expect(older).toEqual(chatSubscribeV170.clientFrameSchema.parse(typedSend));

    expect(
      chatSubscribeV171.clientFrameSchema.safeParse({
        ...typedSend,
        spoken: false,
      }).success,
    ).toBe(false);
  });

  it.each(MARKED_LINES)(
    "sends the mark unchanged to a $name host, which reads it",
    ({ version, contract }) => {
      const frame = chatSubscribeClientFrameSchema.parse(spokenSend);

      const sent = projectChatClientFrameForVersion(frame, version);

      expect(sent).toBe(frame);
      expect(contract.clientFrameSchema.parse(sent)).toMatchObject({
        spoken: true,
      });
    },
  );

  // A lower line's projection may strip other keys too (`null` also strips
  // newer run settings), so the expectation is the typed send's projection.
  it.each<{ name: string; version: SchemaVersion | null }>([
    { name: "1.70", version: V170 },
    { name: "1.17", version: { major: 1, minor: 17 } },
    { name: "no line", version: null },
  ])("strips the send's mark alone for $name", ({ version }) => {
    const marked = projectChatClientFrameForVersion(
      chatSubscribeClientFrameSchema.parse(spokenSend),
      version,
    );

    expect(marked).not.toHaveProperty("spoken");
    expect(marked).toEqual(
      projectChatClientFrameForVersion(
        chatSubscribeClientFrameSchema.parse(typedSend),
        version,
      ),
    );
  });

  it("leaves a typed send to 1.70 as the same object", () => {
    const frame = chatSubscribeClientFrameSchema.parse(typedSend);

    expect(projectChatClientFrameForVersion(frame, V170)).toBe(frame);
  });

  describe.each(CARRIERS)("a queued prompt on $carrier", ({ frameOf }) => {
    it.each(MARKED_LINES)(
      "keeps the mark through $name's schema",
      ({ contract }) => {
        const parsed = contract.serverFrameSchema.parse(frameOf(spokenItem));

        expect(queuedItemOf(parsed).spoken).toBe(true);
      },
    );

    it("loses only the mark through 1.70's schema", () => {
      const marked = queuedItemOf(
        chatSubscribeV170.serverFrameSchema.parse(frameOf(spokenItem)),
      );

      expect(marked).not.toHaveProperty("spoken");
      expect(marked).toEqual(
        queuedItemOf(
          chatSubscribeV170.serverFrameSchema.parse(frameOf(typedItem)),
        ),
      );
    });

    it.each(MARKED_LINES)("is projected with the mark for $name", (line) => {
      const projected = projectChatServerFrameForVersion(
        frameOf(spokenItem),
        line.version,
      );

      expect(queuedItemOf(projected)).toEqual(spokenItem);
    });

    it("is projected without the mark, keeping worktreeIntent, for 1.70", () => {
      const projected = projectChatServerFrameForVersion(
        frameOf(spokenItem),
        V170,
      );

      expect(queuedItemOf(projected)).toEqual(typedItem);
    });

    it("is projected without the mark or worktreeIntent for 1.46", () => {
      const item = queuedItemOf(
        projectChatServerFrameForVersion(frameOf(spokenItem), V146),
      );

      expect(item).not.toHaveProperty("spoken");
      expect(item).not.toHaveProperty("worktreeIntent");
    });

    it("keeps the same queue object for 1.70 when nothing is marked", () => {
      const frame = frameOf(typedItem);

      const projected = projectChatServerFrameForVersion(frame, V170);

      expect(queueOf(projected)).toBe(queueOf(frame));
    });
  });
});
