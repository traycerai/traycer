import "../../../../../__tests__/test-browser-apis";
import { waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  SkillStoreShell,
  answered,
  botRow,
  environmentRow,
  findNotice,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";
import {
  WHO_GETS_THEM,
  checked,
  choice,
  chooseIn,
  findAcmeSkills,
  followButton,
  importButton,
  laterOf,
  modeOf,
  optionsOfField,
  scanned,
  shellFinding,
} from "./follow-repository-test-support";
import {
  BRANCH_SCAN_SOURCE,
  PINNED_SCAN_SOURCE,
  openAddSkillDialog,
  submitRepoInput,
} from "./skill-repository-import-test-support";
import {
  onceApproved,
  pickEveryone,
  pickOnly,
  usedHereFirst,
} from "./add-skill-test-support";

afterEach(unmountSkillsPage);

const PLACES = [
  environmentRow(ACME_PLACE),
  botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
];

const ONLY_THE_BOT = {
  kind: "only",
  places: [{ kind: "bot", taskId: "task-release", chatId: "chat-release" }],
};

describe("AD10: the mode, one for all of them", () => {
  it.each([{ mayPropose: true }, { mayPropose: false }])(
    "offers a follow Auto-update or agents proposing, never Frozen, and proposing only where Traycer can: $mayPropose",
    async ({ mayPropose }) => {
      mountSkillsPage(
        shellFinding([scanned("deploy", {})], mayPropose),
        "team",
        "admin",
      );
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);
      expect(modeOf(dialog).textContent).toBe("Auto-update");

      const options = await optionsOfField(user, modeOf(dialog));

      expect(options.map((option) => option.words)).toEqual([
        expect.stringMatching(/^Auto-update(?!, agents)/),
        expect.stringMatching(/^Auto-update, agents open PRs/),
      ]);
      expect(options.map((option) => option.off)).toEqual([false, !mayPropose]);
      // Off, it says why and of which repository.
      expect(options[1].words.includes("acme/skills")).toBe(!mayPropose);
    },
  );

  it.each([
    { picked: "Auto-update", agentsPropose: false },
    { picked: "Auto-update, agents open PRs", agentsPropose: true },
  ])(
    "follows with $picked for all of them",
    async ({ picked, agentsPropose }) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);

      if (agentsPropose) await chooseIn(user, modeOf(dialog), picked);
      await user.click(followButton(dialog));

      await findNotice("Following acme/skills. Its skills arrive in a minute.");
      expect(shell.callsTo("repository/follow")[0]?.body).toMatchObject({
        agentsPropose,
      });
    },
  );

  it("offers an import every mode, starting on Supervised, and sends the one picked", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(choice(dialog, "Import"));
    expect(modeOf(dialog).textContent).toBe("Supervised");
    // Nothing comes later to an import.
    expect(
      within(dialog).queryByRole("combobox", { name: "Skills added later" }),
    ).toBeNull();

    const options = await optionsOfField(user, modeOf(dialog));
    expect(options.map((option) => option.words)).toEqual([
      expect.stringMatching(/^Auto-update/),
      expect.stringMatching(/^Supervised/),
      expect.stringMatching(/^Self-evolving/),
      expect.stringMatching(/^Frozen/),
    ]);
    await chooseIn(user, modeOf(dialog), "Self-evolving");
    await user.click(within(dialog).getByRole("checkbox", { name: "deploy" }));
    await user.click(importButton(dialog));

    await waitFor(() => {
      expect(shell.callsTo("repository/import")).toHaveLength(1);
    });
    expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
      skillNames: ["deploy"],
      mode: "self_evolving",
    });
  });
});

describe("AD10: who gets them, one for all", () => {
  it.each(["Follow", "Import"] as const)(
    "sends the tasks and bots picked with %s",
    async (way) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      shell.places = PLACES;
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);
      await user.click(choice(dialog, way));

      await pickOnly(user, dialog, WHO_GETS_THEM, ["Release bot"]);
      expect(
        within(dialog).getByRole("button", {
          name: `${WHO_GETS_THEM} Only Release bot`,
        }),
      ).toBeTruthy();
      if (way === "Import")
        await user.click(
          within(dialog).getByRole("checkbox", { name: "deploy" }),
        );
      await user.click(
        way === "Follow" ? followButton(dialog) : importButton(dialog),
      );

      const route =
        way === "Follow" ? "repository/follow" : "repository/import";
      await waitFor(() => {
        expect(shell.callsTo(route)).toHaveLength(1);
      });
      expect(shell.callsTo(route)[0]?.body).toMatchObject({
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        appliesTo: ONLY_THE_BOT,
      });
    },
  );

  it("keeps the field for later skills off the window of an import, and where it was on Follow", async () => {
    mountSkillsPage(
      shellFinding([scanned("deploy", {})], true),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await chooseIn(user, laterOf(dialog), "Off until");

    await user.click(choice(dialog, "Import"));
    expect(
      within(dialog).queryByRole("combobox", { name: "Skills added later" }),
    ).toBeNull();
    await user.click(choice(dialog, "Follow"));

    expect(laterOf(dialog).textContent).toBe("Off until you turn them on");
  });
});

describe("AD13: a member importing", () => {
  it.each<{
    readonly when: string;
    readonly newSkillsMode: "supervised" | "self_evolving";
    readonly everyone: boolean;
    readonly names: readonly string[];
    readonly words: RegExp;
    readonly line: string | null;
    readonly status: "waiting" | "live";
    readonly notice: string;
  }>([
    {
      when: "new skills start Supervised",
      newSkillsMode: "supervised",
      everyone: false,
      names: ["deploy"],
      words: /^Ask to add 1$/,
      line: onceApproved("them"),
      status: "waiting",
      notice: "Sent for approval",
    },
    {
      when: "new skills start Self-evolving",
      newSkillsMode: "self_evolving",
      everyone: false,
      names: ["deploy"],
      words: /^Import 1$/,
      line: null,
      status: "live",
      notice: "Added 1 skill.",
    },
    {
      when: "one is also for everyone's Personal",
      newSkillsMode: "self_evolving",
      everyone: true,
      names: ["deploy"],
      words: /^Import 1$/,
      line: usedHereFirst("them"),
      status: "live",
      notice: usedHereFirst("it"),
    },
    {
      when: "two are also for everyone's Personal",
      newSkillsMode: "self_evolving",
      everyone: true,
      names: ["deploy", "rollback"],
      words: /^Import 2$/,
      line: usedHereFirst("them"),
      status: "live",
      notice: usedHereFirst("them"),
    },
  ])(
    "has a member press $words where $when, with no Follow and no mode",
    async (row) => {
      const shell = shellFinding(
        row.names.map((name) => scanned(name, {})),
        true,
      );
      shell.reviewer = false;
      shell.newSkillsMode = row.newSkillsMode;
      shell.onRepositoryImport = () =>
        answered({
          outcome: "imported",
          skills: row.names.map((name) => ({
            skillId: name,
            name,
            version: `${name}-v1`,
            status: row.status,
          })),
          skipped: [],
        });
      mountSkillsPage(shell, "team", "editor");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);

      expect(checked(choice(dialog, "Import"))).toBe(true);
      expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(true);
      expect(
        within(dialog).queryByRole("combobox", { name: "Mode" }),
      ).toBeNull();
      for (const name of row.names)
        await user.click(within(dialog).getByRole("checkbox", { name }));
      if (row.everyone) await pickEveryone(user, dialog, "Who gets them");
      expect(within(dialog).queryByText(/approve/)?.textContent ?? null).toBe(
        row.line,
      );
      expect(
        within(dialog).getByRole("button", { name: row.words }),
      ).toBeTruthy();

      await user.click(importButton(dialog));

      expect(await findNotice(row.notice)).toBeTruthy();
      expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
        mode: row.newSkillsMode,
      });
    },
  );
});

describe("AD13: what a member's import from a tag or a commit asks", () => {
  it.each<{
    readonly who: string;
    readonly reviewer: boolean;
    readonly what: string;
    readonly source: typeof PINNED_SCAN_SOURCE | typeof BRANCH_SCAN_SOURCE;
    readonly newSkillsMode: "self_evolving" | "supervised";
    readonly everyone: boolean;
    readonly words: RegExp;
    readonly line: string | null;
    readonly status: "waiting" | "live";
    readonly notice: string;
  }>([
    {
      who: "a member",
      reviewer: false,
      what: "from a tag, for the team",
      source: PINNED_SCAN_SOURCE,
      newSkillsMode: "self_evolving",
      everyone: false,
      words: /^Import 1$/,
      line: null,
      status: "live",
      notice: "Added 1 skill.",
    },
    {
      who: "a member",
      reviewer: false,
      what: "from a tag, for everyone's Personal too",
      source: PINNED_SCAN_SOURCE,
      newSkillsMode: "self_evolving",
      everyone: true,
      words: /^Ask to add 1$/,
      line: onceApproved("them"),
      status: "waiting",
      notice: "Sent for approval",
    },
    {
      who: "a member",
      reviewer: false,
      what: "from a tag, for the team, where new skills start Supervised",
      source: PINNED_SCAN_SOURCE,
      newSkillsMode: "supervised",
      everyone: false,
      words: /^Ask to add 1$/,
      line: onceApproved("them"),
      status: "waiting",
      notice: "Sent for approval",
    },
    {
      who: "a member",
      reviewer: false,
      what: "from a branch, for the team",
      source: BRANCH_SCAN_SOURCE,
      newSkillsMode: "self_evolving",
      everyone: false,
      words: /^Import 1$/,
      line: null,
      status: "live",
      notice: "Added 1 skill.",
    },
    {
      who: "an admin",
      reviewer: true,
      what: "from a tag, for the team",
      source: PINNED_SCAN_SOURCE,
      newSkillsMode: "self_evolving",
      everyone: false,
      words: /^Import 1$/,
      line: null,
      status: "live",
      notice: "Added 1 skill.",
    },
  ])("has $who importing $what press $words, and sends it", async (row) => {
    const shell = new SkillStoreShell();
    shell.reviewer = row.reviewer;
    shell.newSkillsMode = row.newSkillsMode;
    shell.places = PLACES;
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: row.source,
        truncated: false,
        mayPropose: true,
        skills: [scanned("deploy", {})],
      });
    shell.onRepositoryImport = () =>
      answered({
        outcome: "imported",
        skills: [
          {
            skillId: "deploy",
            name: "deploy",
            version: "deploy-v1",
            status: row.status,
          },
        ],
        skipped: [],
      });
    mountSkillsPage(shell, "team", row.reviewer ? "admin" : "editor");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, "acme/skills");
    await user.click(
      await within(dialog).findByRole("checkbox", { name: "deploy" }),
    );
    if (row.everyone) await pickEveryone(user, dialog, "Who gets them");

    expect(within(dialog).queryByText(/approve/)?.textContent ?? null).toBe(
      row.line,
    );
    expect(
      within(dialog).getByRole("button", { name: row.words }),
    ).toBeTruthy();
    await user.click(importButton(dialog));

    expect(await findNotice(row.notice)).toBeTruthy();
    expect(
      shell.callsTo("repository/import").map(({ body }) => body.appliesTo),
    ).toEqual([{ kind: row.everyone ? "all_users" : "environment" }]);
  });
});
