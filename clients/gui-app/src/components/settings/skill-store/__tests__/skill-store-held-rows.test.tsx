import "../../../../../__tests__/test-browser-apis";
import { waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { TEAM_OWNER, WHOLE_ENVIRONMENT, skillOn } from "./skill-list-world";
import {
  SkillStoreShell,
  chooseMode,
  findListRow,
  mountSkillsPage,
  traycerSkill,
  unmountSkillsPage,
} from "./skill-store-test-support";
import {
  box,
  chips,
  groupBy,
  heading,
  openFilter,
  searchBox,
  table,
} from "./skill-store-list-test-support";

afterEach(unmountSkillsPage);

function names(): string[] {
  return within(table())
    .getAllByRole("button")
    .filter((button) => button.dataset.slot === "row-opener")
    .map((button) => button.textContent);
}

async function lists(...listed: readonly string[]): Promise<void> {
  await waitFor(() => {
    expect(names().toSorted()).toEqual(listed.toSorted());
  });
}

describe("a skill that no longer passes the filter once it was changed", () => {
  it("stays in its row after its mode is set, also under its new mode's heading, until the filter is changed", async () => {
    const shell = new SkillStoreShell();
    shell.skills = ["notes", "deploy"].map((name) => ({
      ...skillOn(TEAM_OWNER, name, [WHOLE_ENVIRONMENT]),
      mode: "supervised" as const,
    }));
    const setMode = shell.onWrite;
    shell.onWrite = (operation) => {
      shell.skills = shell.skills.map((skill) =>
        skill.skillId === operation.skillId
          ? { ...skill, mode: "frozen" }
          : skill,
      );
      return setMode(operation);
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("notes");
    await user.click(box(await openFilter(user), "Supervised"));
    await user.keyboard("{Escape}");

    await chooseMode(user, row, "Mode of notes", "Frozen");
    await waitFor(() => {
      expect(shell.writes()).toEqual([
        expect.objectContaining({
          kind: "set_mode",
          skillId: "notes",
          mode: "frozen",
        }),
      ]);
    });
    await groupBy(user, "Mode");
    await waitFor(() => {
      expect(heading("Frozen").textContent).toBe("Frozen1");
    });
    await lists("notes", "deploy");

    await chooseMode(
      user,
      await findListRow("deploy"),
      "Mode of deploy",
      "Frozen",
    );
    await waitFor(() => {
      expect(heading("Frozen").textContent).toBe("Frozen2");
    });
    // The last one with the ticked mode is gone, and the tick is still there to take off.
    expect(chips()).toEqual(["Supervised"]);

    await user.type(searchBox(), "e");
    await waitFor(() => {
      expect(within(table()).getByText("No skills match.")).toBeTruthy();
    });
  });

  it("stays in its row after it is turned off, and the same switch turns it on again", async () => {
    const shell = new SkillStoreShell();
    shell.traycerSkills = [
      traycerSkill({ name: "traycer-debate" }),
      traycerSkill({ name: "traycer-review", off: { by: "Dana", at: 1 } }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("traycer-debate");
    await user.click(box(await openFilter(user), "On"));
    await user.keyboard("{Escape}");
    await lists("traycer-debate");
    const toggle = within(row).getByRole("switch", { name: "traycer-debate" });

    await user.click(toggle);
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("false");
    });
    await lists("traycer-debate");

    await user.click(toggle);
    await waitFor(() => {
      expect(shell.callsTo("traycer-skill")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
  });
});
