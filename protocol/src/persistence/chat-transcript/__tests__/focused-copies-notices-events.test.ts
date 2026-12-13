/**
 * Field spec — what each bots-view card reads, and what each copy keeps:
 *
 * - Anchor error (`anchorErrorCopy`):
 *   `message`, `code`, and `failure.reason`; `recoverable` is `false`;
 *   `failure.resetsAt`, `resetsAtSource`, `scope`, and `providerDetail` are
 *   all `undefined`.
 * - Notice (`noticeCopy`):
 *   `details` is always `[]`, `metadata` is `null`, `text` is `""`.
 *   - Settled routing notice: keeps `title`, `message`, and `receipt.steps`
 *     (`kind`, `providerLabel`, `modelLabel`, `profileLabel`, `resumedAt`,
 *     `endedLabel`) with `receipt.causeLabel` `""`.
 *   - Unchecked-command notice (`isUncheckedCommandNoticeId`): keeps only
 *     `message`, with `title` `""` and `receipt` `null`.
 *   - Plain text (no `providerNotice`): returns `null`.
 * - Artifact card (`artifactOperationCopy`):
 *   keeps `artifactId`, `kind`, `operation`, `title`, `beforeHash`, `afterHash`.
 * - Events (`focusedEventCopy`):
 *   every copy has `severity: "info"`.
 *   - `turn.started` / `turn.completed` / `turn.interrupted`: `turnId` and time.
 *   - `turn.stopped`: also `message` and `messageId`.
 *   - `send.failed` when `notificationAnchorRowSource(event)` is non-null
 *     (`metadata.notificationAnchor === true` and a non-null `message`):
 *     `message`, `turnId: null`, and `metadata` (`notificationAnchor: true`,
 *     plus `code` only when it is a non-empty string).
 *   - `approval.*`, `interview.*`, non-anchor `send.failed`, and all other
 *     event types return `null`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { UNCHECKED_COMMAND_NOTICE_PREFIX } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  anchorErrorCopy,
  artifactOperationCopy,
  focusedEventCopy,
  noticeCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { notificationAnchorRowSource } from "@traycer/protocol/persistence/chat-transcript/row-order";
import {
  artifactOperation,
  errorBlock,
  eventOf,
  parseBlock,
  RECEIPT_PROVIDER_NOTICE,
  resetBlockSeq,
  text,
} from "./support/focused-records";

function sortedJsonKeys(value: unknown): readonly string[] {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected JSON object");
  }
  return Object.keys(parsed).sort();
}

function parseError(extra: Record<string, unknown>) {
  const block = parseBlock(errorBlock(extra));
  if (block.type !== "error") throw new Error("expected error");
  return block;
}

function parseText(extra: Record<string, unknown>) {
  const block = parseBlock(text(extra));
  if (block.type !== "text") throw new Error("expected text");
  return block;
}

function parseArtifactOp(extra: Record<string, unknown>) {
  const block = parseBlock(artifactOperation(extra));
  if (block.type !== "artifact_operation") {
    throw new Error("expected artifact_operation");
  }
  return block;
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focused-copies errors, notices, artifact cards, and events", () => {
  it("keeps message, code, and failure.reason on anchorErrorCopy while dropping resetsAt, scope, providerDetail, and recoverable", () => {
    const copy = anchorErrorCopy(
      parseError({
        blockId: "err-1",
        message: "Rate limit hit",
        code: "RATE_LIMIT",
        recoverable: true,
        failure: {
          reason: "rate_limit",
          resetsAt: 987654321,
          resetsAtSource: "provider",
          scope: "PRIVATE-MARKER-SCOPE",
          providerDetail: "PRIVATE-MARKER-DETAIL",
        },
      }),
    );
    expect(copy.message).toBe("Rate limit hit");
    expect(copy.code).toBe("RATE_LIMIT");
    expect(copy.recoverable).toBe(false);
    expect(copy.failure).toEqual({
      reason: "rate_limit",
      resetsAt: undefined,
      resetsAtSource: undefined,
      scope: undefined,
      providerDetail: undefined,
    });
    const json = JSON.stringify(copy);
    expect(json).not.toContain("987654321");
    expect(json).not.toContain("provider");
    expect(json).not.toContain("PRIVATE-MARKER-SCOPE");
    expect(json).not.toContain("PRIVATE-MARKER-DETAIL");
  });

  it("rebuilds receipt steps with empty causeLabel and details on noticeCopy, strips unchecked notices to message only, and returns null for plain text", () => {
    const source = parseText({
      blockId: "n-1",
      text: "PRIVATE-MARKER-3",
      providerNotice: {
        ...RECEIPT_PROVIDER_NOTICE,
        noticeKind: "model_rerouted",
        title: "Switched provider",
        message: "Continuing on fallback",
        details: [
          { label: "MARKER-DETAIL-LABEL", value: "MARKER-DETAIL-VALUE" },
        ],
        metadata: {
          type: "model_rerouted",
          fromModel: "m-a",
          toModel: "m-b",
          reason: "PRIVATE-MARKER-4",
        },
        receipt: {
          causeLabel: "MARKER-RECEIPT-CAUSE",
          steps: [
            {
              kind: "rerouted",
              providerLabel: "Anthropic",
              modelLabel: "Claude",
              profileLabel: "Default",
              resumedAt: 1234,
              endedLabel: "Switched",
            },
          ],
        },
      },
    });

    const originalReceipt = source.providerNotice?.receipt;
    if (originalReceipt === null || originalReceipt === undefined) {
      throw new Error("expected receipt in fixture");
    }

    const withNotice = noticeCopy(source);
    const copiedReceipt = withNotice?.providerNotice?.receipt;
    if (copiedReceipt === null || copiedReceipt === undefined) {
      throw new Error("expected copied receipt");
    }

    expect(withNotice?.providerNotice?.title).toBe("Switched provider");
    expect(withNotice?.providerNotice?.message).toBe("Continuing on fallback");
    expect(withNotice?.providerNotice?.details).toEqual([]);
    expect(withNotice?.providerNotice?.metadata).toBeNull();
    expect(copiedReceipt).toEqual({
      causeLabel: "",
      steps: originalReceipt.steps,
    });
    expect(copiedReceipt).not.toBe(originalReceipt);
    expect(copiedReceipt.steps).not.toBe(originalReceipt.steps);
    expect(copiedReceipt.steps[0]).not.toBe(originalReceipt.steps[0]);
    expect(sortedJsonKeys(copiedReceipt)).toEqual(["causeLabel", "steps"]);
    expect(sortedJsonKeys(copiedReceipt.steps[0])).toEqual([
      "endedLabel",
      "kind",
      "modelLabel",
      "profileLabel",
      "providerLabel",
      "resumedAt",
    ]);

    const json = JSON.stringify(withNotice);
    expect(json).not.toContain("PRIVATE-MARKER-3");
    expect(json).not.toContain("PRIVATE-MARKER-4");
    expect(json).not.toContain("MARKER-DETAIL-LABEL");
    expect(json).not.toContain("MARKER-DETAIL-VALUE");
    expect(json).not.toContain("MARKER-RECEIPT-CAUSE");

    const unchecked = noticeCopy(
      parseText({
        blockId: `${UNCHECKED_COMMAND_NOTICE_PREFIX}cmd-1`,
        text: "PRIVATE-MARKER-UNCHECKED-TEXT",
        providerNotice: {
          ...RECEIPT_PROVIDER_NOTICE,
          title: "MARKER-UNCHECKED-TITLE",
          message: "Command ran unchecked",
          details: [{ label: "k", value: "MARKER-UNCHECKED-DETAIL" }],
          receipt: {
            causeLabel: "MARKER-UNCHECKED-CAUSE",
            steps: [
              {
                kind: "rerouted",
                providerLabel: "MARKER-UNCHECKED-PROVIDER",
                modelLabel: "Claude",
                profileLabel: "Default",
                resumedAt: 1234,
                endedLabel: "Switched",
              },
            ],
          },
        },
      }),
    );
    expect(unchecked?.providerNotice?.title).toBe("");
    expect(unchecked?.providerNotice?.message).toBe("Command ran unchecked");
    expect(unchecked?.providerNotice?.details).toEqual([]);
    expect(unchecked?.providerNotice?.receipt).toBeNull();
    const uncheckedJson = JSON.stringify(unchecked);
    expect(uncheckedJson).not.toContain("PRIVATE-MARKER-UNCHECKED-TEXT");
    expect(uncheckedJson).not.toContain("MARKER-UNCHECKED-TITLE");
    expect(uncheckedJson).not.toContain("MARKER-UNCHECKED-DETAIL");
    expect(uncheckedJson).not.toContain("MARKER-UNCHECKED-CAUSE");
    expect(uncheckedJson).not.toContain("MARKER-UNCHECKED-PROVIDER");

    expect(
      noticeCopy(
        parseText({ blockId: "plain-1", text: "prose", providerNotice: null }),
      ),
    ).toBeNull();
  });

  it("keeps artifact identity fields on artifactOperationCopy", () => {
    const copy = artifactOperationCopy(
      parseArtifactOp({
        blockId: "ao-1",
        artifactId: "art-42",
        kind: "canvas",
        operation: "update",
        title: "Board",
      }),
    );
    expect(copy.artifactId).toBe("art-42");
    expect(copy.kind).toBe("canvas");
    expect(copy.operation).toBe("update");
    expect(copy.title).toBe("Board");
  });

  it("filters events by type, normalizes severity to info, drops approval/interview waits, and nulls send.failed turnId", () => {
    for (const type of ["turn.started", "turn.completed", "turn.interrupted"]) {
      const copy = focusedEventCopy(
        eventOf(type, {
          eventId: `e-${type}`,
          turnId: "t-1",
          severity: "error",
          message: "PRIVATE-MARKER-19",
          messageId: "m-drop",
          approvalId: "ap-drop",
          blockId: "b-drop",
          metadata: { secret: "PRIVATE-MARKER-20" },
        }),
      );
      expect(copy?.turnId).toBe("t-1");
      expect(copy?.severity).toBe("info");
      expect(copy?.message).toBeNull();
      expect(copy?.messageId).toBeNull();
      expect(copy?.approvalId).toBeNull();
      expect(copy?.blockId).toBeNull();
      expect(copy?.metadata).toBeNull();
    }

    const stopped = focusedEventCopy(
      eventOf("turn.stopped", {
        eventId: "e-stop",
        turnId: "t-1",
        severity: "warning",
        message: "Stopped",
        messageId: "m-trigger",
        approvalId: "ap-drop",
      }),
    );
    expect(stopped?.severity).toBe("info");
    expect(stopped?.message).toBe("Stopped");
    expect(stopped?.messageId).toBe("m-trigger");
    expect(stopped?.approvalId).toBeNull();

    for (const droppedType of [
      "approval.requested",
      "approval.resolved",
      "approval.denied",
      "approval.abandoned",
      "interview.requested",
      "interview.resolved",
      "interview.errored",
    ]) {
      expect(
        focusedEventCopy(
          eventOf(droppedType, {
            eventId: `e-${droppedType}`,
            turnId: "t-1",
            approvalId: "ap-1",
            blockId: "b-iv",
            metadata: { input: { content: "PRIVATE-MARKER-21" } },
          }),
        ),
      ).toBeNull();
    }

    expect(
      focusedEventCopy(
        eventOf("send.failed", {
          eventId: "e-sf-no",
          message: "fail",
          metadata: { code: "ERR" },
        }),
      ),
    ).toBeNull();

    const anchor = focusedEventCopy(
      eventOf("send.failed", {
        eventId: "e-sf-yes",
        turnId: "MARKER-SEND-FAILED-TURN",
        severity: "error",
        message: "fail",
        metadata: {
          notificationAnchor: true,
          code: "ERR",
          missingAttachmentHash: "PRIVATE-MARKER-22",
        },
      }),
    );
    expect(anchor?.turnId).toBeNull();
    expect(anchor?.severity).toBe("info");
    expect(anchor?.metadata).toEqual({ notificationAnchor: true, code: "ERR" });
    const anchorJson = JSON.stringify(anchor);
    expect(anchorJson).not.toContain("MARKER-SEND-FAILED-TURN");
    expect(anchorJson).not.toContain("PRIVATE-MARKER-22");

    expect(
      focusedEventCopy(eventOf("setup.running", { eventId: "e-other" })),
    ).toBeNull();
  });

  it("matches notificationAnchorRowSource for send.failed events including null message and empty code", () => {
    const nullMessage = eventOf("send.failed", {
      eventId: "e-sf-null-msg",
      message: null,
      metadata: { notificationAnchor: true, code: "ERR" },
    });
    expect(focusedEventCopy(nullMessage)).toBeNull();

    const emptyCode = eventOf("send.failed", {
      eventId: "e-sf-empty-code",
      message: "fail",
      metadata: { notificationAnchor: true, code: "" },
    });
    const emptyCodeCopy = focusedEventCopy(emptyCode);
    expect(emptyCodeCopy?.metadata).toEqual({ notificationAnchor: true });
    expect("code" in (emptyCodeCopy?.metadata ?? {})).toBe(false);

    const cases = [
      nullMessage,
      emptyCode,
      eventOf("send.failed", {
        eventId: "e-sf-no-anchor",
        message: "fail",
        metadata: { code: "ERR" },
      }),
      eventOf("send.failed", {
        eventId: "e-sf-str-code",
        message: "Delivery failed",
        metadata: { notificationAnchor: true, code: "TIMEOUT" },
      }),
      eventOf("send.failed", {
        eventId: "e-sf-num-code",
        message: "Delivery failed",
        metadata: { notificationAnchor: true, code: 500 },
      }),
      eventOf("send.failed", {
        eventId: "e-sf-no-code",
        message: "Delivery failed",
        metadata: { notificationAnchor: true },
      }),
    ];

    for (const event of cases) {
      const expected = notificationAnchorRowSource(event);
      const copy = focusedEventCopy(event);
      if (expected === null) {
        expect(copy, event.eventId).toBeNull();
      } else {
        expect(copy, event.eventId).not.toBeNull();
        expect(copy?.message, event.eventId).toBe(expected.message);
        expect(copy?.metadata?.["code"] ?? null, event.eventId).toBe(
          expected.code,
        );
      }
    }
  });

  it("emits only the exact allowed top-level keys for error, notice, artifact_operation, and event copies", () => {
    expect(
      sortedJsonKeys(
        anchorErrorCopy(parseError({ blockId: "e-1", parentBlockId: null })),
      ),
    ).toEqual([
      "blockId",
      "code",
      "failure",
      "message",
      "parentBlockId",
      "recoverable",
      "status",
      "timestamp",
      "type",
    ]);

    expect(
      sortedJsonKeys(
        noticeCopy(
          parseText({
            blockId: "n-1",
            parentBlockId: null,
            providerNotice: RECEIPT_PROVIDER_NOTICE,
          }),
        ),
      ),
    ).toEqual([
      "blockId",
      "parentBlockId",
      "providerNotice",
      "status",
      "text",
      "timestamp",
      "type",
    ]);

    expect(
      sortedJsonKeys(
        artifactOperationCopy(
          parseArtifactOp({ blockId: "ao-1", parentBlockId: null }),
        ),
      ),
    ).toEqual([
      "afterHash",
      "artifactId",
      "beforeHash",
      "blockId",
      "kind",
      "operation",
      "parentBlockId",
      "status",
      "timestamp",
      "title",
      "type",
    ]);

    expect(
      sortedJsonKeys(
        focusedEventCopy(
          eventOf("turn.started", { eventId: "ev-1", turnId: "t-1" }),
        ),
      ),
    ).toEqual([
      "actor",
      "approvalId",
      "blockId",
      "clientActionId",
      "eventId",
      "message",
      "messageId",
      "metadata",
      "queueItemId",
      "severity",
      "timestamp",
      "turnId",
      "type",
    ]);
  });
});
