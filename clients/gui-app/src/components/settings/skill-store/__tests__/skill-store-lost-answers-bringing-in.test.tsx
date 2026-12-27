import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  choice,
  findAcmeSkills,
  followButton,
  importButton,
  scanned,
  shellFinding,
} from "./follow-repository-test-support";
import {
  NO_REACH,
  dismissNotices,
  loseAnswersOnly,
  loseBeforeArrival,
  saysNotKnown,
} from "./skill-store-lost-answers-test-support";
import {
  answered,
  findNotice,
  listedSkill,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  type SkillStoreShell,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

async function closed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
  });
}

/** Presses the window's button, once a press that was lost has let it go. */
async function pressAgain(
  user: UserEvent,
  button: () => HTMLElement,
): Promise<void> {
  await waitFor(() => {
    expect(button().hasAttribute("disabled")).toBe(false);
  });
  await user.click(button());
}

/** Picks Import in the found repository, and ticks `names`. */
async function pickToImport(
  shell: SkillStoreShell,
  names: readonly string[],
): Promise<{ readonly user: UserEvent; readonly dialog: HTMLElement }> {
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  const dialog = await findAcmeSkills(user);
  await user.click(choice(dialog, "Import"));
  for (const name of names)
    await user.click(within(dialog).getByRole("checkbox", { name }));
  return { user, dialog };
}

/** A repository with `names`, of which an import brings those in `there`: the rest were too large. */
function shellImporting(
  names: readonly string[],
  there: readonly string[],
): SkillStoreShell {
  const shell = shellFinding(
    names.map((name) => scanned(name, {})),
    true,
  );
  shell.onRepositoryImport = () => {
    shell.skills = there.map((skillId) => listedSkill({ skillId }));
    return answered({
      outcome: "imported",
      skills: there.map((name) => ({
        skillId: name,
        name,
        version: `${name}-v1`,
        status: "live",
      })),
      skipped: [],
      tooLarge: names.filter((name) => !there.includes(name)),
    });
  };
  return shell;
}

describe("following and importing, where the answer is lost", () => {
  it("Follow says it may have been made where it never arrived, and that it follows where only the answer was lost", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [{ skillId: "deploy" }] }];
      return answered({ added: 1, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const follow = () => followButton(dialog);

    loseBeforeArrival(shell, "repository/follow", []);
    await pressAgain(user, follow);
    await saysNotKnown();
    await dismissNotices();
    loseAnswersOnly(shell, "repository/follow");
    await pressAgain(user, follow);

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    await closed();
    expect(shell.callsTo("repository/follow")).toHaveLength(2);
  });

  it("Import says it may have been made where it never arrived, and what was added where only the answer was lost", async () => {
    const shell = shellImporting(["deploy"], ["deploy"]);
    const { user, dialog } = await pickToImport(shell, ["deploy"]);
    const importIt = () => importButton(dialog);

    loseBeforeArrival(shell, "repository/import", []);
    await pressAgain(user, importIt);
    await saysNotKnown();
    await dismissNotices();
    loseAnswersOnly(shell, "repository/import");
    await pressAgain(user, importIt);

    expect(await findNotice("Added 1 skill.")).toBeTruthy();
    expect(document.body.textContent).not.toContain(NO_REACH);
    expect(shell.callsTo("repository/import")).toHaveLength(2);
  });

  /** Picks both of two, of which `there` arrive, and imports them with the answer lost. */
  async function importTwo(there: readonly string[]): Promise<void> {
    const both = ["deploy", "rollback"];
    const shell = shellImporting(both, there);
    const { user, dialog } = await pickToImport(shell, both);
    loseAnswersOnly(shell, "repository/import");
    await user.click(importButton(dialog));
  }

  it("Import of two says both were added where both are seen", async () => {
    await importTwo(["deploy", "rollback"]);

    expect(await findNotice("Added 2 skills.")).toBeTruthy();
  });

  it("Import of two says it may have been made, and nothing as added, where only one is there", async () => {
    // The other was too large.
    await importTwo(["deploy"]);

    await saysNotKnown();
    expect(noticeIsShown("Added 1 skill.")).toBe(false);
  });
});
