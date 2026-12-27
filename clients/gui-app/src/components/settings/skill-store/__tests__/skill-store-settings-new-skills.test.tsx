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
  NEW_FROM_AGENTS,
  NEW_FROM_TRAYCER,
  OFF_UNTIL,
  PROPOSING,
  TRAYCER_SOURCE,
  changesAsked,
  newFrom,
  offered,
  openSources,
  pick,
  picker,
  pressesSent,
  settingsSent,
  shellWith,
  sourceRow,
  underSwitch,
} from "./skill-settings-test-support";
import {
  ACME_PLACE,
  PICKER_NAME,
  botRow,
  environmentRow,
  listedSkill,
  mountSkillsPage,
  openPageTab,
  unmountSkillsPage,
  type RepositoryRow,
  type SkillStoreShell,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const HANDLE = "acme/skills";

/** The button that says who gets the skills that `name` adds later; null where it says nothing of who. */
function queryReach(name: string): HTMLElement | null {
  return within(sourceRow(name)).queryByRole("button", {
    name: new RegExp(`^${PICKER_NAME}`),
  });
}

function reach(name: string): HTMLElement {
  const button = queryReach(name);
  if (button === null) throw new Error(`${name} says nothing of who gets it.`);
  return button;
}

async function openReach(user: UserEvent, name: string): Promise<HTMLElement> {
  await user.click(reach(name));
  return screen.findByRole("dialog", { name: PICKER_NAME });
}

describe("SO2: how agents' new skills start", () => {
  it.each<{
    readonly following: string;
    readonly repositories: readonly RepositoryRow[];
    /** The pull requests offered, by the name their repository goes by. */
    readonly offers: readonly string[];
  }>([
    {
      following: "nothing Traycer can write to",
      repositories: [
        readOnlyRepository(),
        unreadableRepository(),
        { ...importedRepository(), mayPropose: true },
      ],
      offers: [],
    },
    {
      following:
        "two it can write to, one only read, one with a gone branch and an import",
      repositories: [
        writableRepository(),
        { ...folderRepository(), sourceId: "repo-playbooks" },
        readOnlyRepository(),
        { ...importedRepository(), mayPropose: true },
        {
          ...writableRepository(),
          sourceId: "repo-gone",
          repo: "gone",
          failure: BRANCH_GONE,
        },
      ],
      offers: ["acme/skills", "acme/playbooks"],
    },
    {
      following: "two folders and two branches of one repository",
      repositories: [
        writableRepository(),
        { ...writableRepository(), sourceId: "repo-next", ref: "next" },
        { ...writableRepository(), sourceId: "repo-docs", subpath: "docs" },
      ],
      offers: ["acme/skills · main", "acme/skills · next", "acme/skills/docs"],
    },
  ])(
    "offers Self-evolving, Supervised and a pull request in each repository Traycer can write to, following $following",
    async ({ repositories, offers }) => {
      await openSources(shellWith([...repositories]), "admin");
      const user = userEvent.setup();

      const options = await offered(user, NEW_FROM_AGENTS);

      const [selfEvolving, supervised, ...rest] = options;
      expect(selfEvolving.words).toMatch(/^Self-evolving/);
      expect(supervised.words).toMatch(/^Supervised/);
      if (offers.length === 0) {
        // One in their place, which says what it needs.
        expect(rest).toHaveLength(1);
        expect(rest[0].words).toMatch(/^Pull request.*repository/);
        expect(rest[0].off).toBe(true);
        return;
      }
      expect(rest.map((option) => option.off)).toEqual(offers.map(() => false));
      for (const [index, name] of offers.entries())
        expect(rest[index].words.startsWith(`Pull request in ${name}`)).toBe(
          true,
        );
    },
  );

  it("says in the offer that a public repository is public, and not of a private one", async () => {
    await openSources(
      shellWith([
        { ...writableRepository(), isPublic: true },
        { ...folderRepository(), sourceId: "repo-playbooks", isPublic: false },
      ]),
      "admin",
    );
    const user = userEvent.setup();

    const [, , open, closed] = await offered(user, NEW_FROM_AGENTS);

    expect(open.words).toContain("public");
    expect(closed.words).not.toContain("public");
  });

  it("sends the mode or the repository picked, one press each, and shows it, with no skill that is here touched", async () => {
    const shell = shellWith([writableRepository()]);
    shell.skills = [listedSkill({ skillId: "notes" })];
    await openSources(shell, "admin");
    const user = userEvent.setup();

    // What is set already asks nothing.
    await pick(user, NEW_FROM_AGENTS, "Self-evolving");
    await pick(user, NEW_FROM_AGENTS, "Supervised");
    await waitFor(() => {
      expect(shell.newSkillsMode).toBe("supervised");
    });
    await pick(user, NEW_FROM_AGENTS, "Pull request in acme/skills");

    await waitFor(() => {
      expect(picker(NEW_FROM_AGENTS).textContent).toBe(
        "a pull request in acme/skills",
      );
    });
    await pick(user, NEW_FROM_AGENTS, "Self-evolving");
    await waitFor(() => {
      expect(shell.newSkillsIn).toBeNull();
    });
    expect(picker(NEW_FROM_AGENTS).textContent).toBe("Self-evolving");
    expect(settingsSent(shell)).toEqual([
      { setting: "new_skills", start: { as: "supervised" } },
      {
        setting: "new_skills",
        start: {
          as: "pull_request",
          sourceId: "repo-writable",
          folder: null,
        },
      },
      { setting: "new_skills", start: { as: "self_evolving" } },
    ]);
    expect(new Set(pressesSent(shell)).size).toBe(3);
    expect(changesAsked(shell)).toEqual(["settings", "settings", "settings"]);
  });

  it.each([
    {
      lost: "may no longer write there",
      repository: { ...writableRepository(), mayPropose: false },
    },
    {
      lost: "can no longer see it",
      repository: {
        ...writableRepository(),
        mayPropose: false,
        failure: unreadableRepository().failure,
      },
    },
  ])(
    "keeps the pull request picked when Traycer $lost, and says new skills can't be saved",
    async ({ repository }) => {
      const shell = shellWith([repository]);
      shell.newSkillsIn = { sourceId: "repo-writable" };
      await openSources(shell, "admin");

      expect(picker(NEW_FROM_AGENTS).textContent).toBe(
        "a pull request in acme/skills",
      );
      expect(
        within(underSwitch()).getByText("New skills can't be saved"),
      ).toBeTruthy();
    },
  );
});

describe("SO6: how the skills a followed repository adds later start", () => {
  it.each([{ mayPropose: true }, { mayPropose: false }])(
    "offers Auto-update, agents proposing and off, and agents proposing only where Traycer can open pull requests: $mayPropose",
    async ({ mayPropose }) => {
      await openSources(
        shellWith([{ ...writableRepository(), mayPropose }]),
        "admin",
      );
      const user = userEvent.setup();

      const [auto, proposing, off] = await offered(user, newFrom(HANDLE));

      expect(auto.words).toMatch(/^Auto-update(?!, agents)/);
      expect(proposing.words.startsWith(PROPOSING)).toBe(true);
      expect(off.words.startsWith(OFF_UNTIL)).toBe(true);
      expect([auto.off, proposing.off, off.off]).toEqual([
        false,
        !mayPropose,
        false,
      ]);
      // Greyed, it says why, and which repository.
      expect(proposing.words.includes("Traycer can't open pull requests")).toBe(
        !mayPropose,
      );
      if (!mayPropose) expect(proposing.words).toContain(HANDLE);
    },
  );

  const sent = (to: object) => ({
    setting: "later_repository_skills",
    sourceId: "repo-writable",
    to,
  });

  async function shows(shell: SkillStoreShell, words: string): Promise<void> {
    await waitFor(() => {
      expect(picker(newFrom(HANDLE)).textContent).toBe(words);
      expect(shell.calls.at(-1)?.route).not.toBe("settings");
    });
  }

  it("sends only the mode while they are on, off alone, and the mode then on as one press from off", async () => {
    const shell = shellWith([writableRepository()]);
    shell.skills = [listedSkill({ skillId: "notes" })];
    await openSources(shell, "admin");
    const user = userEvent.setup();

    await pick(user, newFrom(HANDLE), PROPOSING);
    await shows(shell, PROPOSING);
    await pick(user, newFrom(HANDLE), OFF_UNTIL);
    await shows(shell, "off until you turn them on");
    await pick(user, newFrom(HANDLE), "Auto-update");
    await shows(shell, "Auto-update");

    expect(settingsSent(shell)).toEqual([
      sent({ set: "agents_propose", agentsPropose: true }),
      sent({ set: "on", on: false }),
      sent({ set: "agents_propose", agentsPropose: false }),
      sent({ set: "on", on: true }),
    ]);
    const [first, second, third, fourth] = pressesSent(shell);
    expect(fourth).toBe(third);
    expect(new Set([first, second, third]).size).toBe(3);
    expect(changesAsked(shell).filter((route) => route !== "settings")).toEqual(
      [],
    );
  });

  it("leaves them off where another admin turned them off since the page read them", async () => {
    const shell = shellWith([writableRepository()]);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    // Another admin, which this page has not read yet.
    shell.repositories = [
      { ...writableRepository(), follow: { laterOn: false } },
    ];

    await pick(user, newFrom(HANDLE), PROPOSING);

    await shows(shell, "off until you turn them on");
    expect(settingsSent(shell)).toEqual([
      sent({ set: "agents_propose", agentsPropose: true }),
    ]);
  });
});

describe("SO9 and WG: who gets the skills a followed repository adds later", () => {
  function shellWithBot(): SkillStoreShell {
    const shell = shellWith([writableRepository()]);
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    return shell;
  }

  it("sends the pick, shows it, keeps it while they come in off, and counts for new ones only", async () => {
    const shell = shellWithBot();
    shell.skills = [listedSkill({ skillId: "notes" })];
    await openSources(shell, "admin");
    const user = userEvent.setup();
    expect(reach(HANDLE).textContent).toContain("All of Acme");

    const panel = await openReach(user, HANDLE);
    await user.click(
      within(panel).getByRole("radio", { name: "Only some tasks and bots" }),
    );
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(reach(HANDLE).textContent).toContain("Only Release bot");
      expect(shell.calls.at(-1)?.route).not.toBe("settings");
    });
    expect(settingsSent(shell)).toEqual([
      {
        setting: "later_repository_skills",
        sourceId: "repo-writable",
        to: {
          set: "applies_to",
          appliesTo: {
            kind: "only",
            places: [
              { kind: "bot", taskId: "task-release", chatId: "chat-release" },
            ],
          },
        },
      },
    ]);

    await pick(user, newFrom(HANDLE), OFF_UNTIL);
    await waitFor(() => {
      expect(queryReach(HANDLE)).toBeNull();
    });
    await pick(user, newFrom(HANDLE), "Auto-update");

    await waitFor(() => {
      expect(reach(HANDLE).textContent).toContain("Only Release bot");
    });
    // Picking off and on sent nothing of who gets them.
    expect(
      settingsSent(shell).filter((change) =>
        JSON.stringify(change).includes("applies_to"),
      ),
    ).toHaveLength(1);
    expect(shell.writes()).toEqual([]);
  });

  it("offers the whole team, everyone's Personal too, or only some, keeps Apply off with nothing ticked, and Cancel and Escape send nothing", async () => {
    const shell = shellWithBot();
    await openSources(shell, "admin");
    const user = userEvent.setup();

    const panel = await openReach(user, HANDLE);
    expect(within(panel).getAllByRole("radio")).toHaveLength(3);
    await user.click(
      within(panel).getByRole("radio", { name: "Only some tasks and bots" }),
    );
    const apply = within(panel).getByRole("button", { name: "Apply" });
    expect(apply.hasAttribute("disabled")).toBe(true);
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    expect(apply.hasAttribute("disabled")).toBe(false);

    await user.click(within(panel).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(reach(HANDLE));

    await openReach(user, HANDLE);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(reach(HANDLE));
    expect(settingsSent(shell)).toEqual([]);
  });

  it("offers two in Personal, where there is nobody else's Personal to reach", async () => {
    const shell = shellWithBot();
    mountSkillsPage(shell, "personal", "owner");
    await openPageTab("Sources");
    await screen.findByRole("table", { name: "Sources" });
    const user = userEvent.setup();

    const panel = await openReach(user, HANDLE);

    expect(within(panel).getAllByRole("radio")).toHaveLength(2);
  });
});

describe("SO8: Traycer's later skills", () => {
  it("says whether a new one is on from the start or stays off, and sends what is picked", async () => {
    const shell = shellWith([]);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const cell = () => sourceRow(TRAYCER_SOURCE).textContent;
    expect(cell()).toContain("New skills from Traycer are on from the start");

    await pick(user, NEW_FROM_TRAYCER, "Off until");

    await waitFor(() => {
      expect(cell()).toContain(
        "New skills from Traycer stay off until you turn them on",
      );
    });
    expect(settingsSent(shell)).toEqual([
      { setting: "later_traycer_skills", on: false },
    ]);
    await pick(user, NEW_FROM_TRAYCER, "On from the start");

    await waitFor(() => {
      expect(cell()).toContain("New skills from Traycer are on from the start");
    });
    expect(settingsSent(shell)[1]).toEqual({
      setting: "later_traycer_skills",
      on: true,
    });
  });
});
