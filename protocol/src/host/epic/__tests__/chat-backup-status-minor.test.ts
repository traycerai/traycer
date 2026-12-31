import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const line = hostRpcRegistry["epic.chatBackupStatus"][1];
const responseV10 = line.versions[0].contract.responseSchema;
const responseV11 = line.versions[1].contract.responseSchema;
const upgrade = line.versions[1].upgradeFromPreviousVersion;

const row = {
  chatId: "chat-1",
  durableSeq: 4,
  publishedSeq: 3,
  status: "behind",
  halted: null,
  lastPublishedAt: 1_000,
} as const;

const written = { ...row, updatedAt: 2_000 };

describe("epic.chatBackupStatus@1.1", () => {
  it("names the behind and the halted chats of a @1.0 answer, with no write time", () => {
    const halted = {
      ...row,
      chatId: "chat-halted",
      status: "current",
      halted: { cause: "conflict", since: 500 },
    } as const;
    const answer = upgrade.upgradeResponse(
      responseV10.parse({
        chats: [
          { ...row, chatId: "chat-current", status: "current" },
          row,
          { ...row, chatId: "chat-unknown", status: "unknown" },
          halted,
        ],
      }),
    );

    expect(responseV11.parse(answer)).toStrictEqual({ chats: [row, halted] });
  });

  it("takes a row whose write time the host cannot read", () => {
    expect(responseV11.parse({ chats: [row] })).toStrictEqual({
      chats: [row],
    });
  });

  it("carries the write time to a @1.1 caller and not to a @1.0 one", () => {
    expect(responseV11.parse({ chats: [written] })).toStrictEqual({
      chats: [written],
    });
    expect(responseV10.parse({ chats: [written] })).toStrictEqual({
      chats: [row],
    });
  });

  it.each([-1, 1.5])("refuses %s as a write time", (updatedAt) => {
    expect(
      responseV11.safeParse({ chats: [{ ...row, updatedAt }] }).success,
    ).toBe(false);
  });
});
