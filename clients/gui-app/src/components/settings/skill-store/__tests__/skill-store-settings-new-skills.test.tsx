import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  BRANCH_GONE,
  folderRepository,
  importedRepository,
  readOnlyRepository,
  unreadableRepository,
  writableRepository,
} from "./skill-repository-world";
import {
  ADMINS_ONLY,
  NO_ANSWER,
  PROPOSING_OPTION,
  button,
  changesAsked,
  choose,
  drawn,
  isDisabled,
  isOn,
  newSkillsBlock,
  onHover,
  openFolderField,
  openSettings,
  queryChangeFolder,
  querySelect,
  select,
  shellRaisingIn,
  skillsSwitch,
  typeFolder,
} from "./skill-settings-test-support";
import {
  SkillStoreShell,
  findNotice,
  listedSkill,
  modeValue,
  mountSkillsPage,
  openSettingsTab,
  optionsOf,
  traycerSkill,
  unmountSkillsPage,
  type RepositoryRow,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const UNREACHABLE = "Couldn't reach Traycer. Try again in a moment.";
/** The first option of "From a followed repository", with its line. */
const AUTO_UPDATE_OPTION = "Auto-updateAgents can't change it here.";

/** What each change of the settings for new skills asked of the store, in order. */
function newSkillsSent(shell: SkillStoreShell) {
  return shell.callsTo("new-skills").map(({ body }) => ({
    mode: body.mode,
    createdIn: body.createdIn,
    followedSkillsPropose: body.followedSkillsPropose,
  }));
}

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
      {
        ...writableRepository(),
        sourceId: "repo-gone",
        repo: "gone",
        failure: BRANCH_GONE,
      },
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
      [AUTO_UPDATE_OPTION, PROPOSING_OPTION],
    );
    expect(queryChangeFolder()).toBeNull();
  });

  it("names the branch only where two of one repository have the same folder", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [
      writableRepository(),
      { ...writableRepository(), sourceId: "repo-next", ref: "next" },
      { ...writableRepository(), sourceId: "repo-docs", subpath: "docs" },
    ];
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    expect(await optionsOf(user, select("Made here"))).toEqual([
      "Used at once",
      "Wait for approval",
      "Pull request in acme/skills · main",
      "Pull request in acme/skills · next",
      "Pull request in acme/skills/docs",
    ]);
  });

  it("sends only what was picked of the settings for what comes later, and writes no skill that is here", async () => {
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
    await choose(user, "From a followed repository", PROPOSING_OPTION);
    await findNotice("From a followed repository: Auto-update, agents propose");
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

    await choose(user, "From a followed repository", AUTO_UPDATE_OPTION);
    await findNotice("From a followed repository: Auto-update");
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: raised,
      propose: false,
    });

    await openFolderField(user);
    await typeFolder(user, "team/skills");
    await user.keyboard("{Enter}");
    await findNotice("Folder: team/skills/");
    expect(held().createdIn).toEqual({ ...raised, folder: "team/skills" });

    await user.click(button("Leave it off"));
    await waitFor(() => {
      expect(button("Leave it off").getAttribute("aria-pressed")).toBe("true");
    });
    expect(shell.laterTraycerSkillsOn).toBe(false);
    await user.click(button("Turn it on"));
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
    expect(newSkillsSent(shell)).toEqual([
      { mode: "supervised", createdIn: null },
      { followedSkillsPropose: true },
      { createdIn: raised },
      { followedSkillsPropose: false },
      { createdIn: { ...raised, folder: "team/skills" } },
      { mode: "self_evolving", createdIn: null },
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
    {
      lost: "finds its branch gone",
      repository: (): RepositoryRow => ({
        ...writableRepository(),
        isPublic: true,
        failure: BRANCH_GONE,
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

  const RAISED_START =
    "A new skill raised from here as a pull request starts with agents proposing.";

  it("says under From a followed repository that a skill raised from here starts with agents proposing, only while new skills become pull requests", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [writableRepository()];
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    expect(screen.queryByText(RAISED_START)).toBeNull();

    await choose(user, "Made here", "Pull request in acme/skills");
    expect(
      await within(newSkillsBlock()).findByText(RAISED_START),
    ).toBeTruthy();

    await choose(user, "Made here", "Wait for approval");
    await waitFor(() => {
      expect(screen.queryByText(RAISED_START)).toBeNull();
    });
  });

  it("does not say it where Traycer can no longer write where new skills go", async () => {
    const shell = shellRaisingIn(null);
    shell.repositories = [{ ...writableRepository(), mayPropose: false }];

    await openSettings(shell, "admin");

    expect(querySelect("From a followed repository")).toBeTruthy();
    expect(screen.queryByText(RAISED_START)).toBeNull();
  });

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

  it("sends two quick picks one after the other, in order, and the last one holds", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [writableRepository()];
    const release = shell.hold("new-skills");
    const { harness } = await openSettings(shell, "admin");
    const user = userEvent.setup();

    await choose(user, "Made here", "Wait for approval");
    await choose(user, "Made here", "Pull request in acme/skills");
    // The second waits for the first.
    expect(newSkillsSent(shell)).toEqual([
      { mode: "supervised", createdIn: null },
    ]);

    release();
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(newSkillsSent(shell)).toEqual([
      { mode: "supervised", createdIn: null },
      { createdIn: { sourceId: "repo-writable", folder: null } },
    ]);
    expect(modeValue(select("Made here"))).toBe("Pull request in acme/skills");
  });

  it.each([
    {
      setting: "what happens when Traycer adds a skill",
      route: "later-traycer-skills" as const,
      there: (user: UserEvent) => user.click(button("Leave it off")),
      back: (user: UserEvent) => user.click(button("Turn it on")),
      shows: () =>
        button("Leave it off").getAttribute("aria-pressed") === "true"
          ? "Leave it off"
          : "Turn it on",
      before: "Turn it on",
      pressed: "Leave it off",
      sent: [{ enabled: false }, { enabled: true }],
    },
    {
      setting: "Made here",
      route: "new-skills" as const,
      there: (user: UserEvent) =>
        choose(user, "Made here", "Wait for approval"),
      back: (user: UserEvent) => choose(user, "Made here", "Used at once"),
      shows: () => modeValue(select("Made here")),
      before: "Used at once",
      pressed: "Wait for approval",
      sent: [{ mode: "supervised" }, { mode: "self_evolving" }],
    },
    {
      setting: "From a followed repository",
      route: "new-skills" as const,
      there: (user: UserEvent) =>
        choose(user, "From a followed repository", PROPOSING_OPTION),
      back: (user: UserEvent) =>
        choose(user, "From a followed repository", AUTO_UPDATE_OPTION),
      shows: () => modeValue(select("From a followed repository")),
      before: "Auto-update",
      pressed: "Auto-update, agents propose",
      sent: [{ followedSkillsPropose: true }, { followedSkillsPropose: false }],
    },
    {
      setting: "the Skills switch",
      route: "switch" as const,
      there: (user: UserEvent) => user.click(skillsSwitch()),
      back: (user: UserEvent) => user.click(skillsSwitch()),
      shows: () => (isOn(skillsSwitch()) ? "on" : "off"),
      before: "on",
      pressed: "off",
      sent: [{ on: false }, { on: true }],
    },
  ])(
    "shows what was pressed on $setting while it saves, so that a press back is sent after it",
    async ({ route, there, back, shows, before, pressed, sent }) => {
      const shell = new SkillStoreShell();
      shell.repositories = [writableRepository()];
      const { harness } = await openSettings(shell, "admin");
      const user = userEvent.setup();
      const release = shell.hold(route);

      await there(user);
      await waitFor(() => {
        expect(shows()).toBe(pressed);
      });
      await back(user);
      await waitFor(() => {
        expect(shows()).toBe(before);
      });
      // The second waits for the first.
      expect(shell.callsTo(route)).toHaveLength(1);

      release();
      await waitFor(() => {
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      await drawn();
      expect(shell.callsTo(route).map(({ body }) => body)).toMatchObject(sent);
      expect(shows()).toBe(before);

      // A save that fails brings the old value back.
      shell.failing.set(route, NO_ANSWER);
      const fail = shell.hold(route);
      await there(user);
      await waitFor(() => {
        expect(shows()).toBe(pressed);
      });
      fail();
      await waitFor(() => {
        expect(shows()).toBe(before);
      });
    },
  );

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
});
