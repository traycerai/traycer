import { expect, it } from "vitest";
import { spokenParagraphsFromReplyMarkdown } from "../spoken-paragraphs";

it("reads a bare artifact path by folder name and preserves an explicit link label", () => {
  const path =
    "/epics/6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f/artifacts/rollout-plan/index.md";
  expect(
    spokenParagraphsFromReplyMarkdown(
      [`See ${path} or [the plan](${path})`],
      () => null,
    ),
  ).toEqual(["See rollout-plan or the plan"]);
});
