import "../../../../../__tests__/test-browser-apis";
import { within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import {
  chooseFolder,
  encoder,
  makeFile,
  nameRefused,
  shownSkill,
  skillMarkdown,
  tooLarge,
} from "./add-skill-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  dropFiles,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

describe("AD1: a skill over 12 MB", () => {
  const MOST = 12_000_000;
  const SKILL_MD = encoder.encode(skillMarkdown("deploy-notes", "Checklist."));

  /** A file that, beside `SKILL.md`, makes a skill of `bytes` bytes. */
  const rest = (bytes: number) => new Uint8Array(bytes - SKILL_MD.length);

  async function openDialog(): Promise<HTMLElement> {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    return openAddSkillDialog(userEvent.setup());
  }

  it.each<{
    readonly given: string;
    readonly name: string;
    readonly give: (dialog: HTMLElement) => void;
  }>([
    {
      given: "a SKILL.md alone",
      name: "SKILL.md",
      give: (dialog) => {
        const text = new Uint8Array(MOST + 1).fill(32);
        text.set(SKILL_MD);
        dropFiles(dialog, [makeFile("SKILL.md", text)]);
      },
    },
    {
      given: "a .zip, by what is in it",
      name: "deploy-notes.zip",
      give: (dialog) => {
        const zipped = zipSync({
          "deploy-notes/SKILL.md": SKILL_MD,
          "deploy-notes/data.bin": rest(MOST + 1),
        });
        // Far less than it holds.
        expect(zipped.length).toBeLessThan(MOST / 100);
        dropFiles(dialog, [makeFile("deploy-notes.zip", zipped)]);
      },
    },
    {
      given: "a folder",
      name: "deploy-notes",
      give: (dialog) => {
        chooseFolder(dialog, [
          { path: "deploy-notes/SKILL.md", bytes: SKILL_MD },
          { path: "deploy-notes/data.bin", bytes: rest(MOST + 1) },
        ]);
      },
    },
  ])(
    "says that $given is too large as it is read, and offers no Add",
    async ({ name, give }) => {
      const dialog = await openDialog();

      give(dialog);

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        tooLarge(name),
      );
      expect(within(dialog).queryByRole("button", { name: "Add" })).toBeNull();
    },
  );

  it("takes one of 12 MB exactly", async () => {
    const dialog = await openDialog();

    chooseFolder(dialog, [
      { path: "deploy-notes/SKILL.md", bytes: SKILL_MD },
      { path: "deploy-notes/data.bin", bytes: rest(MOST) },
    ]);

    expect(await shownSkill(dialog, "deploy-notes")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Add" })).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("says first that a folder is no skill, however large it is", async () => {
    const dialog = await openDialog();

    chooseFolder(dialog, [
      { path: "notes/data.bin", bytes: new Uint8Array(MOST + 1) },
    ]);

    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "notes is not a skill",
    );
  });
});

describe("AD1: a name that no skill can have", () => {
  async function give(skillMd: string): Promise<HTMLElement> {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    const dialog = await openAddSkillDialog(userEvent.setup());
    dropFiles(dialog, [makeFile("SKILL.md", encoder.encode(skillMd))]);
    return dialog;
  }

  it.each([
    { has: "spaces", name: "My New Skill", asIn: "my-new-skill" },
    { has: "capitals", name: "DeployNotes", asIn: "deploynotes" },
    { has: "an underscore", name: "deploy_notes", asIn: "deploy-notes" },
    { has: "nothing a name can keep", name: "!!!", asIn: "plan-a-change" },
  ])(
    "is told of one with $has, with the form it needs, and offers no Add",
    async ({ name, asIn }) => {
      const dialog = await give(skillMarkdown(`"${name}"`, "Checklist."));

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        nameRefused(name, asIn),
      );
      expect(within(dialog).queryByRole("button", { name: "Add" })).toBeNull();
    },
  );

  it("says that both are needed where the description is missing too", async () => {
    const dialog = await give("---\nname: My New Skill\n---\nSteps.\n");

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "SKILL.md is not a skill. It needs a SKILL.md with a name and a description.",
    );
  });
});
