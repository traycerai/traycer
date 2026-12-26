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
  findNotice,
  listedSkill,
  modeValue,
  mountSkillsPage,
  openSourcesTab,
  optionsOf,
  traycerSkill,
  unmountSkillsPage,
  type RepositoryRow,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const UNREACHABLE = "Couldn't reach Traycer. Try again in a moment.";
const AUTO_UPDATE = "Auto-update";
/** What each way to start says of itself, as the list has it after its name. */
const SUPERVISED_OPTION =
  "SupervisedNo agent uses it until an admin accepts it. Later changes wait too.";
const SELF_EVOLVING_OPTION =
  "Self-evolvingAgents use it at once, and change it at once.";
const RAISED_MEANS =
  "Agents open a pull request there. Once it merges, the skill arrives here on Auto-update, agents propose.";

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
    "offers two starts for a new skill and none for one of a followed repository, following $followed",
    async ({ environment, role, repositories }) => {
      const shell = new SkillStoreShell();
      shell.repositories = repositories();
      mountSkillsPage(shell, environment, role);
      await openSourcesTab();
      const user = userEvent.setup();

      expect(await optionsOf(user, select(NEW_SKILL))).toEqual([
        environment === "personal"
          ? SUPERVISED_OPTION.replace("an admin accepts", "you accept")
          : SUPERVISED_OPTION,
        SELF_EVOLVING_OPTION,
      ]);
      expect(querySelect(FROM_FOLLOWED)).toBeNull();
      expect(queryChangeFolder()).toBeNull();
    },
  );

  it("offers a pull request only in a followed repository Traycer may write to, and then a start for the skills of one", async () => {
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
    await openSources(shell, "admin");
    const user = userEvent.setup();

    expect(await optionsOf(user, select(NEW_SKILL))).toEqual([
      SUPERVISED_OPTION,
      SELF_EVOLVING_OPTION,
      `Pull request in acme/skills${RAISED_MEANS}`,
      `Pull request in acme/playbooks${RAISED_MEANS}`,
      `Pull request in acme/monorepo/teams/search${RAISED_MEANS}`,
      `Pull request in acme/monorepo/teams/billing${RAISED_MEANS}`,
    ]);
    expect(await optionsOf(user, select(FROM_FOLLOWED))).toEqual([
      "Auto-updateAgents can't change it here.",
      "Auto-update, agents proposeAn agent's change becomes a pull request.",
    ]);
    expect(queryChangeFolder()).toBeNull();
  });

  it("names the branch only where two of one repository have the same folder", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [
      writableRepository(),
      { ...writableRepository(), sourceId: "repo-next", ref: "next" },
      { ...writableRepository(), sourceId: "repo-docs", subpath: "docs" },
    ];
    await openSources(shell, "admin");
    const user = userEvent.setup();

    expect((await optionsOf(user, select(NEW_SKILL))).slice(2)).toEqual([
      `Pull request in acme/skills · main${RAISED_MEANS}`,
      `Pull request in acme/skills · next${RAISED_MEANS}`,
      `Pull request in acme/skills/docs${RAISED_MEANS}`,
    ]);
  });

  it("sends only what was picked of the settings for what comes later, and writes no skill that is here", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.traycerSkills = [traycerSkill({ name: "plan" })];
    shell.repositories = [writableRepository()];
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const held = () => ({
      mode: shell.newSkillsMode,
      createdIn: shell.newSkillsIn,
      propose: shell.followedSkillsPropose,
    });
    const raised = { sourceId: "repo-writable", folder: null };

    // Picking what is set already asks nothing.
    await choose(user, NEW_SKILL, "Self-evolving");

    await choose(user, NEW_SKILL, "Supervised");
    await findNotice("A new skill starts as: Supervised");
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: null,
      propose: false,
    });
    expect(queryChangeFolder()).toBeNull();

    // It can be set whatever a new skill starts as.
    await choose(user, FROM_FOLLOWED, PROPOSING);
    await findNotice(
      "A new skill from a followed repository starts as: Auto-update, agents propose",
    );
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: null,
      propose: true,
    });

    await choose(user, NEW_SKILL, "Pull request in acme/skills");
    await findNotice("A new skill starts as: Pull request in acme/skills");
    expect(held()).toEqual({
      mode: "supervised",
      createdIn: raised,
      propose: true,
    });
    // Beside the skills already there until another folder is typed.
    expect(within(agentsBlock()).getByText("skills/")).toBeTruthy();
    expect(screen.queryByText(/Traycer can't write to/)).toBeNull();

    await choose(user, FROM_FOLLOWED, AUTO_UPDATE);
    await findNotice(
      "A new skill from a followed repository starts as: Auto-update",
    );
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

    await user.click(builtInSwitch());
    await waitFor(() => {
      expect(shell.laterTraycerSkillsOn).toBe(false);
    });
    await user.click(builtInSwitch());
    await waitFor(() => {
      expect(shell.laterTraycerSkillsOn).toBe(true);
    });

    await choose(user, NEW_SKILL, "Self-evolving");
    await findNotice("A new skill starts as: Self-evolving");
    expect(held()).toEqual({
      mode: "self_evolving",
      createdIn: null,
      propose: false,
    });
    expect(queryChangeFolder()).toBeNull();
    expect(querySelect(FROM_FOLLOWED)).toBeTruthy();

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
      await openSources(shell, "admin");
      const user = userEvent.setup();

      expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
      expect(
        screen.getByText(
          "Traycer can't write to acme/skills. New skills can't be saved.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/is public/)).toBeNull();
      expect(queryChangeFolder()).toBeTruthy();
      expect(querySelect(FROM_FOLLOWED)).toBeTruthy();

      await choose(user, NEW_SKILL, "Supervised");

      await waitFor(() => {
        expect(querySelect(FROM_FOLLOWED)).toBeNull();
      });
      expect(queryChangeFolder()).toBeNull();
      expect(screen.queryByText(/Traycer can't write to/)).toBeNull();
      expect(await optionsOf(user, select(NEW_SKILL))).toEqual([
        SUPERVISED_OPTION,
        SELF_EVOLVING_OPTION,
      ]);
    },
  );

  it.each([
    {
      goTo: "a public repository",
      isPublic: true,
      chosen: true,
      says: [`${RAISED_MEANS} acme/skills is public.`],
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

      await openSources(shell, "admin");

      expect(
        within(agentsBlock())
          .queryAllByText(/is public/)
          .map((line) => line.textContent),
      ).toEqual(says);
    },
  );

  it("says beside the name what the start that is set means", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [writableRepository()];
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const block = within(agentsBlock());
    expect(
      block.getByText("Agents use it at once, and change it at once."),
    ).toBeTruthy();

    await choose(user, NEW_SKILL, "Supervised");
    expect(
      await block.findByText(
        "No agent uses it until an admin accepts it. Later changes wait too.",
      ),
    ).toBeTruthy();

    await choose(user, NEW_SKILL, "Pull request in acme/skills");
    expect(await block.findByText(RAISED_MEANS)).toBeTruthy();
  });

  it("shows a member every setting with its value, off to them", async () => {
    const shell = shellRaisingIn("team/skills");
    shell.reviewer = false;
    shell.followedSkillsPropose = true;
    shell.laterTraycerSkillsOn = false;
    await openSources(shell, "editor");

    expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
    expect(within(agentsBlock()).getByText("team/skills/")).toBeTruthy();
    expect(modeValue(select(FROM_FOLLOWED))).toBe(
      "Auto-update, agents propose",
    );
    expect(isOn(builtInSwitch())).toBe(false);
    const off = [
      select(NEW_SKILL),
      button("Change the folder"),
      select(FROM_FOLLOWED),
      builtInSwitch(),
    ];
    expect(off.filter((control) => !isDisabled(control))).toEqual([]);
    for (const control of off) {
      expect(await onHover(control)).toBe(ADMINS_ONLY);
    }
  });

  it("sends two quick picks one after the other, in order, and the last one holds", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [writableRepository()];
    const release = shell.hold("new-skills");
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();

    await choose(user, NEW_SKILL, "Supervised");
    await choose(user, NEW_SKILL, "Pull request in acme/skills");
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
    expect(modeValue(select(NEW_SKILL))).toBe("Pull request in acme/skills");
  });

  it.each([
    {
      setting: "new built-in skills",
      route: "later-traycer-skills" as const,
      there: (user: UserEvent) => user.click(builtInSwitch()),
      back: (user: UserEvent) => user.click(builtInSwitch()),
      shows: () => (isOn(builtInSwitch()) ? "on" : "off"),
      before: "on",
      pressed: "off",
      sent: [{ enabled: false }, { enabled: true }],
    },
    {
      setting: NEW_SKILL,
      route: "new-skills" as const,
      there: (user: UserEvent) => choose(user, NEW_SKILL, "Supervised"),
      back: (user: UserEvent) => choose(user, NEW_SKILL, "Self-evolving"),
      shows: () => modeValue(select(NEW_SKILL)),
      before: "Self-evolving",
      pressed: "Supervised",
      sent: [{ mode: "supervised" }, { mode: "self_evolving" }],
    },
    {
      setting: FROM_FOLLOWED,
      route: "new-skills" as const,
      there: (user: UserEvent) => choose(user, FROM_FOLLOWED, PROPOSING),
      back: (user: UserEvent) => choose(user, FROM_FOLLOWED, AUTO_UPDATE),
      shows: () => modeValue(select(FROM_FOLLOWED)),
      before: "Auto-update",
      pressed: "Auto-update, agents propose",
      sent: [{ followedSkillsPropose: true }, { followedSkillsPropose: false }],
    },
    {
      setting: "whether agents use the skills",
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
      const { harness } = await openSources(shell, "admin");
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
      change: "new built-in skills",
      startsOn: true,
      route: "later-traycer-skills" as const,
      answer: NO_ANSWER,
      act: (user: UserEvent) => user.click(builtInSwitch()),
      holds: (shell: SkillStoreShell) => {
        shell.laterTraycerSkillsOn = false;
      },
      shows: () => !isOn(builtInSwitch()),
      notice: "Couldn't turn new built-in skills off.",
      cause: UNREACHABLE,
    },
    {
      change: "how new skills start",
      startsOn: true,
      route: "new-skills" as const,
      answer: NO_ANSWER,
      act: (user: UserEvent) => choose(user, NEW_SKILL, "Supervised"),
      holds: (shell: SkillStoreShell) => {
        shell.newSkillsMode = "supervised";
      },
      shows: () => modeValue(select(NEW_SKILL)) === "Supervised",
      notice: "Couldn't change how new skills start.",
      cause: UNREACHABLE,
    },
  ])(
    "says that changing $change failed, and why, then shows what the store holds",
    async (failed) => {
      const shell = new SkillStoreShell();
      shell.skillsOn = failed.startsOn;
      shell.failing.set(failed.route, failed.answer);
      await openSources(shell, "admin");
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
