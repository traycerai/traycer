import { beforeEach, describe, expect, it } from "vitest";
import {
  anchorErrorCopy,
  artifactOperationCopy,
  focusedEventCopy,
  noticeCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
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
  it("keeps only reason and verified resetsAt/resetsAtSource pairs on anchorErrorCopy, dropping scope, providerDetail, and lone resetsAt", () => {
    const withPair = anchorErrorCopy(
      parseError({
        blockId: "err-1",
        failure: {
          reason: "rate_limit",
          resetsAt: 1000,
          resetsAtSource: "provider",
          scope: "PRIVATE-MARKER-SCOPE",
          providerDetail: "PRIVATE-MARKER-DETAIL",
        },
      }),
    );
    expect(withPair.failure).toEqual({
      reason: "rate_limit",
      resetsAt: 1000,
      resetsAtSource: "provider",
    });
    const pairJson = JSON.stringify(withPair);
    expect(pairJson).not.toContain("PRIVATE-MARKER-SCOPE");
    expect(pairJson).not.toContain("PRIVATE-MARKER-DETAIL");

    const baseError = parseError({ blockId: "err-2" });
    const loneResetsAt = anchorErrorCopy({
      ...baseError,
      failure: {
        reason: "rate_limit",
        resetsAt: 2000,
        scope: "PRIVATE-MARKER-SCOPE-2",
        providerDetail: "PRIVATE-MARKER-DETAIL-2",
      },
    });
    expect(loneResetsAt.failure).toEqual({
      reason: "rate_limit",
      resetsAt: undefined,
      resetsAtSource: undefined,
      scope: undefined,
      providerDetail: undefined,
    });
    const loneJson = JSON.stringify(loneResetsAt);
    expect(loneJson).not.toContain("PRIVATE-MARKER-SCOPE-2");
    expect(loneJson).not.toContain("PRIVATE-MARKER-DETAIL-2");
  });

  it("rebuilds receipt and steps by value with metadata null on noticeCopy and returns null for plain text", () => {
    const source = parseText({
      blockId: "n-1",
      text: "PRIVATE-MARKER-3",
      providerNotice: {
        ...RECEIPT_PROVIDER_NOTICE,
        noticeKind: "model_rerouted",
        metadata: {
          type: "model_rerouted",
          fromModel: "m-a",
          toModel: "m-b",
          reason: "PRIVATE-MARKER-4",
        },
        receipt: {
          causeLabel: "Rate limited",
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

    expect(copiedReceipt).toEqual(originalReceipt);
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

    expect(withNotice?.providerNotice?.metadata).toBeNull();
    const json = JSON.stringify(withNotice);
    expect(json).not.toContain("PRIVATE-MARKER-3");
    expect(json).not.toContain("PRIVATE-MARKER-4");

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

  it("filters and strips events by type in focusedEventCopy", () => {
    for (const type of ["turn.started", "turn.completed", "turn.interrupted"]) {
      const copy = focusedEventCopy(
        eventOf(type, {
          eventId: `e-${type}`,
          turnId: "t-1",
          message: "PRIVATE-MARKER-19",
          messageId: "m-drop",
          approvalId: "ap-drop",
          blockId: "b-drop",
          metadata: { secret: "PRIVATE-MARKER-20" },
        }),
      );
      expect(copy?.turnId).toBe("t-1");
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
        message: "Stopped",
        messageId: "m-trigger",
        approvalId: "ap-drop",
      }),
    );
    expect(stopped?.message).toBe("Stopped");
    expect(stopped?.messageId).toBe("m-trigger");
    expect(stopped?.approvalId).toBeNull();

    const ap = focusedEventCopy(
      eventOf("approval.requested", {
        eventId: "e-ap",
        turnId: "t-1",
        approvalId: "ap-1",
        blockId: "b-drop",
        metadata: { input: { content: "PRIVATE-MARKER-21" } },
      }),
    );
    expect(ap?.approvalId).toBe("ap-1");
    expect(ap?.blockId).toBeNull();
    expect(JSON.stringify(ap)).not.toContain("PRIVATE-MARKER-21");

    const iv = focusedEventCopy(
      eventOf("interview.requested", {
        eventId: "e-iv",
        turnId: "t-1",
        blockId: "b-iv",
        approvalId: "ap-drop",
      }),
    );
    expect(iv?.blockId).toBe("b-iv");
    expect(iv?.approvalId).toBeNull();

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
        message: "fail",
        metadata: {
          notificationAnchor: true,
          code: "ERR",
          missingAttachmentHash: "PRIVATE-MARKER-22",
        },
      }),
    );
    expect(anchor?.metadata).toEqual({ notificationAnchor: true, code: "ERR" });
    expect(JSON.stringify(anchor)).not.toContain("PRIVATE-MARKER-22");

    expect(
      focusedEventCopy(eventOf("setup.running", { eventId: "e-other" })),
    ).toBeNull();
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
