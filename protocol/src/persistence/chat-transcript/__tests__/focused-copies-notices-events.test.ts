import { chatEventSchemaPreProviderSelection } from "@traycer/protocol/persistence/epic/chat-events";
import { openChatEventSchema } from "@traycer/protocol/persistence/epic/open-harness-records";
/**
 * Field spec — what each bots-view card reads, and what each copy keeps:
 *
 * - Anchor error (`anchorErrorCopy(block, absorbed)`):
 *   - `absorbed === true`: `message` `""`, `code` `null`, `failure` `null`,
 *     `recoverable` `false`.
 *   - `absorbed === false`: `recoverable` `false`; `failure` keeps only
 *     `reason`; `code` and `message` follow `errorCardText`:
 *     - sandbox refusals (`sandboxRefusalCopyFor`) carry the matched `code`
 *       and `""` (or `"<code>: <hostDetail>"` when `hostDetail` is non-null);
 *     - otherwise `message` is kept, and `code` is kept only when vouched
 *       (`presentationForUntypedCode` or `ENV_CREDENTIAL_AUTH_ERROR_CODE`),
 *       else `"-"`.
 * - Notice (`noticeCopy(block, role)`):
 *   `harnessId` `"traycer"`, `details` `[]`, `metadata` `null`, `text` `""`.
 *   - `role === "settled"`: keeps `title`, `message`, and rebuilt `receipt`
 *     (`causeLabel` `""`; `"wait"` steps keep `resumedAt` with `modelLabel`
 *     `""`; other steps keep `modelLabel` with `resumedAt` `null`).
 *   - `role === "unchecked"`: `title` `""`, `receipt` `null`, and `message`
 *     `"Ran unchecked: " + uncheckedCommandOf(notice.message)`.
 *   - Plain text (no `providerNotice`): returns `null`.
 * - Artifact card (`artifactOperationCopy`):
 *   keeps `artifactId`, `kind`, `operation`, `title`; keeps `beforeHash` and
 *   `afterHash` only for Markdown artifact kinds whose diff is renderable
 *   (`artifactDiffRenderable`), else both `null`.
 * - Events (`focusedEventCopy`):
 *   every copy has `severity: "info"`.
 *   - `turn.started` / `turn.completed` / `turn.interrupted`: `turnId` and time.
 *   - `turn.stopped`: returns `null` when `turnId === null`; otherwise keeps
 *     `message` and `messageId`.
 *   - `send.failed` requires a notification anchor and a non-null message.
 *     The copy clears `turnId`. Queued preparation failures retain the message
 *     and metadata. Other anchors use `errorCardText` for message and code.
 *   - Other events return `null`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { PROVIDER_OUTDATED_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { sandboxRefusalCopyFor } from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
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
  it("blanks absorbed anchor errors and keeps only message, vouched/neutral code, and failure.reason when standalone", () => {
    const err = parseError({
      blockId: "err-1",
      message: "PRIVATE-STACK /path",
      code: "PRIVATE-CODE",
      recoverable: true,
      failure: {
        reason: "rate_limit",
        resetsAt: 987654321,
        resetsAtSource: "provider",
        scope: "PRIVATE-MARKER-SCOPE",
        providerDetail: "PRIVATE-MARKER-DETAIL",
      },
    });

    const absorbed = anchorErrorCopy(err, true);
    expect(absorbed.message).toBe("");
    expect(absorbed.code).toBeNull();
    expect(absorbed.failure).toBeNull();
    expect(absorbed.recoverable).toBe(false);
    const absorbedJson = JSON.stringify(absorbed);
    for (const marker of [
      "PRIVATE-STACK",
      "/path",
      "PRIVATE-CODE",
      "987654321",
      "PRIVATE-MARKER-SCOPE",
      "PRIVATE-MARKER-DETAIL",
    ]) {
      expect(absorbedJson).not.toContain(marker);
    }

    const standalone = anchorErrorCopy(err, false);
    expect(standalone.message).toBe("PRIVATE-STACK /path");
    expect(standalone.code).toBe("-");
    expect(standalone.recoverable).toBe(false);
    expect(standalone.failure).toEqual({
      reason: "rate_limit",
      resetsAt: undefined,
      resetsAtSource: undefined,
      scope: undefined,
      providerDetail: undefined,
    });
    const standaloneJson = JSON.stringify(standalone);
    for (const marker of [
      "PRIVATE-CODE",
      "987654321",
      "PRIVATE-MARKER-SCOPE",
      "PRIVATE-MARKER-DETAIL",
    ]) {
      expect(standaloneJson).not.toContain(marker);
    }
  });

  it("applies sandbox refusal and vouched-code rules with sandboxRefusalCopyFor parity on anchorErrorCopy", () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly code: string | null;
      readonly message: string;
      readonly expectedCode: string | null;
      readonly expectedMessage: string;
      readonly absentMarkers: readonly string[];
    }> = [
      {
        name: "SANDBOX_FROZEN with code",
        code: "SANDBOX_FROZEN",
        message: "SANDBOX_FROZEN: PRIVATE-PATH",
        expectedCode: "SANDBOX_FROZEN",
        expectedMessage: "",
        absentMarkers: ["PRIVATE-PATH"],
      },
      {
        name: "SANDBOX_FROZEN by prefix with null code",
        code: null,
        message: "SANDBOX_FROZEN: PRIVATE-PATH",
        expectedCode: "SANDBOX_FROZEN",
        expectedMessage: "",
        absentMarkers: ["PRIVATE-PATH"],
      },
      {
        name: "PROFILE_REFUSES_AGENTS",
        code: "PROFILE_REFUSES_AGENTS",
        message: "PROFILE_REFUSES_AGENTS: PRIVATE-PROFILE",
        expectedCode: "PROFILE_REFUSES_AGENTS",
        expectedMessage: "",
        absentMarkers: ["PRIVATE-PROFILE"],
      },
      {
        name: "SANDBOX_GUEST_NOT_CONFIGURED keeps host detail",
        code: "SANDBOX_GUEST_NOT_CONFIGURED",
        message: "SANDBOX_GUEST_NOT_CONFIGURED: setup step 3 failed",
        expectedCode: "SANDBOX_GUEST_NOT_CONFIGURED",
        expectedMessage: "SANDBOX_GUEST_NOT_CONFIGURED: setup step 3 failed",
        absentMarkers: [],
      },
      {
        name: "unknown code neutralized",
        code: "X-UNKNOWN",
        message: "unexpected failure",
        expectedCode: "-",
        expectedMessage: "unexpected failure",
        absentMarkers: ["X-UNKNOWN"],
      },
      {
        name: "vouched code kept",
        code: PROVIDER_OUTDATED_ERROR_CODE,
        message: "CLI update required",
        expectedCode: PROVIDER_OUTDATED_ERROR_CODE,
        expectedMessage: "CLI update required",
        absentMarkers: [],
      },
      {
        name: "explicit unknown code takes precedence over refusal prefix",
        code: "X-UNKNOWN",
        message: "SANDBOX_FROZEN: x",
        expectedCode: "-",
        expectedMessage: "SANDBOX_FROZEN: x",
        absentMarkers: ["X-UNKNOWN"],
      },
    ];

    for (const c of cases) {
      const orig = parseError({
        blockId: `err-${c.name}`,
        code: c.code,
        message: c.message,
      });
      const copy = anchorErrorCopy(orig, false);
      expect(copy.code, c.name).toBe(c.expectedCode);
      expect(copy.message, c.name).toBe(c.expectedMessage);
      const json = JSON.stringify(copy);
      for (const marker of c.absentMarkers) {
        expect(json, `${c.name}: ${marker}`).not.toContain(marker);
      }

      const origRefusal = sandboxRefusalCopyFor(orig.code, orig.message);
      const copyRefusal = sandboxRefusalCopyFor(copy.code, copy.message);
      if (origRefusal === null) {
        expect(copyRefusal, c.name).toBeNull();
      } else {
        expect(copyRefusal?.code, c.name).toBe(origRefusal.code);
        expect(copyRefusal?.hostDetail, c.name).toBe(origRefusal.hostDetail);
      }
    }
  });

  it("filters settled and unchecked notices by role, neutralizes harnessId, and rebuilds wait/switch receipt steps", () => {
    const settledParsed = parseText({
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
              kind: "wait",
              providerLabel: "Anthropic",
              modelLabel: "MARKER-WAIT-MODEL",
              profileLabel: "Default",
              resumedAt: 5678,
              endedLabel: "Resumed",
            },
            {
              kind: "switch",
              providerLabel: "OpenAI",
              modelLabel: "GPT",
              profileLabel: "Backup",
              resumedAt: 9999,
              endedLabel: "Switched",
            },
          ],
        },
      },
    });
    if (settledParsed.providerNotice === null) {
      throw new Error("expected providerNotice in fixture");
    }
    const settledSource = {
      ...settledParsed,
      providerNotice: {
        ...settledParsed.providerNotice,
        harnessId: "MARKER-CUSTOM-HARNESS",
      },
    };

    const originalReceipt = settledSource.providerNotice?.receipt;
    if (originalReceipt === null || originalReceipt === undefined) {
      throw new Error("expected receipt in fixture");
    }

    const withNotice = noticeCopy(settledSource, "settled");
    const copiedReceipt = withNotice?.providerNotice?.receipt;
    if (copiedReceipt === null || copiedReceipt === undefined) {
      throw new Error("expected copied receipt");
    }

    expect(withNotice?.providerNotice?.harnessId).toBe("traycer");
    expect(withNotice?.providerNotice?.title).toBe("Switched provider");
    expect(withNotice?.providerNotice?.message).toBe("Continuing on fallback");
    expect(withNotice?.providerNotice?.details).toEqual([]);
    expect(withNotice?.providerNotice?.metadata).toBeNull();
    expect(copiedReceipt).toEqual({
      causeLabel: "",
      steps: [
        {
          kind: "wait",
          providerLabel: "Anthropic",
          modelLabel: "",
          profileLabel: "Default",
          resumedAt: 5678,
          endedLabel: "Resumed",
        },
        {
          kind: "switch",
          providerLabel: "OpenAI",
          modelLabel: "GPT",
          profileLabel: "Backup",
          resumedAt: null,
          endedLabel: "Switched",
        },
      ],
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
    for (const marker of [
      "PRIVATE-MARKER-3",
      "PRIVATE-MARKER-4",
      "MARKER-CUSTOM-HARNESS",
      "MARKER-DETAIL-LABEL",
      "MARKER-DETAIL-VALUE",
      "MARKER-RECEIPT-CAUSE",
      "MARKER-WAIT-MODEL",
      "9999",
    ]) {
      expect(json).not.toContain(marker);
    }

    const uncheckedParsed = parseText({
      blockId: `${UNCHECKED_COMMAND_NOTICE_PREFIX}cmd-1`,
      text: "PRIVATE-MARKER-UNCHECKED-TEXT",
      providerNotice: {
        ...RECEIPT_PROVIDER_NOTICE,
        title: "MARKER-UNCHECKED-TITLE",
        message: "PRIVATE-LEAD: git push --force a:b",
        details: [{ label: "k", value: "MARKER-UNCHECKED-DETAIL" }],
        receipt: {
          causeLabel: "MARKER-UNCHECKED-CAUSE",
          steps: [
            {
              kind: "switch",
              providerLabel: "MARKER-UNCHECKED-PROVIDER",
              modelLabel: "Claude",
              profileLabel: "Default",
              resumedAt: null,
              endedLabel: "Switched",
            },
          ],
        },
      },
    });
    if (uncheckedParsed.providerNotice === null) {
      throw new Error("expected providerNotice in unchecked fixture");
    }
    const uncheckedSource = {
      ...uncheckedParsed,
      providerNotice: {
        ...uncheckedParsed.providerNotice,
        harnessId: "MARKER-UNCHECKED-HARNESS",
      },
    };
    const unchecked = noticeCopy(uncheckedSource, "unchecked");
    expect(unchecked?.providerNotice?.harnessId).toBe("traycer");
    expect(unchecked?.providerNotice?.title).toBe("");
    expect(unchecked?.providerNotice?.message).toBe(
      "Ran unchecked: git push --force a:b",
    );
    expect(unchecked?.providerNotice?.details).toEqual([]);
    expect(unchecked?.providerNotice?.receipt).toBeNull();
    expect(uncheckedCommandOf(unchecked?.providerNotice?.message ?? null)).toBe(
      uncheckedCommandOf(uncheckedSource.providerNotice?.message ?? null),
    );
    const uncheckedJson = JSON.stringify(unchecked);
    for (const marker of [
      "PRIVATE-MARKER-UNCHECKED-TEXT",
      "MARKER-UNCHECKED-HARNESS",
      "MARKER-UNCHECKED-TITLE",
      "PRIVATE-LEAD",
      "MARKER-UNCHECKED-DETAIL",
      "MARKER-UNCHECKED-CAUSE",
      "MARKER-UNCHECKED-PROVIDER",
    ]) {
      expect(uncheckedJson).not.toContain(marker);
    }

    const plain = parseText({
      blockId: "plain-1",
      text: "prose",
      providerNotice: null,
    });
    expect(noticeCopy(plain, "settled")).toBeNull();
    expect(noticeCopy(plain, "unchecked")).toBeNull();
  });

  it("keeps artifact hashes only for renderable Markdown diffs on artifactOperationCopy", () => {
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const hashC = "c".repeat(64);
    const hashD = "d".repeat(64);
    const hashE = "e".repeat(64);
    const hashF = "f".repeat(64);

    const canvasUpdate = artifactOperationCopy(
      parseArtifactOp({
        blockId: "ao-canvas",
        artifactId: "art-42",
        kind: "canvas",
        operation: "update",
        title: "Board",
        beforeHash: hashA,
        afterHash: hashB,
      }),
    );
    expect(canvasUpdate.artifactId).toBe("art-42");
    expect(canvasUpdate.kind).toBe("canvas");
    expect(canvasUpdate.operation).toBe("update");
    expect(canvasUpdate.title).toBe("Board");
    expect(canvasUpdate.beforeHash).toBeNull();
    expect(canvasUpdate.afterHash).toBeNull();
    const canvasJson = JSON.stringify(canvasUpdate);
    expect(canvasJson).not.toContain(hashA);
    expect(canvasJson).not.toContain(hashB);

    const specUpdate = artifactOperationCopy(
      parseArtifactOp({
        blockId: "ao-spec-upd",
        artifactId: "art-spec",
        kind: "spec",
        operation: "update",
        title: "Spec",
        beforeHash: hashC,
        afterHash: hashD,
      }),
    );
    expect(specUpdate.beforeHash).toBe(hashC);
    expect(specUpdate.afterHash).toBe(hashD);

    const specDelete = artifactOperationCopy(
      parseArtifactOp({
        blockId: "ao-spec-del",
        artifactId: "art-spec",
        kind: "spec",
        operation: "delete",
        title: "Spec",
        beforeHash: hashE,
        afterHash: null,
      }),
    );
    expect(specDelete.beforeHash).toBe(hashE);
    expect(specDelete.afterHash).toBeNull();

    const specUnrenderable = artifactOperationCopy(
      parseArtifactOp({
        blockId: "ao-spec-no-after",
        artifactId: "art-spec",
        kind: "spec",
        operation: "update",
        title: "Spec",
        beforeHash: hashF,
        afterHash: null,
      }),
    );
    expect(specUnrenderable.beforeHash).toBeNull();
    expect(specUnrenderable.afterHash).toBeNull();
    expect(JSON.stringify(specUnrenderable)).not.toContain(hashF);
  });

  it("reopens connector groups after an older event reader saves the start", () => {
    const metadata = {
      connectorOmissions: [
        {
          reason: "settings",
          provider: "codex",
          keys: ["marker-47"],
          services: { "marker-47": "linear" },
        },
      ],
    };
    const start = eventOf("turn.started", { metadata, turnId: "turn-1" });
    const older = chatEventSchemaPreProviderSelection.parse(start);
    const restored = openChatEventSchema.parse(
      JSON.parse(JSON.stringify(older)),
    );
    expect(focusedEventCopy(restored)?.metadata).toEqual(metadata);
  });

  it("keeps only safe connector groups on the start", () => {
    const group = {
      reason: "settings",
      provider: "claude-code",
      keys: ["linear"],
    };
    const metadata = {
      private: "internal",
      connectorOmissions: [
        { ...group, debug: "internal" },
        { ...group, keys: ["/home/private"] },
        { ...group, reason: "other" },
        { reason: "unconfirmed", keys: ["gitlab"], debug: "internal" },
      ],
    };
    expect(
      focusedEventCopy(eventOf("turn.started", { metadata }))?.metadata,
    ).toEqual({
      connectorOmissions: [group, { reason: "unconfirmed", keys: ["gitlab"] }],
    });
    expect(
      focusedEventCopy(eventOf("turn.completed", { metadata }))?.metadata,
    ).toBeNull();
  });

  it("filters events by type, drops turn.stopped without turnId and approval/interview waits, and applies errorCardText to send.failed", () => {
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

    expect(
      focusedEventCopy(
        eventOf("turn.stopped", {
          eventId: "e-stop-null-turn",
          turnId: null,
          message: "Stopped without turn",
        }),
      ),
    ).toBeNull();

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

    const frozenAnchor = focusedEventCopy(
      eventOf("send.failed", {
        eventId: "e-sf-frozen",
        turnId: "MARKER-SEND-FAILED-TURN",
        severity: "error",
        message: "SANDBOX_FROZEN: PRIVATE-PATH",
        metadata: {
          notificationAnchor: true,
          code: "SANDBOX_FROZEN",
          missingAttachmentHash: "PRIVATE-MARKER-22",
        },
      }),
    );
    expect(frozenAnchor?.turnId).toBeNull();
    expect(frozenAnchor?.severity).toBe("info");
    expect(frozenAnchor?.message).toBe("");
    expect(frozenAnchor?.metadata).toEqual({
      notificationAnchor: true,
      code: "SANDBOX_FROZEN",
    });
    const frozenJson = JSON.stringify(frozenAnchor);
    expect(frozenJson).not.toContain("MARKER-SEND-FAILED-TURN");
    expect(frozenJson).not.toContain("PRIVATE-PATH");
    expect(frozenJson).not.toContain("PRIVATE-MARKER-22");

    const unknownAnchor = focusedEventCopy(
      eventOf("send.failed", {
        eventId: "e-sf-unknown",
        turnId: "MARKER-SEND-FAILED-TURN-2",
        message: "Delivery failed",
        metadata: {
          notificationAnchor: true,
          code: "X-UNKNOWN",
        },
      }),
    );
    expect(unknownAnchor?.turnId).toBeNull();
    expect(unknownAnchor?.message).toBe("Delivery failed");
    expect(unknownAnchor?.metadata).toEqual({
      notificationAnchor: true,
      code: "-",
    });
    expect(JSON.stringify(unknownAnchor)).not.toContain("X-UNKNOWN");

    expect(
      focusedEventCopy(eventOf("setup.running", { eventId: "e-other" })),
    ).toBeNull();
  });

  it("keeps a queued preparation failure's message and metadata whole", () => {
    const metadata = {
      notificationAnchor: true,
      code: "MISSING_ATTACHMENT_BYTES",
      queueItemId: "q-1",
      messageId: "m-1",
      missingHashes: ["a".repeat(64)],
    };
    const copy = focusedEventCopy(
      eventOf("send.failed", {
        eventId: "e-sf-queued",
        turnId: "t-queued",
        message: "Attachments are missing",
        metadata,
      }),
    );

    expect(copy?.turnId).toBeNull();
    expect(copy?.message).toBe("Attachments are missing");
    expect(copy?.metadata).toEqual(metadata);
  });

  it("matches notificationAnchorRowSource for send.failed events including null message and empty code", () => {
    const nullMessage = eventOf("send.failed", {
      eventId: "e-sf-null-msg",
      message: null,
      metadata: {
        notificationAnchor: true,
        code: PROVIDER_OUTDATED_ERROR_CODE,
      },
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
        metadata: { code: PROVIDER_OUTDATED_ERROR_CODE },
      }),
      eventOf("send.failed", {
        eventId: "e-sf-vouched-code",
        message: "Delivery failed",
        metadata: {
          notificationAnchor: true,
          code: PROVIDER_OUTDATED_ERROR_CODE,
        },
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
        anchorErrorCopy(
          parseError({ blockId: "e-1", parentBlockId: null }),
          false,
        ),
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
          "settled",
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
