import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenLink } from "@/lib/links/open-link";
import {
  unmountSkillsPage,
  whoGetsItButtonName,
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
