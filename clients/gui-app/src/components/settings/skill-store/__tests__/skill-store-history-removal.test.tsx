import "../../../../../__tests__/test-browser-apis";
import { waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  entriesOf,
  isAbove,
  markedFile,
  openHistory,
  skillInUse,
} from "./skill-history-test-support";
import {
  SkillStoreShell,
  diffLines,
  findNotice,
  historyVersion,
  minutesAgo,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

describe("a removal and a restore in History", () => {
  /** The skill was removed at v2, brought back at v3 and edited at v4. */
  function removedThenRestored(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v4", { shared: "v4" })];
    shell.histories.set("notes", [
      historyVersion({
        version: "v1",
        reason: "First draft",
        at: minutesAgo(4 * 60),
      }),
      historyVersion({
        version: "v2",
        reason: "Cleaning up",
        gone: true,
        at: minutesAgo(3 * 60),
      }),
      historyVersion({
        version: "v3",
        reason: "Put it back",
        at: minutesAgo(2 * 60),
      }),
      historyVersion({
        version: "v4",
        reason: "Second draft",
        at: minutesAgo(60),
      }),
    ]);
    for (const version of ["v1", "v2", "v3", "v4"])
      shell.addVersion(
        version,
        { "SKILL.md": `# ${version}\n` },
        { name: "notes", gone: version === "v2" },
      );
    return shell;
  }

  it("draws the removal and the restore after it as entries of their own, each saying its reason after what happened, and only the newest Current", async () => {
    mountSkillsPage(removedThenRestored(), "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const [edit, restored, removed, created] = entriesOf(dialog);
    expect(entriesOf(dialog)).toHaveLength(4);
    expect(edit).toContain("Second draft");
    expect(edit).toContain("Current");
    expect(restored).toContain("Restored. Put it back");
    expect(removed).toContain("Removed. Cleaning up");
    expect(created).toContain("First draft");
    expect(created).toContain("Created");
    expect(within(dialog).getAllByText("Current")).toHaveLength(1);
  });

  it("says only Removed or Restored where the saved reason says no more, and lets a reason that begins with the word stand alone", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v7", { shared: "v7" })];
    shell.histories.set(
      "notes",
      [
        { reason: "First draft", gone: false },
        { reason: "Removed", gone: true },
        { reason: "Restored", gone: false },
        { reason: "Stopped following acme/skills.", gone: true },
        { reason: "Put it back", gone: false },
        { reason: "Removed from acme/skills (4f2a9c1)", gone: true },
        { reason: "Restored", gone: false },
      ].map((saved, index) =>
        historyVersion({ version: `v${index + 1}`, ...saved }),
      ),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const newestFirst = [
      "Restored",
      "Removed from acme/skills (4f2a9c1)",
      "Restored. Put it back",
      "Removed. Stopped following acme/skills.",
      "Restored",
      "Removed",
      "First draft",
    ];
    const entries = within(dialog).getAllByRole("listitem");
    expect(entries).toHaveLength(newestFirst.length);
    newestFirst.forEach((line, index) => {
      expect(within(entries[index]).getByText(line)).toBeTruthy();
    });
  });

  const REMOVED_SAID =
    "Removed. Agents stopped using it, and it went under Deleted.";
  const BROUGHT_BACK_SAID = "Brought back from Deleted.";

  /**
   * The skill was saved, removed, brought back as `back` and then edited. A
   * removal's version keeps the files it removed.
   */
  function removedAndBroughtBack(texts: {
    readonly first: string;
    readonly removed: Readonly<Record<string, string>>;
    readonly back: Readonly<Record<string, string>>;
  }): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v5", { shared: "v5" })];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Reworded" }),
      historyVersion({ version: "v3", reason: "Cleaning up", gone: true }),
      historyVersion({ version: "v4", reason: "Put it back" }),
      historyVersion({ version: "v5", reason: "Second draft" }),
    ]);
    shell.addVersion("v1", { "SKILL.md": texts.first }, { name: "notes" });
    shell.addVersion("v2", texts.removed, { name: "notes" });
    shell.addVersion("v3", texts.removed, { name: "notes", gone: true });
    shell.addVersion("v4", texts.back, { name: "notes" });
    shell.addVersion("v5", { "SKILL.md": "latest line\n" }, { name: "notes" });
    return shell;
  }

  async function chooseEntry(
    user: UserEvent,
    dialog: HTMLElement,
    reason: RegExp,
  ): Promise<void> {
    await user.click(within(dialog).getByRole("button", { name: reason }));
  }

  it("shows under Removed the whole text as lost, as it was when it was removed, with no Restore this version", async () => {
    mountSkillsPage(
      removedAndBroughtBack({
        first: "first line\n",
        removed: { "SKILL.md": "reworded line\n" },
        back: { "SKILL.md": "reworded line\n" },
      }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const dialog = await openHistory(user);

    await chooseEntry(user, dialog, /Cleaning up/);

    const said = await within(dialog).findByText(REMOVED_SAID);
    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: ["reworded line"], added: [] });
    });
    expect(isAbove(said, within(dialog).getByTestId("diff-patch"))).toBe(true);
    expect(
      within(dialog).queryByRole("button", { name: "Restore this version" }),
    ).toBeNull();
  });

  it.each([
    { brought: "the text that was removed", back: "reworded line" },
    { brought: "another text", back: "newer line" },
  ])(
    "shows under a restore that brought $brought all of it as gained, and restores that version from there",
    async ({ back }) => {
      const shell = removedAndBroughtBack({
        first: "first line\n",
        removed: { "SKILL.md": "reworded line\n" },
        back: { "SKILL.md": `${back}\n` },
      });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openHistory(user);

      await chooseEntry(user, dialog, /Put it back/);

      const said = await within(dialog).findByText(BROUGHT_BACK_SAID);
      await waitFor(() => {
        expect(diffLines()).toEqual({ removed: [], added: [back] });
      });
      expect(isAbove(said, within(dialog).getByTestId("diff-patch"))).toBe(
        true,
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Restore this version" }),
      );
      await findNotice("Restored");
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "notes",
          base: "v5",
          version: "v4",
          reason: "Restored",
        },
      ]);
    },
  );

  it("chooses a removed or restored skill's files by the comparison's row, SKILL.md first, each marked as lost or gained", async () => {
    const files = {
      "notes.txt": "kept notes\n",
      "logo.bin": "\u0000\u0001",
      "references/guide.md": "a guide\n",
      "SKILL.md": "the steps\n",
    };
    mountSkillsPage(
      removedAndBroughtBack({
        first: "first line\n",
        removed: files,
        back: files,
      }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const dialog = await openHistory(user);
    const file = (mark: "Added" | "Deleted", path: string): HTMLElement =>
      within(dialog).getByRole("button", { name: markedFile(mark, path) });

    await chooseEntry(user, dialog, /Cleaning up/);

    const skillFile = await within(dialog).findByRole("button", {
      name: markedFile("Deleted", "SKILL.md"),
    });
    expect(skillFile.getAttribute("aria-pressed")).toBe("true");
    for (const path of ["logo.bin", "notes.txt", "references/guide.md"])
      expect(isAbove(skillFile, file("Deleted", path))).toBe(true);
    await user.click(file("Deleted", "notes.txt"));
    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: ["kept notes"], added: [] });
    });
    await user.click(file("Deleted", "logo.bin"));
    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();

    await chooseEntry(user, dialog, /Put it back/);

    await within(dialog).findByRole("button", {
      name: markedFile("Added", "SKILL.md"),
    });
    await user.click(file("Added", "references/guide.md"));
    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: [], added: ["a guide"] });
    });
  });

  it.each<{
    readonly what: string;
    readonly fail: (shell: SkillStoreShell) => void;
    readonly mend: (shell: SkillStoreShell) => void;
  }>([
    {
      what: "version",
      fail: (shell) => {
        shell.failingVersions.set("v3", { kind: "no_response" });
      },
      mend: (shell) => {
        shell.failingVersions.delete("v3");
      },
    },
    {
      what: "text",
      fail: (shell) => {
        shell.failing.set("files", { kind: "no_response" });
      },
      mend: (shell) => {
        shell.failing.delete("files");
      },
    },
  ])(
    "says it couldn't read the skill, with Retry, where the $what under Removed cannot be read",
    async ({ fail, mend }) => {
      // The newest entry, open first, does not read the removed text.
      const shell = removedAndBroughtBack({
        first: "first line\n",
        removed: { "SKILL.md": "taken away\n" },
        back: { "SKILL.md": "back again\n" },
      });
      fail(shell);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openHistory(user);

      await chooseEntry(user, dialog, /Cleaning up/);

      expect(
        await within(dialog).findByText("Couldn't read this skill."),
      ).toBeTruthy();
      mend(shell);
      await user.click(within(dialog).getByRole("button", { name: "Retry" }));
      await waitFor(() => {
        expect(diffLines()).toEqual({ removed: ["taken away"], added: [] });
      });
    },
  );
});

describe("a version whose read says it removes the skill", () => {
  it("shows that it removes the skill and offers no Restore this version on it, though History does not mark it removed", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v3", { shared: "v3" })];
    // A History without the removal flag, as an older server answers it.
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Cleaning up" }),
      historyVersion({ version: "v3", reason: "Second draft" }),
    ]);
    shell.addVersion("v1", { "SKILL.md": "first line\n" }, { name: "notes" });
    shell.addVersion(
      "v2",
      { "SKILL.md": "first line\n" },
      { name: "notes", gone: true },
    );
    shell.addVersion("v3", { "SKILL.md": "second line\n" }, { name: "notes" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openHistory(user);

    await user.click(
      await within(dialog).findByRole("button", { name: /Cleaning up/ }),
    );

    expect(await within(dialog).findByText("Removes this skill.")).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Restore this version" }),
    ).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: /First draft/ }),
    );
    expect(
      await within(dialog).findByRole("button", {
        name: "Restore this version",
      }),
    ).toBeTruthy();
  });
});
