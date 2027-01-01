import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { newFrom, picker, sourceNames } from "./skill-settings-test-support";
import {
  BRANCH_SCAN_SOURCE,
  openAddSkillDialog,
  submitRepoInput,
} from "./skill-repository-import-test-support";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  answered,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  openSourcesTab,
  searchBoxText,
  unmountSkillsPage,
  type RepositoryFollow,
  type RepositoryRow,
} from "./skill-store-test-support";
import {
  checked,
  choice,
  chooseIn,
  findAcmeSkills,
  followButton,
  laterOf,
  scanned,
  shellFinding,
  skillSwitch,
  followClosed,
} from "./follow-repository-test-support";

afterEach(() => {
  vi.useRealTimers();
  unmountSkillsPage();
});

/** "3 skills, all on": what stands over the switches. */
function heading(dialog: HTMLElement): string {
  return within(dialog).getByRole("status").textContent;
}

function isOn(dialog: HTMLElement, name: string): boolean {
  return checked(skillSwitch(dialog, name));
}

/** Whether acme/skills, followed, is here: as the store would have it after `body`. */
function followedFrom(body: Record<string, unknown>): RepositoryRow {
  const follow: RepositoryFollow = {
    agentsPropose: body.agentsPropose === true,
    laterOn: body.laterOn === true,
  };
  return { follow, mayPropose: true, skills: [] };
}

/** The footer's Close of the view of a repository followed already, beside the window's own corner button. */
async function closeOfFollowed(dialog: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const footer = dialog.querySelector<HTMLElement>(
      '[data-slot="dialog-footer"]',
    );
    if (footer === null) throw new Error("No footer yet.");
    return within(footer).getByRole("button", { name: "Close" });
  });
}

describe("AD6 and AD7: what is picked on following", () => {
  const FOUND = [
    scanned("deploy", {}),
    scanned("review", {}),
    scanned("lint", {}),
  ];

  it("has a switch for each skill, on at first, and one press for all, with a heading that counts them", async () => {
    mountSkillsPage(shellFinding(FOUND, true), "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(
      ["deploy", "review", "lint"].map((name) => isOn(dialog, name)),
    ).toEqual([true, true, true]);
    expect(heading(dialog)).toContain("3 skills");
    expect(heading(dialog)).toContain("all on");

    await user.click(skillSwitch(dialog, "review"));
    expect(heading(dialog)).toContain("3 skills, 2 on");

    await user.click(
      within(dialog).getByRole("button", { name: "Turn all on" }),
    );
    expect(heading(dialog)).toContain("all on");
    await user.click(
      within(dialog).getByRole("button", { name: "Turn all off" }),
    );
    expect(heading(dialog)).toContain("0 on");
    expect(
      ["deploy", "review", "lint"].map((name) => isOn(dialog, name)),
    ).toEqual([false, false, false]);
    // Nothing was added to do it.
    expect(followButton(dialog).hasAttribute("disabled")).toBe(false);
  });

  it("sends the branch and folder, who gets them, the ones off and how later ones come, and Turn all leaves the later field alone", async () => {
    const shell = shellFinding(FOUND, true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    expect(laterOf(dialog).textContent).toBe("On from the start");
    await chooseIn(user, laterOf(dialog), "Off until");

    await user.click(
      within(dialog).getByRole("button", { name: "Turn all off" }),
    );
    expect(laterOf(dialog).textContent).toBe("Off until you turn them on");
    await user.click(
      within(dialog).getByRole("button", { name: "Turn all on" }),
    );
    await user.click(skillSwitch(dialog, "review"));
    await user.click(followButton(dialog));
    await followClosed();

    expect(shell.callsTo("repository/follow").map(({ body }) => body)).toEqual([
      {
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        source: { owner: "acme", repo: "skills", ref: "main", subpath: "" },
        appliesTo: { kind: "environment" },
        agentsPropose: false,
        startsOff: ["review"],
        laterOn: false,
      },
    ]);
    expect(shell.callsTo("repository/import")).toEqual([]);
  });

  it("shows later skills coming in off in Sources, as it was picked", async () => {
    const shell = shellFinding(FOUND, true);
    shell.onRepositoryFollow = (body) => {
      shell.repositories = [followedFrom(body)];
      return answered({ added: 1, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await chooseIn(user, laterOf(dialog), "Off until");

    await user.click(followButton(dialog));
    await followClosed();
    await openSourcesTab();

    expect(sourceNames()).toContain("acme/skills");
    expect(picker(newFrom("acme/skills")).textContent).toBe(
      "off until you turn it on",
    );
  });

  it.each([
    {
      held: "has a reserved name",
      other: { reserved: true },
      line: "These names are Traycer's. Rename the skills in the repository to follow it.",
    },
    {
      held: "is reserved or in use",
      other: { alreadyHere: true },
      line: "These names are in use. Delete those skills to follow it.",
    },
  ])("says what helps where every name $held", async ({ other, line }) => {
    const shell = shellFinding(
      [scanned("traycer-own", { reserved: true }), scanned("notes", other)],
      true,
    );
    mountSkillsPage(shell, "team", "admin");

    const dialog = await findAcmeSkills(userEvent.setup());

    expect(within(dialog).getByText(line)).toBeTruthy();
  });

  it("locks a name that is in use and a reserved one, and counts only what comes", async () => {
    const shell = shellFinding(
      [
        scanned("deploy", {}),
        scanned("notes", { alreadyHere: true }),
        scanned("traycer-own", { reserved: true }),
      ],
      true,
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(within(dialog).queryByRole("switch", { name: "notes" })).toBeNull();
    expect(
      within(dialog).queryByRole("switch", { name: "traycer-own" }),
    ).toBeNull();
    expect(within(dialog).getByText("Name in use")).toBeTruthy();
    expect(within(dialog).getByText("Reserved name")).toBeTruthy();
    expect(heading(dialog)).toContain("1 skill");

    await user.click(followButton(dialog));
    await followClosed();

    expect(shell.callsTo("repository/follow")[0]?.body.startsOff).toEqual([]);
  });

  it("has nothing to add where no name is free, and says so", async () => {
    mountSkillsPage(
      shellFinding([scanned("notes", { alreadyHere: true })], true),
      "team",
      "admin",
    );
    const user = userEvent.setup();

    const dialog = await findAcmeSkills(user);

    expect(within(dialog).getByText(/names are in use/)).toBeTruthy();
    expect(followButton(dialog).hasAttribute("disabled")).toBe(true);
  });

  it("lists the reason for each skill that can't be read, with no switch and no count", async () => {
    const shell = new SkillStoreShell();
    const reason = "skills/ship/SKILL.md is too large to read.";
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        mayPropose: true,
        skills: [scanned("deploy", {})],
        unreadable: [{ file: "skills/ship/SKILL.md", message: reason }],
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeSkills(user);

    expect(within(dialog).getByText(reason)).toBeTruthy();
    expect(within(dialog).getAllByRole("switch")).toHaveLength(1);
    expect(heading(dialog)).toContain("1 skill");
  });
});

describe("AD5: Follow or Import", () => {
  it.each([{ mayPropose: true }, { mayPropose: false }])(
    "starts on Follow for an admin, also where Traycer may propose: $mayPropose",
    async ({ mayPropose }) => {
      mountSkillsPage(
        shellFinding([scanned("deploy", {})], mayPropose),
        "team",
        "admin",
      );
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      expect(checked(choice(dialog, "Follow"))).toBe(true);
      expect(checked(choice(dialog, "Import"))).toBe(false);
    },
  );

  it.each([
    {
      who: "a member",
      role: "editor" as const,
      skills: [scanned("deploy", {})],
      imported: false,
      why: /only an admin or editor/i,
    },
    {
      who: "an admin where a skill of it is imported",
      role: "admin" as const,
      skills: [scanned("deploy", {}), scanned("notes", { alreadyHere: true })],
      imported: true,
      why: /imported/i,
    },
  ])(
    "has Follow off for $who, with Import chosen and why on hover",
    async ({ role, skills, imported, why }) => {
      const shell = shellFinding(skills, true);
      shell.reviewer = role === "admin";
      if (imported)
        shell.repositories = [{ follow: null, skills: [{ skillId: "notes" }] }];
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      await waitFor(() => {
        expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(true);
      });
      expect(checked(choice(dialog, "Import"))).toBe(true);
      await user.hover(within(dialog).getByText("Follow"));
      expect((await screen.findByRole("tooltip")).textContent).toMatch(why);
      expect(shell.callsTo("repository/follow")).toEqual([]);
    },
  );
});

describe("AD11: what follows a follow", () => {
  it("shows Shared with the new skills marked, the search emptied, and Sources' own count of nothing", async () => {
    const shell = shellFinding(
      [scanned("deploy", {}), scanned("review", {})],
      true,
    );
    shell.onRepositoryFollow = () => {
      shell.skills = [
        listedSkill({ skillId: "deploy" }),
        listedSkill({ skillId: "review" }),
        listedSkill({ skillId: "notes" }),
      ];
      shell.repositories = [
        { follow: {}, skills: [{ skillId: "deploy" }, { skillId: "review" }] },
      ];
      return answered({ added: 2, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("searchbox", { name: "Search skills" }),
      "zzz",
    );
    await user.click(screen.getByRole("tab", { name: "Sources" }));
    const dialog = await findAcmeSkills(user);
    const release = shell.hold("repository/follow");
    const button = followButton(dialog);

    await user.click(button);

    expect(within(button).getByTestId("pending-spinner")).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await user.click(button);
    release();

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    await followClosed();
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
    expect(
      screen
        .getByRole("tab", { name: /^Shared/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(searchBoxText()).toBe("");
    expect(useJustAddedSkillStore.getState().skillIds).toEqual(
      new Set(["deploy", "review"]),
    );
    expect((await findListRow("deploy")).className).toContain(
      "skill-row-added",
    );
    expect((await findListRow("notes")).className).not.toContain(
      "skill-row-added",
    );
  });

  it("says the skills arrive in a minute when none came at once", async () => {
    mountSkillsPage(
      shellFinding([scanned("deploy", {})], true),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(followButton(dialog));

    expect(
      await findNotice("Following acme/skills. Its skills arrive in a minute."),
    ).toBeTruthy();
    await followClosed();
  });
});

describe("AD12: a repository that is followed already", () => {
  const FOLLOWED: RepositoryRow = { follow: {}, skills: [] };

  it("lists its skills, on or off, with nothing to do but close", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.repositories = [
      {
        ...FOLLOWED,
        // However GitHub spells it.
        owner: "Acme",
        repo: "Skills",
        skills: [
          { skillId: "deploy", on: true },
          { skillId: "notes", on: false },
        ],
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, "acme/skills");

    const close = await closeOfFollowed(dialog);
    const rows = within(dialog)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows).toEqual([
      expect.stringMatching(/^deploy.*On$/),
      expect.stringMatching(/^notes.*Off$/),
    ]);
    for (const role of ["radio", "switch", "checkbox", "combobox"])
      expect(within(dialog).queryByRole(role)).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /^(Follow|Import|Add)/ }),
    ).toBeNull();

    await user.click(close);
    await followClosed();
    expect(shell.callsTo("repository/follow")).toEqual([]);
  });

  it.each<{ readonly listed: string; readonly repository: RepositoryRow }>([
    {
      listed: "another branch followed",
      repository: { ...FOLLOWED, ref: "next" },
    },
    {
      listed: "another folder followed",
      repository: { ...FOLLOWED, subpath: "tools" },
    },
    {
      listed: "this branch only imported from",
      repository: { follow: null, skills: [] },
    },
  ])("is another one with $listed", async ({ repository }) => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.repositories = [repository];
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await waitFor(() => {
      expect(shell.callsTo("repository/list")).not.toEqual([]);
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    expect(checked(choice(dialog, "Follow"))).toBe(true);
    expect(followButton(dialog).hasAttribute("disabled")).toBe(false);
  });
});
