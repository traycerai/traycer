import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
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
  PICKER_NAME,
  whoChoice,
} from "./skill-store-test-support";
import {
  FOLLOWED_ALREADY,
  NO_SKILLS_YET,
  TICK,
  checked,
  findAcmeWithoutSkills,
  shellFindingNone,
} from "./follow-repository-test-support";

afterEach(unmountSkillsPage);

const PUBLIC = "This repository is public.";

function followButton(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Follow" });
}

function tickIn(dialog: HTMLElement): HTMLElement | null {
  return within(dialog).queryByRole("checkbox", { name: TICK });
}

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
    expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
  });
}

describe("Add skill, a repository that has no skills yet", () => {
  it("offers an admin to follow it, with who gets its skills and the pull request tick, and nothing to import or set", async () => {
    mountSkillsPage(shellFindingNone({}), "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeWithoutSkills(user);

    expect(within(dialog).getByText("acme/skills")).toBeTruthy();
    expect(within(dialog).getByText("· main")).toBeTruthy();
    expect(within(dialog).getByText(NO_SKILLS_YET)).toBeTruthy();
    expect(
      within(dialog).getByRole("button", {
        name: `${PICKER_NAME} All of Acme`,
      }),
    ).toBeTruthy();
    expect(followButton(dialog).hasAttribute("disabled")).toBe(false);
    expect(within(dialog).queryByRole("radiogroup")).toBeNull();
    expect(within(dialog).queryByLabelText("Skills found")).toBeNull();
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it.each<{
    readonly repository: string;
    readonly scan: {
      readonly mayPropose?: boolean;
      readonly isPublic?: boolean | null;
    };
    readonly newSkillsElsewhere: boolean;
    /** Null where there is no tick. */
    readonly ticked: boolean | null;
    readonly saidPublic: boolean;
  }>([
    {
      repository: "a private one Traycer may propose in",
      scan: {},
      newSkillsElsewhere: false,
      ticked: true,
      saidPublic: false,
    },
    {
      repository: "a public one",
      scan: { isPublic: true },
      newSkillsElsewhere: false,
      ticked: false,
      saidPublic: true,
    },
    {
      repository: "one nobody can tell is public",
      scan: { isPublic: null },
      newSkillsElsewhere: false,
      ticked: false,
      saidPublic: false,
    },
    {
      repository: "a private one while new skills go to another",
      scan: {},
      newSkillsElsewhere: true,
      ticked: false,
      saidPublic: false,
    },
    {
      repository: "one Traycer can only read",
      scan: { mayPropose: false },
      newSkillsElsewhere: false,
      ticked: null,
      saidPublic: false,
    },
  ])(
    "for $repository has the tick at $ticked, and following as it stands sends new skills there only when ticked",
    async ({ scan, newSkillsElsewhere, ticked, saidPublic }) => {
      const shell = shellFindingNone(scan);
      if (newSkillsElsewhere) {
        shell.repositories = [
          { sourceId: "source-other", repo: "other", follow: {}, skills: [] },
        ];
        shell.newSkillsIn = { sourceId: "source-other" };
      }
      takingTheFollow(shell);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeWithoutSkills(user);

      const tick = tickIn(dialog);
      expect(tick === null ? null : checked(tick)).toBe(ticked);
      expect(within(dialog).queryByText(PUBLIC) !== null).toBe(saidPublic);

      await user.click(followButton(dialog));
      await closed();

      expect(shell.callsTo("new-skills").map((call) => call.body)).toEqual(
        ticked === true
          ? [
              {
                caller: { as: "person", environmentId: ENVIRONMENT_ID },
                createdIn: { sourceId: "source-1", folder: null },
              },
            ]
          : [],
      );
    },
  );

  it("has the tick go by where new skills go now, until the person sets it", async () => {
    const shell = shellFindingNone({});
    shell.repositories = [
      { sourceId: "source-other", repo: "other", follow: {}, skills: [] },
    ];
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeWithoutSkills(user);
    const tick = within(dialog).getByRole("checkbox", { name: TICK });
    expect(checked(tick)).toBe(true);

    shell.newSkillsIn = { sourceId: "source-other" };
    await act(() => harness.queryClient.invalidateQueries());
    expect(checked(tick)).toBe(false);

    await user.click(tick);
    await user.click(tick);
    shell.newSkillsIn = null;
    await act(() => harness.queryClient.invalidateQueries());
    expect(checked(tick)).toBe(false);
  });

  it("follows it for those chosen, and says no skills are on the way", async () => {
    const shell = shellFindingNone({});
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    takingTheFollow(shell);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeWithoutSkills(user);
    await user.click(
      within(dialog).getByRole("button", {
        name: `${PICKER_NAME} All of Acme`,
      }),
    );
    const panel = await screen.findByRole("dialog", { name: PICKER_NAME });
    await user.click(whoChoice(panel, "only"));
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    await within(dialog).findByRole("button", {
      name: `${PICKER_NAME} Only Release bot`,
    });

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
          source: {
            owner: "acme",
            repo: "skills",
            ref: "main",
            subpath: "",
          },
          appliesTo: {
            kind: "only",
            places: [
              { kind: "bot", taskId: "task-release", chatId: "chat-release" },
            ],
          },
          mode: "auto_update",
        },
      ],
    );
  });

  it("ends on Sources, which lists the repository, as there is no skill to show yet", async () => {
    const shell = shellFindingNone({});
    takingTheFollow(shell);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeWithoutSkills(user);

    await user.click(followButton(dialog));
    await closed();

    expect(
      screen
        .getByRole("tab", { name: "Sources" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it.each([
    { may: "may propose in", mayPropose: true, proposes: true },
    { may: "can only read", mayPropose: false, proposes: false },
  ])(
    "where Sources has agents propose, has its skills do so for a repository Traycer $may: $proposes",
    async ({ mayPropose, proposes }) => {
      const shell = shellFindingNone({ mayPropose });
      shell.followedSkillsPropose = true;
      takingTheFollow(shell);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeWithoutSkills(user);

      await user.click(followButton(dialog));
      await closed();

      const sent = shell.callsTo("repository/follow").map((call) => call.body);
      expect(sent).toMatchObject([{ mode: "auto_update" }]);
      expect(sent.map((body) => body.agentsPropose === true)).toEqual([
        proposes,
      ]);
    },
  );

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

    expect(within(dialog).getByText(NO_SKILLS_YET)).toBeTruthy();
    for (const message of messages)
      expect(within(dialog).getByText(message)).toBeTruthy();
    await user.click(followButton(dialog));
    await findNotice("Following acme/skills.");
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
  });

  it("says it is followed already, with Follow off", async () => {
    const shell = shellFindingNone({});
    shell.repositories = [{ follow: {}, skills: [], skillsHeld: 0 }];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeWithoutSkills(user);

    expect(await within(dialog).findByText(FOLLOWED_ALREADY)).toBeTruthy();
    expect(within(dialog).queryByText(NO_SKILLS_YET)).toBeNull();
    expect(followButton(dialog).hasAttribute("disabled")).toBe(true);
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
    expect(shell.callsTo("new-skills")).toEqual([]);
  });
});
