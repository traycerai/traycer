/**
 * Field spec — what each bots-view card reads, and what each copy keeps:
 *
 * - Settled question, skipped (CourierAnsweredQuestionCard):
 *   `questionId`, `question`, `options[].label`; nothing chosen.
 * - Settled question, answered:
 *   per question, `questionId`, `question`, `options[].label` and `multiSelect`.
 *   Per page, the review model's chosen option indices and typed text. With no
 *   questions, the joined values of non-draft fallback answers.
 *   Never sent: notes, drafts, error, settlement, delivery, header, option
 *   description/preview, or answers matching no question.
 * - Open question (the composer's card):
 *   questions whole (`questionId`, `question`, `header`, options with
 *   label/description/preview, `multiSelect`, `allowsCustomAnswer`), except
 *   simple open questions (`courierAsksSimply` with `allowsCustomAnswer` not
 *   `true`), which drop `header` and option `preview` while keeping labels and
 *   descriptions; no answers or drafts.
 * - Approval, no request (decided line):
 *   `toolName`, `inputSummary`, `inputDetail` (whole), `decision.approved` and
 *   `reason`; `description` only when `toolName` is null or it is a post
 *   question (`askedPost`).
 * - Approval with a request (permission card), by subject:
 *   - command: `inputDetail.command` only;
 *   - named: `toolName`, `inputSummary`, `inputDetail`, and `description` only
 *     when `approvalCardText(...).headline` is not null and the tool name is
 *     not its whole input (`!nameIsWholeInput`);
 *   - unnamed: `inputSummary` and `description`.
 *   The decision keeps `approved`, with reason null. The stamp keeps
 *   `requestId` and settlement `{outcome, at, by}`, `note` only when the
 *   outcome is `denied`, no answers, and `input` / `secret` null.
 * - File edit, lead with a stamp:
 *   raw `filePath`, `operation`, the stamp (as above). Nothing of the diff,
 *   capture or counts.
 * - Folded sibling (`foldedFileEditCopy(block, roots)`):
 *   only `filePath`. Under a root (`relativeTo`) it is kept; otherwise it
 *   becomes `"/" + leafOf(filePath)`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { deriveInterviewReviewModel } from "@traycer/protocol/host/agent/gui/interview-review-model";
import {
  decidedApprovalCopy,
  fileEditCopy,
  foldedFileEditCopy,
  interviewCopy,
  openApprovalCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  approval,
  fileChange,
  interview,
  parseBlock,
  PERMISSION_REQUEST_STAMP,
  resetBlockSeq,
} from "./support/focused-records";
import { STAMPS } from "../../../host/agent/gui/__tests__/outside-conversations-fixtures";
import { TRIED_INCIDENT } from "../../../host/courier/__tests__/tried-event-fixtures";

type InterviewBlock = Extract<OpenContentBlock, { readonly type: "interview" }>;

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

function parseInterview(extra: Record<string, unknown>): InterviewBlock {
  const block = parseBlock(interview(extra));
  if (block.type !== "interview") throw new Error("expected interview");
  return block;
}

function drawnReviewOf(block: InterviewBlock): {
  readonly outcome: string;
  readonly pages: ReadonlyArray<{
    readonly question: string;
    readonly optionLabels: readonly string[];
    readonly selectedOptionIndices: readonly number[];
    readonly typedText: string | null;
  }>;
  readonly fallbackValues: readonly string[];
} {
  const model = deriveInterviewReviewModel({
    blockId: block.blockId,
    status: block.status,
    questions: block.questions,
    answers: block.answers,
    draftAnswers: block.draftAnswers,
    outcome: block.outcome,
    settlement: block.settlement,
    error: block.error,
    delivery: block.delivery,
    forkedWithoutAnswer: block.metadata?.["forkedWithoutAnswer"] === true,
  });
  return {
    outcome: model.outcome,
    pages: model.pages.map((page) => ({
      question: page.question.question,
      optionLabels: page.question.options.map((option) => option.label),
      selectedOptionIndices: [...page.selectedOptionIndices],
      typedText:
        page.customText !== null && page.customText.trim().length > 0
          ? page.customText
          : page.fidelity === "neutral" && page.values.length > 0
            ? page.values.join(", ")
            : null,
    })),
    fallbackValues: model.fallbackAnswers
      .filter((fallback) => !fallback.draft)
      .map((fallback) => fallback.values.join(", ")),
  };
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
        description: "MARKER-DISPLACED-DESC",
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
    expect(decided.description).toBeNull();
    expect(JSON.stringify(decided)).not.toContain("MARKER-DISPLACED-DESC");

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

  it("keeps a decided approval's decision reason only when no request stamp is present, and description only when toolName is null", () => {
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

    const namedWithoutRequest = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-plain-reason",
        toolName: "Bash",
        description: "MARKER-DROPPED-NAMED-DESC",
        request: null,
        decision: { approved: false, reason: "KEPT-REASON" },
      }),
    );
    expect(namedWithoutRequest.description).toBeNull();
    expect(namedWithoutRequest.decision).toEqual({
      approved: false,
      reason: "KEPT-REASON",
    });
    expect(JSON.stringify(namedWithoutRequest)).not.toContain(
      "MARKER-DROPPED-NAMED-DESC",
    );

    const unnamedWithoutRequest = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-unnamed-reason",
        toolName: null,
        description: "KEPT-UNNAMED-DESC",
        request: null,
        decision: { approved: false, reason: "KEPT-UNNAMED-REASON" },
      }),
    );
    expect(unnamedWithoutRequest.description).toBe("KEPT-UNNAMED-DESC");
    expect(unnamedWithoutRequest.decision).toEqual({
      approved: false,
      reason: "KEPT-UNNAMED-REASON",
    });
  });

  it("keeps a decided post's question without a request, while dropping another description", () => {
    const post = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-post-decided",
        toolName: "mcp__traycer_a2a__traycer_post",
        description: "Post in #run-4?\n\nDeployed.",
        request: null,
        decision: { approved: true, reason: null },
      }),
    );
    expect(post.description).toBe("Post in #run-4?\n\nDeployed.");

    const plainDesc = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-post-plain-desc",
        toolName: "mcp__traycer_a2a__traycer_post",
        description: "MARKER-PLAIN-POST-DESC",
        request: null,
        decision: { approved: true, reason: null },
      }),
    );
    expect(plainDesc.description).toBeNull();
    expect(JSON.stringify(plainDesc)).not.toContain("MARKER-PLAIN-POST-DESC");
  });

  it("filters permission-card approval fields by subject and strips request form, secret, answers, and non-denied notes", () => {
    const commandWithRequest = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-req-cmd",
        toolName: "MARKER-CMD-TOOL",
        inputSummary: "MARKER-CMD-SUMMARY",
        description: "MARKER-CMD-DESC",
        inputDetail: { kind: "command", command: "bun run check" },
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: true, reason: null },
      }),
    );
    expect(commandWithRequest.toolName).toBeNull();
    expect(commandWithRequest.inputSummary).toBeNull();
    expect(commandWithRequest.description).toBeNull();
    expect(commandWithRequest.inputDetail).toEqual({
      kind: "command",
      command: "bun run check",
    });
    const cmdJson = JSON.stringify(commandWithRequest);
    expect(cmdJson).not.toContain("MARKER-CMD-TOOL");
    expect(cmdJson).not.toContain("MARKER-CMD-SUMMARY");
    expect(cmdJson).not.toContain("MARKER-CMD-DESC");

    const namedSameSummary = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-req-named-same",
        toolName: "Write",
        inputSummary: "Edit config.json",
        description: "Edit config.json",
        inputDetail: null,
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: true, reason: null },
      }),
    );
    expect(namedSameSummary.description).toBeNull();
    expect(namedSameSummary.inputSummary).toBe("Edit config.json");

    const namedDistinctDesc = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-req-named-distinct",
        toolName: "Write",
        inputSummary: "config.json",
        description: "Update build target",
        inputDetail: null,
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: true, reason: null },
      }),
    );
    expect(namedDistinctDesc.description).toBe("Update build target");

    const unnamedWithFields = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-req-unnamed",
        toolName: null,
        inputSummary: "Run action",
        description: "Allow external tool",
        inputDetail: {
          kind: "fields",
          entries: [
            { key: "arg", label: "Arg", value: "MARKER-UNNAMED-DETAIL" },
          ],
        },
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: true, reason: null },
      }),
    );
    expect(unnamedWithFields.inputDetail).toBeNull();
    expect(unnamedWithFields.inputSummary).toBe("Run action");
    expect(unnamedWithFields.description).toBe("Allow external tool");
    expect(JSON.stringify(unnamedWithFields)).not.toContain(
      "MARKER-UNNAMED-DETAIL",
    );

    const deniedStamp = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-req-denied",
        toolName: "Bash",
        request: {
          requestId: "req-deny",
          input: {
            title: "MARKER-STAMP-FORM",
            fields: [],
          },
          secret: {
            name: "MARKER_STAMP_SECRET",
            reason: "MARKER-STAMP-SECRET-REASON",
          },
          settlement: {
            outcome: "denied",
            at: 10,
            by: "owner",
            answers: [
              {
                fieldId: "f-1",
                value: { optionIds: [], text: "MARKER-STAMP-ANSWER" },
              },
            ],
            note: "KEPT-DENIED-NOTE",
          },
        },
        decision: { approved: false, reason: null },
      }),
    );
    expect(deniedStamp.request).toEqual({
      requestId: "req-deny",
      input: null,
      secret: null,
      settlement: {
        outcome: "denied",
        at: 10,
        by: "owner",
        answers: [],
        note: "KEPT-DENIED-NOTE",
      },
    });
    const deniedJson = JSON.stringify(deniedStamp);
    expect(deniedJson).not.toContain("MARKER-STAMP-FORM");
    expect(deniedJson).not.toContain("MARKER_STAMP_SECRET");
    expect(deniedJson).not.toContain("MARKER-STAMP-SECRET-REASON");
    expect(deniedJson).not.toContain("MARKER-STAMP-ANSWER");

    const allowedStamp = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-req-allowed",
        toolName: "Bash",
        request: {
          requestId: "req-allow",
          input: null,
          secret: null,
          settlement: {
            outcome: "allowedOnce",
            at: 11,
            by: "owner",
            answers: [],
            note: "MARKER-ALLOWED-NOTE",
          },
        },
        decision: { approved: true, reason: null },
      }),
    );
    expect(allowedStamp.request?.settlement?.note).toBeNull();
    expect(JSON.stringify(allowedStamp)).not.toContain("MARKER-ALLOWED-NOTE");
  });

  it("drops a permission card's description when the tool name is its whole input", () => {
    const wholeInput = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-whole-input",
        toolName: "Lookup",
        inputSummary: null,
        description: "MARKER-WHOLE-INPUT-DESC",
        inputDetail: {
          kind: "fields",
          entries: [{ key: "target", label: "Target", value: "Lookup" }],
        },
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: true, reason: null },
      }),
    );
    expect(wholeInput.description).toBeNull();
    expect(JSON.stringify(wholeInput)).not.toContain("MARKER-WHOLE-INPUT-DESC");

    const distinctInput = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-distinct-input",
        toolName: "Lookup",
        inputSummary: null,
        description: "Distinct detail",
        inputDetail: {
          kind: "fields",
          entries: [{ key: "target", label: "Target", value: "other-target" }],
        },
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: true, reason: null },
      }),
    );
    expect(distinctInput.description).toBe("Distinct detail");
  });

  it("keeps a post's question on a card whose tool name is its whole input", () => {
    const post = decidedApprovalCopy(
      parseApproval({
        blockId: "ap-post-whole-input",
        toolName: "traycer_post",
        inputSummary: null,
        description: "Post in #run-4?\n\nDeployed.",
        inputDetail: {
          kind: "fields",
          entries: [{ key: "type", label: "Type", value: "traycer_post" }],
        },
        request: PERMISSION_REQUEST_STAMP,
        decision: { approved: true, reason: null },
      }),
    );
    expect(post.description).toBe("Post in #run-4?\n\nDeployed.");
  });

  it("copies lead file edits without diff or request payloads, and shortens outside folded sibling paths", () => {
    const lead = fileEditCopy(
      parseFileChange({
        blockId: "fc-lead",
        filePath: "/work/repo/src/app.ts",
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "PRIVATE-MARKER-5",
        afterHash: "PRIVATE-MARKER-6",
        additions: 12,
        deletions: 4,
        request: {
          requestId: "req-fc-1",
          input: { title: "MARKER-FC-FORM", fields: [] },
          secret: { name: "MARKER_FC_SECRET", reason: "MARKER-FC-REASON" },
          settlement: {
            outcome: "allowedOnce",
            at: 5,
            by: "owner",
            answers: [],
            note: "MARKER-FC-ALLOW-NOTE",
          },
        },
      }),
    );
    expect(lead.filePath).toBe("/work/repo/src/app.ts");
    expect(lead.operation).toBe("edit");
    expect(lead.beforeHash).toBeNull();
    expect(lead.afterHash).toBeNull();
    expect(lead.diffSource).toBe("none");
    expect(lead.additions).toBe(0);
    expect(lead.deletions).toBe(0);
    expect(lead.request).toEqual({
      requestId: "req-fc-1",
      input: null,
      secret: null,
      settlement: {
        outcome: "allowedOnce",
        at: 5,
        by: "owner",
        answers: [],
        note: null,
      },
    });
    const leadJson = JSON.stringify(lead);
    expect(leadJson).not.toContain("PRIVATE-MARKER-5");
    expect(leadJson).not.toContain("PRIVATE-MARKER-6");
    expect(leadJson).not.toContain("MARKER-FC-FORM");
    expect(leadJson).not.toContain("MARKER_FC_SECRET");
    expect(leadJson).not.toContain("MARKER-FC-REASON");
    expect(leadJson).not.toContain("MARKER-FC-ALLOW-NOTE");

    const insideSibling = foldedFileEditCopy(
      parseFileChange({
        blockId: "fc-in",
        filePath: "/work/repo/b.ts",
        operation: "create",
      }),
      ["/work/repo"],
    );
    expect(insideSibling.filePath).toBe("/work/repo/b.ts");
    expect(insideSibling.operation).toBe("");
    expect(insideSibling.request).toBeNull();

    const outsideSibling = foldedFileEditCopy(
      parseFileChange({
        blockId: "fc-out",
        filePath: "/outside/X-DIR/b.ts",
        operation: "edit",
      }),
      ["/work/repo"],
    );
    expect(outsideSibling.filePath).toBe("/b.ts");
    expect(JSON.stringify(outsideSibling)).not.toContain("X-DIR");
  });

  it("uses leafOf for folded sibling paths across POSIX backslashes and Windows paths", () => {
    const posixBackslash = foldedFileEditCopy(
      parseFileChange({
        blockId: "fc-posix-bs",
        filePath: "/x/ref\\main.ts",
        operation: "edit",
      }),
      [],
    );
    expect(posixBackslash.filePath).toBe("/ref\\main.ts");
    expect(JSON.stringify(posixBackslash)).not.toContain("/x/");

    const windowsPath = foldedFileEditCopy(
      parseFileChange({
        blockId: "fc-win",
        filePath: "C:\\dir\\b.ts",
        operation: "edit",
      }),
      [],
    );
    expect(windowsPath.filePath).toBe("/b.ts");
    expect(JSON.stringify(windowsPath)).not.toContain("dir");
  });

  it("keeps answered interview prompts, option labels, answers, and forkedWithoutAnswer while dropping settlement, metadata, diagnostics, and extensions", () => {
    const copy = interviewCopy(
      parseInterview({
        blockId: "iv-1",
        title: "PRIVATE-MARKER-7",
        description: "PRIVATE-MARKER-8",
        questions: [
          {
            questionId: "q-1",
            question: "Pick one",
            header: "MARKER-HEADER",
            options: [
              {
                label: "A",
                description: "MARKER-OPT-DESC",
                preview: "MARKER-OPT-PREVIEW",
              },
            ],
            multiSelect: false,
            allowsCustomAnswer: true,
          },
        ],
        answers: [
          {
            questionId: "q-1",
            question: "Pick one",
            values: ["A"],
            notes: "MARKER-ANS-NOTE",
          },
        ],
        outcome: "answered",
        settlement: { settlementId: "MARKER-SETTLEMENT", source: "gui" },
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
    expect(copy.settlement).toBeNull();
    expect(copy.metadata).toEqual({ forkedWithoutAnswer: true });
    expect(copy.diagnostics).toEqual([]);
    expect(copy.settlementExtensions).toEqual({});

    const json = JSON.stringify(copy);
    for (let i = 7; i <= 11; i += 1) {
      expect(json).not.toContain(`PRIVATE-MARKER-${i}`);
    }
    expect(json).not.toContain("MARKER-HEADER");
    expect(json).not.toContain("MARKER-OPT-DESC");
    expect(json).not.toContain("MARKER-OPT-PREVIEW");
    expect(json).not.toContain("MARKER-ANS-NOTE");
    expect(json).not.toContain("MARKER-SETTLEMENT");
  });

  it("drops drafts, notes, previews, headers, error, and settlement on a skipped interview", () => {
    const copy = interviewCopy(
      parseInterview({
        blockId: "iv-skip",
        outcome: "skipped",
        error: "MARKER-SKIP-ERROR",
        settlement: { settlementId: "MARKER-SKIP-SETTLEMENT", source: "gui" },
        questions: [
          {
            questionId: "q-1",
            question: "First?",
            header: "MARKER-SKIP-HDR-1",
            options: [
              {
                label: "Yes",
                description: "MARKER-SKIP-DESC-1",
                preview: "MARKER-SKIP-PREV-1",
              },
            ],
            multiSelect: false,
            allowsCustomAnswer: true,
          },
          {
            questionId: "q-2",
            question: "Second?",
            header: "MARKER-SKIP-HDR-2",
            options: [
              {
                label: "No",
                description: "MARKER-SKIP-DESC-2",
                preview: "MARKER-SKIP-PREV-2",
              },
            ],
            multiSelect: false,
            allowsCustomAnswer: false,
          },
        ],
        answers: [
          {
            questionId: "q-1",
            question: "First?",
            values: ["Yes"],
            notes: "MARKER-SKIP-NOTE",
          },
        ],
        draftAnswers: [
          {
            questionId: "q-2",
            question: "Second?",
            values: ["X-UNSENT"],
            notes: null,
          },
        ],
      }),
    );

    expect(copy.questions).toEqual([
      {
        questionId: "q-1",
        question: "First?",
        header: null,
        options: [{ label: "Yes", description: null, preview: null }],
        multiSelect: false,
        allowsCustomAnswer: null,
      },
      {
        questionId: "q-2",
        question: "Second?",
        header: null,
        options: [{ label: "No", description: null, preview: null }],
        multiSelect: false,
        allowsCustomAnswer: null,
      },
    ]);
    expect(copy.answers).toEqual([]);
    expect(copy.draftAnswers).toEqual([]);
    expect(copy.error).toBeNull();
    expect(copy.settlement).toBeNull();

    const json = JSON.stringify(copy);
    for (const marker of [
      "X-UNSENT",
      "MARKER-SKIP-NOTE",
      "MARKER-SKIP-HDR-1",
      "MARKER-SKIP-HDR-2",
      "MARKER-SKIP-DESC-1",
      "MARKER-SKIP-DESC-2",
      "MARKER-SKIP-PREV-1",
      "MARKER-SKIP-PREV-2",
      "MARKER-SKIP-ERROR",
      "MARKER-SKIP-SETTLEMENT",
    ]) {
      expect(json).not.toContain(marker);
    }
  });

  it("preserves deriveInterviewReviewModel drawn output across answered interview shapes while dropping hidden fields", () => {
    const fixtures: ReadonlyArray<{
      readonly name: string;
      readonly block: InterviewBlock;
      readonly markers: readonly string[];
    }> = [
      {
        name: "duplicate option labels",
        block: parseInterview({
          blockId: "iv-dup",
          outcome: "answered",
          questions: [
            {
              questionId: "q-dup",
              question: "Which env?",
              header: "MARKER-DUP-HDR",
              options: [
                {
                  label: "Same",
                  description: "MARKER-DUP-DESC-0",
                  preview: "MARKER-DUP-PREV-0",
                },
                {
                  label: "Same",
                  description: "MARKER-DUP-DESC-1",
                  preview: "MARKER-DUP-PREV-1",
                },
              ],
              multiSelect: false,
              allowsCustomAnswer: false,
            },
          ],
          answers: [
            {
              questionId: "q-dup",
              question: "Which env?",
              values: ["Same"],
              notes: "MARKER-DUP-NOTE",
              selection: {
                questionIndex: 0,
                optionIndices: [1],
                optionLabels: ["Same"],
                customText: null,
              },
            },
          ],
          draftAnswers: [
            {
              questionId: "q-dup",
              question: "Which env?",
              values: ["MARKER-DUP-DRAFT"],
              notes: null,
            },
          ],
        }),
        markers: [
          "MARKER-DUP-HDR",
          "MARKER-DUP-DESC-0",
          "MARKER-DUP-DESC-1",
          "MARKER-DUP-PREV-0",
          "MARKER-DUP-PREV-1",
          "MARKER-DUP-NOTE",
          "MARKER-DUP-DRAFT",
        ],
      },
      {
        name: "custom text",
        block: parseInterview({
          blockId: "iv-custom",
          outcome: "answered",
          questions: [
            {
              questionId: "q-c",
              question: "Port?",
              header: "MARKER-CUST-HDR",
              options: [
                {
                  label: "3000",
                  description: "MARKER-CUST-DESC",
                  preview: null,
                },
              ],
              multiSelect: false,
              allowsCustomAnswer: true,
            },
          ],
          answers: [
            {
              questionId: "q-c",
              question: "Port?",
              values: ["8080"],
              notes: "MARKER-CUST-NOTE",
              selection: {
                questionIndex: 0,
                optionIndices: [],
                optionLabels: [],
                customText: "8080",
              },
            },
          ],
        }),
        markers: ["MARKER-CUST-HDR", "MARKER-CUST-DESC", "MARKER-CUST-NOTE"],
      },
      {
        name: "neutral answer with invalid selection evidence",
        block: parseInterview({
          blockId: "iv-neutral",
          outcome: "answered",
          questions: [
            {
              questionId: "q-n",
              question: "Target?",
              header: "MARKER-NEUT-HDR",
              options: [
                { label: "Alpha", description: null, preview: null },
                { label: "Beta", description: null, preview: null },
              ],
              multiSelect: false,
              allowsCustomAnswer: false,
            },
          ],
          answers: [
            {
              questionId: "q-n",
              question: "Target?",
              values: ["Alpha", "Gamma"],
              notes: "MARKER-NEUT-NOTE",
              selection: {
                questionIndex: 0,
                optionIndices: [9],
                optionLabels: ["Stale"],
                customText: null,
              },
            },
          ],
        }),
        markers: ["MARKER-NEUT-HDR", "MARKER-NEUT-NOTE"],
      },
      {
        name: "multiSelect with two picks",
        block: parseInterview({
          blockId: "iv-multi",
          outcome: "answered",
          questions: [
            {
              questionId: "q-m",
              question: "Checks?",
              header: "MARKER-MULTI-HDR",
              options: [
                {
                  label: "Lint",
                  description: "MARKER-MULTI-DESC",
                  preview: "MARKER-MULTI-PREV",
                },
                { label: "Unit", description: null, preview: null },
                { label: "Typecheck", description: null, preview: null },
              ],
              multiSelect: true,
              allowsCustomAnswer: false,
            },
          ],
          answers: [
            {
              questionId: "q-m",
              question: "Checks?",
              values: ["Lint", "Typecheck"],
              notes: "MARKER-MULTI-NOTE",
              selection: {
                questionIndex: 0,
                optionIndices: [0, 2],
                optionLabels: ["Lint", "Typecheck"],
                customText: null,
              },
            },
          ],
        }),
        markers: [
          "MARKER-MULTI-HDR",
          "MARKER-MULTI-DESC",
          "MARKER-MULTI-PREV",
          "MARKER-MULTI-NOTE",
        ],
      },
      {
        name: "fallback answers with no questions",
        block: parseInterview({
          blockId: "iv-fallback",
          outcome: "answered",
          questions: [],
          answers: [
            {
              questionId: null,
              question: "MARKER-FB-Q",
              values: ["First value", "Second value"],
              notes: "MARKER-FB-NOTE",
            },
          ],
          draftAnswers: [
            {
              questionId: null,
              question: null,
              values: ["MARKER-FB-DRAFT"],
              notes: null,
            },
          ],
        }),
        markers: ["MARKER-FB-Q", "MARKER-FB-NOTE", "MARKER-FB-DRAFT"],
      },
    ];

    for (const fixture of fixtures) {
      const copy = interviewCopy(fixture.block);
      expect(drawnReviewOf(copy), fixture.name).toEqual(
        drawnReviewOf(fixture.block),
      );
      const json = JSON.stringify(copy);
      for (const marker of fixture.markers) {
        expect(json, `${fixture.name}: ${marker}`).not.toContain(marker);
      }
    }
  });

  it("keeps open interview questions whole while dropping answers and drafts", () => {
    const open = parseInterview({
      blockId: "iv-open",
      status: "streaming",
      outcome: null,
      questions: [
        {
          questionId: "q-open",
          question: "Choose a branch?",
          header: "Branch",
          options: [
            {
              label: "main",
              description: "Default branch",
              preview: "```git\nmain\n```",
            },
          ],
          multiSelect: false,
          allowsCustomAnswer: true,
        },
      ],
      answers: [
        {
          questionId: "q-open",
          question: "Choose a branch?",
          values: ["MARKER-OPEN-ANS"],
          notes: null,
        },
      ],
      draftAnswers: [
        {
          questionId: "q-open",
          question: "Choose a branch?",
          values: ["MARKER-OPEN-DRAFT"],
          notes: null,
        },
      ],
    });

    const copy = interviewCopy(open);
    expect(copy.questions).toEqual(open.questions);
    expect(copy.answers).toEqual([]);
    expect(copy.draftAnswers).toEqual([]);
    const json = JSON.stringify(copy);
    expect(json).not.toContain("MARKER-OPEN-ANS");
    expect(json).not.toContain("MARKER-OPEN-DRAFT");
  });

  it("drops header and option previews on simple open questions without custom answers, and keeps them otherwise", () => {
    const simpleOpen = interviewCopy(
      parseInterview({
        blockId: "iv-simple-open",
        status: "streaming",
        outcome: null,
        questions: [
          {
            questionId: "q-s1",
            question: "Proceed?",
            header: "MARKER-SIMPLE-HDR",
            options: [
              {
                label: "Yes",
                description: "Continue run",
                preview: "MARKER-SIMPLE-PREV-1",
              },
              {
                label: "No",
                description: "Stop run",
                preview: "MARKER-SIMPLE-PREV-2",
              },
            ],
            multiSelect: false,
            allowsCustomAnswer: false,
          },
        ],
      }),
    );
    expect(simpleOpen.questions).toEqual([
      {
        questionId: "q-s1",
        question: "Proceed?",
        header: null,
        options: [
          { label: "Yes", description: "Continue run", preview: null },
          { label: "No", description: "Stop run", preview: null },
        ],
        multiSelect: false,
        allowsCustomAnswer: false,
      },
    ]);
    const simpleJson = JSON.stringify(simpleOpen);
    expect(simpleJson).not.toContain("MARKER-SIMPLE-HDR");
    expect(simpleJson).not.toContain("MARKER-SIMPLE-PREV-1");
    expect(simpleJson).not.toContain("MARKER-SIMPLE-PREV-2");

    const withCustom = interviewCopy(
      parseInterview({
        blockId: "iv-simple-custom",
        status: "streaming",
        outcome: null,
        questions: [
          {
            questionId: "q-sc1",
            question: "Proceed?",
            header: "Kept Header",
            options: [
              {
                label: "Yes",
                description: "Continue run",
                preview: "Kept Preview 1",
              },
              {
                label: "No",
                description: "Stop run",
                preview: "Kept Preview 2",
              },
            ],
            multiSelect: false,
            allowsCustomAnswer: true,
          },
        ],
      }),
    );
    expect(withCustom.questions[0]?.header).toBe("Kept Header");
    expect(withCustom.questions[0]?.options[0]?.preview).toBe("Kept Preview 1");
    expect(withCustom.questions[0]?.options[1]?.preview).toBe("Kept Preview 2");

    const twoQuestions = interviewCopy(
      parseInterview({
        blockId: "iv-two-open",
        status: "streaming",
        outcome: null,
        questions: [
          {
            questionId: "q-t1",
            question: "First?",
            header: "Header 1",
            options: [
              { label: "A", description: null, preview: "Preview A" },
              { label: "B", description: null, preview: "Preview B" },
            ],
            multiSelect: false,
            allowsCustomAnswer: false,
          },
          {
            questionId: "q-t2",
            question: "Second?",
            header: "Header 2",
            options: [{ label: "C", description: null, preview: "Preview C" }],
            multiSelect: false,
            allowsCustomAnswer: false,
          },
        ],
      }),
    );
    expect(twoQuestions.questions[0]?.header).toBe("Header 1");
    expect(twoQuestions.questions[0]?.options[0]?.preview).toBe("Preview A");
    expect(twoQuestions.questions[1]?.header).toBe("Header 2");
    expect(twoQuestions.questions[1]?.options[0]?.preview).toBe("Preview C");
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

  it("keeps a connector line on a decided approval's copy, with its known keys, and none on an open one", () => {
    const line = STAMPS.connectorLine;
    const parsed = parseApproval({
      blockId: "ap-line",
      connectorLine: line,
      decision: { approved: true, reason: null },
    });
    const block = {
      ...parsed,
      connectorLine: { ...line, place: { ...line.place, later: "x" } },
    };

    expect(decidedApprovalCopy(block).connectorLine).toStrictEqual(line);
    expect(openApprovalCopy(block).connectorLine).toBeUndefined();
  });

  it.each([
    { gets: "all" as const },
    { gets: ["Checkout API · Incident triggered · High urgency"] },
    {},
  ])("keeps what a receiver gets now: $gets", (received) => {
    const line = {
      kind: "receiver" as const,
      provider: "pagerduty",
      receiver: { chatId: "worker-1", name: "PagerDuty triage" },
      ...received,
    };
    const block = {
      ...parseApproval({
        blockId: "ap-receiver",
        connectorLine: line,
        decision: { approved: true, reason: null },
      }),
      connectorLine: { ...line, later: "x" },
    };

    expect(decidedApprovalCopy(block).connectorLine).toEqual(line);
  });

  it("keeps the events that waited for a computer, with their known keys", () => {
    const { provider, level: _level, ...tried } = TRIED_INCIDENT;
    const event = { ...tried, resolvedAt: tried.at + 1_140_000 };
    const line = {
      kind: "waited" as const,
      provider,
      events: [event, { ...event, id: "Q2OPEN", resolvedAt: null }],
    };
    const block = {
      ...parseApproval({
        blockId: "ap-waited",
        connectorLine: line,
        decision: { approved: true, reason: null },
      }),
      connectorLine: {
        ...line,
        events: line.events.map((one) => ({ ...one, later: "x" })),
      },
    };

    expect(decidedApprovalCopy(block).connectorLine).toStrictEqual(line);
  });

  it("keeps the past events a call offers, with their known keys", () => {
    const { provider, ...event } = TRIED_INCIDENT;
    const line = { kind: "recent" as const, provider, events: [event] };
    const block = {
      ...parseApproval({
        blockId: "ap-recent",
        connectorLine: line,
        decision: { approved: true, reason: null },
      }),
      connectorLine: { ...line, events: [{ ...event, later: "x" }] },
    };

    expect(decidedApprovalCopy(block).connectorLine).toStrictEqual(line);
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
