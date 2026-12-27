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
import { pickOnly } from "./add-skill-test-support";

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
      expect(options.map((option) => option.off)).toEqual([
        false,
        !mayPropose,
      ]);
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

      const route = way === "Follow" ? "repository/follow" : "repository/import";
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
    readonly newSkillsMode: "supervised" | "self_evolving";
    readonly words: RegExp;
    readonly waits: boolean;
  }>([
    { newSkillsMode: "supervised", words: /^Ask to add 1$/, waits: true },
    { newSkillsMode: "self_evolving", words: /^Import 1$/, waits: false },
  ])(
    "has a member press $words where new skills start $newSkillsMode, with no Follow and no mode",
    async ({ newSkillsMode, words, waits }) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      shell.reviewer = false;
      shell.newSkillsMode = newSkillsMode;
      shell.onRepositoryImport = () =>
        answered({
          outcome: "imported",
          skills: [
            {
              skillId: "imp",
              name: "deploy",
              version: "imp-v1",
              status: waits ? "waiting" : "live",
            },
          ],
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
      await user.click(
        within(dialog).getByRole("checkbox", { name: "deploy" }),
      );
      expect(
        within(dialog).queryByText(/once an admin approves/) !== null,
      ).toBe(waits);
      expect(
        within(dialog).getByRole("button", { name: words }),
      ).toBeTruthy();

      await user.click(importButton(dialog));

      await findNotice(waits ? "Sent for approval" : "Added 1 skill.");
      expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
        mode: newSkillsMode,
      });
    },
  );
});
