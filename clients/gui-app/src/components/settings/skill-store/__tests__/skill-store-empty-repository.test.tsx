import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  answered,
  botRow,
  environmentRow,
  findNotice,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  type SkillStoreShell,
} from "./skill-store-test-support";
import {
  WHO_GETS_THEM,
  findAcmeWithoutSkills,
  followButton,
  laterOf,
  modeOf,
  shellFindingNone,
} from "./follow-repository-test-support";
import { pickOnly } from "./add-skill-test-support";

afterEach(unmountSkillsPage);

/** Has the store take the follow, which brings nothing, and answers its id. */
function takingTheFollow(shell: SkillStoreShell): void {
  shell.onRepositoryFollow = () => {
    shell.repositories = [
      ...shell.repositories,
      { follow: {}, mayPropose: true, skills: [], skillsHeld: 0 },
    ];
    return answered({ added: 0, sourceId: "source-1" });
  };
}

async function closed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: /^Add/ })).toBeNull();
  });
}

describe("Add skill, a repository that has no skills yet", () => {
  it("offers an admin to follow it, with who gets its skills, their mode and how they come, and nothing to import", async () => {
    mountSkillsPage(shellFindingNone({}), "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeWithoutSkills(user);

    expect(within(dialog).getByText("acme/skills")).toBeTruthy();
    expect(within(dialog).getByText(/No skills yet/)).toBeTruthy();
    expect(
      within(dialog).getByRole("button", {
        name: `${WHO_GETS_THEM} All of Acme`,
      }),
    ).toBeTruthy();
    expect(modeOf(dialog).textContent).toBe("Auto-update");
    expect(laterOf(dialog).textContent).toBe("On from the start");
    expect(followButton(dialog).hasAttribute("disabled")).toBe(false);
    expect(within(dialog).queryByRole("radiogroup")).toBeNull();
    expect(within(dialog).queryByRole("switch")).toBeNull();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("follows it for those picked, says no skills are on the way, and ends on Sources", async () => {
    const shell = shellFindingNone({});
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    takingTheFollow(shell);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeWithoutSkills(user);
    await pickOnly(user, dialog, WHO_GETS_THEM, ["Release bot"]);

    await user.click(followButton(dialog));

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    expect(
      noticeIsShown("Following acme/skills. Its skills arrive in a minute."),
    ).toBe(false);
    await closed();
    expect(shell.callsTo("repository/follow").map((call) => call.body)).toEqual(
      [
        {
          caller: { as: "person", environmentId: ENVIRONMENT_ID },
          source: { owner: "acme", repo: "skills", ref: "main", subpath: "" },
          appliesTo: {
            kind: "only",
            places: [
              { kind: "bot", taskId: "task-release", chatId: "chat-release" },
            ],
          },
          agentsPropose: false,
          startsOff: [],
          laterOn: true,
        },
      ],
    );
    // No skill to show yet, so the page is where the repository is listed.
    expect(
      screen
        .getByRole("tab", { name: "Sources" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("lists why each skill there can't be read, and can be followed all the same", async () => {
    const messages = [
      "The header of skills/deploy/SKILL.md is not valid.",
      "skills/ship/SKILL.md has no name or description.",
    ];
    const shell = shellFindingNone({
      unreadable: messages.map((message, index) => ({
        file: `skills/${String(index)}/SKILL.md`,
        message,
      })),
    });
    takingTheFollow(shell);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeWithoutSkills(user);

    for (const message of messages)
      expect(within(dialog).getByText(message)).toBeTruthy();
    await user.click(followButton(dialog));
    await findNotice("Following acme/skills.");
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
  });

  it("stays open and says why when the follow is refused", async () => {
    const shell = shellFindingNone({});
    shell.onRepositoryFollow = () => ({
      status: 400,
      body: {
        code: "skill_repository_no_skills",
        error: "There are no skills in this folder.",
      },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeWithoutSkills(user);

    await user.click(followButton(dialog));

    expect(
      await within(dialog).findByText(
        "Couldn't follow acme/skills. There are no skills in this folder.",
      ),
    ).toBeTruthy();
  });
});
