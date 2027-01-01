import { describe, expect, it } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeClientFrameSchema,
  chatSubscribeV183,
  chatSubscribeV184,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  chatSubscribeSupportsEditComments,
  projectChatClientFrameForVersion,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { typedSend } from "./chat-subscribe-frame-fixtures";

/**
 * `chat.subscribe@1.84`: an `editUserMessage` may name the comments that stay
 * with the message (`keptAnnotationIds`). `1.83` and below do not know it.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V183 = { major: 1, minor: 83 } as const;
const V184 = { major: 1, minor: 84 } as const;

const { browserAnnotations: _browserAnnotations, ...sendFields } = typedSend;
/** An edit as the live schema reads it, every default filled in. */
const edit = chatSubscribeClientFrameSchema.parse({
  ...sendFields,
  kind: "editUserMessage",
  targetMessageId: "message-0",
  revertFileChanges: false,
});

const ANSWERS = [
  { answer: "a list", frame: { ...edit, keptAnnotationIds: ["a", "b"] } },
  { answer: "an empty list", frame: { ...edit, keptAnnotationIds: [] } },
  { answer: "null", frame: { ...edit, keptAnnotationIds: null } },
  { answer: "no field", frame: edit },
];

describe("chat.subscribe@1.84: the comments an edit keeps", () => {
  it("is the registered line, over 1.83's open request and server frames", () => {
    expect(line.versions[84].contract).toBe(chatSubscribeV184);
    expect(chatSubscribeV184.openRequestSchema).toBe(
      chatSubscribeV183.openRequestSchema,
    );
    expect(chatSubscribeV184.serverFrameSchema).toBe(
      chatSubscribeV183.serverFrameSchema,
    );
  });

  it.each(ANSWERS)("carries $answer to a 1.84 host as sent", ({ frame }) => {
    const parsed = chatSubscribeClientFrameSchema.parse(frame);
    const sent = projectChatClientFrameForVersion(parsed, V184);

    expect(parsed).toStrictEqual(frame);
    expect(sent).toBe(parsed);
    expect(chatSubscribeV184.clientFrameSchema.parse(sent)).toStrictEqual(
      frame,
    );
  });

  it.each([
    { name: "a string", keptAnnotationIds: "a" },
    { name: "a list of numbers", keptAnnotationIds: [1] },
    { name: "a list holding null", keptAnnotationIds: [null] },
    { name: "a number", keptAnnotationIds: 0 },
  ])("refuses $name", ({ keptAnnotationIds }) => {
    const frame = { ...edit, keptAnnotationIds };

    expect(chatSubscribeClientFrameSchema.safeParse(frame).success).toBe(false);
    expect(chatSubscribeV184.clientFrameSchema.safeParse(frame).success).toBe(
      false,
    );
  });

  it.each(ANSWERS)(
    "sends 1.83 the rest of the frame without $answer",
    ({ frame }) => {
      const sent = projectChatClientFrameForVersion(
        chatSubscribeClientFrameSchema.parse(frame),
        V183,
      );

      expect(sent).toStrictEqual(edit);
      expect(chatSubscribeV183.clientFrameSchema.parse(sent)).toStrictEqual(
        edit,
      );
    },
  );

  it.each<{ name: string; version: SchemaVersion | null; supported: boolean }>([
    { name: "1.83", version: V183, supported: false },
    { name: "1.84", version: V184, supported: true },
    { name: "no line", version: null, supported: false },
    { name: "2.84", version: { major: 2, minor: 84 }, supported: false },
  ])("answers $supported for $name", ({ version, supported }) => {
    expect(chatSubscribeSupportsEditComments(version)).toBe(supported);
  });
});
