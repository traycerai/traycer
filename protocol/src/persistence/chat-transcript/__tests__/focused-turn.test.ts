import { beforeEach, describe, expect, it } from "vitest";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  RETRY_IN_PROGRESS_ERROR_CODE,
  RETRY_RECOVERED_ERROR_CODE,
} from "@traycer/protocol/host/agent/gui/retry-feedback";
import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import { UNCHECKED_COMMAND_NOTICE_PREFIX } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  focusedTurnSlices,
  type FocusedSliceModel,
  type FocusedTurnSlice,
} from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import type {
  OpenChatEvent,
  OpenContentBlock,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  approval,
  ARTIFACT_STAMP,
  artifactOperation,
  commandBlock,
  errorBlock,
  eventOf,
  FAILURE_DETAIL,
  fileChange,
  INPUT_REQUEST_STAMP,
  interview,
  parseBlock,
  PERMISSION_REQUEST_STAMP,
  REACTION_STAMP,
  RECEIPT_PROVIDER_NOTICE,
  resetBlockSeq,
  sendToPerson,
  subagent,
  text,
  toolCall,
  type Block,
} from "./support/focused-records";

function runTurn(input: {
  readonly sliceBlocks: readonly (readonly Block[])[];
  readonly harnessId: string | null;
  readonly events: readonly OpenChatEvent[];
}): ReadonlyMap<number, FocusedSliceModel> {
  const blocksById = new Map<string, OpenContentBlock>();
  const slices: FocusedTurnSlice[] = [];
  const split = input.sliceBlocks.length > 1;
  input.sliceBlocks.forEach((rawSlice, chunkIndex) => {
    const blockIds: string[] = [];
    for (const raw of rawSlice) {
      const parsed = parseBlock(raw);
      blocksById.set(parsed.blockId, parsed);
      blockIds.push(parsed.blockId);
    }
    slices.push({ chunkIndex, split, blockIds });
  });
  const result = focusedTurnSlices({
    slices,
    blocksById,
    harnessId: input.harnessId,
    events: input.events,
  });
  if (result === "unknown") {
    throw new Error("expected turn slice models, got unknown");
  }
  return result;
}

function singleSlice(
  rawBlocks: readonly Block[],
  harnessId: string | null,
  events: readonly OpenChatEvent[],
): FocusedSliceModel {
  const model = runTurn({
    sliceBlocks: [rawBlocks],
    harnessId,
    events,
  }).get(0);
  if (model === undefined) {
    throw new Error("missing slice 0");
  }
  return model;
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focusedTurnSlices", () => {
  describe("nesting inside a subagent card", () => {
    it("drops nested question-only tools, nested file_change requests, and nested unchecked-command notices", () => {
      const nestedQuestion = singleSlice(
        [
          subagent({ blockId: "card-1" }),
          toolCall({
            blockId: "q-tool",
            parentBlockId: "card-1",
            request: INPUT_REQUEST_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(nestedQuestion.focusedClass).toBe("none");
      expect(nestedQuestion.drawnIds).toEqual([]);

      const nestedFileChange = singleSlice(
        [
          subagent({ blockId: "card-2" }),
          fileChange({
            blockId: "fc-1",
            parentBlockId: "card-2",
            request: PERMISSION_REQUEST_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(nestedFileChange.focusedClass).toBe("none");
      expect(nestedFileChange.drawnIds).toEqual([]);

      const nestedUnchecked = singleSlice(
        [
          subagent({ blockId: "card-3" }),
          text({
            blockId: `${UNCHECKED_COMMAND_NOTICE_PREFIX}c1`,
            parentBlockId: "card-3",
            providerNotice: {
              ...RECEIPT_PROVIDER_NOTICE,
              receipt: null,
            },
          }),
        ],
        "claude",
        [],
      );
      expect(nestedUnchecked.focusedClass).toBe("none");
      expect(nestedUnchecked.drawnIds).toEqual([]);
    });

    it("lifts a nested clean send to person and a nested artifact-stamped call", () => {
      const model = singleSlice(
        [
          subagent({ blockId: "card-1" }),
          sendToPerson({ blockId: "send-1", parentBlockId: "card-1" }),
          toolCall({
            blockId: "art-1",
            parentBlockId: "card-1",
            artifact: ARTIFACT_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("drawn");
      expect(model.drawnIds).toEqual(["send-1", "art-1"]);
    });
  });

  describe("error anchor selection", () => {
    it("draws only the last plain error across slices separated by a steer", () => {
      const models = runTurn({
        sliceBlocks: [
          [errorBlock({ blockId: "err-1" })],
          [errorBlock({ blockId: "err-2" })],
        ],
        harnessId: "claude",
        events: [],
      });
      expect(models.get(0)?.focusedClass).toBe("none");
      expect(models.get(0)?.drawnIds).toEqual([]);
      expect(models.get(1)?.focusedClass).toBe("drawn");
      expect(models.get(1)?.drawnIds).toEqual(["err-2"]);
    });

    it("prefers an error with failure set over a later plain error", () => {
      const models = runTurn({
        sliceBlocks: [
          [errorBlock({ blockId: "err-failure", failure: FAILURE_DETAIL })],
          [errorBlock({ blockId: "err-plain" })],
        ],
        harnessId: "claude",
        events: [],
      });
      expect(models.get(0)?.focusedClass).toBe("drawn");
      expect(models.get(0)?.drawnIds).toEqual(["err-failure"]);
      expect(models.get(1)?.focusedClass).toBe("none");
      expect(models.get(1)?.drawnIds).toEqual([]);
    });

    it("classes a queue-pause error alone and a nested error as none", () => {
      const queuePause = singleSlice(
        [
          errorBlock({
            blockId: "err-pause",
            code: QUEUE_PAUSED_AFTER_ERROR_CODE,
          }),
        ],
        "claude",
        [],
      );
      expect(queuePause.focusedClass).toBe("none");
      expect(queuePause.drawnIds).toEqual([]);

      const nestedError = singleSlice(
        [
          subagent({ blockId: "card-1" }),
          errorBlock({ blockId: "err-nested", parentBlockId: "card-1" }),
        ],
        "claude",
        [],
      );
      expect(nestedError.focusedClass).toBe("none");
      expect(nestedError.drawnIds).toEqual([]);
    });
  });

  describe("codex retry errors", () => {
    it("hides a slice containing only a RETRY_RECOVERED error", () => {
      const model = singleSlice(
        [
          errorBlock({
            blockId: "retry-ok",
            code: RETRY_RECOVERED_ERROR_CODE,
          }),
        ],
        "codex",
        [],
      );
      expect(model.hidden).toBe(true);
      expect(model.focusedClass).toBe("none");
      expect(model.drawnIds).toEqual([]);
    });

    it("classes an active retry while running as none because it renders as a notice", () => {
      const model = singleSlice(
        [
          errorBlock({
            blockId: "retry-live",
            code: RETRY_IN_PROGRESS_ERROR_CODE,
            message: "Reconnecting 1/3",
          }),
        ],
        "codex",
        [],
      );
      expect(model.hidden).toBe(false);
      expect(model.focusedClass).toBe("none");
      expect(model.drawnIds).toEqual([]);
    });
  });

  describe("artifact placement with retries and recovery replies", () => {
    it("filters a hidden Codex retry before placing a legacy sweep card in a finished turn", () => {
      const model = singleSlice(
        [
          sendToPerson({ blockId: "A", startedAt: 1, timestamp: 1 }),
          errorBlock({ blockId: "E", timestamp: 7 }),
          errorBlock({
            blockId: "retry-hidden",
            code: RETRY_IN_PROGRESS_ERROR_CODE,
            message: "Reconnecting 1/3",
            timestamp: 18,
          }),
          artifactOperation({
            blockId: "artifact-create-sweep:1",
            kind: "html",
            operation: "create",
            timestamp: 14,
          }),
        ],
        "codex",
        [eventOf("turn.completed", { turnId: "t-1", timestamp: 20 })],
      );
      expect(model.segments.map((segment) => segment.id)).toEqual([
        "A",
        "artifact-create-sweep:1",
        "E",
      ]);
    });

    it("keeps an empty text carrying an external reply stamp, in placed order and classed full", () => {
      const reply = text({
        blockId: "X",
        text: "",
        timestamp: 10,
        externalReply: { sendId: "rec", status: "refused" },
      });
      const model = singleSlice(
        [
          sendToPerson({ blockId: "A", startedAt: 1, timestamp: 1 }),
          reply,
          artifactOperation({
            blockId: "card",
            kind: "html",
            operation: "create",
            timestamp: 4,
          }),
        ],
        "claude",
        [],
      );
      expect(model.segments.map((segment) => segment.id)).toEqual([
        "A",
        "card",
        "X",
      ]);
      expect(model.focusedClass).toBe("full");
      expect(singleSlice([reply], "claude", []).focusedClass).toBe("full");
      expect(
        singleSlice([text({ blockId: "empty", text: "" })], "claude", [])
          .focusedClass,
      ).toBe("none");
    });
  });

  describe("routing settled notice", () => {
    it("draws the last top-level receipt notice with the anchor on the anchor's slice, and drops one on another slice", () => {
      const models = runTurn({
        sliceBlocks: [
          [
            text({
              blockId: "notice-other-slice",
              text: "",
              providerNotice: RECEIPT_PROVIDER_NOTICE,
            }),
          ],
          [
            text({
              blockId: "notice-first",
              text: "",
              providerNotice: RECEIPT_PROVIDER_NOTICE,
            }),
            text({
              blockId: "notice-last",
              text: "",
              providerNotice: RECEIPT_PROVIDER_NOTICE,
            }),
            errorBlock({ blockId: "err-anchor", failure: FAILURE_DETAIL }),
          ],
        ],
        harnessId: "claude",
        events: [],
      });
      expect(models.get(0)?.focusedClass).toBe("none");
      expect(models.get(0)?.drawnIds).toEqual([]);
      expect(models.get(1)?.focusedClass).toBe("drawn");
      expect(models.get(1)?.drawnIds).toEqual(["notice-last", "err-anchor"]);
    });
  });

  describe("promotion, suppression, and homing", () => {
    it("classes a clean person send promoted to a card by a private text child as none", () => {
      const model = singleSlice(
        [
          sendToPerson({ blockId: "send-card" }),
          text({ blockId: "private-child", parentBlockId: "send-card" }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("none");
      expect(model.drawnIds).toEqual([]);
    });

    it("classes artifact-stamped spawn and edit tool calls as none when suppressed", () => {
      const spawnSuppressed = singleSlice(
        [
          toolCall({
            blockId: "spawn-1",
            toolName: "Agent",
            artifact: ARTIFACT_STAMP,
          }),
          subagent({ blockId: "sub-1", spawnToolCallId: "spawn-1" }),
        ],
        "claude",
        [],
      );
      expect(spawnSuppressed.focusedClass).toBe("none");
      expect(spawnSuppressed.drawnIds).toEqual([]);

      const editSuppressed = singleSlice(
        [
          toolCall({
            blockId: "edit-1",
            toolName: "Edit",
            artifact: ARTIFACT_STAMP,
          }),
          fileChange({ blockId: "edit-1:file-change:0", request: null }),
        ],
        "claude",
        [],
      );
      expect(editSuppressed.focusedClass).toBe("none");
      expect(editSuppressed.drawnIds).toEqual([]);
    });

    it("hides a slice whose blocks all homed to an earlier card's slice", () => {
      const models = runTurn({
        sliceBlocks: [
          [subagent({ blockId: "card-1" })],
          [sendToPerson({ blockId: "lifted-send", parentBlockId: "card-1" })],
        ],
        harnessId: "claude",
        events: [],
      });
      expect(models.get(0)?.focusedClass).toBe("drawn");
      expect(models.get(0)?.drawnIds).toEqual(["lifted-send"]);
      expect(models.get(1)?.hidden).toBe(true);
      expect(models.get(1)?.focusedClass).toBe("none");
      expect(models.get(1)?.drawnIds).toEqual([]);
    });
  });

  describe("interviews, approvals, and bot reactions", () => {
    it("handles an open interview with a clean send, an open interview alone, and a forked unanswered interview", () => {
      const withSend = singleSlice(
        [
          interview({ blockId: "iv-open", status: "streaming" }),
          sendToPerson({ blockId: "send-1" }),
        ],
        "claude",
        [],
      );
      expect(withSend.focusedClass).toBe("drawn");
      expect(withSend.drawnIds).toEqual(["send-1"]);
      expect(withSend.pendingInterviewIds).toEqual(["iv-open"]);

      const alone = singleSlice(
        [interview({ blockId: "iv-alone", status: "streaming" })],
        "claude",
        [],
      );
      expect(alone.focusedClass).toBe("pending");
      expect(alone.drawnIds).toEqual([]);
      expect(alone.pendingInterviewIds).toEqual(["iv-alone"]);

      const forked = singleSlice(
        [
          interview({
            blockId: "iv-forked",
            status: "streaming",
            metadata: { forkedWithoutAnswer: true },
          }),
        ],
        "claude",
        [],
      );
      expect(forked.focusedClass).toBe("none");
      expect(forked.drawnIds).toEqual([]);
      expect(forked.pendingInterviewIds).toEqual([]);
    });

    it("handles an open approval, a decided approval, and a bare permission-waiting denial", () => {
      const openApproval = singleSlice(
        [approval({ blockId: "ap-open", decision: null })],
        "claude",
        [],
      );
      expect(openApproval.focusedClass).toBe("none");
      expect(openApproval.drawnIds).toEqual([]);
      expect(openApproval.pendingApprovalIds).toEqual(["ap-open"]);

      const decidedApproval = singleSlice(
        [
          approval({
            blockId: "ap-decided",
            decision: { approved: true, reason: null },
          }),
        ],
        "claude",
        [],
      );
      expect(decidedApproval.focusedClass).toBe("drawn");
      expect(decidedApproval.drawnIds).toEqual(["ap-decided"]);

      const bareWaitingDenial = singleSlice(
        [
          approval({
            blockId: "ap-repeat",
            request: null,
            decision: {
              approved: false,
              reason: `${PERMISSION_WAITING_REASON_OPENING} another request`,
            },
          }),
        ],
        "claude",
        [],
      );
      expect(bareWaitingDenial.focusedClass).toBe("none");
      expect(bareWaitingDenial.drawnIds).toEqual([]);
    });

    it("classes a top-level bot reaction tool as decoration, and a nested one the same", () => {
      const topLevel = singleSlice(
        [
          toolCall({
            blockId: "react-top",
            toolName: "traycer_react",
            personReaction: REACTION_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(topLevel.focusedClass).toBe("decoration");
      expect(topLevel.drawnIds).toEqual([]);
      expect(topLevel.decorationIds).toEqual(["react-top"]);

      const nested = singleSlice(
        [
          subagent({ blockId: "card-1" }),
          toolCall({
            blockId: "react-nested",
            toolName: "traycer_react",
            parentBlockId: "card-1",
            personReaction: REACTION_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(nested.focusedClass).toBe("decoration");
      expect(nested.drawnIds).toEqual([]);
      expect(nested.decorationIds).toEqual(["react-nested"]);
    });

    it("classes a card holding only a nested bot reaction as decoration", () => {
      const model = singleSlice(
        [
          subagent({ blockId: "card-only" }),
          toolCall({
            blockId: "react-only",
            toolName: "traycer_react",
            parentBlockId: "card-only",
            personReaction: REACTION_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("decoration");
      expect(model.decorationIds).toEqual(["react-only"]);
    });

    it("classes a top-level reaction with a nested clear as decoration", () => {
      const model = singleSlice(
        [
          toolCall({
            blockId: "react-top",
            toolName: "traycer_react",
            personReaction: REACTION_STAMP,
          }),
          subagent({ blockId: "card-1" }),
          toolCall({
            blockId: "clear-nested",
            toolName: "traycer_react",
            parentBlockId: "card-1",
            personReaction: { ...REACTION_STAMP, emoji: null },
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("decoration");
      expect([...model.decorationIds].sort()).toEqual([
        "clear-nested",
        "react-top",
      ]);
    });

    it("keeps a slice with a pending interview and a nested reaction pending, the reaction a decoration", () => {
      const model = singleSlice(
        [
          interview({ blockId: "iv-open", status: "streaming" }),
          subagent({ blockId: "card-1" }),
          toolCall({
            blockId: "react-nested",
            toolName: "traycer_react",
            parentBlockId: "card-1",
            personReaction: REACTION_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("pending");
      expect(model.pendingInterviewIds).toEqual(["iv-open"]);
      expect(model.decorationIds).toContain("react-nested");
    });

    it("keeps a reaction decoration on a drawn artifact-stamped tool call", () => {
      const model = singleSlice(
        [
          toolCall({
            blockId: "art-react",
            toolName: "WriteArtifact",
            artifact: ARTIFACT_STAMP,
            personReaction: REACTION_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("drawn");
      expect(model.drawnIds).toEqual(["art-react"]);
      expect(model.decorationIds).toEqual(["art-react"]);
    });

    it("keeps a reaction decoration on a drawn input-request tool call", () => {
      const model = singleSlice(
        [
          toolCall({
            blockId: "req-react",
            toolName: "Ask",
            request: INPUT_REQUEST_STAMP,
            personReaction: REACTION_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("drawn");
      expect(model.drawnIds).toEqual(["req-react"]);
      expect(model.decorationIds).toEqual(["req-react"]);
    });

    it("keeps a non-drawn reaction tool in decorationIds only", () => {
      const model = singleSlice(
        [
          toolCall({
            blockId: "react-only",
            toolName: "traycer_react",
            personReaction: REACTION_STAMP,
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("decoration");
      expect(model.drawnIds).toEqual([]);
      expect(model.decorationIds).toEqual(["react-only"]);
    });

    it("records drawnIds as a membership set without promising display order", () => {
      const model = singleSlice(
        [
          sendToPerson({ blockId: "A", timestamp: 1 }),
          toolCall({
            blockId: "Q",
            toolName: "Ask",
            timestamp: 10,
            request: {
              ...INPUT_REQUEST_STAMP,
              settlement: {
                outcome: "answered",
                at: 11,
                by: "owner",
                answers: [],
                note: null,
              },
            },
          }),
          artifactOperation({
            blockId: "artifact",
            kind: "html",
            operation: "create",
            timestamp: 4,
          }),
        ],
        "claude",
        [],
      );
      expect(model.focusedClass).toBe("drawn");
      expect(model.drawnIds.length).toBe(3);
      expect(new Set(model.drawnIds)).toEqual(new Set(["A", "Q", "artifact"]));
    });

    it("classes a top-level gh pr create command as decoration, and nested or plain-text mentions as none", () => {
      const topLevel = singleSlice(
        [
          commandBlock({
            blockId: "pr-cmd-top",
            command: "gh pr create --repo owner/repo --title t",
          }),
        ],
        "claude",
        [],
      );
      expect(topLevel.focusedClass).toBe("decoration");
      expect(topLevel.drawnIds).toEqual([]);
      expect(topLevel.decorationIds).toEqual(["pr-cmd-top"]);

      const nested = singleSlice(
        [
          subagent({ blockId: "card-1" }),
          commandBlock({
            blockId: "pr-cmd-nested",
            parentBlockId: "card-1",
            command: "gh pr create --repo owner/repo --title t",
          }),
        ],
        "claude",
        [],
      );
      expect(nested.focusedClass).toBe("none");
      expect(nested.drawnIds).toEqual([]);
      expect(nested.decorationIds).toEqual([]);

      const plainText = singleSlice(
        [text({ blockId: "pr-prose", text: "gh pr create" })],
        "claude",
        [],
      );
      expect(plainText.focusedClass).toBe("none");
      expect(plainText.drawnIds).toEqual([]);
      expect(plainText.decorationIds).toEqual([]);
    });

    it("classes a shell-wrapped gh pr create command and a github/create_pull_request tool as decoration", () => {
      const wrappedCmd = singleSlice(
        [
          commandBlock({
            blockId: "pr-wrapped",
            command: "/bin/zsh -lc 'gh pr create --repo Acme/A'",
          }),
        ],
        "claude",
        [],
      );
      expect(wrappedCmd.focusedClass).toBe("decoration");
      expect(wrappedCmd.drawnIds).toEqual([]);
      expect(wrappedCmd.decorationIds).toEqual(["pr-wrapped"]);

      const prefixedTool = singleSlice(
        [
          toolCall({
            blockId: "pr-github-tool",
            toolName: "github/create_pull_request",
            inputDetail: {
              kind: "fields",
              entries: [
                { key: "owner", label: "Owner", value: "Acme" },
                { key: "repo", label: "Repo", value: "A" },
              ],
            },
          }),
        ],
        "claude",
        [],
      );
      expect(prefixedTool.focusedClass).toBe("decoration");
      expect(prefixedTool.drawnIds).toEqual([]);
      expect(prefixedTool.decorationIds).toEqual(["pr-github-tool"]);
    });
  });

  describe("unknown turn fallback", () => {
    it("returns unknown when a slice names a missing block id or repeats a block id", () => {
      const onlyBlock = parseBlock(text({ blockId: "b-present" }));
      const blocksById = new Map<string, OpenContentBlock>([
        [onlyBlock.blockId, onlyBlock],
      ]);

      expect(
        focusedTurnSlices({
          slices: [{ chunkIndex: 0, split: false, blockIds: ["b-missing"] }],
          blocksById,
          harnessId: "claude",
          events: [],
        }),
      ).toBe("unknown");

      expect(
        focusedTurnSlices({
          slices: [
            { chunkIndex: 0, split: true, blockIds: ["b-present"] },
            { chunkIndex: 1, split: true, blockIds: ["b-present"] },
          ],
          blocksById,
          harnessId: "claude",
          events: [],
        }),
      ).toBe("unknown");
    });
  });

  describe("recovery replies", () => {
    const stamped = (blockId: string): Block =>
      text({
        blockId,
        text: "![chart](chart.png)",
        externalReply: { sendId: "send-1", status: "posted" },
      });

    it("classifies a slice holding a stamped text as full, alone or with a drawn send, and ordinary text with a send as drawn", () => {
      const stampedOnly = singleSlice([stamped("reply-1")], "claude", []);
      expect(stampedOnly.focusedClass).toBe("full");

      const mixed = singleSlice(
        [sendToPerson({ blockId: "send-1" }), stamped("reply-2")],
        "claude",
        [],
      );
      expect(mixed.focusedClass).toBe("full");

      const control = singleSlice(
        [
          text({ blockId: "prose-1", text: "ordinary" }),
          sendToPerson({ blockId: "send-2" }),
        ],
        "claude",
        [],
      );
      expect(control.focusedClass).toBe("drawn");
    });
  });
});
