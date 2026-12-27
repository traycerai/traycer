import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenLink } from "@/lib/links/open-link";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import {
  chooseSkillMode,
  findListRow,
  findNotice,
  mountSkillsPage,
  unmountSkillsPage,
  type ListedSkill,
} from "./skill-store-test-support";
import {
  FILES,
  NOTES,
  shellOfNotes,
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

/** Not text: no editor can show it. */
const PICTURE = "\u00ff\u00fe";

/** What the store is sent for a skill's files, each path with its bytes read as text. */
function sentFiles(operation: Record<string, unknown>): object {
  const files = operation.files as { path: string; content: string }[];
  return Object.fromEntries(
    files.map(({ path, content }) => [path, atob(content)]),
  );
}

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

describe("editing a skill's text on the page", () => {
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
});
