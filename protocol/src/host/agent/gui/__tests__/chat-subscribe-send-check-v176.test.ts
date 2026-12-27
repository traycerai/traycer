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
import { assistantRow, typedSend } from "./chat-subscribe-frame-fixtures";
import { liveSnapshot } from "./outside-conversations-fixtures";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const previous = chatSubscribeV175.schemaVersion;
const current = chatSubscribeV176.schemaVersion;
const journal = { seq: 0, token: "original-witness" };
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
const check = { ...identity, kind: "checkSend", journal } as const;
const accepted = {
  ...identity,
  kind: "sendStatus",
  status: "accepted",
} as const;
const retry = { ...typedSend, retry: journal };

function snapshot() {
  const frame = chatSubscribeV175.serverFrameSchema.parse(
    liveSnapshot(assistantRow([])),
  );
  if (frame.kind !== "snapshot") throw new Error("expected a chat snapshot");
  return frame;
}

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

  it("projects the original journal witness only onto 1.76", () => {
    const base = snapshot();

    const frame = {
      ...base,
      snapshot: { ...base.snapshot, sendJournal: journal },
    };
    const older = projectChatServerFrameForVersion(frame, previous);
    expect(older).toEqual(base);
    expect(chatSubscribeV175.serverFrameSchema.parse(frame)).toEqual(base);
    for (const schema of [
      chatSubscribeV176.serverFrameSchema,
      chatSubscribeWindowedServerFrameSchema,
      openChatSubscribeWindowedServerFrameSchema,
    ]) {
      expect(
        schema.parse(projectChatServerFrameForVersion(frame, current)),
      ).toMatchObject({ snapshot: { sendJournal: journal } });
      expect(schema.parse(older)).not.toHaveProperty("snapshot.sendJournal");
    }
  });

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

  it("allows a check without a witness but never an unguarded retry field", () => {
    const schema = chatSubscribeV176.clientFrameSchema;
    const unwitnessed = { ...check, journal: null };
    expect(schema.parse(unwitnessed)).toEqual(unwitnessed);
    expect(schema.safeParse({ ...retry, retry: null }).success).toBe(false);
  });

  it("never downgrades a conditional retry into an ordinary send", () => {
    const frame = chatSubscribeClientFrameSchema.parse(retry);
    expect(() => projectChatClientFrameForVersion(frame, previous)).toThrow(
      /1\.76/,
    );
    expect(() => projectChatClientFrameForVersion(frame, null)).toThrow(
      /1\.76/,
    );
    expect(
      chatSubscribeV176.clientFrameSchema.parse(
        projectChatClientFrameForVersion(frame, current),
      ),
    ).toMatchObject(retry);
    const ordinary = chatSubscribeClientFrameSchema.parse(typedSend);
    expect(
      chatSubscribeV175.clientFrameSchema.parse(
        projectChatClientFrameForVersion(ordinary, previous),
      ),
    ).toEqual(ordinary);
  });

  it.each(["accepted", "changed", "notAccepted", "unknown"] as const)(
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
      { status: "notAccepted", retryToken: "invented" },
    ])
      expect(
        serverFrameSchema.safeParse({ ...accepted, ...invalid }).success,
      ).toBe(false);
  });

  it("rejects invalid witnesses wherever they travel", () => {
    const { clientFrameSchema, serverFrameSchema } = chatSubscribeV176;
    const base = snapshot();
    for (const invalid of [
      { seq: -1 },
      { seq: 1.25 },
      { seq: Number.MAX_SAFE_INTEGER + 1 },
      { token: "" },
      { token: "x".repeat(4097) },
      { extra: true },
    ]) {
      const broken = { ...journal, ...invalid };
      expect(
        clientFrameSchema.safeParse({ ...check, journal: broken }).success,
      ).toBe(false);
      expect(
        clientFrameSchema.safeParse({ ...retry, retry: broken }).success,
      ).toBe(false);
      expect(
        serverFrameSchema.safeParse({
          ...base,
          snapshot: { ...base.snapshot, sendJournal: broken },
        }).success,
      ).toBe(false);
    }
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
