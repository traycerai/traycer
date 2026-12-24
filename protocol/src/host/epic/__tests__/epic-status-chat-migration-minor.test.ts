import { describe, expect, it } from "vitest";
import {
  EPIC_STATUS_ARTIFACT_SYNC_MINOR,
  EPIC_STATUS_CHAT_MIGRATION_MINOR,
  epicStatusFrameBelowArtifactPair,
  epicStatusFrameForNegotiatedMinor,
  epicStatusSubscribeServerFrameSchemaV12,
  epicStatusSubscribeServerFrameSchemaV13,
  epicStatusSubscribeServerFrameSchemaV14,
  epicStatusSubscribeV13,
} from "../status-subscribe";
import { epicRetryChatMigrationV10 } from "../lane-unaries";
import { hostStreamRpcRegistry } from "../../registry";
import { STATUS_SNAPSHOT_V13 as SNAPSHOT } from "./epic-status-snapshot-fixture";

const SNAPSHOT_V14 = { ...SNAPSHOT, artifactPair: "state1" } as const;

/**
 * `epic.status.subscribe@1.3`: the chat migration's `chatMigrationResult`
 * frame and the snapshot's `chatMigrationGeneration`, and Try again
 * (`epic.retryChatMigration@1.0`). A peer below `@1.3` gets neither.
 */

const RESULT = {
  kind: "chatMigrationResult",
  authorityEpoch: "epoch-1",
  generation: "generation-1",
  seq: 4,
  runId: 2,
  quiet: false,
  outcome: "could-not-finish",
  reason: "label-write-failed",
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [
    { ownerUserId: "user-1", chatId: "chat-1", reason: "no-evidence" },
  ],
  setAsideChatIds: [{ ownerUserId: "user-1", chatId: "chat-2" }],
  counts: { labelled: 3, unchecked: 1, setAside: 1, waiting: 0 },
  hasBinaryPayload: false,
} as const;

/** What the host restates after a snapshot when it holds no state at all. */
const EMPTY_RESULT = {
  ...RESULT,
  seq: 0,
  runId: 0,
  outcome: "done",
  reason: null,
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
} as const;

describe("epic.status.subscribe@1.3", () => {
  it("is installed at the floor the host gates the frame on", () => {
    const major = hostStreamRpcRegistry["epic.status.subscribe"][1];
    expect(major.versions[EPIC_STATUS_CHAT_MIGRATION_MINOR].contract).toBe(
      epicStatusSubscribeV13,
    );
  });

  it.each([
    ["a run's result", RESULT],
    ["the empty payload", EMPTY_RESULT],
    [
      "a run in progress",
      {
        ...EMPTY_RESULT,
        seq: 5,
        runId: 3,
        outcome: "updating",
        kindlessAreUpdating: true,
        chatCreateReadiness: "file-converting",
      },
    ],
  ])("parses %s", (_label, frame) => {
    expect(epicStatusSubscribeServerFrameSchemaV13.parse(frame)).toEqual(frame);
  });

  it.each(["team", "no-evidence", "unreachable"] as const)(
    "keeps the unchecked reason %s",
    (reason) => {
      const entry = { ownerUserId: "user-1", chatId: "chat-1", reason };
      expect(
        epicStatusSubscribeServerFrameSchemaV13.parse({
          ...RESULT,
          uncheckedChatIds: [entry],
        }),
      ).toHaveProperty("uncheckedChatIds", [entry]);
    },
  );

  it.each([
    ["an outcome off the list", { ...RESULT, outcome: "held" }],
    ["a reason off the list", { ...RESULT, reason: "still-blocked" }],
    [
      "a negative count",
      { ...RESULT, counts: { ...RESULT.counts, waiting: -1 } },
    ],
    [
      "a chat with no owner",
      {
        ...RESULT,
        uncheckedChatIds: [{ chatId: "chat-1", reason: "no-evidence" }],
      },
    ],
    [
      "an unchecked chat with no reason",
      { ...RESULT, uncheckedChatIds: [{ ownerUserId: "user-1", chatId: "c" }] },
    ],
    [
      "an unchecked reason off the list",
      {
        ...RESULT,
        uncheckedChatIds: [
          { ownerUserId: "user-1", chatId: "c", reason: "unknown" },
        ],
      },
    ],
    ["no generation", { ...RESULT, generation: "" }],
  ])("refuses %s", (_label, frame) => {
    expect(
      epicStatusSubscribeServerFrameSchemaV13.safeParse(frame).success,
    ).toBe(false);
  });

  it.each(["ready", "file-converting", "unknown"] as const)(
    "keeps the stated chatCreateReadiness %s",
    (chatCreateReadiness) => {
      expect(
        epicStatusSubscribeServerFrameSchemaV13.parse({
          ...RESULT,
          chatCreateReadiness,
        }),
      ).toHaveProperty("chatCreateReadiness", chatCreateReadiness);
    },
  );

  it("states no kind on the two lists, whose entries stay plain except the unchecked reason", () => {
    const parsed = epicStatusSubscribeServerFrameSchemaV13.parse({
      ...RESULT,
      uncheckedChatIds: [
        {
          ownerUserId: "user-1",
          chatId: "chat-1",
          kind: "agent",
          reason: "team",
        },
      ],
      setAsideChatIds: [
        { ownerUserId: "user-1", chatId: "chat-2", kind: "bot" },
      ],
    });
    expect(parsed).toHaveProperty("uncheckedChatIds", [
      { ownerUserId: "user-1", chatId: "chat-1", reason: "team" },
    ]);
    expect(parsed).toHaveProperty("setAsideChatIds", [
      { ownerUserId: "user-1", chatId: "chat-2" },
    ]);
  });

  it("refuses a result that states no chatCreateReadiness, or one off the list", () => {
    const { chatCreateReadiness: _readiness, ...without } = RESULT;
    for (const frame of [without, { ...RESULT, chatCreateReadiness: "held" }]) {
      expect(
        epicStatusSubscribeServerFrameSchemaV13.safeParse(frame).success,
      ).toBe(false);
    }
  });

  it("reads a snapshot with no generation as a host with no migration state", () => {
    const { chatMigrationGeneration: _generation, ...withoutGeneration } =
      SNAPSHOT;
    expect(
      epicStatusSubscribeServerFrameSchemaV13.parse(withoutGeneration),
    ).not.toHaveProperty("chatMigrationGeneration");
  });

  it("is not a frame of @1.2, so a @1.2 reader drops it", () => {
    expect(
      epicStatusSubscribeServerFrameSchemaV12.safeParse(RESULT).success,
    ).toBe(false);
  });

  it("passes the result through unchanged to a @1.3 peer, and the snapshot without its artifact pair", () => {
    const result = epicStatusSubscribeServerFrameSchemaV14.parse(RESULT);
    const snapshot =
      epicStatusSubscribeServerFrameSchemaV14.parse(SNAPSHOT_V14);
    expect(
      epicStatusFrameForNegotiatedMinor(
        result,
        EPIC_STATUS_CHAT_MIGRATION_MINOR,
      ),
    ).toEqual(result);
    expect(
      epicStatusFrameForNegotiatedMinor(
        snapshot,
        EPIC_STATUS_CHAT_MIGRATION_MINOR,
      ),
    ).toEqual(epicStatusSubscribeServerFrameSchemaV13.parse(SNAPSHOT));
  });

  it.each([0, 1, EPIC_STATUS_ARTIFACT_SYNC_MINOR])(
    "sends a @1.%i peer no result frame and no generation",
    (minor) => {
      expect(
        epicStatusFrameForNegotiatedMinor(
          epicStatusSubscribeServerFrameSchemaV14.parse(RESULT),
          minor,
        ),
      ).toBeNull();
      const snapshot = epicStatusFrameForNegotiatedMinor(
        epicStatusSubscribeServerFrameSchemaV14.parse(SNAPSHOT_V14),
        minor,
      );
      expect(snapshot).not.toHaveProperty("chatMigrationGeneration");
      expect(snapshot).toMatchObject({ kind: "snapshot", dirty: null });
    },
  );

  describe("the sync status fields of @1.3", () => {
    const FLAGS = {
      liveUpdatesDelayed: true,
      outboundSyncBlocked: true,
      refusedChanges: [
        { id: "change-1", name: "Plan", commentText: "Please check this" },
        { id: "change-2", name: null, commentText: null },
      ],
    };
    const CLOUD_SYNC_STATUS = {
      kind: "cloudSyncStatus",
      authorityEpoch: "epoch-1",
      status: "connected",
      hasBinaryPayload: false,
      ...FLAGS,
    } as const;

    it.each([
      ["snapshot", { ...SNAPSHOT, ...FLAGS }],
      ["cloudSyncStatus", CLOUD_SYNC_STATUS],
    ])("parses on a @1.3 %s frame", (_label, frame) => {
      expect(
        epicStatusSubscribeServerFrameSchemaV13.parse(frame),
      ).toMatchObject(FLAGS);
    });

    it.each([
      ["snapshot", { ...SNAPSHOT_V14, ...FLAGS }],
      ["cloudSyncStatus", CLOUD_SYNC_STATUS],
    ])("strips them from a %s for a @1.2 peer", (_label, frame) => {
      const projected = epicStatusFrameForNegotiatedMinor(
        epicStatusSubscribeServerFrameSchemaV14.parse(frame),
        EPIC_STATUS_ARTIFACT_SYNC_MINOR,
      );
      expect(projected).toMatchObject({ kind: frame.kind });
      expect(projected).not.toHaveProperty("liveUpdatesDelayed");
      expect(projected).not.toHaveProperty("outboundSyncBlocked");
      expect(projected).not.toHaveProperty("refusedChanges");
    });
  });

  it("keeps what a @1.2 peer is entitled to on the snapshot", () => {
    const { chatMigrationGeneration: _generation, ...expected } = SNAPSHOT;
    expect(
      epicStatusFrameForNegotiatedMinor(
        epicStatusSubscribeServerFrameSchemaV14.parse(SNAPSHOT_V14),
        EPIC_STATUS_ARTIFACT_SYNC_MINOR,
      ),
    ).toEqual(epicStatusSubscribeServerFrameSchemaV12.parse(expected));
  });

  it("projects a @1.3 server's frames directly: unchanged at @1.3, no generation and no result frame below", () => {
    const snapshot = epicStatusSubscribeServerFrameSchemaV13.parse(SNAPSHOT);
    const result = epicStatusSubscribeServerFrameSchemaV13.parse(RESULT);
    const { chatMigrationGeneration: _generation, ...expected } = SNAPSHOT;

    expect(
      epicStatusFrameBelowArtifactPair(
        snapshot,
        EPIC_STATUS_CHAT_MIGRATION_MINOR,
      ),
    ).toEqual(snapshot);
    expect(
      epicStatusFrameBelowArtifactPair(
        result,
        EPIC_STATUS_CHAT_MIGRATION_MINOR,
      ),
    ).toEqual(result);

    expect(
      epicStatusFrameBelowArtifactPair(
        snapshot,
        EPIC_STATUS_ARTIFACT_SYNC_MINOR,
      ),
    ).toEqual(epicStatusSubscribeServerFrameSchemaV12.parse(expected));
    expect(
      epicStatusFrameBelowArtifactPair(result, EPIC_STATUS_ARTIFACT_SYNC_MINOR),
    ).toBeNull();
  });
});

describe("epic.retryChatMigration@1.0", () => {
  it.each([
    ["a started run", { generation: "generation-1", runId: 1, joined: false }],
    ["a joined run", { generation: "generation-1", runId: 7, joined: true }],
    ["not-open", { refused: "not-open" }],
    ["no-access", { refused: "no-access" }],
  ])("answers %s", (_label, response) => {
    expect(epicRetryChatMigrationV10.responseSchema.parse(response)).toEqual(
      response,
    );
  });

  it.each([
    ["a refusal off the list", { refused: "unsupported" }],
    ["run 0, which names no run", { generation: "g", runId: 0, joined: false }],
    ["a run with no generation", { runId: 1, joined: false }],
  ])("refuses %s", (_label, response) => {
    expect(
      epicRetryChatMigrationV10.responseSchema.safeParse(response).success,
    ).toBe(false);
  });
});
