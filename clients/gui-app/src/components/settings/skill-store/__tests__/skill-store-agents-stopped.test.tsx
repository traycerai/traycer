import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  PERSONAL_OWNER,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
} from "./skill-list-world";
import { AGENTS_OFF_LINE, settingsSent } from "./skill-settings-test-support";
import {
  SkillStoreShell,
  chooseMode,
  findListRow,
  labeledModeSelectOf,
  listedSkill,
  mountSkillsPage,
  openNeedsApproval,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

/** A team's page on which the environment's switch stops agents, with a change that waits. */
function stoppedShell(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.agentsChangeSkills = false;
  shell.skills = [
    listedSkill({
      skillId: "notes",
      mode: "supervised",
      agentsStoppedBy: "environment",
      waiting: [waitingChange({ version: "notes-w1", name: "notes" })],
    }),
  ];
  return shell;
}

const WHY = "Agents can't edit skills right now.";

describe("where agents may not change skills for now", () => {
  it("says so over Shared and Needs approval, with Turn on for an admin, and the line goes once they may", async () => {
    const shell = stoppedShell();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("notes");
    expect(screen.getByText(AGENTS_OFF_LINE)).toBeTruthy();

    await openNeedsApproval();
    expect(screen.getByText(AGENTS_OFF_LINE)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Turn on" }));

    await waitFor(() => {
      expect(screen.queryByText(AGENTS_OFF_LINE)).toBeNull();
    });
    expect(settingsSent(shell)).toEqual([
      { setting: "agents_change_skills", on: true },
    ]);
  });

  it("says so to a member without offering to turn it on", async () => {
    const shell = stoppedShell();
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");

    await findListRow("notes");

    expect(screen.getByText(AGENTS_OFF_LINE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it.each<{
    readonly beside: string;
    readonly on: "team" | "personal";
    readonly skill: ListedSkill;
    readonly why: string | null;
  }>([
    {
      beside: "Supervised",
      on: "team",
      skill: listedSkill({
        skillId: "notes",
        mode: "supervised",
        agentsStoppedBy: "environment",
      }),
      why: WHY,
    },
    {
      beside: "Self-evolving",
      on: "team",
      skill: listedSkill({
        skillId: "notes",
        mode: "self_evolving",
        agentsStoppedBy: "environment",
      }),
      why: WHY,
    },
    {
      beside: "a followed skill that agents propose changes to",
      on: "team",
      skill: listedSkill({
        skillId: "notes",
        mode: "auto_update",
        agentsPropose: true,
        source: { kind: "repo", label: "acme/skills", home: "git" },
        agentsStoppedBy: "environment",
      }),
      why: WHY,
    },
    {
      beside: "a team's skill in Personal that the team stops",
      on: "personal",
      skill: {
        ...skillOn(TEAM_OWNER, "notes", [WHOLE_ENVIRONMENT]),
        mode: "supervised",
        agentsStoppedBy: "owner",
      },
      why: "Agents can't edit traycerai's skills right now.",
    },
    {
      beside: "Frozen",
      on: "personal",
      skill: {
        ...skillOn(PERSONAL_OWNER, "notes", [WHOLE_ENVIRONMENT]),
        mode: "frozen",
        agentsStoppedBy: "environment",
      },
      why: null,
    },
    {
      beside: "a followed skill on plain Auto-update",
      on: "team",
      skill: listedSkill({
        skillId: "notes",
        mode: "auto_update",
        source: { kind: "repo", label: "acme/skills", home: "git" },
        agentsStoppedBy: "environment",
      }),
      why: null,
    },
  ])(
    "hangs a pause sign with why before $beside only where agents could have changed it",
    async ({ on, skill, why }) => {
      const shell = new SkillStoreShell();
      shell.skills = [skill];
      mountSkillsPage(shell, on, on === "team" ? "admin" : "owner");

      const row = await findListRow("notes");

      expect(
        labeledModeSelectOf(row, "Mode of notes").getAttribute(
          "aria-description",
        ),
      ).toBe(why);
      expect(row.querySelector(".lucide-pause") !== null).toBe(why !== null);
    },
  );

  it("hangs none before one of Traycer's, and leaves every mode to be set", async () => {
    const shell = stoppedShell();
    shell.traycerSkills = [traycerSkill({ name: "traycer-review" })];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const traycers = await findListRow("traycer-review");
    expect(traycers.querySelector(".lucide-pause")).toBeNull();

    await chooseMode(
      user,
      await findListRow("notes"),
      "Mode of notes",
      "Frozen",
    );

    await waitFor(() => {
      expect(shell.writes()).toMatchObject([
        { kind: "set_mode", skillId: "notes", mode: "frozen" },
      ]);
    });
  });
});
