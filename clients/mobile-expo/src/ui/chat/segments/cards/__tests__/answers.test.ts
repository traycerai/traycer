import "../../../../../live/__tests__/browser-globals";
import { describe, expect, it } from "vitest";
import {
  choiceField,
  plainOption,
  questionInput,
  settlement,
} from "@/stores/chats/__tests__/request-test-support";
import {
  answerOf,
  draftFromValue,
  isAnswered,
  questionSummary,
  toggled,
  withOther,
} from "../answers";
import type { FieldDraft } from "../session";

const single = choiceField("single", {});
const multi = choiceField("multi", { type: "multiChoice" });
const written = choiceField("written", { type: "text", options: [] });

const draft: FieldDraft = {
  optionIds: ["a"],
  text: "  Something else  ",
  content: null,
  otherSelected: true,
};

describe("draftFromValue", () => {
  it("reopens typed text beside options as Other", () => {
    expect(
      draftFromValue(multi, { optionIds: ["a"], text: "Another" }),
    ).toEqual({
      optionIds: ["a"],
      text: "Another",
      content: null,
      otherSelected: true,
    });
  });

  it("does not mark a text field's answer as Other", () => {
    expect(draftFromValue(written, { optionIds: [], text: "Another" })).toEqual(
      { optionIds: [], text: "Another", content: null, otherSelected: false },
    );
  });

  it("starts empty without a value", () => {
    expect(draftFromValue(single, null)).toEqual({
      optionIds: [],
      text: "",
      content: null,
      otherSelected: false,
    });
  });
});

describe("answerOf", () => {
  it("sends a custom answer beside the chosen options, trimmed", () => {
    expect(answerOf(multi, draft)).toEqual({
      optionIds: ["a"],
      text: "Something else",
    });
  });

  it("drops typed text once Other is not selected", () => {
    expect(answerOf(multi, { ...draft, otherSelected: false })).toEqual({
      optionIds: ["a"],
      text: null,
    });
  });

  it("sends only the text of a text field", () => {
    expect(answerOf(written, { ...draft, otherSelected: false })).toEqual({
      optionIds: [],
      text: "Something else",
    });
  });

  it.each([single, written])(
    "leaves a blank $type answer unanswered",
    (field) => {
      const value = answerOf(field, {
        optionIds: [],
        text: "   ",
        content: null,
        otherSelected: true,
      });
      expect(isAnswered(value)).toBe(false);
    },
  );
});

describe("toggled", () => {
  it("replaces a single choice and gives up Other, keeping its text", () => {
    expect(toggled(single, draft, "b")).toEqual({
      optionIds: ["b"],
      text: draft.text,
      content: null,
      otherSelected: false,
    });
  });

  it("keeps a single choice chosen when it is tapped again", () => {
    expect(toggled(single, draft, "a").optionIds).toEqual(["a"]);
  });

  it("adds and removes a multiple choice without touching Other", () => {
    const added = toggled(multi, draft, "b");
    expect(added).toEqual({ ...draft, optionIds: ["a", "b"] });
    expect(toggled(multi, added, "a")).toEqual({
      ...draft,
      optionIds: ["b"],
    });
  });
});

describe("withOther", () => {
  const chosen: FieldDraft = { ...draft, otherSelected: false };

  it("gives up a single choice's option", () => {
    expect(withOther(single, chosen)).toEqual({
      ...chosen,
      optionIds: [],
      otherSelected: true,
    });
  });

  it("keeps a multiple choice's options", () => {
    expect(withOther(multi, chosen)).toEqual({
      ...chosen,
      otherSelected: true,
    });
  });
});

describe("questionSummary", () => {
  const where = choiceField("where", {
    label: "Where?",
    options: [plainOption("a", "Staging")],
  });
  const when = choiceField("when", {
    label: "When?",
    options: [plainOption("b", "Tonight")],
  });
  const answered = settlement({
    answers: [
      { fieldId: "where", value: { optionIds: ["a"], text: null } },
      {
        fieldId: "when",
        value: { optionIds: ["b"], text: "after the freeze" },
      },
    ],
  });
  const skipped = settlement({ outcome: "skipped" });

  it("leads with the answer alone once it is on its way", () => {
    expect(
      questionSummary(questionInput("Rollout", [where]), answered, true),
    ).toBe("Staging");
  });

  it("names the question when there is no answer to lead with", () => {
    expect(
      questionSummary(questionInput("Rollout", [where]), skipped, true),
    ).toBe("Rollout");
    expect(
      questionSummary(questionInput(null, [where, when]), skipped, true),
    ).toBe("Question");
  });

  it("puts a titled request's answers after its title", () => {
    expect(
      questionSummary(questionInput("Rollout", [where, when]), answered, false),
    ).toBe("Rollout Staging; Tonight, after the freeze");
  });

  it("pairs each label with its answer when an untitled request has several", () => {
    expect(
      questionSummary(questionInput(null, [where, when]), answered, false),
    ).toBe("Where? Staging; When? Tonight, after the freeze");
    expect(
      questionSummary(questionInput(null, [where, when]), skipped, false),
    ).toBe("Where?; When?");
  });
});
