import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HOTFIX_BOT,
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  TEAM_OWNER,
  TEAM_PICK,
  skillOn,
  withWaiting,
} from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  activityChange,
  activitySkill,
  byBot,
  byPerson,
  mountSkillsPageForPick,
  shippedSkillsHandlers,
  unmountSkillsPage,
  type ShellCall,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const INFO =
  "One line per skill, however many times it changed. New ones come first, with a dot.";

function environmentOf(call: ShellCall): string {
  const caller = call.body.caller;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

function postedSeen(shell: SkillStoreShell, environmentId: string): boolean {
  return shell
    .callsTo("seen")
    .some((call) => environmentOf(call) === environmentId);
}

function clock(): {
  readonly readAt: number;
  readonly at: (minutes: number) => number;
} {
  const readAt = Date.now();
  return { readAt, at: (minutes) => readAt - minutes * 60_000 };
}

/** The period keeps every skill. After seen is posted, the bell's read is empty and the rows are no longer new. */
function answerPeriod(
  shell: SkillStoreShell,
  readAt: number,
  seenUpTo: number | null,
  skills: readonly unknown[],
): void {
  shell.activityAnswer = (environmentId, since) => {
    const seen = postedSeen(shell, environmentId);
    if (since.kind === "seen" && seen) {
      return { readAt, seenUpTo: readAt, skills: [] };
    }
    return {
      readAt,
      seenUpTo: seen ? readAt : seenUpTo,
      skills,
    };
  };
}

async function findActivityList(): Promise<HTMLElement> {
  return waitFor(() => {
    const list = document.querySelector('[aria-label="Activity"]');
    if (!(list instanceof HTMLElement)) throw new Error("Activity has no rows");
    return list;
  });
}

function rowText(list: HTMLElement): string[] {
  return [...list.children].map((row) => row.textContent);
}

async function choosePeriod(user: UserEvent, label: string): Promise<void> {
  await user.click(screen.getByRole("combobox", { name: "Period" }));
  await user.click(await screen.findByRole("option", { name: label }));
}

describe("the Activity tab", () => {
  it("sits beside Skills and Deleted, dots its label, and opens on the last 7 days", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const checks = activitySkill({
      skillId: "checks",
      changes: [activityChange({ at: at(2), by: byBot("Scribe") })],
    });
    answerPeriod(shell, readAt, at(15), [checks]);
    shell.skills = [skillOn(TEAM_OWNER, "checks", [WHOLE_ENVIRONMENT])];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await screen.findByText("New changes since you last looked");
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs[0]).toMatch(/^Skills/);
    expect(tabs[1]).toBe("Deleted");
    expect(tabs[2]).toMatch(/^Activity/);

    await user.click(screen.getByRole("tab", { name: /^Activity/ }));
    expect(
      screen.getByRole("combobox", { name: "Period" }).textContent,
    ).toContain("Last 7 days");
    expect(screen.getByRole("button", { name: INFO })).toBeTruthy();
    expect(screen.queryByText("New changes since you last looked")).toBeNull();

    await user.click(screen.getByRole("combobox", { name: "Period" }));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      "Last hour",
      "Last 12 hours",
      "Last day",
      "Last 7 days",
      "Last 30 days",
    ]);
  });

  it("lists each skill once, new ones first, and Mark all read clears both dots", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const skills = [
      activitySkill({
        skillId: "checks",
        changes: [activityChange({ at: at(2), by: byBot("Scribe") })],
      }),
      activitySkill({
        skillId: "migrations",
        changes: [
          activityChange({ at: at(5) }),
          activityChange({ at: at(30), by: byBot("Scribe") }),
        ],
      }),
      activitySkill({
        skillId: "handbook",
        changes: [
          activityChange({ at: at(8), by: byPerson("Dana"), mine: true }),
        ],
      }),
      activitySkill({
        skillId: "notes",
        changes: [activityChange({ at: at(40), by: byBot("Scribe") })],
      }),
    ];
    answerPeriod(shell, readAt, at(15), skills);
    shell.skills = ["checks", "migrations", "handbook", "notes"].map((name) =>
      skillOn(TEAM_OWNER, name, [WHOLE_ENVIRONMENT]),
    );
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await screen.findByText("New changes since you last looked");
    await user.click(screen.getByRole("tab", { name: /^Activity/ }));
    const rows = rowText(await findActivityList());
    expect(
      rows.map((row) => row.match(/checks|migrations|handbook|notes/)?.[0]),
    ).toEqual(["checks", "migrations", "handbook", "notes"]);
    expect(rows[0]).toContain("New since you last looked");
    expect(rows[0]).toContain("Edited · Scribe · 2m");
    expect(rows[1]).toContain("New since you last looked");
    expect(rows[1]).toContain("Edited 2 times · Integration head +1 · 5m");
    expect(rows[2]).not.toContain("New since you last looked");
    expect(rows[2]).toContain("Edited · Dana · 8m");
    expect(rows[3]).not.toContain("New since you last looked");
    expect(rows[3]).toContain("Edited · Scribe · 40m");
    await waitFor(() => {
      expect(
        shell.callsTo("seen").some((call) => call.body.upTo === readAt),
      ).toBe(true);
    });

    const mark = screen.getByRole("button", { name: "Mark all read" });
    expect((mark as HTMLButtonElement).disabled).toBe(false);
    await user.click(mark);
    await waitFor(() => {
      expect(screen.queryByText("New since you last looked")).toBeNull();
      expect((mark as HTMLButtonElement).disabled).toBe(true);
    });
    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    await waitFor(() => {
      expect(
        screen.queryByText("New changes since you last looked"),
      ).toBeNull();
    });
  });

  it("keeps the dots and says so when Mark all read fails", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, at(15), [
      activitySkill({
        skillId: "checks",
        changes: [activityChange({ at: at(2), by: byBot("Scribe") })],
      }),
    ]);
    shell.skills = [skillOn(TEAM_OWNER, "checks", [WHOLE_ENVIRONMENT])];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    await findActivityList();
    await waitFor(() => {
      expect(
        shell.callsTo("seen").some((call) => call.body.upTo === readAt),
      ).toBe(true);
    });
    const marksBefore = shell.callsTo("seen").length;
    shell.failing.set("seen", { kind: "no_response" });

    await user.click(screen.getByRole("button", { name: "Mark all read" }));

    expect(
      await screen.findByText("Couldn't mark these changes as read."),
    ).toBeTruthy();
    expect(shell.callsTo("seen")).toHaveLength(marksBefore + 1);
    expect(screen.getByText("New since you last looked")).toBeTruthy();
    const mark = screen.getByRole("button", { name: "Mark all read" });
    expect((mark as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows no dots for what was already shown when Activity is opened again", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, at(15), [
      activitySkill({
        skillId: "checks",
        changes: [activityChange({ at: at(2), by: byBot("Scribe") })],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(await screen.findByText("New since you last looked")).toBeTruthy();
    await waitFor(() => {
      expect(postedSeen(shell, ENVIRONMENT_ID)).toBe(true);
    });

    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    await user.click(screen.getByRole("tab", { name: /^Activity/ }));
    await screen.findByText("Edited · Scribe · 2m");
    expect(screen.queryByText("New since you last looked")).toBeNull();
  });

  it("says there were no changes, in the period's own words", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(
      await screen.findByText("No changes in the last 7 days."),
    ).toBeTruthy();
    await choosePeriod(user, "Last hour");
    expect(
      await screen.findByText("No changes in the last hour."),
    ).toBeTruthy();
  });

  it("View compares the skill at the start of the period with the skill now", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion(
      "start",
      { "SKILL.md": "at the start" },
      { name: "migrations" },
    );
    shell.addVersion(
      "mid",
      { "SKILL.md": "in the middle" },
      { name: "migrations" },
    );
    shell.addVersion(
      "now",
      { "SKILL.md": "as it is now" },
      { name: "migrations" },
    );
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "migrations",
        now: "now",
        changes: [
          activityChange({ at: at(5), before: "mid" }),
          activityChange({ at: at(30), before: "start", by: byBot("Scribe") }),
        ],
      }),
    ]);
    shell.skills = [skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT])];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    await user.click(await screen.findByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Edited 2 times · Integration head +1 · 5m"),
    ).toBeTruthy();
    expect(await within(dialog).findByText("7 days ago")).toBeTruthy();
    expect(within(dialog).getByText("Now")).toBeTruthy();
    const patch = within(dialog).getByTestId("diff-patch").textContent;
    expect(patch).toContain("at the start");
    expect(patch).toContain("as it is now");
    expect(patch).not.toContain("in the middle");

    await user.click(
      within(dialog).getAllByRole("button", { name: "Close" })[0],
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await choosePeriod(user, "Last hour");
    await user.click(screen.getByRole("button", { name: "View" }));
    const again = await screen.findByRole("dialog");
    expect(await within(again).findByText("An hour ago")).toBeTruthy();
    expect(
      within(again).getByRole("button", { name: "Open skill" }),
    ).toBeTruthy();
  });

  it("shows the old and new chips when only where a skill applies changed", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion(
      "was",
      { "SKILL.md": "same steps" },
      { name: "deploys", places: [WHOLE_ENVIRONMENT] },
    );
    shell.addVersion(
      "now",
      { "SKILL.md": "same steps" },
      { name: "deploys", places: [RELEASE_BOT] },
    );
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "deploys",
        owner: TEAM_OWNER,
        now: "now",
        places: [RELEASE_BOT],
        changes: [
          activityChange({
            at: at(4),
            before: "was",
            kind: "changed",
            text: false,
            places: true,
          }),
        ],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(await screen.findByText(/Applies to changed/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("No file changes.")).toBeTruthy();
    expect(within(dialog).getByText("All of traycerai")).toBeTruthy();
    expect(within(dialog).getByText("Only Release bot")).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/Moves it from/);
  });

  it("names a creation and the removal that followed it, with no name link and nothing to compare in View", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "migrations",
        now: null,
        changes: [
          activityChange({ at: at(2), kind: "removed", before: "lived" }),
          activityChange({ at: at(20), kind: "created", before: null }),
        ],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(
      await screen.findByText("Created · Removed · Integration head · 2m"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "migrations" })).toBeNull();
    expect(screen.getByText("migrations")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Created · Removed · Integration head · 2m"),
    ).toBeTruthy();
    expect(within(dialog).queryByText("No changes.")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Open skill" }),
    ).toBeNull();
  });

  it("names a creation, a removal and a restore, with the latest author and the other", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "checks",
        changes: [
          activityChange({
            at: at(2),
            kind: "restored",
            before: "gone",
            by: byPerson("Ada"),
          }),
          activityChange({
            at: at(8),
            kind: "removed",
            before: "lived",
            by: byBot("Release bot"),
          }),
          activityChange({
            at: at(20),
            kind: "created",
            before: null,
            by: byPerson("Ada"),
          }),
        ],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(
      await screen.findByText("Created · Removed · Restored · Ada +1 · 2m"),
    ).toBeTruthy();
  });

  it("names an edit, a change of where it applies, and a later edit, in that order", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "handbook",
        changes: [
          activityChange({ at: at(4) }),
          activityChange({
            at: at(9),
            before: "wide",
            text: false,
            places: true,
          }),
          activityChange({ at: at(15), before: "start" }),
        ],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(
      await screen.findByText(
        "Edited · Applies to changed · Edited · Integration head · 4m",
      ),
    ).toBeTruthy();
  });

  it("folds edits after a creation, and moves in a row, each into one step", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, readAt, [
      activitySkill({
        skillId: "notes",
        changes: [
          activityChange({ at: at(2) }),
          activityChange({ at: at(6) }),
          activityChange({ at: at(20), kind: "created", before: null }),
        ],
      }),
      activitySkill({
        skillId: "deploys",
        changes: [
          activityChange({
            at: at(5),
            before: "moved",
            text: false,
            places: true,
          }),
          activityChange({
            at: at(9),
            before: "made",
            text: true,
            places: true,
          }),
          activityChange({ at: at(18), kind: "created", before: null }),
        ],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    const rows = rowText(await findActivityList());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain(
      "notesCreated and edited · Integration head · 2m",
    );
    expect(rows[1]).toContain(
      "deploysCreated and edited · Applies to changed · Integration head · 5m",
    );
  });

  it("does not link a removed skill that an older Skills listing still holds", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion("lived", { "SKILL.md": "steps" }, { name: "migrations" });
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "migrations",
        now: null,
        changes: [
          activityChange({ at: at(2), kind: "removed", before: "lived" }),
        ],
      }),
    ]);
    // A list read before the removal still holds the skill.
    shell.skills = [skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT])];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(
      await screen.findByText("Removed · Integration head · 2m"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "migrations" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: "Open skill" }),
    ).toBeNull();
  });

  it("takes Open skill away from an open View when a later answer says the skill was removed", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion(
      "was",
      { "SKILL.md": "old steps" },
      { name: "migrations" },
    );
    shell.addVersion(
      "now",
      { "SKILL.md": "new steps" },
      { name: "migrations" },
    );
    const edited = activityChange({ at: at(5), before: "was" });
    answerPeriod(shell, readAt, null, [
      activitySkill({ skillId: "migrations", now: "now", changes: [edited] }),
    ]);
    // The list keeps the skill throughout, as one read before the removal would.
    shell.skills = [skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT])];
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    await user.click(await screen.findByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Open skill" }),
    ).toBeTruthy();

    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "migrations",
        now: null,
        changes: [
          activityChange({ at: at(1), kind: "removed", before: "now" }),
          edited,
        ],
      }),
    ]);
    fireEvent.focus(window);

    await waitFor(() => {
      expect(
        within(dialog).queryByRole("button", { name: "Open skill" }),
      ).toBeNull();
    });
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("still says what happened when a removal did not last", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "handbook",
        now: "handbook-now",
        changes: [
          activityChange({ at: at(3), kind: "removed", before: "old" }),
        ],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(
      await screen.findByText("Removed · Integration head · 3m"),
    ).toBeTruthy();
  });

  it("does not call a skill removed in View unless its newest change removed it", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.addVersion(
      "wide",
      { "SKILL.md": "everywhere" },
      { name: "handbook", places: [{ kind: "all_users" }] },
    );
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "handbook",
        owner: TEAM_OWNER,
        now: null,
        places: [WHOLE_ENVIRONMENT],
        changes: [
          activityChange({
            at: at(4),
            before: "wide",
            kind: "changed",
            text: false,
            places: true,
          }),
        ],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    expect(await screen.findByText(/Applies to changed/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      const text = dialog.textContent;
      // Settled once the removal sentence is up, or the period's "then" and
      // where the skill applied, which is what View shows instead.
      expect(
        text.includes("Removes this skill.") ||
          text.includes("No file changes.") ||
          text.includes("All of traycerai") ||
          text.includes("Everywhere") ||
          text.includes("7 days ago") ||
          within(dialog).queryByTestId("diff-patch") !== null,
      ).toBe(true);
    });
    expect(within(dialog).queryByText("Removes this skill.")).toBeNull();
    expect(within(dialog).getByText(/Applies to changed/)).toBeTruthy();
  });

  it("leaves out a change that is still waiting", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    // A declined change is never in the activity answer. A waiting one is on
    // the list, and Activity does not grow a row for it.
    shell.skills = [
      withWaiting(
        skillOn(TEAM_OWNER, "pending", [WHOLE_ENVIRONMENT]),
        "pending-w",
        5,
      ),
      skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT]),
    ];
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "migrations",
        changes: [activityChange({ at: at(6) })],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    const waiting = await screen.findByRole("region", {
      name: "Needs approval",
    });
    expect(within(waiting).getByText("pending")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: /^Activity/ }));
    const list = await findActivityList();
    expect(list.textContent).toContain("migrations");
    expect(list.textContent).not.toContain("pending");
  });

  it("on a bot, lists that bot's skills and the environment's, not another bot's", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "style-guide",
        places: [WHOLE_ENVIRONMENT],
        changes: [activityChange({ at: at(5) })],
      }),
      activitySkill({
        skillId: "review-steps",
        places: [RELEASE_BOT],
        changes: [activityChange({ at: at(4) })],
      }),
      activitySkill({
        skillId: "triage",
        places: [HOTFIX_BOT],
        changes: [activityChange({ at: at(3) })],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      RELEASE_BOT_PICK,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    const list = await findActivityList();
    expect(list.textContent).toContain("style-guide");
    expect(list.textContent).toContain("review-steps");
    expect(list.textContent).not.toContain("triage");
  });

  it("is there for a member, and a bot they cannot open reads A bot", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    answerPeriod(shell, readAt, null, [
      activitySkill({
        skillId: "notes",
        changes: [activityChange({ at: at(8), by: byBot(null) })],
      }),
    ]);
    mountSkillsPageForPick(
      shell,
      TEAM_PICK,
      "editor",
      shippedSkillsHandlers([]),
    );

    expect(await screen.findByRole("tab", { name: /^Activity/ })).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: /^Activity/ }));
    expect(await screen.findByText(/A bot · 8m/)).toBeTruthy();
  });
});
