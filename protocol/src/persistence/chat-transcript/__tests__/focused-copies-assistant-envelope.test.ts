/**
 * Field spec — what the app reads of an assistant record
 * (`addAssistantMessageToAccumulator` and `renderAssistantTurnSlice` in
 * `clients/gui-app/src/stores/chats/rendered-messages.ts`, and
 * `resolveAgentSenderDisplay`, `resolveAgentReasoningLabel`, and
 * `resolveAgentServiceTierLabel` in `lib/chat/sender-display.ts`), and what
 * `assistantEnvelopeCopy(record, blocks, details, live)` keeps:
 *
 * - The sender's `harnessId` always: it sets error visibility and the provider.
 * - With `details` only (`FocusedTurnDetails`):
 *   - model: sender `agentId` and `displayName`, from the first record;
 *   - `reasoningEffort`, `serviceTier`, and `envCredentialVar`: the first
 *     non-null (env var validated as a bare variable name);
 *   - `costUsd`: the latest non-null, drawn only when above 0 (zeroed token
 *     counts, no optional token keys);
 *   - `profileLabel`: drawn from `turnProfile.labelSnapshot`, else `profileId`
 *     null gives `"Terminal account"` and non-null gives `"profile"`.
 * - `messageId`, `turnId`, `startedAt`; image resolutions referenced by visible replies.
- A credential variable keeps any variable name at any length; one that is not
  a name makes the whole copy `null` (the row is sent whole).
- `blocks` are deep-copied, never shared.
- `timestamp`: the record's `startedAt` when `live` and the record has a turn
  id and a start (a private streaming update moves its own time); otherwise
  its own (finished turns, and a record of no turn, whose time names it).
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  assistantEnvelopeCopy,
  type FocusedTurnDetails,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  assistantTurnWith,
  errorBlock,
  parseBlock,
  resetBlockSeq,
  sendToPerson,
  text,
} from "./support/focused-records";

type AssistantRecord = Extract<OpenMessage, { readonly role: "assistant" }>;

function envelope(
  record: AssistantRecord,
  blocks: readonly OpenContentBlock[],
  details: FocusedTurnDetails | null,
  live: boolean,
): AssistantRecord {
  const copy = assistantEnvelopeCopy(record, blocks, details, live);
  if (copy === null) throw new Error("expected an envelope copy, got null");
  return copy;
}

function sortedJsonKeys(value: unknown): readonly string[] {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected JSON object");
  }
  return Object.keys(parsed).sort();
}

function assertParsesAsAssistantMessage(
  copy: AssistantRecord,
): AssistantRecord {
  const parsed = messageSchema.parse(copy);
  if (parsed.role !== "assistant") {
    throw new Error("expected parsed assistant message");
  }
  return copy;
}

const PRIVATE_MARKERS = [
  "PRIVATE-MODEL",
  "PRIVATE-NAME",
  "PRIVATE-R",
  "PRIVATE-T",
  "PRIVATE-EFFORT",
  "PRIVATE-TIER",
  "PRIVATE_VAR",
  "PRIVATE-PROFILE",
  "PRIVATE-LABEL",
  "PRIVATE-IMG-SRC",
  "PRIVATE-ANN",
  "PRIVATE-OPT",
  "PRIVATE-Q",
  "PRIVATE-PROSE",
  "7.43",
  "111",
  "222",
] as const;

function richOriginal(extra: Record<string, unknown>): AssistantRecord {
  return assistantTurnWith(
    [text({ blockId: "t-prose", text: "PRIVATE-PROSE" })],
    "turn-1",
    {
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "PRIVATE-MODEL",
        displayName: "PRIVATE-NAME",
        reply: { expectsReply: true, responseId: "PRIVATE-R" },
        inReplyTo: "PRIVATE-T",
      },
      usage: {
        inputTokens: 111,
        outputTokens: 222,
        totalTokens: 333,
        cacheReadInputTokens: 11,
        cacheCreationInputTokens: 22,
        contextTokens: 44,
        contextWindow: 1000,
        contextBaselineTokens: 5,
        costUsd: 7.43,
      },
      reasoningEffort: "PRIVATE-EFFORT",
      serviceTier: "PRIVATE-TIER",
      envCredentialVar: "PRIVATE_VAR",
      turnProfile: {
        profileId: "PRIVATE-PROFILE",
        labelSnapshot: "PRIVATE-LABEL",
      },
      imageResolutions: [
        {
          blockId: "b-img",
          source: "PRIVATE-IMG-SRC",
          canonicalSource: "PRIVATE-IMG-SRC",
          state: "resolved",
          attachmentHash: "a".repeat(64),
          mediaType: "image/png",
        },
      ],
      announcement: { kind: "proposal", link: "PRIVATE-ANN" },
      options: ["PRIVATE-OPT"],
      question: {
        requestId: "q-1",
        questions: [
          {
            text: "PRIVATE-Q",
            options: ["yes"],
            allowFreeText: false,
            settlement: null,
          },
        ],
      },
      ...extra,
    },
  );
}

const SAMPLE_DETAILS: FocusedTurnDetails = {
  agentId: "gpt-x",
  displayName: "GPT X",
  reasoningEffort: "high",
  serviceTier: "fast",
  envCredentialVar: "OPENAI_API_KEY",
  profileLabel: "Work",
  costUsd: 0.42,
  costEstimated: false,
};

beforeEach(() => {
  resetBlockSeq();
});

describe("focused-copies assistant envelope", () => {
  it("keeps only harnessId and identity when details is null, dropping all original details and prose", () => {
    const orig = richOriginal({});
    const copy = assertParsesAsAssistantMessage(
      envelope(orig, [], null, false),
    );

    expect(copy.messageId).toBe(orig.messageId);
    expect(copy.turnId).toBe(orig.turnId);
    expect(copy.startedAt).toBe(orig.startedAt);
    expect(copy.timestamp).toBe(orig.timestamp);
    expect(copy.sender).toEqual({
      type: "agent",
      harnessId: "codex",
      agentId: "-",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    expect(copy.reasoningEffort).toBeNull();
    expect(copy.serviceTier).toBeNull();
    expect(copy.envCredentialVar).toBeNull();
    expect(copy.usage).toBeNull();
    expect(copy.turnProfile).toBeUndefined();
    expect(copy.imageResolutions).toEqual([]);
    expect(copy.blocks).toEqual([]);

    const json = JSON.stringify(copy);
    for (const marker of PRIVATE_MARKERS) {
      expect(json, marker).not.toContain(marker);
    }
  });

  it("populates model, effort, tier, env, cost-only usage, and profile label from details while stripping original markers", () => {
    const orig = richOriginal({});
    const copy = assertParsesAsAssistantMessage(
      envelope(orig, [], SAMPLE_DETAILS, false),
    );

    expect(copy.sender).toEqual({
      type: "agent",
      harnessId: "codex",
      agentId: "gpt-x",
      displayName: "GPT X",
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    expect(copy.reasoningEffort).toBe("high");
    expect(copy.serviceTier).toBe("fast");
    expect(copy.envCredentialVar).toBe("OPENAI_API_KEY");
    expect(copy.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0.42,
    });
    expect(sortedJsonKeys(copy.usage)).toEqual([
      "costUsd",
      "inputTokens",
      "outputTokens",
      "totalTokens",
    ]);
    expect(copy.turnProfile).toEqual({
      profileId: "-",
      labelSnapshot: "Work",
    });

    const json = JSON.stringify(copy);
    for (const marker of PRIVATE_MARKERS) {
      expect(json, marker).not.toContain(marker);
    }
  });

  it("handles edge detail values: zero/null cost, a long env var kept, a malformed one making the copy null, and null profileLabel", () => {
    const orig = richOriginal({});

    const zeroCost = assertParsesAsAssistantMessage(
      envelope(orig, [], { ...SAMPLE_DETAILS, costUsd: 0 }, false),
    );
    expect(zeroCost.usage).toBeNull();

    const nullCost = assertParsesAsAssistantMessage(
      envelope(orig, [], { ...SAMPLE_DETAILS, costUsd: null }, false),
    );
    expect(nullCost.usage).toBeNull();

    const estimated = assertParsesAsAssistantMessage(
      envelope(orig, [], { ...SAMPLE_DETAILS, costEstimated: true }, false),
    );
    expect(estimated.usage?.costEstimated).toBe(true);

    const longEnv = assertParsesAsAssistantMessage(
      envelope(
        orig,
        [],
        { ...SAMPLE_DETAILS, envCredentialVar: "A".repeat(129) },
        false,
      ),
    );
    expect(longEnv.envCredentialVar).toBe("A".repeat(129));

    expect(
      assistantEnvelopeCopy(
        orig,
        [],
        { ...SAMPLE_DETAILS, envCredentialVar: "BAD VAR;x" },
        false,
      ),
    ).toBeNull();

    const noProfile = assertParsesAsAssistantMessage(
      envelope(
        orig,
        [],
        {
          ...SAMPLE_DETAILS,
          profileLabel: null,
        },
        false,
      ),
    );
    expect(noProfile.turnProfile).toBeUndefined();
  });

  it("produces identical JSON for originals differing only in invisible fields, and changes when details.costUsd changes", () => {
    const origA = richOriginal({});
    const origB = richOriginal({
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "OTHER-MODEL",
        displayName: "OTHER-NAME",
        reply: { expectsReply: false },
        inReplyTo: "OTHER-REPLY",
      },
      usage: {
        inputTokens: 9999,
        outputTokens: 8888,
        totalTokens: 18887,
        costUsd: 99.99,
      },
      reasoningEffort: "low",
      serviceTier: "standard",
      envCredentialVar: "OTHER_VAR",
      turnProfile: {
        profileId: "OTHER-PROFILE",
        labelSnapshot: "OTHER-LABEL",
      },
      imageResolutions: [],
    });

    const copyA = assertParsesAsAssistantMessage(
      envelope(origA, [], SAMPLE_DETAILS, false),
    );
    const copyB = assertParsesAsAssistantMessage(
      envelope(origB, [], SAMPLE_DETAILS, false),
    );
    expect(JSON.stringify(copyA)).toBe(JSON.stringify(copyB));

    const copyNewCost = assertParsesAsAssistantMessage(
      envelope(origA, [], { ...SAMPLE_DETAILS, costUsd: 1.25 }, false),
    );
    expect(JSON.stringify(copyNewCost)).not.toBe(JSON.stringify(copyA));
  });

  it("copies the handed-in blocks array by value so later mutations do not affect the copy", () => {
    const orig = richOriginal({});
    const sendBlock = parseBlock(sendToPerson({ blockId: "send-1" }));
    const handed: OpenContentBlock[] = [sendBlock];

    const copy = assertParsesAsAssistantMessage(
      envelope(orig, handed, SAMPLE_DETAILS, false),
    );
    expect(copy.blocks).toEqual([sendBlock]);
    expect(copy.blocks).not.toBe(handed);

    handed.push(parseBlock(sendToPerson({ blockId: "send-2" })));
    expect(copy.blocks).toEqual([sendBlock]);
  });

  it("detaches nested block data: a later change to the original block does not reach the copy", () => {
    const orig = richOriginal({});
    const block = parseBlock(sendToPerson({ blockId: "send-alias" }));
    if (block.type !== "tool_call" || block.agentMessageSend == null) {
      throw new Error("expected a send block");
    }
    const copy = envelope(orig, [block], SAMPLE_DETAILS, false);
    const before = JSON.stringify(copy);
    expect(before).toContain("done");

    block.agentMessageSend.message = "changed";

    expect(JSON.stringify(copy)).toBe(before);
    expect(JSON.stringify(copy)).not.toContain("changed");
  });

  it("makes the whole copy null for a malformed credential variable, whatever else the record holds", () => {
    const orig = richOriginal({});
    const sendBlock = parseBlock(sendToPerson({ blockId: "send-null" }));
    expect(
      assistantEnvelopeCopy(
        orig,
        [sendBlock],
        { ...SAMPLE_DETAILS, envCredentialVar: "1BAD" },
        true,
      ),
    ).toBeNull();
  });

  describe("identity and lifecycle", () => {
    function record(
      turnId: string | null,
      extra: Record<string, unknown>,
      blocks: readonly Record<string, unknown>[],
    ): AssistantRecord {
      return assistantTurnWith(blocks, turnId ?? "unused", {
        turnId,
        sender: {
          type: "agent",
          harnessId: "claude",
          agentId: "a-1",
          displayName: null,
          reply: { expectsReply: false },
          inReplyTo: null,
        },
        ...extra,
      });
    }

    it("a running turn's copy carries its own ids and takes its start as the time", () => {
      const orig = record(
        "turn-run",
        { messageId: "msg-run", startedAt: 7000, timestamp: 7400 },
        [sendToPerson({ blockId: "s-run" })],
      );
      const copy = assertParsesAsAssistantMessage(
        envelope(orig, [], SAMPLE_DETAILS, true),
      );
      expect(copy.messageId).toBe("msg-run");
      expect(copy.turnId).toBe("turn-run");
      expect(copy.startedAt).toBe(7000);
      expect(copy.timestamp).toBe(7000);
      expect(copy.sender.type === "agent" && copy.sender.harnessId).toBe(
        "claude",
      );
    });

    it("a finished turn's copy keeps its own time", () => {
      const orig = record(
        "turn-done",
        { messageId: "msg-done", startedAt: 8000, timestamp: 8900 },
        [sendToPerson({ blockId: "s-done" })],
      );
      const copy = envelope(orig, [], SAMPLE_DETAILS, false);
      expect(copy.messageId).toBe("msg-done");
      expect(copy.turnId).toBe("turn-done");
      expect(copy.startedAt).toBe(8000);
      expect(copy.timestamp).toBe(8900);
    });

    it("failed and stopped turns keep their own time and harness", () => {
      const failed = record(
        "turn-fail",
        { messageId: "msg-fail", startedAt: 9000, timestamp: 9500 },
        [errorBlock({ blockId: "e-fail" })],
      );
      const failedCopy = envelope(
        failed,
        [parseBlock(errorBlock({ blockId: "e-fail" }))],
        SAMPLE_DETAILS,
        false,
      );
      expect(failedCopy.messageId).toBe("msg-fail");
      expect(failedCopy.turnId).toBe("turn-fail");
      expect(failedCopy.startedAt).toBe(9000);
      expect(failedCopy.timestamp).toBe(9500);
      expect(
        failedCopy.sender.type === "agent" && failedCopy.sender.harnessId,
      ).toBe("claude");
      expect(failedCopy.blocks.map((b) => b.type)).toEqual(["error"]);

      const stopped = record(
        "turn-stop",
        { messageId: "msg-stop", startedAt: 11000, timestamp: 11250 },
        [text({ blockId: "t-stop" })],
      );
      const stoppedCopy = envelope(stopped, [], SAMPLE_DETAILS, false);
      expect(stoppedCopy.messageId).toBe("msg-stop");
      expect(stoppedCopy.turnId).toBe("turn-stop");
      expect(stoppedCopy.startedAt).toBe(11000);
      expect(stoppedCopy.timestamp).toBe(11250);
      expect(
        stoppedCopy.sender.type === "agent" && stoppedCopy.sender.harnessId,
      ).toBe("claude");
    });

    it("a record of no turn keeps its own time even when live, since it names its turn", () => {
      const legacy = record(
        null,
        { messageId: "msg-legacy", startedAt: 5000, timestamp: 5600 },
        [text({ blockId: "t-legacy" })],
      );
      const copy = envelope(legacy, [], SAMPLE_DETAILS, true);
      expect(copy.messageId).toBe("msg-legacy");
      expect(copy.turnId).toBeNull();
      expect(copy.startedAt).toBe(5000);
      expect(copy.timestamp).toBe(5600);
    });

    it("a running turn encodes the same while its private time moves, and differently when not live", () => {
      const early = record(
        "turn-live",
        { messageId: "msg-live", startedAt: 100, timestamp: 180 },
        [text({ blockId: "t-live" })],
      );
      const later = record(
        "turn-live",
        { messageId: "msg-live", startedAt: 100, timestamp: 200 },
        [text({ blockId: "t-live" })],
      );
      expect(JSON.stringify(envelope(early, [], SAMPLE_DETAILS, true))).toBe(
        JSON.stringify(envelope(later, [], SAMPLE_DETAILS, true)),
      );
      expect(
        JSON.stringify(envelope(early, [], SAMPLE_DETAILS, false)),
      ).not.toBe(JSON.stringify(envelope(later, [], SAMPLE_DETAILS, false)));
    });
  });

  it("keeps only image resolutions used by the visible reply on this record", () => {
    const image = (source: string) => ({
      source,
      canonicalSource: source,
      state: "resolved",
      width: 96,
      height: 52,
      mediaType: "image/png",
      attachmentHash: "a".repeat(64),
    });
    const plot = image("file:///tmp/plot.png");
    const other = image("/hidden/plot.png");
    const label = image("/home/chart 2.png");
    const blocked = {
      ...image("file:///home/blocked.png"),
      state: "blocked",
      width: null,
      height: null,
      mediaType: null,
      attachmentHash: null,
    };
    const remote = "https://example.org/chart.png";
    const encoded = image("file:///tmp/p%20x.png");
    const literal = image("file:///tmp/p%2520x.png");
    const visible = [
      `![remote](${remote}) ![space](${encoded.source}) ![percent](${literal.source})`,
      "![plot](file:///tmp/plot.png) ![again](file:///tmp/plot.png) ![chart][figure]",
      "[figure]: /home/chart%202.png",
      "![blocked](file:///home/blocked.png)",
      "`![hidden](/hidden/plot.png)`",
      "<!-- ![hidden](/hidden/plot.png) -->",
      "[link](/hidden/plot.png)",
    ].join("\n\n");
    const call = sendToPerson({
      toolName: "traycer_reply",
      reading: "must_read",
      agentMessageSend: {
        receiverAgentId: "person",
        message: visible,
        responseId: null,
        expectReply: false,
      },
    });
    const original = assistantTurnWith(
      [text({ text: "![private](/hidden/plot.png)" }), call],
      "turn-1",
      {
        imageResolutions: [
          other,
          plot,
          label,
          blocked,
          { ...blocked, source: remote, canonicalSource: remote },
          encoded,
          literal,
        ],
      },
    );
    const copy = envelope(original, [parseBlock(call)], null, false);
    expect(assertParsesAsAssistantMessage(copy).imageResolutions).toEqual([
      plot,
      label,
      blocked,
      encoded,
      literal,
    ]);
    expect(copy.imageResolutions[0]).not.toBe(original.imageResolutions[1]);
    expect(envelope(original, [], null, false).imageResolutions).toEqual([]);
  });
});
