import "../../../../../__tests__/test-browser-apis";
import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mountTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  NO_MARK,
  OWN_LOOK,
  markCounts,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { useSkillHistoryQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  bySource,
  answered,
  byAgent,
  byBot,
  byBotChat,
  byWorkerOf,
  byPerson,
  diffLines,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
  signInAsPerson,
  spriteIn,
  unmountSkillsPage,
  type ListedSkill,
  type Place,
  type SkillDerivation,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

function skillInUse(
  inUseVersion: string,
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: "v2",
    inUse: {
      version: inUseVersion,
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
    ...fields,
  });
}

async function openHistory(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  await within(dialog).findAllByRole("listitem");
  return dialog;
}

/** The versions History lists, top to bottom, each as its text. */
function entriesOf(dialog: HTMLElement): string[] {
  return within(dialog)
    .getAllByRole("listitem")
    .map((entry) => entry.textContent);
}

describe("what History draws", () => {
  it("lists the shared versions newest first, an accepted change as one entry, a decline not at all, and marks the newest Current", async () => {
    const shell = new SkillStoreShell();
    // v3 is a decline: it left the shared copy as it was, and is now what the shared copy is.
    shell.skills = [skillInUse("v3", { shared: "v3" })];
    shell.histories.set("notes", [
      historyVersion({
        version: "v1",
        by: byPerson("Dana"),
        reason: "First draft",
        at: minutesAgo(5 * 60),
      }),
      historyVersion({
        version: "v2",
        by: byPerson("Dana"),
        reason: "Accepted",
        at: minutesAgo(3 * 60),
        settled: {
          took: "request",
          by: byBot("Scribe"),
          reason: "Tightened the steps.",
        },
      }),
      historyVersion({
        version: "v3",
        by: byPerson("Dana"),
        reason: "Declined",
        at: minutesAgo(60),
        settled: { took: "nothing" },
      }),
    ]);
    for (const version of ["v1", "v2", "v3"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const entries = entriesOf(dialog);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toContain("Scribe");
    expect(entries[0]).toContain("Tightened the steps.");
    expect(entries[0]).toContain("Approved by Dana");
    expect(entries[0]).toContain("Current");
    expect(entries[0]).toContain("3h");
    expect(entries[1]).toContain("Dana");
    expect(entries[1]).toContain("First draft");
    expect(entries[0]).not.toContain("Created");
    expect(entries[1]).not.toContain("Current");
    expect(entries[1]).toContain("Created");
    expect(entries[1]).not.toContain("Approved by");
    expect(within(dialog).queryByText("Declined")).toBeNull();
  });

  it("puts this environment's own version on top when it is the one in use and is not shared", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("own", { shared: "v2" })];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
      historyVersion({
        version: "own",
        reason: "Made on this team's computers",
        shared: false,
        by: byBot("Scribe"),
      }),
    ]);
    for (const version of ["v1", "v2", "own"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const entries = entriesOf(dialog);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toContain("Made on this team's computers");
    expect(entries[0]).toContain("Current");
    expect(entries[1]).toContain("Second draft");
    expect(entries[1]).not.toContain("Current");
  });

  it("shows nothing as Current beside a version that is not the newest drawn", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v2", {})];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    for (const version of ["v1", "v2"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    expect(within(dialog).getAllByText("Current")).toHaveLength(1);
  });
});

/**
 * The button of a file a version added, changed or deleted: Git's mark, read
 * by its word, then the path. The two are spaced only by layout.
 */
function markedFile(
  mark: "Added" | "Modified" | "Deleted",
  path: string,
): RegExp {
  return new RegExp(`^${mark}\\s*${path.replaceAll(".", "\\.")}$`);
}

function entryNamed(dialog: HTMLElement, reason: string): HTMLElement {
  const entry = within(dialog)
    .getAllByRole("listitem")
    .find((item) => item.textContent.includes(reason));
  if (entry === undefined) throw new Error(`no History entry for ${reason}`);
  return entry;
}

describe("who made each entry", () => {
  function shellWithEntriesBy(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v7", { shared: "v7" })];
    shell.histories.set("notes", [
      historyVersion({
        version: "v1",
        reason: "A person's draft",
        by: byPerson("Dana"),
        at: minutesAgo(50 * 60),
      }),
      historyVersion({
        version: "v2",
        reason: "The repository's text",
        by: bySource("acme/skills"),
        at: minutesAgo(40 * 60),
      }),
      historyVersion({
        version: "v3",
        reason: "A worker's save",
        by: byWorkerOf(byBotChat("chat-release", "Release bot", OWN_LOOK), {}),
        at: minutesAgo(5),
      }),
      historyVersion({
        version: "v4",
        reason: "A save the viewer cannot trace",
        by: byAgent({ name: null, botName: null }),
        at: minutesAgo(3 * 60),
      }),
      historyVersion({
        version: "v5",
        reason: "A save before agents were recorded",
        by: byBot("Scribe"),
        at: minutesAgo(60),
      }),
      historyVersion({
        version: "v6",
        reason: "A styled bot's save",
        by: byBotChat("chat-styled", "Styled bot", OWN_LOOK),
        at: minutesAgo(30),
      }),
      // As is an older save whose bot was never recorded.
      historyVersion({
        version: "v7",
        reason: "A save by a worker with no known bot",
        by: byAgent({
          botChatId: null,
          botName: null,
          taskName: "Release 2.1",
        }),
        at: minutesAgo(20),
      }),
    ]);
    for (const version of ["v1", "v2", "v3", "v4", "v5", "v6", "v7"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    return shell;
  }

  it("starts each entry with the picture and name of who made it: a bot's mascot for its own and its worker's, the task's sign where no bot is known, a person's initials, the Git mark for a repository, and the bot mark for a bot with no chat to draw", async () => {
    mountSkillsPage(shellWithEntriesBy(), "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const styled = entryNamed(dialog, "A styled bot's save");
    expect(spriteIn(styled, "chat-styled")).toBe(
      mascotMarkup("chat-styled", OWN_LOOK, "xs"),
    );
    const worker = entryNamed(dialog, "A worker's save");
    expect(within(worker).getByText("Release bot")).toBeTruthy();
    expect(worker.textContent).toContain("5m");
    expect(spriteIn(worker, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, "xs"),
    );
    const loose = entryNamed(dialog, "A save by a worker with no known bot");
    expect(within(loose).getByText("Release 2.1")).toBeTruthy();
    expect(loose.querySelector("svg.lucide-layers")).not.toBeNull();
    expect(markCounts(loose)).toEqual(NO_MARK);
    const unopenable = entryNamed(dialog, "A save the viewer cannot trace");
    expect(within(unopenable).getByText("A bot")).toBeTruthy();
    expect(unopenable.querySelector("svg.lucide-bot")).not.toBeNull();
    expect(markCounts(unopenable)).toEqual(NO_MARK);
    const older = entryNamed(dialog, "A save before agents were recorded");
    expect(within(older).getByText("Scribe")).toBeTruthy();
    expect(older.querySelector("svg.lucide-bot")).not.toBeNull();
    const person = entryNamed(dialog, "A person's draft");
    expect(within(person).getByText("Dana")).toBeTruthy();
    expect(within(person).getByTestId("person-avatar").textContent).toBe("D");
    const repository = entryNamed(dialog, "The repository's text");
    expect(within(repository).getByText("acme/skills")).toBeTruthy();
    expect(repository.querySelector("svg.lucide-git-branch")).not.toBeNull();
    expect(within(repository).queryByTestId("person-avatar")).toBeNull();
    for (const notAnAgent of [person, repository]) {
      expect(markCounts(notAnAgent)).toEqual(NO_MARK);
      expect(notAnAgent.querySelector("svg.lucide-bot")).toBeNull();
    }
  });

  it("offers Open in chat on an entry saved by an agent the viewer can open, and on no other", async () => {
    mountSkillsPage(shellWithEntriesBy(), "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    expect(
      within(dialog).getAllByRole("button", { name: "Open in chat" }),
    ).toHaveLength(2);
    for (const reason of [
      "A worker's save",
      "A save by a worker with no known bot",
    ])
      expect(
        within(entryNamed(dialog, reason)).getByRole("button", {
          name: "Open in chat",
        }),
      ).toBeTruthy();
  });

  it("says Approved by the admin on a worker's change they accepted, beside its bot's name and mascot", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v2", { shared: "v2" })];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({
        version: "v2",
        by: byPerson("Dana"),
        reason: "Accepted",
        settled: {
          took: "request",
          by: byAgent({ name: "Reword steps" }),
          reason: "Tightened the steps.",
        },
      }),
    ]);
    for (const version of ["v1", "v2"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const accepted = entryNamed(dialog, "Tightened the steps.");
    expect(within(accepted).getByText("Scribe")).toBeTruthy();
    expect(spriteIn(accepted, "chat-scribe")).toBe(
      mascotMarkup("chat-scribe", null, "xs"),
    );
    expect(accepted.textContent).toContain("Approved by Dana");
    expect(
      within(accepted).getByRole("button", { name: "Open in chat" }),
    ).toBeTruthy();
  });
});

describe("what a copied skill's first entry says", () => {
  function copyShell(derivedFrom: SkillDerivation): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v2", { shared: "v2" })];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "Copied" }),
      historyVersion({ version: "v2", reason: "Reworded" }),
    ]);
    for (const version of ["v1", "v2"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    shell.derivations.set("notes", derivedFrom);
    return shell;
  }

  it.each<{ readonly derivedFrom: SkillDerivation; readonly line: string }>([
    {
      derivedFrom: {
        kind: "skill",
        skillId: "base",
        version: "base-v3",
        name: "base-skill",
      },
      line: "Derived from base-skill",
    },
    {
      derivedFrom: { kind: "traycer_skill", name: "traycer-review" },
      line: "Derived from traycer-review",
    },
  ])(
    "gives the oldest entry, and only it, a second line: $line",
    async ({ derivedFrom, line }) => {
      mountSkillsPage(copyShell(derivedFrom), "team", "admin");
      const user = userEvent.setup();

      const dialog = await openHistory(user);

      expect(entryNamed(dialog, "Copied").textContent).toContain(line);
      expect(entryNamed(dialog, "Copied").textContent).toContain("Created");
      expect(entryNamed(dialog, "Reworded").textContent).not.toContain(
        "Derived from",
      );
    },
  );

  it("keeps Created and the line on the oldest version when the copy in use here is that one, drawn on top of a newer shared version", async () => {
    const shell = copyShell({
      kind: "skill",
      skillId: "base",
      version: "base-v3",
      name: "base-skill",
    });
    shell.skills = [skillInUse("v1", { shared: "v2" })];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const [onTop, last] = entriesOf(dialog);
    expect(onTop).toContain("Copied");
    expect(onTop).toContain("Current");
    expect(onTop).toContain("Created");
    expect(onTop).toContain("Derived from base-skill");
    expect(last).toContain("Reworded");
    expect(last).not.toContain("Created");
    expect(last).not.toContain("Derived from");
  });

  it("leaves the line out when the source has no name to give", async () => {
    mountSkillsPage(
      copyShell({
        kind: "skill",
        skillId: "gone",
        version: "gone-v1",
        name: null,
      }),
      "team",
      "admin",
    );
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    expect(dialog.textContent).not.toContain("Derived from");
  });
});

describe("what a chosen version shows", () => {
  function twoVersions(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v2", {})];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    return shell;
  }

  it("says a move from the whole environment to Everywhere with the page's reach words", async () => {
    const shell = twoVersions();
    shell.addVersion("v1", { "SKILL.md": "text\n" }, {});
    shell.addVersion(
      "v2",
      { "SKILL.md": "text\n" },
      { places: [{ kind: "all_users" }] },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    expect(
      await within(dialog).findByText(
        "Moves it from All of Acme to Everywhere.",
      ),
    ).toBeTruthy();
  });

  it("leaves the move sentence out when a member's read-back has no place on one side", async () => {
    const shell = twoVersions();
    shell.addVersion("v1", { "SKILL.md": "text\n" }, { places: [] });
    shell.addVersion(
      "v2",
      { "SKILL.md": "text\n" },
      { places: [{ kind: "all_users" }] },
    );
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    expect(await within(dialog).findByText("No file changes.")).toBeTruthy();
    expect(within(dialog).queryByText(/Moves it/)).toBeNull();
  });

  it("shows the first version as everything added, and a later one against the one before it, listing only the files that changed", async () => {
    const shell = twoVersions();
    shell.addVersion(
      "v1",
      { "SKILL.md": "first line\n", "same.txt": "unchanged\n" },
      {},
    );
    shell.addVersion(
      "v2",
      { "SKILL.md": "second line\n", "same.txt": "unchanged\n" },
      {},
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);
    await within(dialog).findByText("Before");
    expect(within(dialog).getByText("This version")).toBeTruthy();
    expect(within(dialog).getByText("SKILL.md")).toBeTruthy();
    expect(within(dialog).queryByText("same.txt")).toBeNull();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["first line"],
        added: ["second line"],
      });
    });

    await user.click(
      within(dialog).getByRole("button", { name: /First draft/ }),
    );

    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: [], added: ["first line"] });
    });
  });

  it("shows SKILL.md whole with its front matter, and a version that changed only the description shows that line changed", async () => {
    const shell = twoVersions();
    const skillMd = (description: string): string =>
      [
        "---",
        "name: notes",
        `description: ${description}`,
        "---",
        "# Writing notes",
        "Short sentences only.",
        "",
      ].join("\n");
    shell.addVersion("v1", { "SKILL.md": skillMd("Takes notes.") }, {});
    shell.addVersion(
      "v2",
      { "SKILL.md": skillMd("Takes notes in meetings.") },
      {},
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await openHistory(user);

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["description: Takes notes."],
        added: ["description: Takes notes in meetings."],
      });
    });
    // The lines the version left alone are drawn too, front matter first.
    const drawn = screen.getByTestId("diff-patch").textContent.split("\n");
    expect(drawn).toContain(" name: notes");
    expect(drawn).toContain(" # Writing notes");
    expect(drawn.indexOf(" name: notes")).toBeLessThan(
      drawn.indexOf(" # Writing notes"),
    );
  });

  it("opens a version that changed only another file on that file, with SKILL.md still offered first, unmarked and whole", async () => {
    const shell = twoVersions();
    shell.addVersion(
      "v1",
      { "SKILL.md": "same line\n", "notes.txt": "old notes\n" },
      {},
    );
    shell.addVersion(
      "v2",
      { "SKILL.md": "same line\n", "notes.txt": "new notes\n" },
      {},
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const otherFile = await within(dialog).findByRole("button", {
      name: markedFile("Modified", "notes.txt"),
    });
    const skillFile = within(dialog).getByRole("button", { name: "SKILL.md" });
    expect(
      skillFile.compareDocumentPosition(otherFile) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(otherFile.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["old notes"],
        added: ["new notes"],
      });
    });

    await user.click(skillFile);

    await waitFor(() => {
      expect(screen.getByTestId("diff-patch").textContent).toContain(
        " same line",
      );
    });
    expect(diffLines()).toEqual({ removed: [], added: [] });
  });

  it("marks a file the version added or deleted, leaves out one it did not touch, and opens on the first that changed", async () => {
    const shell = twoVersions();
    shell.addVersion(
      "v1",
      {
        "SKILL.md": "same line\n",
        "gone.txt": "going\n",
        "kept.txt": "kept\n",
      },
      {},
    );
    shell.addVersion(
      "v2",
      {
        "SKILL.md": "same line\n",
        "fresh.txt": "coming\n",
        "kept.txt": "kept\n",
      },
      {},
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    const added = await within(dialog).findByRole("button", {
      name: markedFile("Added", "fresh.txt"),
    });
    within(dialog).getByRole("button", {
      name: markedFile("Deleted", "gone.txt"),
    });
    expect(
      within(dialog).queryByRole("button", { name: /kept\.txt/ }),
    ).toBeNull();
    expect(added.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: [], added: ["coming"] });
    });
  });

  it("switches between the files a version changed", async () => {
    const shell = twoVersions();
    shell.addVersion(
      "v1",
      { "SKILL.md": "old skill\n", "notes.txt": "old notes\n" },
      {},
    );
    shell.addVersion(
      "v2",
      { "SKILL.md": "new skill\n", "notes.txt": "new notes\n" },
      {},
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);
    const notes = await within(dialog).findByRole("button", {
      name: markedFile("Modified", "notes.txt"),
    });
    expect(
      within(dialog)
        .getByRole("button", { name: markedFile("Modified", "SKILL.md") })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() => {
      expect(diffLines().added).toEqual(["new skill"]);
    });
    await user.click(notes);

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["old notes"],
        added: ["new notes"],
      });
    });
  });

  it("says what a version with no changed file did instead, or that it changed nothing", async () => {
    const shell = twoVersions();
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
      historyVersion({ version: "v3", reason: "Renamed" }),
      historyVersion({ version: "v4", reason: "Moved" }),
      historyVersion({ version: "v5", reason: "Saved again" }),
    ]);
    shell.skills = [skillInUse("v5", { shared: "v5" })];
    const bot: Place = { kind: "bot", chatId: "chat-scribe", name: "Scribe" };
    shell.addVersion("v1", { "SKILL.md": "text\n" }, { name: "notes" });
    shell.addVersion("v2", { "SKILL.md": "text\n" }, { name: "notes" });
    shell.addVersion("v3", { "SKILL.md": "text\n" }, { name: "renamed" });
    shell.addVersion(
      "v4",
      { "SKILL.md": "text\n" },
      { name: "renamed", places: [bot] },
    );
    shell.addVersion(
      "v5",
      { "SKILL.md": "text\n" },
      { name: "renamed", places: [bot] },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openHistory(user);

    await user.click(
      await within(dialog).findByRole("button", { name: /Renamed/ }),
    );
    expect(
      await within(dialog).findByText("Renames it to renamed."),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: /Moved/ }));
    expect(
      await within(dialog).findByText(
        "Moves it from All of Acme to Only Scribe.",
      ),
    ).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", { name: /Saved again/ }),
    );
    expect(await within(dialog).findByText("No changes.")).toBeTruthy();
  });
});

describe("Restore this version", () => {
  it("adds a new version on top with the old content: sends the restore, says Restored, and the page shows the new version as Current", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v2", {})];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    shell.addVersion("v1", { "SKILL.md": "first line\n" }, {});
    shell.addVersion("v2", { "SKILL.md": "second line\n" }, {});
    shell.addVersion("v3", { "SKILL.md": "first line\n" }, {});
    shell.onWrite = () => {
      shell.skills = [skillInUse("v3", { shared: "v3" })];
      shell.histories.set("notes", [
        ...(shell.histories.get("notes") ?? []),
        historyVersion({ version: "v3", reason: "Restored", at: Date.now() }),
      ]);
      return answered({ outcome: "live", skillId: "notes", version: "v3" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openHistory(user);

    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Restore this version",
      }),
    );

    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "v2",
        version: "v1",
        reason: "Restored",
      },
    ]);
    await waitFor(() => {
      const [top, ...rest] = entriesOf(dialog);
      expect(top).toContain("Current");
      expect(top).toContain("Restored");
      expect(rest.join("")).not.toContain("Current");
    });
    expect(entriesOf(dialog)).toHaveLength(3);
  });
});

describe("Restore this version for a member on a supervised skill", () => {
  it("sends the restore, says Sent for approval and not Restored, and leaves the current version as it was", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v2", { reviewer: false, mode: "supervised" })];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    shell.addVersion("v1", { "SKILL.md": "first line\n" }, {});
    shell.addVersion("v2", { "SKILL.md": "second line\n" }, {});
    shell.onWrite = () =>
      answered({ outcome: "waiting", skillId: "notes", version: "w1" });
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openHistory(user);

    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Restore this version",
      }),
    );

    await findNotice("Sent for approval");
    expect(noticeIsShown("Restored")).toBe(false);
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "v2",
        version: "v1",
        reason: "Restored",
      },
    ]);
    expect(entryNamed(dialog, "Second draft").textContent).toContain("Current");
  });
});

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

  it("says what a removal and a restore did in place of a comparison, and offers Restore this version on neither, though an ordinary older version offers it", async () => {
    mountSkillsPage(removedThenRestored(), "team", "admin");
    const user = userEvent.setup();
    const dialog = await openHistory(user);
    const restoreThisVersion = (): HTMLElement | null =>
      within(dialog).queryByRole("button", { name: "Restore this version" });

    await user.click(within(dialog).getByRole("button", { name: /Removed/ }));
    expect(
      await within(dialog).findByText(
        "Removed. Agents stopped using it, and it went under Deleted.",
      ),
    ).toBeTruthy();
    expect(restoreThisVersion()).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: /Restored/ }));
    expect(
      await within(dialog).findByText("Brought back from Deleted."),
    ).toBeTruthy();
    expect(restoreThisVersion()).toBeNull();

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

describe("what the History read keeps of a copy", () => {
  async function readHistoryOf(shell: SkillStoreShell, skillId: string) {
    const harness = mountTeamPage(poolSource("admin"), {});
    signInAsPerson(harness, shell);
    shell.environmentId = ENVIRONMENT_ID;
    const { result } = renderHook(
      () => useSkillHistoryQuery(ENVIRONMENT_ID, skillId),
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    return result.current.data;
  }

  it.each<SkillDerivation>([
    { kind: "skill", skillId: "notes", version: "v2", name: "notes" },
    { kind: "skill", skillId: "gone", version: "v4", name: null },
    { kind: "traycer_skill", name: "traycer-review" },
  ])(
    "carries what a copied skill was drafted from: %j",
    async (derivedFrom) => {
      const shell = new SkillStoreShell();
      shell.histories.set("copy", [historyVersion({ version: "copy-v1" })]);
      shell.derivations.set("copy", derivedFrom);

      const history = await readHistoryOf(shell, "copy");

      expect(history?.derivedFrom).toEqual(derivedFrom);
      expect(history?.versions.map((entry) => entry.version)).toEqual([
        "copy-v1",
      ]);
    },
  );

  it("reads null from a History answer that does not say", async () => {
    const shell = new SkillStoreShell();
    shell.histories.set("notes", [historyVersion({ version: "v1" })]);

    const history = await readHistoryOf(shell, "notes");

    expect(history?.derivedFrom).toBeNull();
  });
});
