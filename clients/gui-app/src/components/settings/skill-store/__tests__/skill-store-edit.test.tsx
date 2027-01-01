import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenLink } from "@/lib/links/open-link";
import {
  FILES,
  NOTES,
  PROPOSAL,
  choose,
  openNotes,
  save,
  shellOfNotes,
  takingSaves,
  textOf,
  typeInto,
  usingTheProposal,
} from "./skill-edit-test-support";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import {
  binOf,
  SkillStoreShell,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  openModeSelect,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";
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

/** Not text: no editor can show it. */
const PICTURE = "\u00ff\u00fe";

describe("editing a skill's text on the page", () => {
  /** What the store is sent for a skill's files, each path with its bytes read as text. */
  function sentFiles(operation: Record<string, unknown>): object {
    const files = operation.files as { path: string; content: string }[];
    return Object.fromEntries(
      files.map(({ path, content }) => [path, atob(content)]),
    );
  }

  function editIn(dialog: HTMLElement): HTMLElement | null {
    return within(dialog).queryByRole("button", { name: "Edit" });
  }

  it.each<{
    readonly whom: string;
    readonly role: "admin" | "editor";
    readonly skill: ListedSkill;
    readonly edits: boolean;
  }>([
    {
      whom: "an admin, on a skill made here",
      role: "admin",
      skill: NOTES,
      edits: true,
    },
    {
      whom: "an admin, on an imported one",
      role: "admin",
      skill: importedSkill({
        skillId: "notes",
        name: "notes",
        version: "notes-v1",
        mode: "supervised",
        customized: false,
        source: branchSkillSource("notes-v1"),
        waiting: [],
      }),
      edits: true,
    },
    {
      whom: "a member",
      role: "editor",
      skill: { ...NOTES, reviewer: false },
      edits: false,
    },
  ])("is offered or not to $whom", async ({ role, skill, edits }) => {
    const shell = shellOfNotes();
    shell.reviewer = skill.reviewer;
    shell.skills = [skill];
    mountSkillsPage(shell, "team", role);
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    await within(dialog).findByText("Write them down.");

    expect(editIn(dialog) !== null).toBe(edits);
  });

  it("is not offered on a file that is not text", async () => {
    const shell = shellOfNotes();
    shell.addVersion(
      "notes-v1",
      { ...FILES, "logo.bin": PICTURE },
      { name: "notes" },
    );
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await within(dialog).findByText("Write them down.");
    expect(editIn(dialog)).not.toBeNull();

    await choose(user, dialog, "logo.bin");

    await waitFor(() => expect(editIn(dialog)).toBeNull());
  });

  it("saves what was typed in two files as one version with every file, and gives the keyboard back to Edit", async () => {
    const shell = takingSaves(shellOfNotes());
    shell.addVersion(
      "notes-v1",
      { ...FILES, "logo.bin": PICTURE },
      { name: "notes" },
    );
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "SKILL.md", "Keep them.");
    await typeInto(user, dialog, "notes.md", "Date them.");

    await user.click(
      within(dialog).getByRole("button", { name: "Save 2 files" }),
    );

    await findNotice("Saved");
    expect(shell.writes()).toHaveLength(1);
    const [sent] = shell.writes();
    expect(sent).toMatchObject({
      kind: "edit",
      skillId: "notes",
      base: "notes-v1",
      places: null,
    });
    expect(sentFiles(sent)).toEqual({
      "SKILL.md": `${FILES["SKILL.md"]}Keep them.`,
      "notes.md": `${FILES["notes.md"]}Date them.`,
      "logo.bin": PICTURE,
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(editIn(dialog));
    });
  });

  it("takes the keyboard from Edit into the text, and back to Edit on Cancel, which sends nothing", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await choose(user, dialog, "notes.md");

    await user.click(
      await within(dialog).findByRole("button", { name: "Edit" }),
    );
    expect(document.activeElement).toBe(textOf(dialog, "notes.md"));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(document.activeElement).toBe(editIn(dialog));
    });
    expect(shell.writes()).toEqual([]);
  });

  it("is greyed on a Frozen skill, saying what to do", async () => {
    const shell = shellOfNotes();
    shell.skills = [{ ...NOTES, mode: "frozen" }];
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    const edit = await within(dialog).findByRole("button", { name: "Edit" });

    expect(edit.getAttribute("aria-description")).toBe(
      "Frozen. Change the mode to edit it.",
    );
    await user.click(edit);

    expect(within(dialog).queryByRole("textbox")).toBeNull();
  });

  it("is greyed where agents here use a change that nobody decided on, saying to decide first", async () => {
    const shell = shellOfNotes();
    shell.skills = [usingTheProposal()];
    shell.addVersion("notes-w1", FILES, { name: "notes" });
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    const edit = await within(dialog).findByRole("button", { name: "Edit" });

    expect(edit.getAttribute("aria-description")).toBe(
      "Decide on what waits first.",
    );
    await user.click(edit);

    expect(within(dialog).queryByRole("textbox")).toBeNull();
  });

  it("stays open while a change only waits, and saves over the approved text", async () => {
    const shell = takingSaves(shellOfNotes());
    shell.skills = [{ ...NOTES, waiting: [PROPOSAL] }];
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);

    await typeInto(user, dialog, "notes.md", "Date them.");
    await user.click(save(dialog));

    await findNotice("Saved");
    expect(shell.writes()).toMatchObject([{ kind: "edit", base: "notes-v1" }]);
  });

  it("asks about unsaved text before asking to delete the skill", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");

    const pressDelete = async () => {
      await user.click(binOf(dialog, "notes"));
      expect(
        screen.queryByRole("dialog", { name: "Delete notes?" }),
      ).toBeNull();
      return screen.getByRole("dialog", { name: "Discard unsaved changes?" });
    };
    const discard = await pressDelete();
    await user.click(within(discard).getByRole("button", { name: "Cancel" }));
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");
    expect(shell.writes()).toEqual([]);

    const again = await pressDelete();
    await user.click(
      within(again).getByRole("button", { name: "Discard changes" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Delete notes?",
    });
    expect(shell.writes()).toEqual([]);
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await user.click(
      await within(dialog).findByRole("button", { name: "Edit" }),
    );
    expect(textOf(dialog, "notes.md").value).toBe(FILES["notes.md"]);
    expect(shell.writes()).toEqual([]);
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

  const ITS_FILE = "skills/my notes/SKILL.md";
  const ON_THE_FILE =
    "https://github.com/acme/skills/edit/release/next/skills/my%20notes/notes%20%231.md";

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
