import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeV169,
  chatSubscribeV170,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_SECRET_SAVED_MINOR,
  chatSubscribeSupportsSecretSaved,
  projectChatActionAckForVersion,
  projectChatClientFrameForVersion,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  assistantRow,
  snapshotFrame,
  toolCallBlock,
} from "./chat-subscribe-frame-fixtures";

/**
 * `chat.subscribe@1.70`: a secret saved by the person's app is announced with
 * `requestSecretSaved`, and the snapshot says whether programs on the host get
 * the environment's secrets. `1.69` and below know neither.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V169 = { major: 1, minor: 69 } as const;
const V170 = { major: 1, minor: 70 } as const;

const saved = {
  kind: "requestSecretSaved",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
  clientActionId: "action-1",
  requestId: "request-1",
  environmentId: "env-1",
} as const;

const ack = {
  kind: "actionAck",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
  clientActionId: "action-1",
  action: "requestSecretSaved",
  status: "accepted",
  reason: null,
  code: null,
  backgroundStopTaskIds: [],
  token: null,
} as const;

const recordSchema = z.record(z.string(), z.unknown());

function snapshotOf(
  frame: ProjectedChatSubscribeServerFrame,
): Record<string, unknown> {
  return recordSchema.parse(frame.snapshot);
}

/** A whole snapshot of the live line, saying its host's secrets are usable. */
function usableSnapshot(): ProjectedChatSubscribeServerFrame {
  const base = snapshotFrame(assistantRow([toolCallBlock("b1", {})]));
  return {
    ...base,
    snapshot: {
      ...snapshotOf(base),
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: { value: { version: 1, state: "new" }, revision: 0 },
      environmentSecretsUsable: true,
    },
  };
}

describe("chat.subscribe@1.70: a secret saved by the app", () => {
  it("is the registered line, over 1.69's open request", () => {
    expect(CHAT_SUBSCRIBE_SECRET_SAVED_MINOR).toBe(70);
    expect(line.latestMinor).toBe(70);
    expect(line.versions[70].contract).toBe(chatSubscribeV170);
    expect(chatSubscribeV170.openRequestSchema).toBe(
      chatSubscribeV169.openRequestSchema,
    );
  });

  it("reads the client frame with its environment and no value, and 1.69 refuses it", () => {
    expect(
      chatSubscribeV170.clientFrameSchema.parse({ ...saved, value: "sk_1" }),
    ).toEqual(saved);
    expect(chatSubscribeV169.clientFrameSchema.safeParse(saved).success).toBe(
      false,
    );
    expect(projectChatClientFrameForVersion(saved, V170)).toBe(saved);
    expect(() => projectChatClientFrameForVersion(saved, V169)).toThrow(
      "requestSecretSaved requires chat.subscribe@1.70 or newer",
    );
  });

  it("acknowledges the action on 1.70 and never names it to 1.69", () => {
    expect(chatSubscribeV170.serverFrameSchema.parse(ack)).toEqual(ack);
    expect(chatSubscribeV169.serverFrameSchema.safeParse(ack).success).toBe(
      false,
    );
    expect(projectChatActionAckForVersion(ack, V170)).toEqual(ack);
    expect(() => projectChatActionAckForVersion(ack, V169)).toThrow(
      "requestSecretSaved requires chat.subscribe@1.70 or newer",
    );
  });

  it("keeps the snapshot's environmentSecretsUsable for a 1.70 client", () => {
    const projected = projectChatServerFrameForVersion(usableSnapshot(), V170);

    const parsed = chatSubscribeV170.serverFrameSchema.parse(projected);
    if (parsed.kind !== "snapshot") throw new Error("Expected a snapshot");
    expect(parsed.snapshot.environmentSecretsUsable).toBe(true);
  });

  it.each([
    { line: "1.69", version: V169 },
    { line: "1.66", version: { major: 1, minor: 66 } as const },
    { line: "1.41", version: { major: 1, minor: 41 } as const },
    { line: "no line", version: null },
  ])("strips environmentSecretsUsable for $line", ({ version }) => {
    const projected = projectChatServerFrameForVersion(
      usableSnapshot(),
      version,
    );

    expect(
      Object.hasOwn(snapshotOf(projected), "environmentSecretsUsable"),
    ).toBe(false);
  });

  it("is supported on major 1 from minor 70 alone", () => {
    expect(chatSubscribeSupportsSecretSaved(null)).toBe(false);
    expect(chatSubscribeSupportsSecretSaved(V169)).toBe(false);
    expect(chatSubscribeSupportsSecretSaved(V170)).toBe(true);
    expect(chatSubscribeSupportsSecretSaved({ major: 1, minor: 71 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsSecretSaved({ major: 2, minor: 70 })).toBe(
      false,
    );
  });
});
