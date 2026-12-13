import { beforeEach, describe, expect, it } from "vitest";
import {
  decidedApprovalCopy,
  fileEditCopy,
  interviewCopy,
  openApprovalCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  approval,
  fileChange,
  interview,
  parseBlock,
  PERMISSION_REQUEST_STAMP,
  resetBlockSeq,
} from "./support/focused-records";

function sortedJsonKeys(value: unknown): readonly string[] {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected JSON object");
  }
  return Object.keys(parsed).sort();
}

function parseApproval(extra: Record<string, unknown>) {
  const block = parseBlock(approval(extra));
  if (block.type !== "approval") throw new Error("expected approval");
  return block;
}

function parseFileChange(extra: Record<string, unknown>) {
  const block = parseBlock(fileChange(extra));
  if (block.type !== "file_change") throw new Error("expected file_change");
  return block;
}

function parseInterview(extra: Record<string, unknown>) {
  const block = parseBlock(interview(extra));
  if (block.type !== "interview") throw new Error("expected interview");
  return block;
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focused-copies cards", () => {
  it("keeps a decided approval's subject and input and drops an open approval's input", () => {
    const decided = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-decided",
        toolName: "Bash",
        description: "Run build",
        inputSummary: "KEPT-SUMMARY",
        inputDetail: { kind: "command", command: "KEPT-COMMAND" },
        decision: { approved: true, reason: null },
      }),
    );
    expect(decided.toolName).toBe("Bash");
    expect(decided.inputSummary).toBe("KEPT-SUMMARY");
    expect(decided.inputDetail).toEqual({
      kind: "command",
      command: "KEPT-COMMAND",
    });
    expect(decided.description).toBe("Run build");

    const open = openApprovalCopy(
      parseApproval({
        blockId: "ap-open",
        toolName: "PRIVATE-MARKER-1",
        description: "PRIVATE-MARKER-2",
        inputSummary: "PRIVATE-MARKER-3",
        inputDetail: { kind: "command", command: "PRIVATE-MARKER-4" },
        decision: null,
      }),
    );
    const openJson = JSON.stringify(open);
    expect(openJson).not.toContain("PRIVATE-MARKER-1");
    expect(openJson).not.toContain("PRIVATE-MARKER-2");
    expect(openJson).not.toContain("PRIVATE-MARKER-3");
    expect(openJson).not.toContain("PRIVATE-MARKER-4");
  });

  it("rebuilds decided approval inputDetail by value for fields and command kinds", () => {
    const fieldsApproval = parseApproval({
      blockId: "ap-fields",
      toolName: "Write",
      inputDetail: {
        kind: "fields",
        entries: [{ key: "path", label: "Path", value: "src/index.ts" }],
      },
      decision: { approved: true, reason: null },
    });
    const originalFields = fieldsApproval.inputDetail;
    if (originalFields === null || originalFields.kind !== "fields") {
      throw new Error("expected fields inputDetail");
    }

    const fieldsCopy = decidedApprovalCopy(fieldsApproval);
    const copiedFields = fieldsCopy.inputDetail;
    if (copiedFields === null || copiedFields.kind !== "fields") {
      throw new Error("expected copied fields inputDetail");
    }

    expect(copiedFields).not.toBe(originalFields);
    expect(copiedFields.entries).not.toBe(originalFields.entries);
    expect(copiedFields.entries[0]).not.toBe(originalFields.entries[0]);
    expect(sortedJsonKeys(copiedFields.entries[0])).toEqual([
      "key",
      "label",
      "value",
    ]);

    originalFields.entries.push({
      key: "extra",
      label: "Extra",
      value: "mutated",
    });
    expect(copiedFields.entries).toEqual([
      { key: "path", label: "Path", value: "src/index.ts" },
    ]);

    const commandApproval = parseApproval({
      blockId: "ap-cmd",
      toolName: "Bash",
      inputDetail: { kind: "command", command: "bun test" },
      decision: { approved: true, reason: null },
    });
    const originalCommand = commandApproval.inputDetail;
    if (originalCommand === null || originalCommand.kind !== "command") {
      throw new Error("expected command inputDetail");
    }

    const commandCopy = decidedApprovalCopy(commandApproval);
    expect(commandCopy.inputDetail).not.toBe(originalCommand);
    expect(commandCopy.inputDetail).toEqual({
      kind: "command",
      command: "bun test",
    });
    expect(sortedJsonKeys(commandCopy.inputDetail)).toEqual([
      "command",
      "kind",
    ]);
  });

  it("keeps a decided approval's decision reason only when no request stamp is present", () => {
    const withRequest = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-req-reason",
        toolName: "Bash",
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: false, reason: "MARKER-HIDDEN-REASON" },
      }),
    );
    expect(withRequest.decision).toEqual({ approved: false, reason: null });
    expect(JSON.stringify(withRequest)).not.toContain("MARKER-HIDDEN-REASON");

    const withoutRequest = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-plain-reason",
        toolName: "Bash",
        request: null,
        decision: { approved: false, reason: "KEPT-REASON" },
      }),
    );
    expect(withoutRequest.decision).toEqual({
      approved: false,
      reason: "KEPT-REASON",
    });
  });

  it("drops file-edit hashes while keeping path and operation", () => {
    const copy = fileEditCopy(
      parseFileChange({
        blockId: "fc-1",
        filePath: "src/app.ts",
        operation: "edit",
        beforeHash: "PRIVATE-MARKER-5",
        afterHash: "PRIVATE-MARKER-6",
      }),
    );
    expect(copy.filePath).toBe("src/app.ts");
    expect(copy.beforeHash).toBeNull();
    expect(copy.afterHash).toBeNull();
    const json = JSON.stringify(copy);
    expect(json).not.toContain("PRIVATE-MARKER-5");
    expect(json).not.toContain("PRIVATE-MARKER-6");
  });

  it("keeps interview prompts, options, answers, settlement, and forkedWithoutAnswer while dropping other metadata, diagnostics, and extensions", () => {
    const copy = interviewCopy(
      parseInterview({
        blockId: "iv-1",
        title: "PRIVATE-MARKER-7",
        description: "PRIVATE-MARKER-8",
        questions: [
          {
            questionId: "q-1",
            question: "Pick one",
            header: "Choice",
            options: [{ label: "A", description: "Option A", preview: null }],
            multiSelect: false,
            allowsCustomAnswer: true,
          },
        ],
        answers: [
          {
            questionId: "q-1",
            question: "Pick one",
            values: ["A"],
            notes: null,
          },
        ],
        outcome: "answered",
        settlement: { settlementId: "s-1", source: "gui" },
        metadata: {
          forkedWithoutAnswer: true,
          internalNote: "PRIVATE-MARKER-9",
        },
        diagnostics: [
          { code: "diag", message: "PRIVATE-MARKER-10", timestamp: 1 },
        ],
        settlementExtensions: { extra: "PRIVATE-MARKER-11" },
      }),
    );
    expect(copy.questions).toHaveLength(1);
    expect(copy.questions[0]?.options[0]?.label).toBe("A");
    expect(copy.answers[0]?.values).toEqual(["A"]);
    expect(copy.settlement).toEqual({ settlementId: "s-1", source: "gui" });
    expect(copy.metadata).toEqual({ forkedWithoutAnswer: true });
    expect(copy.diagnostics).toEqual([]);
    expect(copy.settlementExtensions).toEqual({});

    const json = JSON.stringify(copy);
    for (let i = 7; i <= 11; i += 1) {
      expect(json).not.toContain(`PRIVATE-MARKER-${i}`);
    }
  });

  it("neutralizes an interview's toolName to tool", () => {
    const copy = interviewCopy(
      parseInterview({
        blockId: "iv-name",
        toolName: "read: secret/path.ts",
      }),
    );
    expect(copy.toolName).toBe("tool");
    expect(JSON.stringify(copy)).not.toContain("secret/path.ts");
  });

  it("emits only the exact allowed top-level keys for approval, file_change, and interview copies", () => {
    expect(
      sortedJsonKeys(
        decidedApprovalCopy(
          parseApproval({
            blockId: "ap-1",
            parentBlockId: null,
            decision: { approved: true, reason: null },
          }),
        ),
      ),
    ).toEqual([
      "blockId",
      "decision",
      "description",
      "inputDetail",
      "inputSummary",
      "parentBlockId",
      "request",
      "status",
      "timestamp",
      "toolName",
      "type",
    ]);

    expect(
      sortedJsonKeys(
        fileEditCopy(parseFileChange({ blockId: "fc-1", parentBlockId: null })),
      ),
    ).toEqual([
      "additions",
      "afterHash",
      "beforeHash",
      "blockId",
      "deletions",
      "diffSource",
      "filePath",
      "operation",
      "parentBlockId",
      "reason",
      "request",
      "status",
      "timestamp",
      "type",
    ]);

    expect(
      sortedJsonKeys(
        interviewCopy(parseInterview({ blockId: "iv-1", parentBlockId: null })),
      ),
    ).toEqual([
      "answers",
      "blockId",
      "delivery",
      "description",
      "diagnostics",
      "draftAnswers",
      "error",
      "metadata",
      "outcome",
      "parentBlockId",
      "questions",
      "settlement",
      "settlementExtensions",
      "status",
      "timestamp",
      "title",
      "toolName",
      "type",
    ]);
  });
});
