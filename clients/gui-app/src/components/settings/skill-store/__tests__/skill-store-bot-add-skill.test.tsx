import "../../../../../__tests__/test-browser-apis";
import { act, screen, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { openBotSkills } from "@/components/settings/skill-store/open-skills-page";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import { RELEASE_TASK_ID } from "./skill-list-world";
import {
  ACME_PLACE,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  botRow,
  dropFiles,
  findListRow,
  findNotice,
  searchBoxText,
  unmountSkillsPage,
  type Place,
  PICKER_NAME,
} from "./skill-store-test-support";
import {
  box,
  chips,
  groupBy,
  heading,
  openFilter,
  releaseBot,
  searchBox,
  skill,
  world,
} from "./skill-store-list-test-support";
import {
  browseReleaseBot,
  mountBesideReleaseBot,
  releaseBotRow,
  wholeListLink,
} from "./skill-bot-table-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  choice,
  findAcmeSkills,
  followButton,
  importButton,
  scanned,
  shellFinding,
} from "./follow-repository-test-support";
import {
  encoder,
  makeFile,
  pickOnly,
  shownSkill,
  skillMarkdown,
} from "./add-skill-test-support";

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

/** A bot of another task, which the person can move "Who gets it" to. */
const REVIEW_BOT_ROW = botRow(
  "task-review",
  "chat-review",
  "Review bot",
  ACME_PLACE,
);

/** The team's page on the world's skills, then the Release bot's table. */
async function openBotTable(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): Promise<UserEvent> {
  shell.places = [releaseBotRow(ACME_PLACE), REVIEW_BOT_ROW];
  shell.skills = world();
  const user = mountBesideReleaseBot(shell, role);
  await findListRow("epsilon");
  await browseReleaseBot(user, "Acme");
  return user;
}

/** Adding the file makes it a skill on `place`, as the server would list it next. */
function addsDeployNotesOn(shell: SkillStoreShell, place: Place): void {
  shell.onWrite = () => {
    shell.skills = [...shell.skills, skill("deploy-notes", [place], 0)];
    return answered({
      outcome: "live",
      skillId: "deploy-notes",
      version: "deploy-notes-v1",
    });
  };
}

async function giveDeployNotes(dialog: HTMLElement): Promise<void> {
  dropFiles(dialog, [
    makeFile(
      "SKILL.md",
      encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
    ),
  ]);
  await shownSkill(dialog, "deploy-notes");
}

/** "Who gets it" of a file, "Who gets them" of a repository's skills, by the reach it says. */
function appliesTo(dialog: HTMLElement, reach: string): HTMLElement {
  return within(dialog).getByRole("button", {
    name: new RegExp(`^Who gets (it|them)\\s*${reach}$`),
  });
}

/** Presses these boxes of the dialog's "Who gets …", on its only-some choice. */
async function pressInAppliesTo(
  user: UserEvent,
  dialog: HTMLElement,
  boxes: readonly string[],
): Promise<void> {
  await pickOnly(
    user,
    dialog,
    within(dialog).queryByRole("button", { name: /^Who gets it/ }) === null
      ? "Who gets them"
      : PICKER_NAME,
    boxes,
  );
}

describe("Add skill from a bot's table", () => {
  it("starts a file on the bot, and marks its row in the bot's table, the search and the ticks emptied and the headings open", async () => {
    const shell = new SkillStoreShell();
    addsDeployNotesOn(shell, releaseBot);
    const user = await openBotTable(shell, "admin");
    await groupBy(user, "Inherited from");
    await user.click(box(await openFilter(user), "Acme and everyone's Personal"));
    await user.keyboard("{Escape}");
    await user.type(searchBox(), "gam");

    const dialog = await openAddSkillDialog(user);
    await giveDeployNotes(dialog);
    expect(appliesTo(dialog, "Only Release bot")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    const row = await findListRow("deploy-notes");
    expect(row.className).toContain("skill-row-added");
    expect(searchBoxText()).toBe("");
    expect(chips()).toEqual([]);
    expect(wholeListLink("Acme")).toBeTruthy();
    expect(heading("Acme1").getAttribute("aria-expanded")).toBe("true");
    expect(shell.writes()).toMatchObject([
      {
        kind: "create",
        places: [
          { kind: "bot", taskId: RELEASE_TASK_ID, chatId: "chat-release" },
        ],
      },
    ]);
    expect(screen.queryByText(/reach Release bot/)).toBeNull();
  });

  it("comes back to the bot it was opened for, though another bot's skills opened under it meanwhile", async () => {
    const shell = new SkillStoreShell();
    addsDeployNotesOn(shell, releaseBot);
    const user = await openBotTable(shell, "admin");
    const dialog = await openAddSkillDialog(user);
    await giveDeployNotes(dialog);

    // A press on another bot's Skills, answered only now.
    act(() => {
      openBotSkills(
        {
          kind: "bot",
          taskId: "task-review",
          chatId: "chat-review",
          name: "Review bot",
          appearance: null,
          taskName: "Review",
          environment: ACME_PLACE,
        },
        null,
      );
    });
    await screen.findByText("Review bot");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect((await findListRow("deploy-notes")).className).toContain(
      "skill-row-added",
    );
    expect(shell.writes()).toMatchObject([
      {
        kind: "create",
        places: [
          { kind: "bot", taskId: RELEASE_TASK_ID, chatId: "chat-release" },
        ],
      },
    ]);
    expect(wholeListLink("Acme")?.parentElement?.textContent).toBe(
      "Skills in AcmeRelease bot",
    );
  });

  it("says a file moved to another task's bot is not in this table, and stays on it", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () =>
      answered({
        outcome: "live",
        skillId: "deploy-notes",
        version: "deploy-notes-v1",
      });
    const user = await openBotTable(shell, "admin");

    const dialog = await openAddSkillDialog(user);
    await giveDeployNotes(dialog);
    await pressInAppliesTo(user, dialog, ["Review bot", "Release bot"]);
    expect(appliesTo(dialog, "Only Review bot")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(
      await findNotice(
        "Added deploy-notes. It doesn't reach Release bot, so it isn't in this table.",
      ),
    ).toBeTruthy();
    expect(wholeListLink("Acme")).toBeTruthy();
  });

  it("sends a member's for approval and keeps the table, with no word about the bot", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.onWrite = () => answered({ outcome: "waiting", skillId: "w-1" });
    const user = await openBotTable(shell, "editor");

    const dialog = await openAddSkillDialog(user);
    await giveDeployNotes(dialog);
    await pressInAppliesTo(user, dialog, ["Review bot", "Release bot"]);
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Sent for approval")).toBeTruthy();
    expect(screen.queryByText(/reach Release bot/)).toBeNull();
    expect(wholeListLink("Acme")).toBeTruthy();
  });

  it("works as today when pressed on another tab: on the whole environment, and the whole list shows afterwards", async () => {
    const shell = new SkillStoreShell();
    addsDeployNotesOn(shell, WHOLE_ENVIRONMENT);
    const user = await openBotTable(shell, "admin");
    await user.click(screen.getByRole("tab", { name: "History" }));

    const dialog = await openAddSkillDialog(user);
    await giveDeployNotes(dialog);
    expect(appliesTo(dialog, "All of Acme")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    // Another task's bot's skill is in the whole list only.
    await findListRow("epsilon");
    expect(await findListRow("deploy-notes")).toBeTruthy();
    expect(wholeListLink("Acme")).toBeNull();
  });

  it("starts Follow on the whole environment and Import on the bot, until the person picks, and Follow ends as today", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 1, sourceId: "source-1" });
    const user = await openBotTable(shell, "admin");

    const dialog = await findAcmeSkills(user);
    expect(appliesTo(dialog, "All of Acme")).toBeTruthy();
    await user.click(choice(dialog, "Import"));
    expect(appliesTo(dialog, "Only Release bot")).toBeTruthy();
    await user.click(choice(dialog, "Follow"));
    expect(appliesTo(dialog, "All of Acme")).toBeTruthy();

    await pressInAppliesTo(user, dialog, ["Review bot"]);
    await user.click(choice(dialog, "Import"));
    expect(appliesTo(dialog, "Only Review bot")).toBeTruthy();
    await user.click(choice(dialog, "Follow"));
    expect(appliesTo(dialog, "Only Review bot")).toBeTruthy();
    await user.click(followButton(dialog));

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    expect(screen.queryByText(/reach Release bot/)).toBeNull();
    expect(wholeListLink("Acme")).toBeTruthy();
  });

  it.each([
    {
      names: ["deploy"],
      notice:
        "Added 1 skill. It doesn't reach Release bot, so it isn't in this table.",
    },
    {
      names: ["deploy", "rollback"],
      notice:
        "Added 2 skills. They don't reach Release bot, so they aren't in this table.",
    },
  ])(
    "says what was imported for another bot is not in this table: $names",
    async ({ names, notice }) => {
      const shell = shellFinding(
        names.map((name) => scanned(name, {})),
        false,
      );
      shell.onRepositoryImport = () =>
        answered({
          outcome: "imported",
          skills: names.map((name) => ({
            skillId: name,
            name,
            version: `${name}-v1`,
            status: "live",
          })),
          skipped: [],
        });
      const user = await openBotTable(shell, "admin");

      const dialog = await findAcmeSkills(user);
      await user.click(choice(dialog, "Import"));
      // None is ticked at first.
      for (const name of names)
        await user.click(
          within(dialog).getByRole("checkbox", { name }),
        );
      expect(appliesTo(dialog, "Only Release bot")).toBeTruthy();
      await pressInAppliesTo(user, dialog, ["Review bot", "Release bot"]);
      await user.click(importButton(dialog));

      expect(await findNotice(notice)).toBeTruthy();
      expect(wholeListLink("Acme")).toBeTruthy();
    },
  );
});
