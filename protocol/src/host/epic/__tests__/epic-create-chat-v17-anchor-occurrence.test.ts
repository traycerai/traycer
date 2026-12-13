import { describe, expect, it } from "vitest";
import {
  epicCreateChatUpgradeV16ToV17,
  epicCreateChatV16,
  epicCreateChatV17,
} from "@traycer/protocol/host/epic/contracts";
import { isRpcErrorCode } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { type CreateChatRequestV16 } from "@traycer/protocol/host/epic/unary-schemas";

// `@1.7` adds the thread's `anchorOccurrence`: the appearance of the anchor
// message the person clicked. A `@1.6` host does not know the key.

const settings = {
  harnessId: "codex" as const,
  model: "gpt-5.4",
  permissionMode: "supervised" as const,
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic" as const,
  profileId: null,
  ultracode: false,
};
const baseRequest = {
  epicId: "epic-1",
  chatId: "chat-1",
  parentId: null,
  hostId: "host-1",
  title: "Chat",
  worktreeIntent: null,
  initialMessage: {
    messageId: "message-1",
    clientActionId: "action-1",
    content: { type: "doc", content: [] },
    sender: { type: "user" as const, userId: "user-1" },
    settings,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: "host-2",
  },
};
const thread = {
  botChatId: "bot-chat-1",
  anchorMessageId: "message-9",
  anchorAt: 5,
};
const requestV16: CreateChatRequestV16 = { ...baseRequest, thread };

function withOccurrence(anchorOccurrence: unknown) {
  return { ...baseRequest, thread: { ...thread, anchorOccurrence } };
}

describe("epic.createChat@1.7 thread anchorOccurrence", () => {
  it.each([
    ["a person's row", { kind: "person", occurrenceId: "occ-1" }],
    ["a bot block", { kind: "block", holderMessageId: "message-3" }],
    ["none", null],
  ])("keeps %s through the 1.7 request schema", (_label, anchorOccurrence) => {
    const request = withOccurrence(anchorOccurrence);
    expect(epicCreateChatV17.requestSchema.parse(request)).toEqual(request);
  });

  it.each([
    ["an empty occurrenceId", { kind: "person", occurrenceId: "" }],
    [
      "an occurrenceId over 255 characters",
      { kind: "person", occurrenceId: "x".repeat(256) },
    ],
    ["an empty holderMessageId", { kind: "block", holderMessageId: "" }],
    [
      "a holderMessageId over 255 characters",
      { kind: "block", holderMessageId: "x".repeat(256) },
    ],
    ["an unknown kind", { kind: "other", occurrenceId: "occ-1" }],
  ])("rejects %s", (_label, anchorOccurrence) => {
    expect(
      epicCreateChatV17.requestSchema.safeParse(
        withOccurrence(anchorOccurrence),
      ).success,
    ).toBe(false);
  });

  it("is dropped by a 1.6 host, which binds the thread by message id alone", () => {
    const parsed = epicCreateChatV16.requestSchema.parse(
      withOccurrence({ kind: "person", occurrenceId: "occ-1" }),
    );
    expect(parsed.thread).toEqual(thread);
    expect(parsed.thread).not.toHaveProperty("anchorOccurrence");
  });
});

describe("epicCreateChatUpgradeV16ToV17", () => {
  it("fills null on a thread", () => {
    const upgraded = epicCreateChatUpgradeV16ToV17.upgradeRequest(requestV16);
    expect(upgraded.thread).toEqual({ ...thread, anchorOccurrence: null });
  });

  it("leaves a null thread as it was", () => {
    const upgraded = epicCreateChatUpgradeV16ToV17.upgradeRequest({
      ...baseRequest,
      thread: null,
    });
    expect(upgraded.thread).toBeNull();
  });

  it("leaves an absent thread absent", () => {
    const upgraded = epicCreateChatUpgradeV16ToV17.upgradeRequest(baseRequest);
    expect(upgraded.thread).toBeUndefined();
  });
});

describe("epic.createChat registry line", () => {
  it("ends at 1.7, bound to its contract and the 1.6 upgrade", () => {
    const line = hostRpcRegistry["epic.createChat"][1];
    expect(line.latestMinor).toBe(7);
    expect(line.versions[7].contract).toBe(epicCreateChatV17);
    expect(line.versions[7].upgradeFromPreviousVersion).toBe(
      epicCreateChatUpgradeV16ToV17,
    );
  });
});

describe("epic.createChat@1.7 refusal of a removed anchor", () => {
  it("names a wire error code for a thread whose appearance is gone", () => {
    expect(isRpcErrorCode("E_THREAD_ANCHOR_REMOVED")).toBe(true);
  });
});
