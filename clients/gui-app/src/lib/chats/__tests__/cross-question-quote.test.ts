import { describe, expect, it } from "vitest";
import type {
  InterviewAnswer,
  InterviewQuestion,
} from "@traycer/protocol/persistence/epic/schemas";
import { crossQuestionQuoteText } from "@/lib/chats/cross-question-quote";

const question = (
  overrides: Partial<InterviewQuestion>,
): InterviewQuestion => ({
  questionId: "q1",
  question: "Choose a route",
  header: "Routing",
  options: [{ label: "Fast", description: "Takes less time", preview: null }],
  multiSelect: false,
  allowsCustomAnswer: null,
  ...overrides,
});
const answer = (overrides: Partial<InterviewAnswer>): InterviewAnswer => ({
  questionId: "q1",
  question: "Choose a route",
  values: ["Fast"],
  notes: "Preferably",
  selection: null,
  ...overrides,
});

describe("cross question quote", () => {
  it("formats header, options, and answer", () => {
    expect(crossQuestionQuoteText([question({})], [answer({})])).toBe(
      "Routing: Choose a route\n- Fast: Takes less time\nAnswer: Fast (Preferably)",
    );
  });
  it("limits options to six and counts the rest", () => {
    const options = Array.from({ length: 8 }, (_, i) => ({
      label: `O${i + 1}`,
      description: null,
      preview: null,
    }));
    expect(crossQuestionQuoteText([question({ options })], [])).toContain(
      "- …and 2 more",
    );
    expect(crossQuestionQuoteText([question({ options })], [])).not.toContain(
      "- O7",
    );
  });
  it("cuts descriptions at 120 characters", () => {
    const result = crossQuestionQuoteText(
      [
        question({
          options: [
            { label: "Long", description: "x".repeat(121), preview: null },
          ],
        }),
      ],
      [],
    );
    expect(result).toContain(`${"x".repeat(119)}…`);
    expect(result).not.toContain("x".repeat(120));
  });
  it("cuts the quote at 2000 characters on a line", () => {
    const result = crossQuestionQuoteText(
      [question({ question: "Q".repeat(2100), options: [] })],
      [],
    );
    expect(result.length).toBeLessThanOrEqual(2000);
    expect(result.endsWith("…")).toBe(true);
  });
  it("separates questions with a blank line", () => {
    expect(
      crossQuestionQuoteText(
        [
          question({}),
          question({
            questionId: "q2",
            question: "Second",
            header: null,
            options: [],
          }),
        ],
        [],
      ),
    ).toContain("Choose a route\n- Fast: Takes less time\n\nSecond");
  });
  it("matches answers by id, then text, then position, and leaves unmatched questions unanswered", () => {
    const qs = [
      question({}),
      question({ questionId: null, question: "Text match", options: [] }),
      question({ questionId: null, question: "Position", options: [] }),
      question({ questionId: "none", question: "No answer", options: [] }),
    ];
    const answers = [
      answer({ questionId: "q1", values: ["ID"] }),
      answer({ questionId: null, question: "Text match", values: ["TEXT"] }),
      answer({ questionId: null, question: null, values: ["POSITION"] }),
      answer({ questionId: "other", question: "Elsewhere", values: ["WRONG"] }),
    ];
    const result = crossQuestionQuoteText(qs, answers);
    expect(result).toContain("Answer: ID");
    expect(result).toContain("Answer: TEXT");
    expect(result).toContain("Answer: POSITION");
    expect(result).not.toContain("Answer: WRONG");
  });
});
