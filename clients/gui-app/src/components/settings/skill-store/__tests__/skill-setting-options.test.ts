import { describe, expect, it } from "vitest";
import {
  skillListSchema,
  type SkillWithCopy,
} from "@/lib/skill-store/skill-store-answers";
import { setModeQuestion } from "../skill-setting-options";
import { skillOn, TEAM_OWNER, WHOLE_ENVIRONMENT } from "./skill-list-world";
import { importedFrom } from "./skill-needs-approval-test-support";
import { waitingChange } from "./skill-store-test-support";

/** Imported skills on Self-evolving, as the app reads them, each with a change in use that nobody has approved. */
function inUseUnapproved(
  skills: readonly { readonly name: string; readonly customized: boolean }[],
): readonly SkillWithCopy[] {
  const { skills: listed } = skillListSchema.parse({
    reviewer: true,
    newSkillsMode: "self_evolving",
    skills: skills.map(({ name, customized }) => ({
      ...skillOn(TEAM_OWNER, name, [WHOLE_ENVIRONMENT]),
      mode: "self_evolving",
      source: importedFrom(`${name}-settled`),
      customized,
      waiting: [waitingChange({ version: `${name}-v2` })],
    })),
    traycerSkills: [],
  });
  return listed.filter((skill) => skill.inUse !== null);
}

describe("the question before several skills go on Auto-update", () => {
  it("is asked for a change that stops being used, though no text is replaced", () => {
    const question = setModeQuestion(
      "auto_update",
      inUseUnapproved([{ name: "triage", customized: false }]),
    );

    expect(question).toEqual({
      title: "Stop using the latest changes?",
      description:
        "Agents use a change to triage that nobody has approved yet. On Auto-update, it stops and waits.",
      action: "Auto-update",
    });
  });

  it("names both the edits it replaces and the changes it stops", () => {
    const question = setModeQuestion(
      "auto_update",
      inUseUnapproved([
        { name: "deploy", customized: true },
        { name: "triage", customized: false },
      ]),
    );

    expect(question?.title).toBe("Replace your team's edits?");
    expect(question?.description).toMatch(/deploy.* goes back to the version/);
    expect(question?.description).toContain(
      "Agents use a change to triage that nobody has approved yet.",
    );
  });
});
