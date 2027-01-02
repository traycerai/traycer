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
  chatSubscribeV179,
  chatSubscribeV180,
  chatSubscribeV181,
  chatSubscribeWindowedServerFrameSchema,
  matchesChatSendCheck,
  openChatSubscribeWindowedServerFrameSchema,
} from "../subscribe";
import { typedSend } from "./chat-subscribe-frame-fixtures";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const previous = chatSubscribeV179.schemaVersion;
const current = { major: 1, minor: 80 } as const;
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

describe("chat.subscribe@1.80 send checks", () => {
  it("installs a new line with the same open request", () => {
    expect(line.latestMinor).toBe(84);
    expect(chatSubscribeV181.clientFrameSchema.parse(check)).toEqual(check);
    expect(chatSubscribeV181.serverFrameSchema.parse(accepted)).toEqual(
      accepted,
    );
    expect(line.versions[80].contract).toBe(chatSubscribeV180);
    expect(chatSubscribeV180.openRequestSchema).toBe(
      chatSubscribeV179.openRequestSchema,
    );
  });

  it("keeps both receipt frames off every earlier line", () => {
    for (const { contract } of Object.values(line.versions)) {
      if (contract.schemaVersion.minor >= current.minor) continue;
      expect(contract.clientFrameSchema.safeParse(check).success).toBe(false);
      expect(contract.serverFrameSchema.safeParse(accepted).success).toBe(
        false,
      );
    }
  });

  it.each(["client", "host"] as const)(
    "bridges a 1.80 %s with a 1.79 peer",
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

  it("carries the original send identity on a check, and never sends a check to 1.79", () => {
    const frame = chatSubscribeClientFrameSchema.parse(check);
    expect(
      chatSubscribeV180.clientFrameSchema.parse(
        projectChatClientFrameForVersion(frame, current),
      ),
    ).toEqual(check);
    expect(() => projectChatClientFrameForVersion(frame, previous)).toThrow(
      /1\.80/,
    );
    expect(chatSubscribeV179.clientFrameSchema.safeParse(check).success).toBe(
      false,
    );
  });

  it("refuses checks before negotiation and keeps ordinary sends unchanged", () => {
    expect(() => projectChatClientFrameForVersion(check, null)).toThrow(
      /1\.80/,
    );
    const ordinary = chatSubscribeClientFrameSchema.parse(typedSend);
    expect(
      chatSubscribeV179.clientFrameSchema.parse(
        projectChatClientFrameForVersion(ordinary, previous),
      ),
    ).toEqual(ordinary);
  });

  it.each(["accepted", "changed", "unknown"] as const)(
    "carries %s only on the negotiated line",
    (status) => {
      const reply = { ...accepted, status };
      expect(() => projectChatServerFrameForVersion(reply, previous)).toThrow(
        /1\.80/,
      );
      expect(chatSubscribeV179.serverFrameSchema.safeParse(reply).success).toBe(
        false,
      );
      const projected = projectChatServerFrameForVersion(reply, current);
      expect(chatSubscribeV180.serverFrameSchema.parse(projected)).toEqual(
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
    const { clientFrameSchema, serverFrameSchema } = chatSubscribeV180;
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
