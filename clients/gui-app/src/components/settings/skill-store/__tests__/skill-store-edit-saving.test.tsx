import "../../../../../__tests__/test-browser-apis";
import { fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  FILES,
  NOTES,
  openNotes,
  save,
  shellOfNotes,
  takingSaves,
  textOf,
  typeInto,
  whyOff,
} from "./skill-edit-test-support";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import {
  findNotice,
  listedSkill,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

describe("editing a skill's text on the page", () => {
  it("cannot save a file that was emptied", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    const box = await typeInto(user, dialog, "notes.md", "Date them.");

    await user.clear(box);

    expect(whyOff(dialog)).toBe("A file can't be empty.");
    await user.click(save(dialog));
    expect(shell.writes()).toEqual([]);
  });

  /** `SKILL.md` with another name in it. */
  function named(name: string): string {
    return FILES["SKILL.md"].replace("name: notes", `name: ${name}`);
  }

  it.each(["notes", '"notes"'])(
    "saves a body edit when the name %s has a trailing YAML comment",
    async (name) => {
      const shell = takingSaves(shellOfNotes());
      const text = named(`${name} # keep this name`);
      shell.addVersion(
        "notes-v1",
        { ...FILES, "SKILL.md": text },
        { name: "notes" },
      );
      const user = userEvent.setup();
      const dialog = await openNotes(shell, user);
      await typeInto(user, dialog, "SKILL.md", "More.");

      expect(whyOff(dialog)).toBeNull();
      await user.click(save(dialog));
      await findNotice("Saved");
      expect(shell.writes()).toMatchObject([
        { kind: "edit", base: "notes-v1" },
      ]);
    },
  );

  it.each([
    {
      name: "deploy",
      whose: "another skill has",
      why: "This name is in use. Rename it in the file.",
    },
    {
      name: "traycer-notes",
      whose: "is Traycer's",
      why: "Names that start with traycer- are Traycer's. Rename it in the file.",
    },
    {
      name: "My Notes",
      whose: "no skill can have",
      why: `The name "My Notes" can't be used. Use lowercase letters, numbers and hyphens, as in my-notes.`,
    },
  ])(
    "cannot save a name that $whose, says so over the text and keeps it, and can once the skill has its own again",
    async ({ name, why }) => {
      const shell = takingSaves(shellOfNotes());
      shell.skills = [NOTES, listedSkill({ skillId: "deploy" })];
      const user = userEvent.setup();
      const dialog = await openNotes(shell, user);
      const box = await typeInto(user, dialog, "SKILL.md", "Keep them.");
      expect(whyOff(dialog)).toBeNull();

      fireEvent.change(box, { target: { value: named(name) } });

      const line = within(dialog).getByText(why);
      expect(line.compareDocumentPosition(box)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(whyOff(dialog)).toBe(why);
      await user.click(save(dialog));
      expect(shell.writes()).toEqual([]);
      expect(textOf(dialog, "SKILL.md").value).toBe(named(name));

      fireEvent.change(box, { target: { value: `${named("notes")}More.` } });

      expect(within(dialog).queryByText(why)).toBeNull();
      await user.click(save(dialog));
      await findNotice("Saved");
      expect(shell.writes()).toHaveLength(1);
    },
  );

  it.each([
    {
      mode: "auto_update",
      notice: "Saved. Updates from acme/skills now wait for approval.",
    },
    { mode: "supervised", notice: "Saved" },
  ] as const)(
    "says of an import saved on $mode: $notice",
    async ({ mode, notice }) => {
      const shell = shellOfNotes();
      shell.skills = [
        importedSkill({
          skillId: "notes",
          name: "notes",
          version: "notes-v1",
          mode,
          customized: false,
          source: branchSkillSource("notes-v1"),
          waiting: [],
        }),
      ];
      const user = userEvent.setup();
      const dialog = await openNotes(shell, user);
      await typeInto(user, dialog, "notes.md", "Date them.");

      await user.click(save(dialog));

      const said = await findNotice(notice);
      expect(said.textContent).toBe(notice);
    },
  );

  it("sends nothing for a SKILL.md with no name and description, and says what it needs", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    const box = await typeInto(user, dialog, "SKILL.md", "Keep them.");
    await user.clear(box);
    await user.type(box, "Just words.");

    await user.click(save(dialog));

    await waitFor(() => {
      expect(
        document.querySelector("[data-sonner-toast]")?.textContent,
      ).toContain("name and a description");
    });
    expect(shell.writes()).toEqual([]);
    expect(textOf(dialog, "SKILL.md").value).toBe("Just words.");
  });
});
