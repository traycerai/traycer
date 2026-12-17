import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  chatSubscribeV144,
  chatSubscribeV145,
  chatSubscribeV146,
  chatSubscribeV147,
  chatSubscribeV153,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "../chat-frame-compat";

const V146: SchemaVersion = { major: 1, minor: 46 };
const V146_CONTRACT =
  hostStreamRpcRegistry["chat.subscribe"][1].versions[46].contract;
const V144_CONTRACT =
  hostStreamRpcRegistry["chat.subscribe"][1].versions[44].contract;
const recordSchema = z.record(z.string(), z.unknown());
const projectedServerFrameSchema = z
  .object({
    kind: z.string(),
    hasBinaryPayload: z.literal(false),
  })
  .passthrough();
const SOURCE = { providerId: "provider-a", profileId: "profile-a" };

function asRecord(value: unknown): Record<string, unknown> {
  return recordSchema.parse(value);
}

function windowedSnapshotFrame(accountWait: unknown): Record<string, unknown> {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    snapshot: {
      chat: {
        parentId: null,
        id: "chat-1",
        userId: "user-1",
        hostId: "host-1",
        title: "Chat",
        createdAt: 1000,
        updatedAt: 1000,
        isTitleEditedByUser: false,
        settings: null,
      },
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 0,
      rowCount: 0,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: [], events: [] },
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
      accountWait,
    },
  };
}

function turnStateChangedFrame(accountWait: unknown): Record<string, unknown> {
  return {
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    runStatus: "running",
    activeTurn: null,
    accountWait,
  };
}

function bodyOf(frame: unknown): Record<string, unknown> {
  const record = asRecord(frame);
  return record.kind === "snapshot" ? asRecord(record.snapshot) : record;
}

function withoutAccountWait(frame: unknown): Record<string, unknown> {
  const record = asRecord(frame);
  if (record.kind === "snapshot") {
    const snapshot = asRecord(record.snapshot);
    const { accountWait: _removed, ...rest } = snapshot;
    return { ...record, snapshot: rest };
  }
  const { accountWait: _removed, ...rest } = record;
  return rest;
}

function projectedFrame(
  frame: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  const parsed = V146_CONTRACT.serverFrameSchema.parse(frame);
  return projectedServerFrameSchema.parse(parsed);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonical((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

function schemaDigest(schema: z.ZodType, io: "input" | "output"): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(toCanonicalJsonSchema(schema, { io }))))
    .digest("hex");
}

const FRAME_BUILDERS = [
  ["windowed snapshot", windowedSnapshotFrame],
  ["turnStateChanged", turnStateChangedFrame],
] as const;
const ALL_VERSIONS: Array<SchemaVersion | null> = [
  ...Array.from({ length: 46 }, (_, minor) => ({ major: 1, minor })),
  null,
  { major: 2, minor: 0 },
];

describe("chat.subscribe@1.46 account wait", () => {
  describe.each(FRAME_BUILDERS)("%s", (_name, frameOf) => {
    it.each(["needs-sign-in", "removed", "waiting-for-traycer"] as const)(
      "reads %s with a named source",
      (reason) => {
        const parsed = V146_CONTRACT.serverFrameSchema.parse(
          frameOf({ reason, source: SOURCE }),
        );

        expect(bodyOf(parsed).accountWait).toEqual({
          reason,
          source: SOURCE,
        });
      },
    );

    it.each(["needs-sign-in", "removed", "waiting-for-traycer"] as const)(
      "reads %s with an unresolved source",
      (reason) => {
        const parsed = V146_CONTRACT.serverFrameSchema.parse(
          frameOf({ reason, source: null }),
        );

        expect(bodyOf(parsed).accountWait).toEqual({
          reason,
          source: null,
        });
      },
    );

    it("keeps the frame and treats an unknown reason as no wait", () => {
      const frame = frameOf({ reason: "not-a-reason", source: SOURCE });
      const parsed = V146_CONTRACT.serverFrameSchema.parse(frame);

      expect(bodyOf(parsed).accountWait).toBeNull();
    });

    it("keeps the frame and treats a malformed value as no wait", () => {
      const frame = frameOf({ reason: "removed" });
      const parsed = V146_CONTRACT.serverFrameSchema.parse(frame);

      expect(bodyOf(parsed).accountWait).toBeNull();
    });

    it.each([
      ["providerId", { providerId: "", profileId: "profile-a" }],
      ["profileId", { providerId: "provider-a", profileId: "" }],
    ] as const)("keeps the frame when source.%s is empty", (_field, source) => {
      const frame = frameOf({ reason: "removed", source });
      const parsed = V146_CONTRACT.serverFrameSchema.parse(frame);

      expect(bodyOf(parsed).accountWait).toBeNull();
    });

    it("accepts explicit null as no wait", () => {
      const frame = frameOf(null);
      const parsed = V146_CONTRACT.serverFrameSchema.parse(frame);

      expect(bodyOf(parsed).accountWait).toBeNull();
    });

    it("leaves the field absent when the frame omits it", () => {
      const keyedFrame = frameOf({ reason: "needs-sign-in", source: SOURCE });
      const withoutKeyFrame = withoutAccountWait(
        frameOf({ reason: "needs-sign-in", source: SOURCE }),
      );
      const keyed = V146_CONTRACT.serverFrameSchema.parse(keyedFrame);
      const withoutKey = V146_CONTRACT.serverFrameSchema.parse(withoutKeyFrame);

      expect(bodyOf(keyed).accountWait).toEqual({
        reason: "needs-sign-in",
        source: SOURCE,
      });
      expect(bodyOf(withoutKey)).not.toHaveProperty("accountWait");
    });
  });

  it("keeps the 1.44 and 1.45 server-frame schema fingerprints of main 50742047c", () => {
    expect(schemaDigest(chatSubscribeV144.serverFrameSchema, "input")).toBe(
      "caefa82ae8e6ec2e043b7918a286655ddaa7ee5e76809b70bcec5a7a15b5e9d0",
    );
    expect(schemaDigest(chatSubscribeV144.serverFrameSchema, "output")).toBe(
      "73138f44c8fd5c62b2127942ecb5375aa43aa25f97d65ca375b3d91d0a0a1cad",
    );
    expect(schemaDigest(chatSubscribeV145.serverFrameSchema, "input")).toBe(
      "e35d53ac69db50a4e3957e47427043d33e942a39554fdc22d4dbb223e14174e4",
    );
    expect(schemaDigest(chatSubscribeV145.serverFrameSchema, "output")).toBe(
      "443e8b28bbc75623c2d0d2373792ff0c0456f61f88e45522ad57e0cb1750284f",
    );
  });

  it.each([
    [
      chatSubscribeV146,
      "6fc4f0a3f628227b3c3558447ffab71ebafb351c1e24f2d323ecbf97d0f7df9f",
      "ae0c7394d4d79e1dfafd55496c5e128e928cc94fd6bfb7852c541fdb578e2883",
    ],
    [
      chatSubscribeV147,
      "560a6b5bafc6d2f45e8dabed3b461466e0f04021d630bd715c6889a1e9b10a20",
      "3b009cf0ffe69636e4802beef0f581a57d71dcee41356d7827cef26be1c7fe50",
    ],
  ] as const)(
    "keeps the registered server-frame schema fingerprint",
    (contract, input, output) => {
      expect(schemaDigest(contract.serverFrameSchema, "input")).toBe(input);
      expect(schemaDigest(contract.serverFrameSchema, "output")).toBe(output);
    },
  );

  it("registers 1.46 below the current head with the 1.44 open request and client frames", () => {
    const stream = hostStreamRpcRegistry["chat.subscribe"][1];

    expect(stream.latestMinor).toBe(62);
    expect(stream.versions[46].contract).toBe(chatSubscribeV146);
    expect(chatSubscribeV146.openRequestSchema).toBe(
      chatSubscribeV144.openRequestSchema,
    );
    expect(chatSubscribeV146.clientFrameSchema).toBe(
      chatSubscribeV144.clientFrameSchema,
    );
    expect(chatSubscribeV146.schemaVersion).toEqual(V146);
  });

  it.each(FRAME_BUILDERS)(
    "1.44 parses %s while omitting accountWait from the body",
    (_name, frameOf) => {
      const frame = frameOf({ reason: "needs-sign-in", source: SOURCE });
      const parsed = V144_CONTRACT.serverFrameSchema.parse(frame);

      expect(
        Object.prototype.hasOwnProperty.call(bodyOf(parsed), "accountWait"),
      ).toBe(false);
    },
  );

  it.each(FRAME_BUILDERS)(
    "keeps the 1.46 accountWait field on %s in chat.subscribe@1.53",
    (_name, frameOf) => {
      const frame = projectedServerFrameSchema.parse(
        chatSubscribeV153.serverFrameSchema.parse(
          frameOf({ reason: "removed", source: SOURCE }),
        ),
      );
      const projected = projectChatServerFrameForVersion(frame, {
        major: 1,
        minor: 53,
      });

      expect(bodyOf(projected).accountWait).toEqual({
        reason: "removed",
        source: SOURCE,
      });
      expect(
        chatSubscribeV153.serverFrameSchema.safeParse(projected).success,
      ).toBe(true);
    },
  );

  it.each(FRAME_BUILDERS)(
    "leaves %s without accountWait unchanged for every version",
    (_name, frameOf) => {
      const frame = projectedFrame(
        withoutAccountWait(frameOf({ reason: "removed", source: SOURCE })),
      );

      for (const negotiated of ALL_VERSIONS) {
        expect(projectChatServerFrameForVersion(frame, negotiated)).toEqual(
          frame,
        );
      }
    },
  );
});
