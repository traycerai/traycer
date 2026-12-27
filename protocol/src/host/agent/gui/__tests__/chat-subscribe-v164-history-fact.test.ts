import { describe, expect, it } from "vitest";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";
import { RPC_ERROR_CODES } from "../../../../framework/versioned-rpc-types";
import {
  chatHistoryFactSchema,
  chatOldHistorySchema,
  chatRevisionedHistoryFactSchema,
} from "../../../epic/chat-records";
import {
  cloudChatSummaryV13Schema,
  resolveCloudChatHeadResponseV13Schema,
} from "../../../epic/cloud-chat-kind";
import {
  epicResolveCloudChatHeadV12,
  epicResolveCloudChatHeadV13,
  epicResolveCloudChatHeadUpgradeV12ToV13,
} from "../../../epic/contracts";
import {
  chatSubscribeSupportsHistoryFact,
  projectChatClientFrameForVersion,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "../chat-frame-compat";
import { CHAT_SUBSCRIBE_HISTORY_FACT_MINOR } from "../chat-subscribe-connector-minors";
import { chatSubscribeV163, chatSubscribeV164 } from "../subscribe";
import {
  assistantRow,
  snapshotFrame,
  toolCallBlock,
} from "./chat-subscribe-frame-fixtures";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function withSnapshotHistory(
  history: unknown,
): ProjectedChatSubscribeServerFrame {
  const base = snapshotFrame(assistantRow([toolCallBlock("b1", {})]));
  if (!isPlainRecord(base.snapshot)) {
    throw new Error("Expected snapshot fixture to contain a snapshot record");
  }
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history,
    },
  };
}

function snapshotRecord(
  frame: ProjectedChatSubscribeServerFrame,
): Record<string, unknown> {
  if (!isPlainRecord(frame.snapshot)) {
    throw new Error("Expected projected frame to carry a snapshot record");
  }
  return frame.snapshot;
}

const DURABLE_OLD_HISTORIES = [
  { version: 1, state: "new" },
  { version: 1, state: "unfolded" },
  { version: 1, state: "folded", messageId: "msg-cut", at: 42_000 },
  { version: 1, state: "unavailable", reason: "no-evidence" },
] as const;

const CLOUD_SUMMARY_BASE = {
  identity: {
    taskId: "epic-1",
    chatId: "chat-1",
    ownerUserId: "user-1",
  },
  ownerHostId: "host-1",
  createdAt: 1_000,
  visibility: "task" as const,
  title: "Bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 2_000,
  headSha256: "a".repeat(64),
  publishedAt: 2_000,
  throughRecordSeq: 5,
  isOwnedByViewer: true,
};

describe("T6 history fact schemas, cloud-head @1.3, and chat.subscribe@1.64 compat", () => {
  describe("chatOldHistorySchema & chatHistoryFactSchema", () => {
    it("accepts all four durable old-history states, decodes legacy never to new, and rejects pending", () => {
      for (const candidate of DURABLE_OLD_HISTORIES) {
        expect(chatOldHistorySchema.parse(candidate)).toEqual(candidate);
      }

      expect(
        chatOldHistorySchema.parse({ version: 1, state: "never" }),
      ).toEqual({
        version: 1,
        state: "new",
      });
      expect(
        chatOldHistorySchema.safeParse({ version: 1, state: "pending" })
          .success,
      ).toBe(false);
      expect(
        chatOldHistorySchema.safeParse({
          version: 1,
          state: "unavailable",
          reason: "corrupt",
        }).success,
      ).toBe(false);
      expect(
        chatOldHistorySchema.safeParse({
          version: 1,
          state: "folded",
          messageId: "",
          at: 10,
        }).success,
      ).toBe(false);
    });

    it("accepts durable states plus pending on live history facts with revision >= 0", () => {
      const pending = { version: 1, state: "pending" } as const;
      expect(chatHistoryFactSchema.parse(pending)).toEqual(pending);
      for (const durable of DURABLE_OLD_HISTORIES) {
        expect(chatHistoryFactSchema.parse(durable)).toEqual(durable);
        expect(
          chatRevisionedHistoryFactSchema.parse({
            value: durable,
            revision: 0,
          }),
        ).toEqual({ value: durable, revision: 0 });
      }
      expect(
        chatRevisionedHistoryFactSchema.parse({ value: pending, revision: 3 }),
      ).toEqual({ value: pending, revision: 3 });

      expect(
        chatHistoryFactSchema.safeParse({ version: 1, state: "never" }).success,
      ).toBe(false);
      expect(
        chatRevisionedHistoryFactSchema.safeParse({
          value: pending,
          revision: -1,
        }).success,
      ).toBe(false);
    });

    it("drops place-before keys from a live history fact", () => {
      const live = {
        version: 1,
        state: "unfolded",
        parentBefore: "parent-1",
        madeNew: true,
      };
      expect(chatHistoryFactSchema.parse(live)).toStrictEqual({
        version: 1,
        state: "unfolded",
      });
    });

    it("generates canonical JSON schemas for chatOldHistorySchema across input and output directions", () => {
      expect(() =>
        toCanonicalJsonSchema(chatOldHistorySchema, {}),
      ).not.toThrow();
      expect(() =>
        toCanonicalJsonSchema(chatOldHistorySchema, { io: "input" }),
      ).not.toThrow();
    });
  });

  describe("epic.resolveCloudChatHead@1.3 & cloudChatSummaryV13Schema", () => {
    it("accepts optional oldHistory on v1.3 summary and upgrades v1.2 resolveCloudChatHead responses", () => {
      expect(epicResolveCloudChatHeadV13.schemaVersion).toEqual({
        major: 1,
        minor: 3,
      });

      const withoutHistory =
        cloudChatSummaryV13Schema.parse(CLOUD_SUMMARY_BASE);
      expect(withoutHistory.oldHistory).toBeUndefined();

      for (const oldHistory of DURABLE_OLD_HISTORIES) {
        const withHistory = cloudChatSummaryV13Schema.parse({
          ...CLOUD_SUMMARY_BASE,
          chatKind: "bot",
          oldHistory,
        });
        expect(withHistory.oldHistory).toEqual(oldHistory);
      }

      expect(
        cloudChatSummaryV13Schema.parse({
          ...CLOUD_SUMMARY_BASE,
          oldHistory: { version: 1, state: "never" },
        }).oldHistory,
      ).toEqual({ version: 1, state: "new" });
      expect(
        cloudChatSummaryV13Schema.safeParse({
          ...CLOUD_SUMMARY_BASE,
          oldHistory: { version: 1, state: "pending" },
        }).success,
      ).toBe(false);

      const v12Response = epicResolveCloudChatHeadV12.responseSchema.parse({
        chat: CLOUD_SUMMARY_BASE,
        outcome: { status: "unpublished" },
      });
      const upgraded =
        epicResolveCloudChatHeadUpgradeV12ToV13.upgradeResponse(v12Response);
      expect(resolveCloudChatHeadResponseV13Schema.parse(upgraded)).toEqual(
        v12Response,
      );
      expect(
        epicResolveCloudChatHeadV13.responseSchema.parse({
          chat: {
            ...CLOUD_SUMMARY_BASE,
            chatKind: "bot",
            oldHistory: { version: 1, state: "unfolded" },
          },
          outcome: {
            status: "ok",
            head: '{"v":1}',
            headSha256: "b".repeat(64),
          },
        }).chat?.oldHistory,
      ).toEqual({ version: 1, state: "unfolded" });
    });
  });

  describe("chat.subscribe@1.64 history frames & version projection", () => {
    it("validates snapshot.history, chatHistoryChanged, and retryHistoryBackfill at 1.64", () => {
      expect(CHAT_SUBSCRIBE_HISTORY_FACT_MINOR).toBe(64);
      expect(chatSubscribeV164.schemaVersion).toEqual({ major: 1, minor: 64 });

      const pendingFact = {
        value: { version: 1, state: "pending" as const },
        revision: 1,
      };
      const snapshotParsed = chatSubscribeV164.serverFrameSchema.parse(
        withSnapshotHistory(pendingFact),
      );
      expect(snapshotParsed.kind).toBe("snapshot");
      if (snapshotParsed.kind === "snapshot") {
        expect(snapshotParsed.snapshot.history).toEqual(pendingFact);
      }

      const changedFrame = {
        kind: "chatHistoryChanged" as const,
        hasBinaryPayload: false as const,
        epicId: "epic-1",
        chatId: "chat-1",
        history: {
          value: { version: 1, state: "unfolded" as const },
          revision: 2,
        },
      };
      expect(chatSubscribeV164.serverFrameSchema.parse(changedFrame)).toEqual(
        changedFrame,
      );
      expect(
        chatSubscribeV163.serverFrameSchema.safeParse(changedFrame).success,
      ).toBe(false);

      const retryFrame = {
        kind: "retryHistoryBackfill" as const,
        hasBinaryPayload: false as const,
        epicId: "epic-1",
        chatId: "chat-1",
      };
      expect(chatSubscribeV164.clientFrameSchema.parse(retryFrame)).toEqual(
        retryFrame,
      );
      expect(
        chatSubscribeV163.clientFrameSchema.safeParse(retryFrame).success,
      ).toBe(false);
    });

    it("strips snapshot.history below 1.64 and rejects inbound retryHistoryBackfill below 1.64", () => {
      expect(chatSubscribeSupportsHistoryFact(null)).toBe(false);
      expect(chatSubscribeSupportsHistoryFact({ major: 1, minor: 63 })).toBe(
        false,
      );
      expect(chatSubscribeSupportsHistoryFact({ major: 1, minor: 64 })).toBe(
        true,
      );
      expect(chatSubscribeSupportsHistoryFact({ major: 2, minor: 0 })).toBe(
        false,
      );

      const frameWithHistory = withSnapshotHistory({
        value: { version: 1, state: "new" },
        revision: 4,
      });

      const projectedV163 = projectChatServerFrameForVersion(frameWithHistory, {
        major: 1,
        minor: 63,
      });
      expect(Object.hasOwn(snapshotRecord(projectedV163), "history")).toBe(
        false,
      );
      expect(
        chatSubscribeV163.serverFrameSchema.safeParse(projectedV163).success,
      ).toBe(true);

      const projectedV164 = projectChatServerFrameForVersion(frameWithHistory, {
        major: 1,
        minor: 64,
      });
      expect(snapshotRecord(projectedV164).history).toEqual({
        value: { version: 1, state: "new" },
        revision: 4,
      });

      const retryFrame = {
        kind: "retryHistoryBackfill" as const,
        hasBinaryPayload: false as const,
        epicId: "epic-1",
        chatId: "chat-1",
      };
      expect(() =>
        projectChatClientFrameForVersion(retryFrame, { major: 1, minor: 63 }),
      ).toThrow("retryHistoryBackfill requires chat.subscribe@1.64 or newer");
      expect(() => projectChatClientFrameForVersion(retryFrame, null)).toThrow(
        "retryHistoryBackfill requires chat.subscribe@1.64 or newer",
      );
      expect(
        projectChatClientFrameForVersion(retryFrame, { major: 1, minor: 64 }),
      ).toEqual(retryFrame);
    });
  });

  describe("RPC_ERROR_CODES", () => {
    it("exports E_CHAT_HISTORY_PENDING, E_CHAT_HISTORY_UNAVAILABLE, and E_CHAT_KIND_UNSTATED", () => {
      expect(RPC_ERROR_CODES).toContain("E_CHAT_HISTORY_PENDING");
      expect(RPC_ERROR_CODES).toContain("E_CHAT_HISTORY_UNAVAILABLE");
      expect(RPC_ERROR_CODES).toContain("E_CHAT_KIND_UNSTATED");
    });
  });
});
