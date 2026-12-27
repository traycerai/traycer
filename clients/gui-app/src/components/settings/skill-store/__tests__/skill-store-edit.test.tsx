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
  answered,
  chooseSkillMode,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  openModeSelect,
  turnable,
  unmountSkillsPage,
  waitingChange,
  whoGetsItButtonName,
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

const FILES: Readonly<Record<string, string>> = {
  "SKILL.md":
    "---\nname: notes\ndescription: Keeps notes.\n---\nWrite them down.\n",
  "notes.md": "Short lines.\n",
};

const NOTES = turnable(
  listedSkill({ skillId: "notes", mode: "supervised" }),
  true,
);

function shellOfNotes(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [NOTES];
  shell.addVersion("notes-v1", FILES, { name: "notes" });
  return shell;
}

/** `NOTES` with another version in use and shared. */
function atVersion(version: string): ListedSkill {
  if (NOTES.inUse === null) throw new Error("notes has a copy");
  return { ...NOTES, shared: version, inUse: { ...NOTES.inUse, version } };
}

/** The page reads its lists again, as it does when the window comes to the front. */
function readAgain(): void {
  fireEvent(window, new Event("focus"));
}

async function openNotes(
  shell: SkillStoreShell,
  user: UserEvent,
): Promise<HTMLElement> {
  mountSkillsPage(shell, "team", "admin");
  await user.click(await findListRow("notes"));
  return screen.findByRole("dialog", { name: "notes" });
}

function textOf(dialog: HTMLElement, path: string): HTMLTextAreaElement {
  return within(dialog).getByRole<HTMLTextAreaElement>("textbox", {
    name: `Text of ${path}`,
  });
}

function choose(
  user: UserEvent,
  dialog: HTMLElement,
  path: string,
): Promise<void> {
  return user.click(within(dialog).getByRole("button", { name: path }));
}

/** Opens `path` for editing and types `more` at its end. */
async function typeInto(
  user: UserEvent,
  dialog: HTMLElement,
  path: string,
  more: string,
): Promise<HTMLTextAreaElement> {
  await choose(user, dialog, path);
  await user.click(await within(dialog).findByRole("button", { name: "Edit" }));
  const box = textOf(dialog, path);
  await user.type(box, more);
  return box;
}

function save(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: /^Save/ });
}

/** Why Save is off; null while it is not. */
function whyOff(dialog: HTMLElement): string | null {
  return save(dialog).getAttribute("aria-description");
}

describe("text typed into a skill stays", () => {
  it("in its window when somebody deletes the skill, with nothing left to set and Save off", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    const controls = () => [
      within(dialog).queryByRole("switch"),
      within(dialog).queryByRole("button", { name: "Delete notes" }),
      within(dialog).queryByRole("combobox"),
      within(dialog).queryByRole("button", { name: whoGetsItButtonName() }),
    ];
    expect(controls()).not.toContain(null);
    await typeInto(user, dialog, "notes.md", "Date them.");

    shell.skills = [];
    readAgain();

    expect(
      await within(dialog).findByText(
        "This skill was deleted. Copy what you typed before you close this.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "notes" })).toBe(dialog);
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");
    expect(controls()).toEqual([null, null, null, null]);
    expect(whyOff(dialog)).toBe("This skill was deleted.");
    await user.click(save(dialog));
    expect(shell.writes()).toEqual([]);
  });

  it("and with nothing typed the window of a deleted skill closes", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await user.click(
      await within(dialog).findByRole("button", { name: "Edit" }),
    );

    shell.skills = [];
    readAgain();

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("in its file when another version no longer has that file, with Save off", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");

    shell.addVersion("notes-v2", { "SKILL.md": FILES["SKILL.md"] }, {});
    shell.skills = [atVersion("notes-v2")];
    readAgain();

    await waitFor(() => {
      expect(whyOff(dialog)).toBe("notes.md was deleted from this skill.");
    });
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");
    expect(
      within(dialog).getByRole("button", { name: "notes.md" }),
    ).toBeTruthy();
  });

  it("and the other files can be saved once the one that is gone is cancelled", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "SKILL.md", "Keep them.");
    await typeInto(user, dialog, "notes.md", "Date them.");

    shell.addVersion("notes-v2", { "SKILL.md": FILES["SKILL.md"] }, {});
    shell.skills = [atVersion("notes-v2")];
    readAgain();
    await waitFor(() => {
      expect(whyOff(dialog)).toBe(
        "notes.md was deleted from this skill. Cancel it to save the others.",
      );
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await choose(user, dialog, "SKILL.md");
    expect(whyOff(dialog)).toBeNull();
    await user.click(save(dialog));

    await waitFor(() => {
      expect(shell.writes()).toMatchObject([
        { kind: "edit", base: "notes-v2", files: [{ path: "SKILL.md" }] },
      ]);
    });
  });

  it("in the same box, which keeps the keyboard, while another version is read", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    const box = await typeInto(user, dialog, "SKILL.md", "Keep them.");
    const release = shell.holdVersion("notes-v2");

    shell.addVersion("notes-v2", FILES, {});
    shell.skills = [atVersion("notes-v2")];
    readAgain();
    await waitFor(() => {
      expect(
        shell.callsTo("version").map(({ body }) => body.version),
      ).toContain("notes-v2");
    });

    expect(textOf(dialog, "SKILL.md")).toBe(box);
    expect(document.activeElement).toBe(box);
    release();
    await within(dialog).findByText(
      "This skill was edited meanwhile. Saving replaces that.",
    );
    expect(textOf(dialog, "SKILL.md")).toBe(box);
    expect(document.activeElement).toBe(box);
  });

  it("when the person is an admin no more, with Save off", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");

    shell.reviewer = false;
    shell.skills = [{ ...NOTES, reviewer: false }];
    readAgain();

    await waitFor(() => {
      expect(whyOff(dialog)).toBe("Only admins change this.");
    });
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");
    await user.click(save(dialog));
    expect(shell.writes()).toEqual([]);
  });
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

  /** The store takes a save as the next version, `notes-v2`. */
  function takingSaves(shell: SkillStoreShell): SkillStoreShell {
    shell.onWrite = () => {
      shell.addVersion("notes-v2", FILES, {});
      shell.skills = [atVersion("notes-v2")];
      return answered({
        outcome: "live",
        skillId: "notes",
        version: "notes-v2",
      });
    };
    return shell;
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

  const PROPOSAL = waitingChange({ version: "notes-w1", name: "notes" });

  /** On Self-evolving, where agents here use the change that waits for the other places. */
  function usingTheProposal(): ListedSkill {
    if (NOTES.inUse === null) throw new Error("notes has a copy");
    return {
      ...NOTES,
      mode: "self_evolving",
      inUse: { ...NOTES.inUse, version: "notes-w1" },
      waiting: [PROPOSAL],
    };
  }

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

  it("keeps what was typed when agents here begin to use such a change, with Save off", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");

    shell.addVersion("notes-w1", FILES, { name: "notes" });
    shell.skills = [usingTheProposal()];
    readAgain();

    await waitFor(() => {
      expect(whyOff(dialog)).toBe("Decide on what waits first.");
    });
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");
    await user.click(save(dialog));
    expect(shell.writes()).toEqual([]);
  });

  it("has Save off while another write on the skill is on its way", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");
    expect(save(dialog).getAttribute("aria-disabled")).toBeNull();
    const release = shell.hold("write");

    chooseSkillMode(dialog, "frozen");
    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

    expect(save(dialog).getAttribute("aria-disabled")).toBe("true");
    await user.click(save(dialog));
    expect(shell.callsTo("write")).toHaveLength(1);
    release();
  });

  it("keeps the text of a skill that is frozen meanwhile, with Save off", async () => {
    const shell = shellOfNotes();
    const user = userEvent.setup();
    const dialog = await openNotes(shell, user);
    await typeInto(user, dialog, "notes.md", "Date them.");

    shell.skills = [{ ...NOTES, mode: "frozen" }];
    readAgain();

    await waitFor(() => {
      expect(whyOff(dialog)).toBe("Frozen. Change the mode to save it.");
    });
    expect(textOf(dialog, "notes.md").value).toContain("Date them.");
    await user.click(save(dialog));
    expect(shell.writes()).toEqual([]);
  });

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
