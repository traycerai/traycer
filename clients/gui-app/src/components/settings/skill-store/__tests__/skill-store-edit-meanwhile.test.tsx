import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  FILES,
  NOTES,
  atVersion,
  choose,
  openNotes,
  readAgain,
  save,
  shellOfNotes,
  takingSaves,
  textOf,
  typeInto,
  usingTheProposal,
  whyOff,
} from "./skill-edit-test-support";
import {
  chooseSkillMode,
  findNotice,
  unmountSkillsPage,
  whoGetsItButtonName,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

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

describe("editing a skill's text on the page", () => {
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
});
