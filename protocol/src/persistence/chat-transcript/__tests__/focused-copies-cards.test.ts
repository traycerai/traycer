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
  it("keeps a decided approval's input and drops an open approval's input", () => {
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
