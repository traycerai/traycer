import { describe, expect, it } from "vitest";
import type {
  InterviewAnswer,
  InterviewQuestion,
} from "@traycer/protocol/persistence/epic/schemas";
import type { InterviewReviewInput } from "@traycer/protocol/host/agent/gui/interview-review-model";
import { crossQuestionQuoteText } from "@/lib/chats/cross-question-quote";

function question(fields: {
  readonly question: string;
  readonly questionId?: string | null;
  readonly header?: string | null;
  readonly options?: InterviewQuestion["options"];
  readonly multiSelect?: boolean;
}): InterviewQuestion {
  return {
    questionId: fields.questionId ?? null,
    question: fields.question,
    header: fields.header ?? null,
    options: fields.options ?? [],
    multiSelect: fields.multiSelect ?? false,
    allowsCustomAnswer: null,
  };
}

function answer(fields: {
  readonly question?: string | null;
  readonly questionId?: string | null;
  readonly values?: ReadonlyArray<string>;
  readonly notes?: string | null;
  readonly selection?: InterviewAnswer["selection"];
}): InterviewAnswer {
  return {
    questionId: fields.questionId ?? null,
    question: fields.question ?? null,
    values: [...(fields.values ?? [])],
    notes: fields.notes ?? null,
    selection: fields.selection ?? null,
  };
}

function review(fields: {
  readonly questions: ReadonlyArray<InterviewQuestion>;
  readonly answers: ReadonlyArray<InterviewAnswer>;
  readonly draftAnswers: ReadonlyArray<InterviewAnswer>;
  readonly outcome: InterviewReviewInput["outcome"];
  readonly status: InterviewReviewInput["status"];
}): InterviewReviewInput {
  return {
    blockId: "block-test",
    questions: fields.questions,
    answers: fields.answers,
    draftAnswers: fields.draftAnswers,
    outcome: fields.outcome,
    status: fields.status,
    settlement: null,
    error: null,
    delivery: null,
    forkedWithoutAnswer: false,
  };
}

function selectedAnswer(questionIndex: number, value: string): InterviewAnswer {
  return answer({
    question: "Enable caching?",
    values: [value],
    selection: {
      questionIndex,
      optionIndices: [],
      optionLabels: [],
      customText: value,
    },
  });
}

const duplicateQuestions = [
  question({ question: "Enable caching?", header: "Staging" }),
  question({ question: "Enable caching?", header: "Production" }),
];

const reviewCases: ReadonlyArray<{
  readonly name: string;
  readonly input: InterviewReviewInput;
  readonly expected: string;
}> = [
  {
    name: "uses selection positions for repeated question text",
    input: review({
      questions: [...duplicateQuestions],
      answers: [selectedAnswer(0, "Yes"), selectedAnswer(1, "No")],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected:
      "Staging: Enable caching?\nAnswer: Yes\n\nProduction: Enable caching?\nAnswer: No",
  },
  {
    name: "places an ambiguous text answer once under other answers",
    input: review({
      questions: [...duplicateQuestions],
      answers: [answer({ question: "Enable caching?", values: ["Yes"] })],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected:
      "Staging: Enable caching?\n\nProduction: Enable caching?\n\nOther answers on this card:\n\nEnable caching?\nAnswer: Yes",
  },
  {
    name: "prints multi-select values together",
    input: review({
      questions: [question({ question: "Choose?", multiSelect: true })],
      answers: [answer({ question: "Choose?", values: ["A", "B"] })],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected: "Choose?\nAnswer: A, B",
  },
  {
    name: "prints custom answer text and notes on separate lines",
    input: review({
      questions: [question({ question: "Other?" })],
      answers: [
        answer({
          question: "Other?",
          values: ["Custom text"],
          notes: "Extra context",
        }),
      ],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected: "Other?\nAnswer: Custom text\nNote: Extra context",
  },
  {
    name: "prints notes from a submitted answer with no selected values",
    input: review({
      questions: [question({ question: "Rollout?" })],
      answers: [
        answer({
          question: "Rollout?",
          values: [],
          notes: "Depends on the rollout",
        }),
      ],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected: "Rollout?\nNote: Depends on the rollout",
  },
  {
    name: "marks skipped questions without quoting draft answers",
    input: review({
      questions: [
        question({ question: "First?" }),
        question({ question: "Second?" }),
      ],
      answers: [],
      draftAnswers: [answer({ question: "First?", values: ["Draft secret"] })],
      outcome: "skipped",
      status: "completed",
    }),
    expected: "First?\nSkipped\n\nSecond?\nSkipped",
  },
  {
    name: "does not add an answer line for an unanswered question",
    input: review({
      questions: [
        question({ question: "Answered?" }),
        question({ question: "Unanswered?" }),
      ],
      answers: [answer({ question: "Answered?", values: ["Yes"] })],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected: "Answered?\nAnswer: Yes\n\nUnanswered?",
  },
  {
    name: "recovers a resumed card's question from its submitted answer",
    input: review({
      questions: [],
      answers: [answer({ question: "Deploy now?", values: ["Yes"] })],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected: "Deploy now?\nAnswer: Yes",
  },
  {
    name: "associates a unique id before duplicated wording",
    input: review({
      questions: [
        question({ question: "Which?", questionId: "one", header: "First" }),
        question({ question: "Which?", questionId: "two", header: "Second" }),
      ],
      answers: [
        answer({ questionId: "two", question: "Which?", values: ["B"] }),
      ],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected: "First: Which?\n\nSecond: Which?\nAnswer: B",
  },
  {
    name: "associates answer text when that question wording is unique",
    input: review({
      questions: [
        question({ question: "First?" }),
        question({ question: "Second?" }),
      ],
      answers: [answer({ question: "Second?", values: ["Yes"] })],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    }),
    expected: "First?\n\nSecond?\nAnswer: Yes",
  },
];

describe("cross question quote review", () => {
  it.each(reviewCases)("$name", ({ input, expected }) => {
    expect(crossQuestionQuoteText(input)).toBe(expected);
  });

  it("keeps six of eight options and counts the rest", () => {
    const options = Array.from({ length: 8 }, (_, index) => ({
      label: `Option ${String(index + 1)}`,
      description: null,
      preview: null,
    }));
    const input = review({
      questions: [question({ question: "Pick one", options })],
      answers: [],
      draftAnswers: [],
      outcome: null,
      status: "streaming",
    });
    const text = crossQuestionQuoteText(input);
    expect(text).toContain("- Option 6\n- …and 2 more");
    expect(text).not.toContain("- Option 7");
  });

  it("keeps a later question and answer after a 2,100-character option label", () => {
    const input = review({
      questions: [
        question({
          question: "First?",
          options: [
            { label: "x".repeat(2100), description: null, preview: null },
          ],
        }),
        question({ question: "Second?" }),
      ],
      answers: [answer({ question: "Second?", values: ["Yes"] })],
      draftAnswers: [],
      outcome: "answered",
      status: "completed",
    });
    const text = crossQuestionQuoteText(input);
    expect(text).toContain("Second?");
    expect(text).toContain("Answer: Yes");
  });

  it("cuts descriptions without splitting an emoji surrogate pair", () => {
    const input = review({
      questions: [
        question({
          question: "Description?",
          options: [
            {
              label: "Choice",
              description: `${"a".repeat(118)}🙂x`,
              preview: null,
            },
          ],
        }),
      ],
      answers: [],
      draftAnswers: [],
      outcome: null,
      status: "streaming",
    });
    const text = crossQuestionQuoteText(input);
    expect(text).toContain(`${"a".repeat(118)}…`);
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        expect(text.charCodeAt(index + 1)).toBeGreaterThanOrEqual(0xdc00);
        expect(text.charCodeAt(index + 1)).toBeLessThanOrEqual(0xdfff);
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        expect(text.charCodeAt(index - 1)).toBeGreaterThanOrEqual(0xd800);
        expect(text.charCodeAt(index - 1)).toBeLessThanOrEqual(0xdbff);
      }
    }
  });

  it("keeps question line breaks and indentation", () => {
    const input = review({
      questions: [question({ question: "Choose?\n  Keep this indent" })],
      answers: [],
      draftAnswers: [],
      outcome: null,
      status: "streaming",
    });
    expect(crossQuestionQuoteText(input)).toBe("Choose?\n  Keep this indent");
  });

  it("keeps the full quote within 2,000 characters", () => {
    const input = review({
      questions: Array.from({ length: 8 }, (_, index) =>
        question({
          question: `Question ${String(index + 1)}: ${"x".repeat(390)}`,
        }),
      ),
      answers: [],
      draftAnswers: [],
      outcome: null,
      status: "streaming",
    });
    expect(crossQuestionQuoteText(input).length).toBeLessThanOrEqual(2000);
  });
});
