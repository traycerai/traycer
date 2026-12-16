import "../../../../../__tests__/test-browser-apis";
import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mountTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useSkillHistoryQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  answered,
  byBot,
  byPerson,
  diffLines,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  signInAsPerson,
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
      usedInstead: null,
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
    expect(entries[1]).not.toContain("Current");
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
    await within(dialog).findByRole("button", { name: "notes.txt" });
    await waitFor(() => {
      expect(diffLines().added).toEqual(["new skill"]);
    });
    await user.click(within(dialog).getByRole("button", { name: "notes.txt" }));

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
      await within(dialog).findByText("Moves it from Team to Scribe."),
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

describe("a removal in History", () => {
  it("shows that the version removes the skill, and offers no Restore this version", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillInUse("v3", { shared: "v3" })];
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Removed" }),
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
      await within(dialog).findByRole("button", { name: /Removed/ }),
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
    { kind: "built_in", name: "traycer-review", release: "app-v1" },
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
