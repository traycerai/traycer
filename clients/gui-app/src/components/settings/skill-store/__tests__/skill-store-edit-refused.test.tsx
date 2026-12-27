import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenLink } from "@/lib/links/open-link";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  openModeSelect,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";
import {
  FILES,
  NOTES,
  shellOfNotes,
  atVersion,
  readAgain,
  openNotes,
  textOf,
  choose,
  typeInto,
  save,
  whyOff,
  takingSaves,
  editIn,
  PROPOSAL,
} from "./skill-store-edit-test-support";

const links = vi.hoisted(() => ({
  open: vi.fn<OpenLink>(() => Promise.resolve()),
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => links.open,
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  links.open.mockClear();
});

/** `SKILL.md` with another name in it. */
function named(name: string): string {
  return FILES["SKILL.md"].replace("name: notes", `name: ${name}`);
}

const ITS_FILE = "skills/my notes/SKILL.md";

const ON_THE_FILE =
  "https://github.com/acme/skills/edit/release/next/skills/my%20notes/notes%20%231.md";

describe("editing a skill's text on the page", () => {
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

  it("says that the skill was edited meanwhile, and saves over the new version", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");

    shell.addVersion("notes-v2", FILES, {});
    shell.skills = [atVersion("notes-v2")];
    readAgain();
    await within(dialog).findByText(
      "This skill was edited meanwhile. Saving replaces that.",
    );
    await user.click(save(dialog));

    await waitFor(() => {
      expect(shell.writes()).toMatchObject([
        { kind: "edit", base: "notes-v2" },
      ]);
    });
  });

  it("keeps what was typed through History and another file, and asks before closing it away", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");

    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(within(dialog).getByRole("tab", { name: "Skill" }));
    await choose(user, dialog, "SKILL.md");
    await choose(user, dialog, "notes.md");
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");

    const answer = async (name: string) => {
      await user.click(within(dialog).getByRole("button", { name: "Close" }));
      const question = await screen.findByRole("dialog", {
        name: "Discard unsaved changes?",
      });
      await user.click(within(question).getByRole("button", { name }));
    };
    await answer("Cancel");
    await waitFor(() => {
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    });
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");
    await answer("Discard changes");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shell.writes()).toEqual([]);
  });

  it.each([
    {
      from: "the line over the skill",
      waiting: [PROPOSAL],
      pressReview: (user: UserEvent, dialog: HTMLElement) =>
        user.click(within(dialog).getByRole("button", { name: "Review" })),
      opener: (dialog: HTMLElement) =>
        within(dialog).getByRole("button", { name: "Review" }),
    },
    {
      from: "the mode's list",
      waiting: [PROPOSAL, waitingChange({ version: "notes-w2" })],
      pressReview: (user: UserEvent, dialog: HTMLElement) =>
        user.click(
          within(openModeSelect(dialog)).getByRole("option", {
            name: /Review/,
          }),
        ),
      opener: (dialog: HTMLElement) => within(dialog).getByRole("combobox"),
    },
  ])(
    "asks before a review opened from $from closes it away, and keeps it on Cancel",
    async ({ waiting, pressReview, opener }) => {
      const shell = shellOfNotes();
      const [first, ...others] = waiting;
      shell.skills = [{ ...NOTES, waiting: [first, ...others] }];
      for (const { version } of waiting) shell.addVersion(version, FILES, {});
      const user = userEvent.setup();
      const dialog = await openNotes(shell, user);
      await typeInto(user, dialog, "notes.md", "Date them.");
      const answer = async (name: string) =>
        user.click(
          within(
            await screen.findByRole("dialog", {
              name: "Discard unsaved changes?",
            }),
          ).getByRole("button", { name }),
        );

      await pressReview(user, dialog);
      await answer("Cancel");
      await waitFor(() => {
        expect(screen.getAllByRole("dialog")).toEqual([dialog]);
      });
      expect(textOf(dialog, "notes.md").value).toContain("Date them.");
      await waitFor(() => expect(document.activeElement).toBe(opener(dialog)));

      await pressReview(user, dialog);
      await answer("Discard changes");

      expect(
        await screen.findByRole("button", { name: /^Approve/ }),
      ).toBeTruthy();
      expect(dialog.isConnected).toBe(false);
    },
  );

  it("has Save off while the text that came meanwhile can't be read, with Retry beside why, and saves over it then", async () => {
    const shell = takingSaves(shellOfNotes());
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    const box = await typeInto(user, dialog, "notes.md", "Date them.");
    shell.addVersion("notes-v2", FILES, {});
    shell.failingVersions.set("notes-v2", { kind: "no_response" });
    shell.skills = [atVersion("notes-v2")];

    readAgain();

    await waitFor(() =>
      expect(whyOff(dialog)).toBe("Couldn't read this skill."),
    );
    await user.click(save(dialog));
    expect(shell.writes()).toEqual([]);

    shell.failingVersions.clear();
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    expect(document.activeElement).toBe(box);
    await within(dialog).findByText(
      "This skill was edited meanwhile. Saving replaces that.",
    );
    expect(whyOff(dialog)).toBeNull();
    expect(box.value).toContain("Date them.");
    await user.click(save(dialog));
    await findNotice("Saved");
    expect(shell.writes()).toMatchObject([{ kind: "edit", base: "notes-v2" }]);
  });

  it("closes without asking where nothing was typed", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await user.click(
      await within(dialog).findByRole("button", { name: "Edit" }),
    );

    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each<{
    readonly whom: string;
    readonly role: "admin" | "editor";
    /** The skill's `SKILL.md` in the repository; null where no check has seen it. */
    readonly file: string | null;
    readonly url: string;
  }>([
    { whom: "an admin", role: "admin", file: ITS_FILE, url: ON_THE_FILE },
    { whom: "a member", role: "editor", file: ITS_FILE, url: ON_THE_FILE },
    {
      whom: "an admin, at the repository where no file is known",
      role: "admin",
      file: null,
      url: "https://github.com/acme/skills",
    },
  ])(
    "opens a followed skill's file on GitHub in place of editing it, for $whom",
    async ({ role, file, url }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = role === "admin";
      shell.skills = [
        listedSkill({
          skillId: "notes",
          mode: "auto_update",
          reviewer: role === "admin",
          source: {
            ...branchSkillSource("notes-v1"),
            home: "git",
            ref: "release/next",
            file,
          },
        }),
      ];
      shell.addVersion(
        "notes-v1",
        { ...FILES, "notes #1.md": "Numbered.\n" },
        { name: "notes" },
      );
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      await user.click(await findListRow("notes"));
      const dialog = await screen.findByRole("dialog", { name: "notes" });
      await within(dialog).findByText("Write them down.");
      expect(editIn(dialog)).toBeNull();

      await choose(user, dialog, "notes #1.md");
      await user.click(
        await within(dialog).findByRole("button", { name: "Edit on GitHub" }),
      );

      expect(links.open.mock.calls[0]?.[0]).toBe(url);
    },
  );
});
