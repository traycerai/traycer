import { describe, expect, it } from "vitest";
import { z } from "zod";
import { validateVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  chatSubscribeV113,
  chatSubscribeV114,
  chatSubscribeV115,
  chatSubscribeV116,
  chatSubscribeV117,
  chatSubscribeV118,
  chatSubscribeV119,
  chatSubscribeV120,
  chatSubscribeV121,
  chatSubscribeV122,
  chatSubscribeV123,
  chatSubscribeV124,
  chatSubscribeV125,
  chatSubscribeV126,
  chatSubscribeV127,
  chatSubscribeV128,
  chatSubscribeV129,
  chatSubscribeV130,
  chatSubscribeV131,
  chatSubscribeV132,
  chatSubscribeV133,
  chatSubscribeV134,
  chatSubscribeV135,
  chatSubscribeV136,
  chatSubscribeV137,
  chatSubscribeV138,
  chatSubscribeV139,
  chatSubscribeV140,
  chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
  chatSubscribeWindowedClientFrameSchema,
  chatSubscribeWindowedClientFrameSchemaPreCanvas,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";

/**
 * `chat.subscribe@1.17`: the sender-host line. `sentFromHostId` appears on
 * the `send` / `editUserMessage` client frames and on the queued prompt item
 * the host echoes back, and on NO line below. See `subscribe.ts`'s docblocks
 * on `chatSubscribeV117` and `sentFromHostIdFrameField` for the TOLERANCE
 * (not projection) contract, and `chat-schema-checkpoints.test.ts` for why
 * the key had to open a new minor rather than ride `1.13`-`1.16` in place.
 */

// Matched with its colon, so the needle cannot hit a description that merely
// mentions the name.
const SENT_FROM_HOST_NEEDLE = '"sentFromHostId":';

function schemaText(schema: z.ZodType): string {
  return (["input", "output"] as const)
    .map((io) =>
      JSON.stringify(
        toCanonicalJsonSchema(schema, { io, unrepresentable: "any" }),
      ),
    )
    .join("\n");
}

const PRE_KEY_LINES = [
  { label: "1.13", contract: chatSubscribeV113 },
  { label: "1.14", contract: chatSubscribeV114 },
  { label: "1.15", contract: chatSubscribeV115 },
  { label: "1.16", contract: chatSubscribeV116 },
] as const;

describe("chat.subscribe registry: 1.17 installed below the 1.18 through 1.22 lines, 1.16 still installed", () => {
  it("binds 1.17 and 1.16 to their own contracts below the current head", () => {
    const line = hostStreamRpcRegistry["chat.subscribe"][1];
    expect(line.latestMinor).toBe(84);
    expect(line.versions[37].contract).toBe(chatSubscribeV137);
    expect(line.versions[36].contract).toBe(chatSubscribeV136);
    expect(line.versions[35].contract).toBe(chatSubscribeV135);
    expect(line.versions[34].contract).toBe(chatSubscribeV134);
    expect(line.versions[23].contract).toBe(chatSubscribeV123);
    expect(line.versions[22].contract).toBe(chatSubscribeV122);
    expect(line.versions[21].contract).toBe(chatSubscribeV121);
    expect(line.versions[20].contract).toBe(chatSubscribeV120);
    expect(line.versions[19].contract).toBe(chatSubscribeV119);
    expect(line.versions[18].contract).toBe(chatSubscribeV118);
    expect(line.versions[17].contract).toBe(chatSubscribeV117);
    expect(line.versions[16].contract).toBe(chatSubscribeV116);
  });

  it("1.17, 1.18 and 1.19 share the pre-canvas client frames and frozen server frames since 1.20 opened above them", () => {
    // The 1.19 claim belongs to the open request. The client frames here
    // retain the pre-canvas union through 1.31, even as server frames change.
    expect(chatSubscribeV118.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreCanvas,
    );
    expect(chatSubscribeV118.serverFrameSchema).not.toBe(
      chatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV117.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreCanvas,
    );
    expect(chatSubscribeV119.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreCanvas,
    );
    expect(chatSubscribeV119.serverFrameSchema).not.toBe(
      chatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV120.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreCanvas,
    );
    expect(chatSubscribeV131.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreCanvas,
    );
    // 1.32 through 1.39 froze when 1.40 added the restart confirmation to
    // `queueSteerNow` above them.
    expect(chatSubscribeV132.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
    );
    expect(chatSubscribeV138.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
    );
    expect(chatSubscribeV139.clientFrameSchema).toBe(
      chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
    );
    expect(chatSubscribeV140.clientFrameSchema).not.toBe(
      chatSubscribeWindowedClientFrameSchema,
    );
    expect(chatSubscribeV117.serverFrameSchema).not.toBe(
      chatSubscribeWindowedServerFrameSchema,
    );
    // Keep the pre-MCP-App bodies through 1.22, including 1.22's open harness
    // leaves.
    expect(chatSubscribeV120.serverFrameSchema).not.toBe(
      chatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV121.serverFrameSchema).not.toBe(
      chatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV122.serverFrameSchema).not.toBe(
      chatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV123.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV124.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV125.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV126.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV127.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV128.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV129.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV130.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV131.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV132.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV133.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV134.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV135.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV136.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV137.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV138.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV139.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    expect(chatSubscribeV140.serverFrameSchema).not.toBe(
      openChatSubscribeWindowedServerFrameSchema,
    );
    // 1.36 carries 1.35's frames unchanged.
    expect(chatSubscribeV136.serverFrameSchema).toBe(
      chatSubscribeV135.serverFrameSchema,
    );
  });

  it("1.20 still carries the sender host on its server frames", () => {
    expect(schemaText(chatSubscribeV120.serverFrameSchema)).toContain(
      SENT_FROM_HOST_NEEDLE,
    );
  });

  it("1.15 and 1.16 share one pre-key client schema, distinct from 1.17's", () => {
    expect(chatSubscribeV115.clientFrameSchema).toBe(
      chatSubscribeV116.clientFrameSchema,
    );
    expect(chatSubscribeV116.clientFrameSchema).not.toBe(
      chatSubscribeV117.clientFrameSchema,
    );
  });

  // Only these minors: the whole line is most of the stream registry's walk.
  it("validates 1.17 over 1.16", () => {
    const line = hostStreamRpcRegistry["chat.subscribe"][1];
    expect(() =>
      validateVersionedStreamRpcRegistry({
        "chat.subscribe": {
          1: {
            ...line,
            latestMinor: 17,
            versions: {
              16: line.versions[16],
              17: line.versions[17],
            },
          },
        },
      }),
    ).not.toThrow();
  });
});

describe("chat.subscribe@1.17 carries sentFromHostId; every line below does not", () => {
  it("1.17's client and server surfaces both carry the key", () => {
    expect(schemaText(chatSubscribeV117.clientFrameSchema)).toContain(
      SENT_FROM_HOST_NEEDLE,
    );
    expect(schemaText(chatSubscribeV117.serverFrameSchema)).toContain(
      SENT_FROM_HOST_NEEDLE,
    );
  });

  for (const { label, contract } of PRE_KEY_LINES) {
    it(`${label} carries the key on neither side`, () => {
      expect(schemaText(contract.clientFrameSchema)).not.toContain(
        SENT_FROM_HOST_NEEDLE,
      );
      expect(schemaText(contract.serverFrameSchema)).not.toContain(
        SENT_FROM_HOST_NEEDLE,
      );
    });
  }
});

describe("chat.subscribe@1.17 client frames: the key is tolerated, not required", () => {
  const sendFrame = {
    kind: "send",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    clientActionId: "action-1",
    messageId: "message-1",
    content: { type: "doc", content: [] },
    sender: { type: "user", userId: "user-1" },
    settings: {
      harnessId: "codex",
      model: "gpt-5.4",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "epic",
      profileId: null,
    },
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: "auto",
    worktreeIntent: null,
    browserAnnotations: [],
  };

  it("a 1.17 send without the key parses with sentFromHostId null", () => {
    const parsed = chatSubscribeV117.clientFrameSchema.parse(sendFrame);
    expect(parsed).toHaveProperty("sentFromHostId", null);
  });

  it("a 1.17 send naming a machine keeps it", () => {
    const parsed = chatSubscribeV117.clientFrameSchema.parse({
      ...sendFrame,
      sentFromHostId: "host-mac",
    });
    expect(parsed).toHaveProperty("sentFromHostId", "host-mac");
  });

  it("a 1.16 send naming a machine is parsed WITHOUT the key - the line has no such member", () => {
    // The pre-key object is non-strict, so the unknown member is dropped
    // rather than refused; the host's live re-parse then fills `null`. A
    // peer on `1.16` cannot name a machine.
    const parsed = chatSubscribeV116.clientFrameSchema.parse({
      ...sendFrame,
      sentFromHostId: "host-mac",
    });
    expect(parsed).not.toHaveProperty("sentFromHostId");
  });
});
