import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import { writableRepository } from "./skill-repository-world";
import {
  ADMINS_ONLY,
  FROM_FOLLOWED,
  NEW_SKILL,
  NO_ANSWER,
  PROPOSING,
  agentsBlock,
  builtInSwitch,
  button,
  changesAsked,
  choose,
  drawn,
  isDisabled,
  isOn,
  onHover,
  openFolderField,
  openSources,
  queryChangeFolder,
  querySelect,
  select,
  shellRaisingIn,
  skillsSwitch,
  typeFolder,
} from "./skill-settings-test-support";
import {
  SkillStoreShell,
  findListRow,
  listedSkill,
  minutesAgo,
  modeValue,
  mountSkillsPage,
  needsApprovalRowButton,
  openNeedsApproval,
  openPageTab,
  openSourcesTab,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const WHAT_OFF_DOES =
  "Off: agents get only Traycer's skills, and can't add or change any.";
const SKILLS_ARE_OFF = "Agents get only Traycer's skills right now.";
const SKILLS_UNREAD = "Couldn't read Acme's skills.";
const REPOSITORIES_UNREAD = "Couldn't read Acme's repositories.";

/** Still drawn, and out of reach of pointer and keyboard. */
function isLocked(control: HTMLElement): boolean {
  return control.closest("[inert]") !== null;
}

/** Presses the switch, and waits until it reads `on`. */
async function pressSwitch(user: UserEvent, on: boolean): Promise<void> {
  await user.click(skillsSwitch());
  await waitFor(() => {
    expect(isOn(skillsSwitch())).toBe(on);
  });
}

describe("the switch for the environment's skills", () => {
  it("takes how a new skill starts away and locks GitHub's part while off, but not Traycer's, whose skills agents still use, says so on the tabs it bears on, and turns skills on again as they were", async () => {
    const shell = shellRaisingIn("team/skills");
    shell.followedSkillsPropose = true;
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const gitHubs = (): HTMLElement[] => [
      select(FROM_FOLLOWED),
      button("More actions for acme/skills"),
    ];
    const traycers = (): HTMLElement[] => [button("0 skills"), builtInSwitch()];
    expect(isOn(skillsSwitch())).toBe(true);
    expect(screen.getByText(WHAT_OFF_DOES)).toBeTruthy();
    expect(gitHubs().filter(isLocked)).toEqual([]);
    expect(document.body.textContent).not.toMatch(/environment/i);

    await pressSwitch(user, false);

    expect(shell.skillsOn).toBe(false);
    expect(gitHubs().map(isLocked)).toEqual([true, true]);
    expect([skillsSwitch(), ...traycers()].filter(isLocked)).toEqual([]);
    expect(querySelect(NEW_SKILL)).toBeNull();
    expect(queryChangeFolder()).toBeNull();
    expect(screen.queryByText(SKILLS_ARE_OFF)).toBeNull();
    for (const tab of [/^Shared/, /^Needs approval/, /^History/]) {
      await user.click(screen.getByRole("tab", { name: tab }));
      expect(screen.getByText(SKILLS_ARE_OFF)).toBeTruthy();
      expect(button("Turn on")).toBeTruthy();
    }

    await user.click(button("Turn on"));
    await waitFor(() => {
      expect(screen.queryByText(SKILLS_ARE_OFF)).toBeNull();
    });
    await openSourcesTab();
    expect(isOn(skillsSwitch())).toBe(true);
    expect(gitHubs().filter(isLocked)).toEqual([]);
    expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
    expect(within(agentsBlock()).getByText("team/skills/")).toBeTruthy();
    expect(modeValue(select(FROM_FOLLOWED))).toBe(
      "Auto-update, agents propose",
    );

    // The switch itself turns them on too.
    await pressSwitch(user, false);
    await pressSwitch(user, true);
    expect(changesAsked(shell)).toEqual([
      "switch",
      "switch",
      "switch",
      "switch",
    ]);
    expect(shell.callsTo("switch").map(({ body }) => body.on)).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });

  it("still lets a person add a skill, open one and decide what waits while off", async () => {
    const shell = new SkillStoreShell();
    shell.skillsOn = false;
    shell.skills = [
      listedSkill({ skillId: "notes" }),
      listedSkill({
        skillId: "fresh",
        mode: "supervised",
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "fresh" })],
      }),
    ];
    shell.addVersion("notes-v1", { "SKILL.md": "# notes\n" }, {});
    shell.addVersion("w-new", { "SKILL.md": "# fresh\n" }, { name: "fresh" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await screen.findByText(SKILLS_ARE_OFF);

    await openAddSkillDialog(user);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await user.click(await findListRow("notes"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButton(strip, "fresh", false));
    const review = await screen.findByRole("dialog");
    const accept = within(review).getByRole("button", { name: "Accept" });
    await waitFor(() => {
      expect(isDisabled(accept)).toBe(false);
    });
    await user.click(accept);

    await waitFor(() => {
      expect(shell.writes().map(({ kind }) => kind)).toEqual(["reconcile"]);
    });
  });

  it("leaves the keyboard on the open tab as Turn on and its line go", async () => {
    const shell = new SkillStoreShell();
    shell.skillsOn = false;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await screen.findByText(SKILLS_ARE_OFF);
    const history = screen.getByRole("tab", { name: /^History/ });
    await user.click(history);

    await user.click(button("Turn on"));

    await waitFor(() => {
      expect(screen.queryByText(SKILLS_ARE_OFF)).toBeNull();
    });
    expect(document.activeElement).toBe(history);
  });

  it.each([
    { state: "on", on: true },
    { state: "off", on: false },
  ])(
    "shows a member the switch $state and off to them, with no way to turn skills on",
    async ({ on }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = false;
      shell.skillsOn = on;
      mountSkillsPage(shell, "team", "editor");
      await screen.findByRole("searchbox", { name: "Search skills" });
      expect(screen.queryByText(SKILLS_ARE_OFF) === null).toBe(on);
      expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();

      await openSourcesTab();

      expect(isOn(skillsSwitch())).toBe(on);
      expect(isDisabled(skillsSwitch())).toBe(true);
      expect(await onHover(skillsSwitch())).toBe(ADMINS_ONLY);
    },
  );
});

describe("a read that failed on the Sources tab", () => {
  /** The line stays with its Retry, marked as busy, and the keyboard is where it will not go with them. */
  function expectRepositoriesReadAgain(): void {
    const line = screen.getByText(REPOSITORIES_UNREAD);
    expect(line.closest("[aria-busy=true]")).toBeTruthy();
    expect(isDisabled(button("Retry"))).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Sources" }),
    );
  }

  it("draws no setting while the list cannot be read, and draws what is set once Retry reads it", async () => {
    const shell = shellRaisingIn(null);
    shell.failing.set("list", NO_ANSWER);
    mountSkillsPage(shell, "team", "admin");
    await openPageTab("Sources");
    const user = userEvent.setup();

    expect(await screen.findByText(SKILLS_UNREAD)).toBeTruthy();
    expect(
      screen.queryByRole("switch", { name: "Agents use these skills" }),
    ).toBeNull();
    expect(querySelect(NEW_SKILL)).toBeNull();

    shell.failing.delete("list");
    await user.click(button("Retry"));

    await waitFor(() => {
      expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
    });
  });

  it("says that only the repositories cannot be read, keeps what works without them, and reads them again on Retry", async () => {
    const shell = shellRaisingIn(null);
    shell.failing.set("repository/list", NO_ANSWER);
    mountSkillsPage(shell, "team", "admin");
    await openPageTab("Sources");
    const user = userEvent.setup();

    expect(await screen.findByText(REPOSITORIES_UNREAD)).toBeTruthy();
    expect(screen.queryByText(SKILLS_UNREAD)).toBeNull();
    expect(skillsSwitch()).toBeTruthy();
    expect(builtInSwitch()).toBeTruthy();
    expect(querySelect(NEW_SKILL)).toBeNull();
    expect(screen.queryByRole("heading", { name: "GitHub" })).toBeNull();
    // Both work without them.
    await pressSwitch(user, false);
    await pressSwitch(user, true);
    await user.click(builtInSwitch());
    await waitFor(() => {
      expect(shell.laterTraycerSkillsOn).toBe(false);
    });

    shell.failing.delete("repository/list");
    const release = shell.hold("repository/list");
    const reads = shell.callsTo("repository/list").length;
    await user.click(button("Retry"));

    await waitFor(() => {
      expect(shell.callsTo("repository/list").length).toBeGreaterThan(reads);
    });
    expectRepositoriesReadAgain();
    expect(skillsSwitch()).toBeTruthy();
    release();

    await waitFor(() => {
      expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
    });
    expect(screen.getByRole("heading", { name: "GitHub" })).toBeTruthy();
    expect(screen.queryByText(REPOSITORIES_UNREAD)).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Sources" }),
    );
  });

  it("says only that the skills cannot be read while neither read succeeds, and reads both again on Retry", async () => {
    const shell = shellRaisingIn(null);
    shell.failing.set("list", NO_ANSWER);
    shell.failing.set("repository/list", NO_ANSWER);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    await openPageTab("Sources");
    const user = userEvent.setup();
    expect(await screen.findByText(SKILLS_UNREAD)).toBeTruthy();

    shell.failing.clear();
    await user.click(button("Retry"));
    await waitFor(() => {
      expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
    });

    // Both fail again, now with the tab drawn.
    shell.failing.set("list", NO_ANSWER);
    shell.failing.set("repository/list", NO_ANSWER);
    await act(() => harness.queryClient.invalidateQueries());
    await drawn();
    expect(screen.getByText(SKILLS_UNREAD)).toBeTruthy();
    expect(screen.queryByText(REPOSITORIES_UNREAD)).toBeNull();

    shell.failing.clear();
    const reads = shell.callsTo("repository/list").length;
    await user.click(button("Retry"));
    await waitFor(() => {
      expect(screen.queryByText(SKILLS_UNREAD)).toBeNull();
      expect(shell.callsTo("repository/list").length).toBeGreaterThan(reads);
    });
  });

  it("keeps everything drawn under the new line when the repositories fail later", async () => {
    const shell = shellRaisingIn(null);
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();

    shell.failing.set("repository/list", NO_ANSWER);
    await act(() => harness.queryClient.invalidateQueries());

    const line = await screen.findByText(REPOSITORIES_UNREAD);
    expect(screen.queryByText(SKILLS_UNREAD)).toBeNull();
    expect(
      line.compareDocumentPosition(skillsSwitch()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
    expect(screen.getByRole("heading", { name: "GitHub" })).toBeTruthy();

    shell.failing.clear();
    const release = shell.hold("repository/list");
    const reads = shell.callsTo("repository/list").length;
    await user.click(button("Retry"));
    await waitFor(() => {
      expect(shell.callsTo("repository/list").length).toBeGreaterThan(reads);
    });
    expectRepositoriesReadAgain();
    expect(screen.getByRole("heading", { name: "GitHub" })).toBeTruthy();
    release();
    await waitFor(() => {
      expect(screen.queryByText(REPOSITORIES_UNREAD)).toBeNull();
    });
  });
});

describe("the keyboard on the Sources tab", () => {
  it.each([
    {
      control: "the switch",
      route: "switch" as const,
      use: (user: UserEvent) => user.click(skillsSwitch()),
      at: skillsSwitch,
    },
    {
      control: "new built-in skills",
      route: "later-traycer-skills" as const,
      use: (user: UserEvent) => user.click(builtInSwitch()),
      at: builtInSwitch,
    },
    {
      control: NEW_SKILL,
      route: "new-skills" as const,
      use: (user: UserEvent) => choose(user, NEW_SKILL, "Supervised"),
      at: () => select(NEW_SKILL),
    },
    {
      control: FROM_FOLLOWED,
      route: "new-skills" as const,
      use: (user: UserEvent) => choose(user, FROM_FOLLOWED, PROPOSING),
      at: () => select(FROM_FOLLOWED),
    },
  ])(
    "stays on $control while it saves and after, with no setting off meanwhile",
    async ({ route, use, at }) => {
      const shell = new SkillStoreShell();
      shell.repositories = [writableRepository()];
      const release = shell.hold(route);
      const { harness } = await openSources(shell, "admin");
      const user = userEvent.setup();

      await use(user);

      await waitFor(() => {
        expect(shell.callsTo(route)).toHaveLength(1);
        expect(document.activeElement).toBe(at());
      });
      expect(
        [
          skillsSwitch(),
          select(NEW_SKILL),
          select(FROM_FOLLOWED),
          builtInSwitch(),
        ].filter(isDisabled),
      ).toEqual([]);

      release();
      await waitFor(() => {
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      await drawn();
      expect(document.activeElement).toBe(at());
    },
  );

  it("stays in the folder field while it saves, then goes back to Change", async () => {
    const shell = shellRaisingIn(null);
    const release = shell.hold("new-skills");
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const field = await openFolderField(user);
    await typeFolder(user, "ops");

    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(shell.callsTo("new-skills")).toHaveLength(1);
    });
    expect(document.activeElement).toBe(field);
    release();
    await waitFor(() => {
      expect(document.activeElement).toBe(button("Change the folder"));
    });
  });

  it("leaves the keyboard where the person went while the folder was saved", async () => {
    const shell = shellRaisingIn(null);
    const release = shell.hold("new-skills");
    await openSources(shell, "admin");
    const user = userEvent.setup();
    await openFolderField(user);
    await typeFolder(user, "ops");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(shell.callsTo("new-skills")).toHaveLength(1);
    });

    await user.tab();
    const next = button("More actions for acme/skills");
    expect(document.activeElement).toBe(next);
    release();

    await waitFor(() => {
      expect(queryChangeFolder()).toBeTruthy();
    });
    await drawn();
    expect(document.activeElement).toBe(next);
  });
});

describe("Traycer's skills on the Sources tab", () => {
  it("say how many there are and are on, and the count lists them alone, also those that are off", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.traycerSkills = [
      traycerSkill({ name: "plan" }),
      traycerSkill({ name: "review" }),
      traycerSkill({
        name: "debug",
        off: { by: "Dana", at: minutesAgo(5) },
      }),
    ];
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const block = within(screen.getByTestId("skill-sources-traycer"));
    expect(
      block.getByText(
        /· 2 on · Agents use a new one as soon as the app brings it\./,
      ),
    ).toBeTruthy();

    await user.click(builtInSwitch());
    expect(
      await block.findByText(
        /· 2 on · A new one is listed in Shared, off, until you turn it on\./,
      ),
    ).toBeTruthy();
    await user.click(block.getByRole("button", { name: "3 skills" }));

    expect(
      screen
        .getByRole("tab", { name: /^Shared/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    for (const name of ["plan", "review", "debug"])
      expect(await findListRow(name)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "notes" })).toBeNull();
  });
});
