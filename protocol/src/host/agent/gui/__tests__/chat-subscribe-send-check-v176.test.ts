import { describe, expect, it } from "vitest";
import { checkStreamMethodCompatibility } from "@traycer/protocol/framework/stream-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  chatSubscribeSupportsSendCheck,
  projectChatClientFrameForVersion,
  projectChatServerFrameForVersion,
} from "../chat-frame-compat";
import {
  chatSubscribeClientFrameSchema,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeWindowedServerFrameSchema,
  matchesChatSendCheck,
  openChatSubscribeWindowedServerFrameSchema,
} from "../subscribe";
import { typedSend } from "./chat-subscribe-frame-fixtures";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const previous = chatSubscribeV175.schemaVersion;
const current = { major: 1, minor: 76 } as const;
const target = {
  messageId: typedSend.messageId,
  clientActionId: typedSend.clientActionId,
};
const identity = {
  hasBinaryPayload: false,
  epicId: typedSend.epicId,
  chatId: typedSend.chatId,
  requestId: "check-1",
  target,
} as const;
const check = { ...identity, kind: "checkSend" } as const;
const accepted = {
  ...identity,
  kind: "sendStatus",
  status: "accepted",
} as const;

describe("chat.subscribe@1.76 send checks", () => {
  it("installs a new line with the same open request", () => {
    expect(line.latestMinor).toBe(76);
    expect(line.versions[76].contract).toBe(chatSubscribeV176);
    expect(chatSubscribeV176.openRequestSchema).toBe(
      chatSubscribeV175.openRequestSchema,
    );
  });

  it.each(["client", "host"] as const)(
    "bridges a 1.76 %s with a 1.75 peer",
    (role) => {
      const mine = { "chat.subscribe": current };
      const theirs = { "chat.subscribe": previous };
      expect(
        checkStreamMethodCompatibility(
          hostStreamRpcRegistry,
          theirs,
          mine,
          role,
          "chat.subscribe",
        ),
      ).toEqual({ ok: true });
      expect(
        checkStreamMethodCompatibility(
          hostStreamRpcRegistry,
          mine,
          theirs,
          role,
          "chat.subscribe",
        ),
      ).toEqual({ ok: true });
      expect(chatSubscribeSupportsSendCheck(previous)).toBe(false);
      expect(chatSubscribeSupportsSendCheck(current)).toBe(true);
    },
  );

  it("carries the original send identity on a check, and never sends a check to 1.75", () => {
    const frame = chatSubscribeClientFrameSchema.parse(check);
    expect(
      chatSubscribeV176.clientFrameSchema.parse(
        projectChatClientFrameForVersion(frame, current),
      ),
    ).toEqual(check);
    expect(() => projectChatClientFrameForVersion(frame, previous)).toThrow(
      /1\.76/,
    );
    expect(chatSubscribeV175.clientFrameSchema.safeParse(check).success).toBe(
      false,
    );
  });

  it("refuses checks before negotiation and keeps ordinary sends unchanged", () => {
    expect(() => projectChatClientFrameForVersion(check, null)).toThrow(
      /1\.76/,
    );
    const ordinary = chatSubscribeClientFrameSchema.parse(typedSend);
    expect(
      chatSubscribeV175.clientFrameSchema.parse(
        projectChatClientFrameForVersion(ordinary, previous),
      ),
    ).toEqual(ordinary);
  });

  it.each(["accepted", "changed", "unknown"] as const)(
    "carries %s only on the negotiated line",
    (status) => {
      const reply = { ...accepted, status };
      expect(() => projectChatServerFrameForVersion(reply, previous)).toThrow(
        /1\.76/,
      );
      expect(chatSubscribeV175.serverFrameSchema.safeParse(reply).success).toBe(
        false,
      );
      const projected = projectChatServerFrameForVersion(reply, current);
      expect(chatSubscribeV176.serverFrameSchema.parse(projected)).toEqual(
        reply,
      );
      expect(
        openChatSubscribeWindowedServerFrameSchema.parse(projected),
      ).toEqual(reply);
      expect(chatSubscribeWindowedServerFrameSchema.parse(projected)).toEqual(
        reply,
      );
    },
  );

  it("rejects mutation IDs on the envelope, missing targets and malformed answers", () => {
    const { clientFrameSchema, serverFrameSchema } = chatSubscribeV176;
    expect(
      clientFrameSchema.safeParse({
        ...check,
        clientActionId: target.clientActionId,
      }).success,
    ).toBe(false);
    expect(
      clientFrameSchema.safeParse({
        ...check,
        target: { messageId: target.messageId },
      }).success,
    ).toBe(false);
    for (const invalid of [
      { status: "missing" },
      { requestId: "" },
      { target: { ...target, messageId: "" } },
      { target: { ...target, extra: true } },
      { clientActionId: target.clientActionId },
      { status: "notAccepted" },
    ])
      expect(
        serverFrameSchema.safeParse({ ...accepted, ...invalid }).success,
      ).toBe(false);
  });

  it("rejects replies to retired checks and mismatches on every echoed field", () => {
    expect(matchesChatSendCheck(check, accepted)).toBe(true);
    expect(matchesChatSendCheck(null, accepted)).toBe(false);
    for (const stale of [
      { requestId: "other-request" },
      { epicId: "other-task" },
      { chatId: "other-chat" },
      { target: { ...target, messageId: "other-message" } },
      { target: { ...target, clientActionId: "other-attempt" } },
    ])
      expect(matchesChatSendCheck(check, { ...accepted, ...stale })).toBe(
        false,
      );
  });
});
