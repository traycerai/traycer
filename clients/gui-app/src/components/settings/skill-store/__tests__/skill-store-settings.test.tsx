import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { consumeSettingsEscape } from "@/components/settings/settings-escape-consumers";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  folderRepository,
  importedRepository,
  readOnlyRepository,
  unreadableRepository,
  writableRepository,
} from "./skill-repository-world";
import {
  SkillStoreShell,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  modeTooltipTriggerOf,
  modeValue,
  mountSkillsPage,
  needsApprovalRowButton,
  noticeIsShown,
  openNeedsApproval,
  openPageTab,
  openSettingsTab,
  optionsOf,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  type RepositoryRow,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const WHAT_OFF_DOES = "Off: agents get no skill tools, only Traycer's skills.";
const SKILLS_ARE_OFF = "Skills are off. Agents get only Traycer's skills.";
const ADMINS_ONLY = "Only admins change this.";
const UNREACHABLE = "Couldn't reach Traycer. Try again in a moment.";
const NO_ANSWER: SkillsRequestResult = { kind: "no_response" };

/** Calls that change nothing about a skill or a setting: the reads, and the seen moment. */
const READS: ReadonlySet<SkillsRoute> = new Set<SkillsRoute>([
  "list",
  "deleted",
  "history",
  "version",
  "files",
  "traycer-files",
  "activity",
  "places",
  "seen",
  "repository/list",
  "repository/scan",
]);

/** What the page asked the store to change, in order. */
function changesAsked(shell: SkillStoreShell): SkillsRoute[] {
  return shell.calls
    .map(({ route }) => route)
    .filter((route) => !READS.has(route));
}

type Setting = "Made here" | "From a followed repository";

function select(setting: Setting): HTMLElement {
  return screen.getByRole("combobox", { name: setting });
}

function querySelect(setting: Setting): HTMLElement | null {
  return screen.queryByRole("combobox", { name: setting });
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

function queryChangeFolder(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Change the folder" });
}

function skillsSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Skills" });
}

function isOn(control: HTMLElement): boolean {
  return control.getAttribute("aria-checked") === "true";
}

function isDisabled(control: HTMLElement): boolean {
  return control.hasAttribute("disabled");
}

/** Still drawn, and out of reach of pointer and keyboard. */
function isLocked(control: HTMLElement): boolean {
  return control.closest("[inert]") !== null;
}

function newSkillsBlock(): HTMLElement {
  return screen.getByTestId("skills-settings-new");
}

async function openSettings(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): Promise<void> {
  mountSkillsPage(shell, "team", role);
  await openSettingsTab();
}

/** Presses the switch, and waits until it reads `on` and may be pressed again. */
async function pressSwitch(user: UserEvent, on: boolean): Promise<void> {
  await user.click(skillsSwitch());
  await waitFor(() => {
    expect(isOn(skillsSwitch())).toBe(on);
    expect(isDisabled(skillsSwitch())).toBe(false);
  });
}

/** Picks `option` once no other change holds the select. */
async function choose(
  user: UserEvent,
  setting: Setting,
  option: string,
): Promise<void> {
  await waitFor(() => {
    expect(isDisabled(select(setting))).toBe(false);
  });
  await user.click(select(setting));
  await user.click(await screen.findByRole("option", { name: option }));
}

/** Presses a button once no other change holds it. */
async function press(user: UserEvent, name: string): Promise<void> {
  await waitFor(() => {
    expect(isDisabled(button(name))).toBe(false);
  });
  await user.click(button(name));
}

/** What hovering a control that is off says. */
async function onHover(control: HTMLElement): Promise<string> {
  const trigger = modeTooltipTriggerOf(control);
  if (trigger === null) throw new Error("Nothing is said on hover.");
  return tooltipOf(trigger);
}

/** A team whose new skills go to `acme/skills` as pull requests, into `folder`. */
function shellRaisingIn(folder: string | null): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.repositories = [writableRepository()];
  shell.newSkillsIn = { sourceId: "repo-writable", folder };
  return shell;
}

async function openFolderField(user: UserEvent): Promise<HTMLInputElement> {
  await press(user, "Change the folder");
  const field = screen.getByRole("textbox", { name: "Folder" });
  if (!(field instanceof HTMLInputElement)) throw new Error("Not a field.");
  return field;
}

async function typeFolder(user: UserEvent, typed: string): Promise<void> {
  const field = screen.getByRole("textbox", { name: "Folder" });
  await user.clear(field);
  await user.paste(typed);
}

describe("the Skills switch", () => {
  it("locks everything under it while off, says so on every other tab, and turns skills on again as they were", async () => {
    const shell = shellRaisingIn("team/skills");
    shell.followedSkillsPropose = true;
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const underTheSwitch = (): HTMLElement[] => [
      select("Made here"),
      button("Change the folder"),
      select("From a followed repository"),
      button("Show Traycer's skills"),
      button("Leave it off"),
      button("More actions for acme/skills"),
    ];
    expect(isOn(skillsSwitch())).toBe(true);
    expect(screen.getByText(WHAT_OFF_DOES)).toBeTruthy();
    expect(underTheSwitch().filter(isLocked)).toEqual([]);
    expect(document.body.textContent).not.toMatch(/environment/i);

    await pressSwitch(user, false);

    expect(shell.skillsOn).toBe(false);
    expect(underTheSwitch().filter((control) => !isLocked(control))).toEqual(
      [],
    );
    expect(isLocked(skillsSwitch())).toBe(false);
    expect(screen.queryByText(SKILLS_ARE_OFF)).toBeNull();
    for (const tab of [/^Skills/, /^Needs approval/, /^Activity/, /^Deleted/]) {
      await user.click(screen.getByRole("tab", { name: tab }));
      expect(screen.getByText(SKILLS_ARE_OFF)).toBeTruthy();
      expect(button("Turn on")).toBeTruthy();
    }

    await user.click(button("Turn on"));
    await waitFor(() => {
      expect(screen.queryByText(SKILLS_ARE_OFF)).toBeNull();
    });
    await openSettingsTab();
    expect(isOn(skillsSwitch())).toBe(true);
    expect(underTheSwitch().filter(isLocked)).toEqual([]);
    expect(modeValue(select("Made here"))).toBe("Pull request in acme/skills");
    expect(within(newSkillsBlock()).getByText("team/skills/")).toBeTruthy();
    expect(modeValue(select("From a followed repository"))).toBe(
      "Auto-update, agents propose",
    );

    // The switch itself turns them on too.
    await waitFor(() => {
      expect(isDisabled(skillsSwitch())).toBe(false);
    });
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
    const deleted = screen.getByRole("tab", { name: /^Deleted/ });
    await user.click(deleted);

    await user.click(button("Turn on"));

    await waitFor(() => {
      expect(screen.queryByText(SKILLS_ARE_OFF)).toBeNull();
    });
    expect(document.activeElement).toBe(deleted);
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

      await openSettingsTab();

      expect(isOn(skillsSwitch())).toBe(on);
      expect(isDisabled(skillsSwitch())).toBe(true);
      expect(await onHover(skillsSwitch())).toBe(ADMINS_ONLY);
    },
  );
});

describe("how new skills start", () => {
  it.each([
    {
      followed: "nothing, in Personal",
      environment: "personal" as const,
      role: "owner" as const,
      repositories: (): RepositoryRow[] => [],
    },
    {
      followed: "one Traycer may only read",
      environment: "team" as const,
      role: "admin" as const,
      repositories: (): RepositoryRow[] => [readOnlyRepository()],
    },
    {
      followed: "one Traycer cannot see",
      environment: "team" as const,
      role: "admin" as const,
      repositories: (): RepositoryRow[] => [unreadableRepository()],
    },
    {
      followed: "none, only an import Traycer could write to",
      environment: "team" as const,
      role: "admin" as const,
      repositories: (): RepositoryRow[] => [
        { ...importedRepository(), mayPropose: true },
      ],
    },
  ])(
    "offers two starts for a skill made here and no second line, following $followed",
    async ({ environment, role, repositories }) => {
      const shell = new SkillStoreShell();
      shell.repositories = repositories();
      mountSkillsPage(shell, environment, role);
      await openSettingsTab();
      const user = userEvent.setup();

      expect(await optionsOf(user, select("Made here"))).toEqual([
        "Used at once",
        "Wait for approval",
      ]);
      expect(querySelect("From a followed repository")).toBeNull();
      expect(queryChangeFolder()).toBeNull();
    },
  );

  it("offers a pull request only in a followed repository Traycer may write to, and then a second line", async () => {
    const shell = new SkillStoreShell();
    const teamFolder = (team: string): RepositoryRow => ({
      ...folderRepository(),
      sourceId: `repo-${team}`,
      repo: "monorepo",
      subpath: `teams/${team}`,
    });
    shell.repositories = [
      writableRepository(),
      { ...folderRepository(), sourceId: "repo-playbooks" },
      teamFolder("search"),
      teamFolder("billing"),
      // Not offered, so `acme/playbooks` still reads as one.
      {
        ...readOnlyRepository(),
        sourceId: "repo-drafts",
        repo: "playbooks",
        subpath: "drafts",
      },
      readOnlyRepository(),
      { ...importedRepository(), mayPropose: true },
      unreadableRepository(),
    ];
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    expect(await optionsOf(user, select("Made here"))).toEqual([
      "Used at once",
      "Wait for approval",
      "Pull request in acme/skills",
      "Pull request in acme/playbooks",
      "Pull request in acme/monorepo/teams/search",
      "Pull request in acme/monorepo/teams/billing",
    ]);
    expect(await optionsOf(user, select("From a followed repository"))).toEqual(
      ["Auto-update", "Auto-update, agents propose"],
    );
    expect(queryChangeFolder()).toBeNull();
  });

  it("changes only the settings for what comes later, and writes no skill that is here", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.traycerSkills = [traycerSkill({ name: "plan" })];
    shell.repositories = [writableRepository()];
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const held = () => ({
      mode: shell.newSkillsMode,
      createdIn: shell.newSkillsIn,
      propose: shell.followedSkillsPropose,
    });
    const raised = { sourceId: "repo-writable", folder: null };

    // Picking what is set already asks nothing.
    await choose(user, "Made here", "Used at once");

    await choose(user, "Made here", "Wait for approval");
    await findNotice("New skills: Wait for approval");
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: null,
      propose: false,
    });
    expect(queryChangeFolder()).toBeNull();

    // There is a second line whatever the first is set to.
    await choose(
      user,
      "From a followed repository",
      "Auto-update, agents propose",
    );
    await findNotice("New skills: Auto-update, agents propose");
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: null,
      propose: true,
    });

    await choose(user, "Made here", "Pull request in acme/skills");
    await findNotice("New skills: Pull request in acme/skills");
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: raised,
      propose: true,
    });
    // Beside the skills already there until another folder is typed.
    expect(within(newSkillsBlock()).getByText("skills/")).toBeTruthy();
    expect(screen.queryByText(/Traycer can't write to/)).toBeNull();

    await choose(user, "From a followed repository", "Auto-update");
    await findNotice("New skills: Auto-update");
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: raised,
      propose: false,
    });

    await openFolderField(user);
    await typeFolder(user, "team/skills");
    await user.keyboard("{Enter}");
    await findNotice("New skills: team/skills/");
    expect(held().createdIn).toEqual({ ...raised, folder: "team/skills" });

    await press(user, "Leave it off");
    await waitFor(() => {
      expect(button("Leave it off").getAttribute("aria-pressed")).toBe("true");
    });
    expect(shell.laterTraycerSkillsOn).toBe(false);
    await press(user, "Turn it on");
    await waitFor(() => {
      expect(button("Turn it on").getAttribute("aria-pressed")).toBe("true");
    });
    expect(shell.laterTraycerSkillsOn).toBe(true);

    await choose(user, "Made here", "Used at once");
    await findNotice("New skills: Used at once");
    expect(held()).toEqual({
      mode: "self_evolving",
      createdIn: null,
      propose: false,
    });
    expect(queryChangeFolder()).toBeNull();
    expect(querySelect("From a followed repository")).toBeTruthy();

    expect(changesAsked(shell)).toEqual([
      "new-skills",
      "new-skills",
      "new-skills",
      "new-skills",
      "new-skills",
      "later-traycer-skills",
      "later-traycer-skills",
      "new-skills",
    ]);
  });

  it.each([
    {
      lost: "may no longer write there",
      repository: (): RepositoryRow => ({
        ...writableRepository(),
        isPublic: true,
        mayPropose: false,
      }),
    },
    {
      lost: "can no longer see it",
      repository: (): RepositoryRow => ({
        ...writableRepository(),
        isPublic: true,
        mayPropose: false,
        failure: unreadableRepository().failure,
      }),
    },
  ])(
    "keeps the pull request choice set when Traycer $lost and says so, until another is picked",
    async ({ repository }) => {
      const shell = shellRaisingIn(null);
      shell.repositories = [repository()];
      await openSettings(shell, "admin");
      const user = userEvent.setup();

      expect(modeValue(select("Made here"))).toBe(
        "Pull request in acme/skills",
      );
      expect(
        screen.getByText(
          "Traycer can't write to acme/skills. New skills can't be saved.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/which is public/)).toBeNull();
      expect(queryChangeFolder()).toBeTruthy();
      expect(querySelect("From a followed repository")).toBeTruthy();

      await choose(user, "Made here", "Wait for approval");

      await waitFor(() => {
        expect(querySelect("From a followed repository")).toBeNull();
        expect(isDisabled(select("Made here"))).toBe(false);
      });
      expect(queryChangeFolder()).toBeNull();
      expect(screen.queryByText(/Traycer can't write to/)).toBeNull();
      expect(await optionsOf(user, select("Made here"))).toEqual([
        "Used at once",
        "Wait for approval",
      ]);
    },
  );

  it.each([
    {
      goTo: "a public repository",
      isPublic: true,
      chosen: true,
      says: ["New skills go to acme/skills, which is public."],
    },
    { goTo: "a private one", isPublic: false, chosen: true, says: [] },
    {
      goTo: "one not known to be either",
      isPublic: null,
      chosen: true,
      says: [],
    },
    {
      goTo: "Traycer, beside a public one",
      isPublic: true,
      chosen: false,
      says: [],
    },
  ])(
    "says that they are public only of new skills that go there: $goTo",
    async ({ isPublic, chosen, says }) => {
      const shell = new SkillStoreShell();
      shell.repositories = [{ ...writableRepository(), isPublic }];
      shell.newSkillsIn = chosen ? { sourceId: "repo-writable" } : null;

      await openSettings(shell, "admin");

      expect(
        within(newSkillsBlock())
          .queryAllByText(/which is public/)
          .map((line) => line.textContent),
      ).toEqual(says);
    },
  );

  it("shows a member every setting with its value, off to them", async () => {
    const shell = shellRaisingIn("team/skills");
    shell.reviewer = false;
    shell.followedSkillsPropose = true;
    shell.laterTraycerSkillsOn = false;
    await openSettings(shell, "editor");

    expect(modeValue(select("Made here"))).toBe("Pull request in acme/skills");
    expect(within(newSkillsBlock()).getByText("team/skills/")).toBeTruthy();
    expect(modeValue(select("From a followed repository"))).toBe(
      "Auto-update, agents propose",
    );
    expect(button("Leave it off").getAttribute("aria-pressed")).toBe("true");
    const off = [
      select("Made here"),
      button("Change the folder"),
      select("From a followed repository"),
      button("Turn it on"),
      button("Leave it off"),
    ];
    expect(off.filter((control) => !isDisabled(control))).toEqual([]);
    for (const control of [
      select("Made here"),
      button("Change the folder"),
      select("From a followed repository"),
      screen.getByRole("group", { name: "When Traycer adds a skill" }),
    ]) {
      expect(await onHover(control)).toBe(ADMINS_ONLY);
    }
  });

  it("holds what sends the list's mode along while the list cannot be read again", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const sendingTheMode = (): HTMLElement[] => [
      select("Made here"),
      button("Change the folder"),
      select("From a followed repository"),
    ];

    shell.failing.set("list", NO_ANSWER);
    // Back at the window, the page reads again.
    fireEvent(window, new Event("focus"));
    await screen.findByText("Couldn't read Acme's skills.");

    expect(sendingTheMode().filter((control) => !isDisabled(control))).toEqual(
      [],
    );
    // Each of these sends only what it sets.
    expect([skillsSwitch(), button("Leave it off")].filter(isDisabled)).toEqual(
      [],
    );

    shell.failing.delete("list");
    await user.click(button("Retry"));
    await waitFor(() => {
      expect(sendingTheMode().filter(isDisabled)).toEqual([]);
    });
  });

  it("holds every setting while one of them is on its way", async () => {
    const shell = shellRaisingIn(null);
    shell.skillsOn = false;
    const releaseSwitch = shell.hold("switch");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const turnOn = await screen.findByRole("button", { name: "Turn on" });
    const settings = (): HTMLElement[] => [
      skillsSwitch(),
      select("Made here"),
      button("Change the folder"),
      select("From a followed repository"),
      button("Leave it off"),
    ];

    await user.click(turnOn);
    await waitFor(() => {
      expect(isDisabled(turnOn)).toBe(true);
    });
    await openSettingsTab();
    expect(settings().filter((control) => !isDisabled(control))).toEqual([]);

    releaseSwitch();
    await waitFor(() => {
      expect(settings().filter(isDisabled)).toEqual([]);
    });
    const releaseLater = shell.hold("later-traycer-skills");
    await user.click(button("Leave it off"));
    await waitFor(() => {
      expect(settings().filter((control) => !isDisabled(control))).toEqual([]);
    });
    releaseLater();
  });

  it.each([
    {
      change: "turning skills off",
      startsOn: true,
      route: "switch" as const,
      answer: NO_ANSWER,
      act: (user: UserEvent) => user.click(skillsSwitch()),
      holds: (shell: SkillStoreShell) => {
        shell.skillsOn = false;
      },
      shows: () => !isOn(skillsSwitch()),
      notice: "Couldn't turn skills off.",
      cause: UNREACHABLE,
    },
    {
      change: "turning skills on",
      startsOn: false,
      route: "switch" as const,
      answer: {
        kind: "answered" as const,
        status: 403,
        text: JSON.stringify({ code: "skill_reviewer_only" }),
      },
      act: (user: UserEvent) => user.click(skillsSwitch()),
      holds: (shell: SkillStoreShell) => {
        shell.skillsOn = false;
      },
      shows: () => !isOn(skillsSwitch()),
      notice: "Couldn't turn skills on.",
      cause: "Only an admin can do this.",
    },
    {
      change: "what happens when Traycer adds a skill",
      startsOn: true,
      route: "later-traycer-skills" as const,
      answer: NO_ANSWER,
      act: (user: UserEvent) => user.click(button("Leave it off")),
      holds: (shell: SkillStoreShell) => {
        shell.laterTraycerSkillsOn = false;
      },
      shows: () =>
        button("Leave it off").getAttribute("aria-pressed") === "true",
      notice: "Couldn't change what happens when Traycer adds a skill.",
      cause: UNREACHABLE,
    },
    {
      change: "how new skills start",
      startsOn: true,
      route: "new-skills" as const,
      answer: NO_ANSWER,
      act: (user: UserEvent) => choose(user, "Made here", "Wait for approval"),
      holds: (shell: SkillStoreShell) => {
        shell.newSkillsMode = "supervised";
      },
      shows: () => modeValue(select("Made here")) === "Wait for approval",
      notice: "Couldn't change how new skills start.",
      cause: UNREACHABLE,
    },
  ])(
    "says that changing $change failed, and why, then shows what the store holds",
    async (failed) => {
      const shell = new SkillStoreShell();
      shell.skillsOn = failed.startsOn;
      shell.failing.set(failed.route, failed.answer);
      await openSettings(shell, "admin");
      const user = userEvent.setup();
      // What the store holds by the time the change has failed, which only
      // another read of it can show.
      failed.holds(shell);

      await failed.act(user);

      const notice = await findNotice(failed.notice);
      expect(within(notice).getByText(failed.cause)).toBeTruthy();
      await waitFor(() => {
        expect(failed.shows()).toBe(true);
      });
    },
  );

  it.each(["list", "repository/list"] as const)(
    "draws no setting while the %s read fails, and draws what is set once Retry reads it",
    async (route) => {
      const shell = shellRaisingIn(null);
      shell.failing.set(route, NO_ANSWER);
      mountSkillsPage(shell, "team", "admin");
      await openPageTab("Settings");
      const user = userEvent.setup();

      expect(
        await screen.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      expect(screen.queryByRole("switch", { name: "Skills" })).toBeNull();
      expect(querySelect("Made here")).toBeNull();

      shell.failing.delete(route);
      await user.click(button("Retry"));

      await waitFor(() => {
        expect(modeValue(select("Made here"))).toBe(
          "Pull request in acme/skills",
        );
      });
    },
  );
});

describe("Needs approval while new skills go to a repository", () => {
  it("does not explain that new ones wait there, as they become pull requests", async () => {
    const shell = shellRaisingIn(null);
    shell.newSkillsMode = "supervised";
    shell.skills = [
      listedSkill({
        skillId: "fresh",
        mode: "supervised",
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "fresh" })],
      }),
    ];
    mountSkillsPage(shell, "team", "admin");

    const strip = await openNeedsApproval();

    expect(needsApprovalRowButton(strip, "fresh", false)).toBeTruthy();
    expect(within(strip).queryByText(/^New skills in Acme/)).toBeNull();
    expect(within(strip).queryByRole("button", { name: "Change" })).toBeNull();
  });
});

describe("the folder new skills go to", () => {
  it.each([
    {
      typed: "a folder",
      held: null,
      starts: "skills",
      text: "team/skills",
      sent: "team/skills",
      line: "team/skills/",
    },
    {
      typed: "a slash",
      held: null,
      starts: "skills",
      text: "/",
      sent: "",
      line: "/",
    },
    {
      typed: "nothing",
      held: "team/skills",
      starts: "team/skills",
      text: "",
      sent: "",
      line: "/",
    },
  ])(
    "saves $typed typed there and shows $line",
    async ({ held, starts, text, sent, line }) => {
      const shell = shellRaisingIn(held);
      await openSettings(shell, "admin");
      const user = userEvent.setup();

      expect((await openFolderField(user)).value).toBe(starts);
      // The whole repository is followed, so only its top stands in front.
      expect(within(newSkillsBlock()).getByText("/")).toBeTruthy();
      await typeFolder(user, text);
      await user.keyboard("{Enter}");

      await findNotice(`New skills: ${line}`);
      expect(shell.newSkillsIn).toEqual({
        sourceId: "repo-writable",
        folder: sent,
      });
      expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
      expect(within(newSkillsBlock()).getByText(line)).toBeTruthy();
    },
  );

  it("stands the followed folder in front of the field, and sends only what is typed after it", async () => {
    const shell = shellRaisingIn(null);
    shell.repositories = [folderRepository()];
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    expect(within(newSkillsBlock()).getByText("playbooks/")).toBeTruthy();

    const field = await openFolderField(user);
    expect(field.value).toBe("");
    expect(within(newSkillsBlock()).getByText("playbooks/")).toBeTruthy();
    await user.type(field, "ops{Enter}");

    await findNotice("New skills: playbooks/ops/");
    expect(shell.newSkillsIn).toEqual({
      sourceId: "repo-writable",
      folder: "ops",
    });
    expect(within(newSkillsBlock()).getByText("playbooks/ops/")).toBeTruthy();
    expect((await openFolderField(user)).value).toBe("ops");
  });

  it("stays open on a press of the folder that stands in front", async () => {
    const shell = shellRaisingIn(null);
    shell.repositories = [folderRepository()];
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const field = await openFolderField(user);
    await user.type(field, "ops");

    await user.click(within(newSkillsBlock()).getByText("playbooks/"));

    expect(screen.getByRole("textbox", { name: "Folder" })).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(changesAsked(shell)).toEqual([]);
  });

  it("sends nothing for a folder left as it was, which stays beside the skills already there", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    await openFolderField(user);
    await user.tab();

    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
    expect(changesAsked(shell)).toEqual([]);
  });

  it("closes its field on Enter also when nothing was changed", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    await openFolderField(user);
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
  });

  it("is left as it was on Escape, which closes the field and not Settings", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    await openFolderField(user);
    await typeFolder(user, "elsewhere");
    // Settings open as a modal asks this before it closes on Escape.
    let taken = false;
    act(() => {
      taken = consumeSettingsEscape();
    });
    expect(taken).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
    // The next Escape is Settings' again.
    expect(consumeSettingsEscape()).toBe(false);

    // Settings open as a tab leaves the key to the field.
    await openFolderField(user);
    await typeFolder(user, "elsewhere");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
    expect(changesAsked(shell)).toEqual([]);
  });

  it.each([
    {
      refused: "a folder GitHub acts on",
      repository: writableRepository,
      text: ".github/workflows",
      named: ".github/workflows",
      body: { code: "skill_new_skills_folder_refused" },
      next: "team/skills/",
    },
    {
      refused: "a path no repository has",
      repository: writableRepository,
      text: "team//skills",
      named: "team//skills",
      body: { error: "Bad Request" },
      next: "team/skills/",
    },
    {
      refused: "a folder inside the one followed",
      repository: folderRepository,
      text: "x",
      named: "playbooks/x",
      body: { code: "skill_new_skills_folder_refused" },
      next: "playbooks/team/skills/",
    },
  ])(
    "says under the field that $refused can't hold skills, and saves the next one typed",
    async ({ repository, text, named, body, next }) => {
      const shell = shellRaisingIn(null);
      shell.repositories = [repository()];
      await openSettings(shell, "admin");
      const user = userEvent.setup();
      await openFolderField(user);
      await typeFolder(user, text);
      shell.failing.set("new-skills", {
        kind: "answered",
        status: 400,
        text: JSON.stringify(body),
      });

      await user.keyboard("{Enter}");

      expect((await screen.findByRole("alert")).textContent).toBe(
        `${named} can't hold skills. Choose another folder.`,
      );
      expect(noticeIsShown("Couldn't change how new skills start.")).toBe(
        false,
      );

      shell.failing.delete("new-skills");
      await typeFolder(user, "team/skills");
      expect(screen.queryByRole("alert")).toBeNull();
      await user.keyboard("{Enter}");
      await findNotice(`New skills: ${next}`);
    },
  );
});

describe("Traycer's skills on the Settings tab", () => {
  it("say how many are on here, and Show lists them alone", async () => {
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
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    expect(
      screen.getByRole("heading", { name: /^Traycer's skills/ }).textContent,
    ).toMatch(/^Traycer's skills2 on ·\s*Show$/);

    await user.click(button("Show Traycer's skills"));

    expect(
      screen
        .getByRole("tab", { name: /^Skills/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(await findListRow("plan")).toBeTruthy();
    expect(await findListRow("review")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^notes/ })).toBeNull();
  });
});
