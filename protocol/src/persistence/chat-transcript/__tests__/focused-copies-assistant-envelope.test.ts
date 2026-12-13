/**
 * Field spec — what the app reads of an assistant record
 * (`addAssistantMessageToAccumulator` and `renderAssistantTurnSlice` in
 * `clients/gui-app/src/stores/chats/rendered-messages.ts`, and
 * `resolveAgentSenderDisplay`, `resolveAgentReasoningLabel`, and
 * `resolveAgentServiceTierLabel` in `lib/chat/sender-display.ts`), and what
 * `assistantEnvelopeCopy(record, blocks, details)` keeps:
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
 * - `messageId`, `turnId`, `startedAt`, `timestamp`; `blocks` as handed.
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
  parseBlock,
  resetBlockSeq,
  sendToPerson,
  text,
} from "./support/focused-records";

type AssistantRecord = Extract<OpenMessage, { readonly role: "assistant" }>;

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
};

beforeEach(() => {
  resetBlockSeq();
});

describe("focused-copies assistant envelope", () => {
  it("keeps only harnessId and identity when details is null, dropping all original details and prose", () => {
    const orig = richOriginal({});
    const copy = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(orig, [], null),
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
      assistantEnvelopeCopy(orig, [], SAMPLE_DETAILS),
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

  it("handles edge detail values: zero/null cost, invalid/overlong env var, and null profileLabel", () => {
    const orig = richOriginal({});

    const zeroCost = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(orig, [], { ...SAMPLE_DETAILS, costUsd: 0 }),
    );
    expect(zeroCost.usage).toBeNull();

    const nullCost = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(orig, [], { ...SAMPLE_DETAILS, costUsd: null }),
    );
    expect(nullCost.usage).toBeNull();

    const badEnv = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(orig, [], {
        ...SAMPLE_DETAILS,
        envCredentialVar: "BAD VAR;x",
      }),
    );
    expect(badEnv.envCredentialVar).toBeNull();
    expect(JSON.stringify(badEnv)).not.toContain("BAD VAR;x");

    const overlongEnv = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(orig, [], {
        ...SAMPLE_DETAILS,
        envCredentialVar: "A".repeat(129),
      }),
    );
    expect(overlongEnv.envCredentialVar).toBeNull();

    const noProfile = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(orig, [], {
        ...SAMPLE_DETAILS,
        profileLabel: null,
      }),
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
      assistantEnvelopeCopy(origA, [], SAMPLE_DETAILS),
    );
    const copyB = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(origB, [], SAMPLE_DETAILS),
    );
    expect(JSON.stringify(copyA)).toBe(JSON.stringify(copyB));

    const copyNewCost = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(origA, [], { ...SAMPLE_DETAILS, costUsd: 1.25 }),
    );
    expect(JSON.stringify(copyNewCost)).not.toBe(JSON.stringify(copyA));
  });

  it("copies the handed-in blocks array by value so later mutations do not affect the copy", () => {
    const orig = richOriginal({});
    const sendBlock = parseBlock(sendToPerson({ blockId: "send-1" }));
    const handed: OpenContentBlock[] = [sendBlock];

    const copy = assertParsesAsAssistantMessage(
      assistantEnvelopeCopy(orig, handed, SAMPLE_DETAILS),
    );
    expect(copy.blocks).toEqual([sendBlock]);
    expect(copy.blocks).not.toBe(handed);

    handed.push(parseBlock(sendToPerson({ blockId: "send-2" })));
    expect(copy.blocks).toEqual([sendBlock]);
  });
});
