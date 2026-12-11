import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CourierAnsweredQuestionCard } from "@/components/courier/courier-answered-question-card";
import type { InterviewSegment } from "@/stores/composer/chat-store";

afterEach(cleanup);

const SEGMENT: InterviewSegment = {
  id: "interview-1",
  kind: "interview",
  status: "completed",
  toolName: null,
  questions: [
    {
      questionId: "q1",
      question: "Which currency?",
      header: null,
      options: [
        { label: "Euro", description: null, preview: null },
        { label: "US dollars", description: null, preview: null },
      ],
      multiSelect: false,
      allowsCustomAnswer: null,
    },
  ],
  answers: [
    {
      questionId: "q1",
      question: "Which currency?",
      values: ["US dollars"],
      notes: null,
      selection: {
        questionIndex: 0,
        optionIndices: [1],
        optionLabels: ["US dollars"],
        customText: null,
      },
    },
  ],
  draftAnswers: [],
  outcome: "answered",
  settlement: null,
  error: null,
  delivery: null,
  forkedWithoutAnswer: false,
};

describe("CourierAnsweredQuestionCard", () => {
  it("draws the answer as one line and opens to the options with the chosen one marked", () => {
    render(<CourierAnsweredQuestionCard segment={SEGMENT} />);

    const line = screen.getByRole("button", { expanded: false });
    expect(within(line).getByText("You answered")).toBeDefined();
    expect(line.textContent).toContain("Which currency?");
    expect(line.textContent).toContain("US dollars");

    fireEvent.click(line);
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["Euro", "Chosen: US dollars"]);
  });

  it("opens to the whole answer when the model has no pages but a fallback answer", () => {
    const answer =
      "Use the staging key, then rotate it after the release ships";
    render(
      <CourierAnsweredQuestionCard
        segment={{
          ...SEGMENT,
          questions: [],
          answers: [
            {
              questionId: null,
              question: "Which key?",
              values: [answer],
              notes: null,
              selection: null,
            },
          ],
        }}
      />,
    );

    const whole = screen
      .getAllByText(answer)
      .find((element) => element.tagName === "P");
    if (whole === undefined) throw new Error("the whole answer is not drawn");
    const details = whole.closest("[data-open]");
    expect(details?.getAttribute("data-open")).toBe("false");

    fireEvent.click(screen.getByRole("button", { expanded: false }));

    expect(details?.getAttribute("data-open")).toBe("true");
  });
});
