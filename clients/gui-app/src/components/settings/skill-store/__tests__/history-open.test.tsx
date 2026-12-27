import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { RELEASE_BOT } from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  byBotChat,
  byPerson,
  bySource,
  diffLines,
  listedSkill,
  logEntry,
  mountSkillsPage,
  traycerSkill,
  unmountSkillsPage,
  type Author,
  type LogEntry,
} from "./skill-store-test-support";
import {
  clock,
  closeDialog,
  deletion,
  openHistory,
  openRow,
  openerOf,
  partsOf,
  readRow,
  rowSaying,
  rowsOf,
  skillLine,
  textEdit,
  type Happened,
} from "./history-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

const ada = byPerson("Ada");
const scribe = byBotChat("chat-scribe", "Scribe", null);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 12));
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

/** One press by `by`, `minutes` ago, about one skill. */
function press(
  minutes: number,
  by: Author,
  name: string,
  happened: Happened,
): LogEntry {
  return logEntry({
    at: clock().at(minutes),
    by,
    lines: [skillLine(name, happened)],
  });
}

/** A shell that holds a version, with the text of its `SKILL.md`, for each of `texts`. */
function shellWithVersions(
  texts: Readonly<Record<string, string>>,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  for (const [version, text] of Object.entries(texts))
    shell.addVersion(version, { "SKILL.md": `${text}\n` }, {});
  return shell;
}

async function openOn(
  shell: SkillStoreShell,
): Promise<{ user: UserEvent; table: HTMLElement }> {
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  return { user, table: await openHistory(user) };
}

async function expectDiff(
  dialog: HTMLElement,
  headings: readonly [string, string],
  lines: { readonly removed: string[]; readonly added: string[] },
): Promise<void> {
  await waitFor(() => expect(diffLines()).toEqual(lines));
  for (const heading of headings)
    expect(within(dialog).getByText(heading)).toBeTruthy();
}

describe("what a press on a row of History opens", () => {
  it("shows the skill just before a change beside what it made, or beside what was turned down", async () => {
    const shell = shellWithVersions({
      v1: "first steps",
      v2: "the bot's steps",
      v3: "the other wording",
    });
    shell.log = [
      press(5, scribe, "release", textEdit("v1", "v2")),
      press(9, ada, "fresh", {
        kind: "created",
        version: "v1",
        on: true,
        mode: { mode: "supervised" },
        from: null,
      }),
      press(12, ada, "guide", {
        kind: "declined",
        asked: "change",
        askedBy: byPerson("Maya Chen"),
        before: "v1",
        version: "v3",
      }),
    ];
    const { user, table } = await openOn(shell);

    const edited = await openRow(user, rowSaying(table, "Edited"));
    await expectDiff(edited, ["Before", "After"], {
      removed: ["first steps"],
      added: ["the bot's steps"],
    });
    expect(within(edited).getByText("Edited")).toBeTruthy();
    expect(within(edited).getByText("Scribe")).toBeTruthy();
    await closeDialog(user, edited);

    // Nothing was here just before a creation: only what it made.
    const made = await openRow(user, rowSaying(table, "Created"));
    await expectDiff(made, ["Before", "After"], {
      removed: [],
      added: ["first steps"],
    });
    await closeDialog(user, made);

    const declined = await openRow(
      user,
      rowSaying(table, "Change from Maya Chen declined"),
    );
    await expectDiff(declined, ["Before", "Declined"], {
      removed: ["first steps"],
      added: ["the other wording"],
    });
  });

  it("shows a deletion as the skill was and who got it, and a change of who gets it with the old and the new", async () => {
    const shell = new SkillStoreShell();
    shell.addVersion("lived", { "SKILL.md": "the steps\n" }, { name: "gone" });
    shell.addVersion("was", { "SKILL.md": "same steps" }, {});
    shell.addVersion(
      "moved",
      { "SKILL.md": "same steps" },
      { places: [RELEASE_BOT] },
    );
    shell.log = [
      press(2, ada, "gone", deletion("lived", { state: "done" })),
      press(4, ada, "deploys", {
        kind: "changed",
        before: "was",
        version: "moved",
        what: "places",
        places: [RELEASE_BOT],
        restored: false,
      }),
    ];
    const { user, table } = await openOn(shell);

    const gone = await openRow(user, rowSaying(table, "Deleted"));
    expect(await within(gone).findByText("the steps")).toBeTruthy();
    expect(within(gone).getByText("All of Acme")).toBeTruthy();
    expect(within(gone).queryByTestId("diff-patch")).toBeNull();
    await closeDialog(user, gone);

    const moved = await openRow(
      user,
      rowSaying(table, "Who gets it: Release bot"),
    );
    expect(await within(moved).findByText("No file changes.")).toBeTruthy();
    expect(within(moved).getByText("All of Acme")).toBeTruthy();
    expect(within(moved).getByText("Only Release bot")).toBeTruthy();
  });

  it("opens the skill for a turn or a mode, GitHub for a pull request, from its icon or the row, and Sources for a setting, and can't be pressed where nothing is left to open", async () => {
    const shell = shellWithVersions({ v1: "old text", v2: "new text" });
    shell.skills = [
      listedSkill({ skillId: "checks" }),
      listedSkill({ skillId: "synced" }),
    ];
    shell.traycerSkills = [
      traycerSkill({ name: "traycer-notes", off: { by: "Ada", at: 0 } }),
    ];
    const url = "https://github.com/acme/playbook/pull/7";
    shell.log = [
      press(1, ada, "checks", { kind: "turned", on: false }),
      press(2, ada, "vanished", {
        kind: "mode",
        from: { mode: "frozen" },
        to: { mode: "supervised" },
      }),
      logEntry({
        at: clock().at(3),
        by: ada,
        lines: [{ about: "traycer_skill", name: "traycer-notes", on: false }],
      }),
      logEntry({
        at: clock().at(4),
        by: scribe,
        lines: [
          {
            about: "pull_request",
            skillId: null,
            name: "deploys",
            did: "raised",
            repository: "acme/playbook",
            number: 7,
            url,
          },
        ],
      }),
      press(5, bySource("acme/playbook"), "synced", {
        kind: "updated",
        before: "v1",
        version: "v2",
        pullRequest: { number: 7, url },
      }),
      // A removal that was declined left the skill as it was, and it is gone since.
      press(6, ada, "vanished-too", {
        kind: "declined",
        asked: "removal",
        askedBy: scribe,
        before: "v1",
      }),
      logEntry({
        at: clock().at(7),
        by: ada,
        lines: [
          {
            about: "setting",
            change: { setting: "agents_change_skills", on: false },
          },
        ],
      }),
    ];
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const onGitHub = vi.spyOn(harness.runnerHost, "openExternalLink");
    const user = userEvent.setup();
    const table = await openHistory(user);
    const row = (name: string) =>
      rowsOf(table).filter((each) => readRow(each).name === name)[0];

    expect(rowsOf(table).map((each) => openerOf(each) !== null)).toEqual([
      true,
      false,
      true,
      true,
      true,
      false,
      true,
    ]);
    for (const name of ["vanished", "vanished-too"])
      await user.click(partsOf(row(name))[1]);
    expect(screen.queryByRole("dialog")).toBeNull();

    const skill = await openRow(user, row("checks"));
    expect(skill).toBe(screen.getByRole("dialog", { name: "checks" }));
    await closeDialog(user, skill);
    const traycers = await openRow(user, row("traycer-notes"));
    expect(traycers).toBe(
      screen.getByRole("dialog", { name: "traycer-notes" }),
    );
    await closeDialog(user, traycers);

    await user.click(partsOf(row("deploys"))[1]);
    await waitFor(() => expect(onGitHub).toHaveBeenCalledTimes(1));
    expect(onGitHub).toHaveBeenLastCalledWith(url);
    expect(screen.queryByRole("dialog")).toBeNull();

    const icon = within(row("synced")).getByRole("button", {
      name: "Open pull request #7 on GitHub",
    });
    await user.click(icon);
    await waitFor(() => expect(onGitHub).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    const update = await openRow(user, row("synced"));
    await expectDiff(update, ["Before", "After"], {
      removed: ["old text"],
      added: ["new text"],
    });
    await closeDialog(user, update);

    await user.click(partsOf(row("Sources"))[1]);
    expect(
      await screen.findByRole("tab", { name: "Sources", selected: true }),
    ).toBeTruthy();
  });

  it("lists the skills of a press on several by name, each opening its own change below it, and says what became of each where it differs", async () => {
    const shell = shellWithVersions({
      v1: "old notes",
      v2: "new notes",
      v3: "the other wording",
      v4: "a new skill",
      v5: "the steps",
    });
    const maya = byPerson("Maya Chen");
    shell.log = [
      logEntry({
        at: clock().at(5),
        by: ada,
        lines: [
          skillLine("notes", {
            kind: "accepted",
            asked: "change",
            askedBy: scribe,
            before: "v1",
            version: "v2",
          }),
          // The other of the two changes of one skill was turned down.
          skillLine("notes", {
            kind: "declined",
            asked: "change",
            askedBy: maya,
            before: "v1",
            version: "v3",
          }),
          skillLine("fresh", {
            kind: "accepted",
            asked: "new",
            askedBy: scribe,
            version: "v4",
          }),
          skillLine("runbook", {
            ...deletion("v5", { state: "done" }),
            askedBy: scribe,
          }),
        ],
      }),
    ];
    const { user, table } = await openOn(shell);

    const dialog = await openRow(user, rowSaying(table, "Approved"));

    expect(dialog).toBe(screen.getByRole("dialog", { name: "3 skills" }));
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "freshNew skill from Scribe",
      "notesChange from Scribe · Change from Maya Chen declined",
      "runbookDeleted",
    ]);
    const skill = (name: string) =>
      within(dialog).getByRole("button", { name });
    expect(skill("notes").getAttribute("aria-expanded")).toBe("false");
    await user.click(skill("notes"));
    await expectDiff(dialog, ["Before", "After"], {
      removed: ["old notes"],
      added: ["new notes"],
    });
    expect(skill("notes").getAttribute("aria-expanded")).toBe("true");
    expect(skill("fresh").getAttribute("aria-expanded")).toBe("false");
    await user.click(skill("notes"));
    expect(within(dialog).queryByTestId("diff-patch")).toBeNull();
    await user.click(skill("runbook"));
    expect(await within(dialog).findByText("the steps")).toBeTruthy();
    expect(within(dialog).queryByTestId("diff-patch")).toBeNull();
    // The deletion was undone: nothing to restore.
    expect(
      within(dialog).queryByRole("button", { name: /^Restore/ }),
    ).toBeNull();
  });

  it("says On and Off of followed skills, and opens a skill itself where a press changed no text", async () => {
    const shell = shellWithVersions({ v1: "the text" });
    shell.skills = [
      listedSkill({ skillId: "deploy" }),
      listedSkill({ skillId: "lint" }),
    ];
    const came = (name: string, on: boolean) =>
      skillLine(name, {
        kind: "created",
        version: "v1",
        on,
        mode: { mode: "auto_update", agentsPropose: false },
        from: "acme/playbook",
      });
    const turned = (name: string) =>
      skillLine(name, { kind: "turned", on: false });
    shell.log = [
      logEntry({
        at: clock().at(1),
        by: ada,
        lines: [
          { about: "followed", repository: "acme/playbook" },
          came("ask-first", true),
          came("figma", false),
        ],
      }),
      logEntry({
        at: clock().at(2),
        by: ada,
        lines: [turned("deploy"), turned("lint")],
      }),
    ];
    const { user, table } = await openOn(shell);

    const followed = await openRow(
      user,
      rowSaying(table, "Followed, 2 skills, 1 off"),
    );
    expect(
      within(followed)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["ask-firstOn", "figmaOff"]);
    await user.click(within(followed).getByRole("button", { name: "figma" }));
    await expectDiff(followed, ["Before", "After"], {
      removed: [],
      added: ["the text"],
    });
    await closeDialog(user, followed);

    const off = await openRow(user, rowSaying(table, "Turned off"));
    expect(
      within(off)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["deploy", "lint"]);
    const deploy = within(off).getByRole("button", { name: "deploy" });
    expect(deploy.hasAttribute("aria-expanded")).toBe(false);
    await user.click(deploy);
    expect(await screen.findByRole("dialog", { name: "deploy" })).toBeTruthy();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("moves the seen moment to each answer it shows, also where one was kept from an earlier visit", async () => {
    const shell = new SkillStoreShell();
    const first = Date.now();
    shell.log = [press(2, ada, "checks", textEdit("v1", "v2"))];
    const { harness } = mountSkillsPage(shell, "team", "admin");
    // The app keeps an answer after its tab closes, unlike the harness.
    harness.queryClient.setQueryDefaults(
      skillStoreQueryKeys.log(SIGNED_IN_USER, ENVIRONMENT_ID, "history"),
      { gcTime: Number.POSITIVE_INFINITY },
    );
    const user = userEvent.setup();
    const seenUpTo = () => shell.callsTo("seen").map((call) => call.body.upTo);

    await openHistory(user);
    await waitFor(() => expect(seenUpTo()).toContain(first));

    await user.click(screen.getByRole("tab", { name: /^Shared/ }));
    // A change since then, which the kept answer does not hold.
    const later = first + 60_000;
    vi.setSystemTime(later);
    shell.log = [press(0, ada, "notes", textEdit("v1", "v2")), ...shell.log];
    const again = await openHistory(user);
    await within(again).findByText("notes");
    await waitFor(() => expect(seenUpTo()).toContain(later));
  });
});

describe("a team's skill taken from everyone's Personal, seen by a member there", () => {
  /** The store's refusal of the version after, which this Personal does not have. */
  const NOT_HERE = {
    kind: "answered",
    status: 404,
    text: JSON.stringify({ code: "skill_not_in_environment" }),
  } as const;

  const TAKEN: Happened = {
    kind: "changed",
    before: "was",
    version: "after",
    what: "places",
    places: [],
    restored: false,
  };
  const APPROVED: Happened = {
    kind: "accepted",
    asked: "change",
    before: "was",
    askedBy: scribe,
    version: "after",
  };
  const DECLINED: Happened = {
    kind: "declined",
    asked: "change",
    askedBy: scribe,
    before: "was",
    version: "after",
  };

  /** The line that gave the skill to everyone's Personal, from a version they never had. */
  const BROUGHT: Happened = {
    kind: "changed",
    before: "never-here",
    version: "was",
    what: "places",
    places: [{ kind: "all_users" }],
    restored: false,
  };

  /** Opens the only row of History in Personal, where the version `refused` is answered as `answer` says. */
  async function openInPersonal(
    happened: Happened,
    refused: "after" | "never-here",
    answer: SkillsRequestResult,
  ): Promise<HTMLElement> {
    const shell = new SkillStoreShell();
    shell.addVersion(
      "was",
      { "SKILL.md": "the steps as they were\n" },
      { name: "notes", places: [{ kind: "all_users" }] },
    );
    shell.failingVersions.set(refused, answer);
    shell.log = [press(2, ada, "notes", happened)];
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    const table = await openHistory(user);
    return openRow(user, rowsOf(table)[0]);
  }

  it.each([
    { what: "the change that took it away", happened: TAKEN },
    { what: "an approved change that did", happened: APPROVED },
  ])(
    "shows where it applied and its text as it was, with no error: $what",
    async ({ happened }) => {
      const dialog = await openInPersonal(happened, "after", NOT_HERE);

      expect(
        await within(dialog).findByText("the steps as they were"),
      ).toBeTruthy();
      expect(within(dialog).getByText(/everyone's Personal/)).toBeTruthy();
      expect(within(dialog).queryByTestId("diff-patch")).toBeNull();
      expect(
        within(dialog).queryByRole("button", { name: "Retry" }),
      ).toBeNull();
    },
  );

  it.each([
    {
      what: "the connection is lost",
      happened: APPROVED,
      after: { kind: "no_response" } as const,
    },
    {
      what: "the store fails otherwise",
      happened: APPROVED,
      after: { kind: "answered", status: 500, text: null } as const,
    },
    { what: "the change was declined", happened: DECLINED, after: NOT_HERE },
  ])(
    "keeps the error with its Retry where $what",
    async ({ happened, after }) => {
      const dialog = await openInPersonal(happened, "after", after);

      expect(
        await within(dialog).findByRole("button", { name: "Retry" }),
      ).toBeTruthy();
      expect(within(dialog).queryByText("the steps as they were")).toBeNull();
    },
  );

  it("shows the skill as it came, like a new one, on the line that brought it", async () => {
    const dialog = await openInPersonal(BROUGHT, "never-here", NOT_HERE);

    await waitFor(() =>
      expect(diffLines()).toEqual({
        removed: [],
        added: ["the steps as they were"],
      }),
    );
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps the error with its Retry on that line where the connection is lost", async () => {
    const dialog = await openInPersonal(BROUGHT, "never-here", {
      kind: "no_response",
    });

    expect(
      await within(dialog).findByRole("button", { name: "Retry" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("diff-patch")).toBeNull();
  });
});
