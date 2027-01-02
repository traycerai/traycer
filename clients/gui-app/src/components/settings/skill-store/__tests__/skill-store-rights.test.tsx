import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  binOf,
  findListRow,
  listedSkill,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  whoGetsItButtonName,
  type ListedSkill,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

/** The store as it answers someone who decides nothing, holding `skill`. */
function shellOf(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.reviewer = false;
  shell.skills = [{ ...skill, reviewer: false }];
  return shell;
}

describe("what a member may not change", () => {
  it.each([
    { kind: "made here", skill: listedSkill({ skillId: "notes" }) },
    {
      kind: "imported",
      skill: importedSkill({
        skillId: "notes",
        name: "notes",
        version: "notes-v2",
        mode: "supervised",
        customized: false,
        source: branchSkillSource("notes-v2"),
        waiting: [],
      }),
    },
  ])(
    "has Who gets it greyed on a skill $kind, saying admins change it",
    async ({ skill }) => {
      mountSkillsPage(shellOf(skill), "team", "editor");
      const user = userEvent.setup();
      await user.click(await findListRow("notes"));
      const dialog = await screen.findByRole("dialog", { name: "notes" });

      const whoGetsIt = within(dialog).getByRole("button", {
        name: whoGetsItButtonName(),
      });

      expect(whoGetsIt.getAttribute("aria-disabled")).toBe("true");
      expect(await tooltipOf(whoGetsIt)).toBe(
        "Only admins and editors change this.",
      );
    },
  );

  it("has a team's skill in a viewer's Personal with the bin greyed and no box to tick", async () => {
    mountSkillsPage(
      shellOf(
        listedSkill({
          skillId: "notes",
          owner: {
            kind: "team",
            name: "Acme",
            environmentId: ENVIRONMENT_ID,
          },
        }),
      ),
      "personal",
      "viewer",
    );
    const row = await findListRow("notes");

    // The seat is known once the list of environments has answered.
    await waitFor(() => {
      expect(binOf(row, "notes").getAttribute("aria-disabled")).toBe("true");
    });
    expect(await tooltipOf(binOf(row, "notes"))).toBe(
      "Only admins and editors change this.",
    );
    expect(screen.queryByRole("checkbox", { name: "Select notes" })).toBeNull();
  });
});
