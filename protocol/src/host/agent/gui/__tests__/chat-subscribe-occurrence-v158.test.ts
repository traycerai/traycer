import { describe, expect, it } from "vitest";
import {
  chatSubscribeSupportsOccurrence,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  assistantRow,
  rangeFrame,
  snapshotFrame,
} from "./chat-subscribe-frame-fixtures";

/**
 * A person's row carries `occurrenceId` from `chat.subscribe@1.58`. Lines 1.43
 * through 1.57 bind the frozen user row, which drops the key, and the host
 * deletes it for them before the frame is sent.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const FROZEN_MINORS = Array.from({ length: 15 }, (_, index) => 43 + index);
const envelope = {
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
};

function userRow(occurrenceId: string | undefined): Record<string, unknown> {
  return {
    role: "user",
    messageId: "user-1",
    sender: { type: "user", userId: "user-1" },
    message: {
      kind: "user",
      content: { type: "doc", content: [] },
      browserAnnotations: [],
    },
    timestamp: 2,
    sessionAnchor: null,
    ...(occurrenceId === undefined ? {} : { occurrenceId }),
  };
}

function messageAcceptedFrame(row: unknown): ProjectedChatSubscribeServerFrame {
  return { kind: "messageAccepted", ...envelope, message: row };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return Object.fromEntries(Object.entries(value));
}

function rowsOf(frame: ProjectedChatSubscribeServerFrame): unknown[] {
  if (frame.kind === "messageAccepted") return [frame.message];
  if (frame.kind === "range") {
    return Array.from(asRecord(frame.range).messages as unknown[]);
  }
  const snapshot = asRecord(frame.snapshot);
  return Array.from(asRecord(snapshot.tail).messages as unknown[]);
}

function parseAt(minor: number, frame: unknown): Record<string, unknown> {
  const result =
    line.versions[minor].contract.serverFrameSchema.safeParse(frame);
  if (!result.success) throw new Error(`1.${minor} refused the frame`);
  return asRecord(result.data);
}

function parsedRow(parsed: Record<string, unknown>): Record<string, unknown> {
  if (parsed.kind === "messageAccepted") return asRecord(parsed.message);
  const messages = asRecord(parsed.range).messages as unknown[];
  return asRecord(messages[0]);
}

describe("chat.subscribe@1.58 occurrenceId on a person's row", () => {
  const channels = [
    ["range", rangeFrame(userRow("occ-1"))],
    ["messageAccepted", messageAcceptedFrame(userRow("occ-1"))],
  ] as const;

  it.each(channels)("keeps it on a %s frame at 1.58", (_name, frame) => {
    expect(parsedRow(parseAt(58, frame)).occurrenceId).toBe("occ-1");
  });

  it.each(channels)(
    "drops it from a %s frame on every frozen line 1.43 to 1.57",
    (_name, frame) => {
      for (const minor of FROZEN_MINORS) {
        const row = parsedRow(parseAt(minor, frame));
        expect(row, `1.${minor}`).not.toHaveProperty("occurrenceId");
        expect(row.messageId, `1.${minor}`).toBe("user-1");
      }
    },
  );

  it("is advertised by 1.58 and not by 1.57", () => {
    expect(chatSubscribeSupportsOccurrence({ major: 1, minor: 58 })).toBe(true);
    expect(chatSubscribeSupportsOccurrence({ major: 1, minor: 57 })).toBe(
      false,
    );
  });
});

describe("projectChatServerFrameForVersion and occurrenceId", () => {
  const frames: ReadonlyArray<
    readonly [string, (row: unknown) => ProjectedChatSubscribeServerFrame]
  > = [
    ["a range", rangeFrame],
    ["a snapshot tail", snapshotFrame],
    ["messageAccepted", messageAcceptedFrame],
  ];

  it.each(frames)("removes it below 1.58 from %s", (_name, build) => {
    const projected = projectChatServerFrameForVersion(
      build(userRow("occ-1")),
      { major: 1, minor: 57 },
    );
    expect(asRecord(rowsOf(projected)[0])).toEqual(userRow(undefined));
  });

  it.each(frames)("returns %s unchanged at 1.58", (_name, build) => {
    const frame = build(userRow("occ-1"));
    expect(
      projectChatServerFrameForVersion(frame, { major: 1, minor: 58 }),
    ).toBe(frame);
  });

  it("leaves an assistant row and a user row without the key as the same objects", () => {
    const assistant = assistantRow([]);
    const plain = userRow(undefined);
    const assistantFrame = rangeFrame(assistant);
    const plainFrame = rangeFrame(plain);
    const negotiated = { major: 1, minor: 57 };
    const assistantOut = projectChatServerFrameForVersion(
      assistantFrame,
      negotiated,
    );
    const plainOut = projectChatServerFrameForVersion(plainFrame, negotiated);
    expect(rowsOf(assistantOut)[0]).toBe(assistant);
    expect(rowsOf(plainOut)[0]).toBe(plain);
  });
});

describe("chat.subscribe server-frame surface", () => {
  function surfaceMentions(minor: number): boolean {
    const schema = line.versions[minor].contract.serverFrameSchema;
    return JSON.stringify(
      toCanonicalJsonSchema(schema, { io: "output" }),
    ).includes("occurrenceId");
  }

  it("names occurrenceId at 1.58 and not at 1.57", () => {
    expect(surfaceMentions(58)).toBe(true);
    expect(surfaceMentions(57)).toBe(false);
  });
});
