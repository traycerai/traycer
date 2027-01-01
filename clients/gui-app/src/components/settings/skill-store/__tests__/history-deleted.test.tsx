import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RESTORE_NAME,
  SkillStoreShell,
  answered,
  byAgent,
  byPerson,
  findNotice,
  historyVersion,
  listedSkill,
  logEntry,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  type HistoryVersion,
  type LogEntry,
} from "./skill-store-test-support";
import {
  clock,
  closeDialog,
  groupHistoryBy,
  deletion,
  openHistory,
  openRow,
  openerOf,
  readRow,
  rowsOf,
  skillLine,
} from "./history-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 12));
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

type Undo = "open" | "done" | "admins_only" | "in_repository";

/** What a restore can do on `name`'s deletion, its version before it `<name>-v1`. */
function undoOf(name: string, state: Undo) {
  return state === "open"
    ? { state, base: `${name}-gone`, version: `${name}-v1` }
    : { state };
}

/** One press that deleted each skill of `states`. */
function deletionOf(
  minutes: number,
  states: Readonly<Record<string, Undo>>,
): LogEntry {
  const [first, ...rest] = Object.entries(states).map(([name, state]) =>
    skillLine(name, deletion(`${name}-v1`, undoOf(name, state))),
  );
  return logEntry({
    at: clock().at(minutes),
    by: byPerson("Dana"),
    lines: [first, ...rest],
  });
}

/**
 * A shell whose log holds one deletion of `names`, each to be restored. A
 * restore takes effect as the store answers it: the skill is listed again, and
 * the log says its deletion is done.
 */
function shellWithDeleted(names: readonly string[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  const states = new Map<string, Undo>(names.map((name) => [name, "open"]));
  const read = (): void => {
    shell.log = [deletionOf(20, Object.fromEntries(states))];
  };
  read();
  for (const name of names)
    shell.addVersion(
      `${name}-v1`,
      { "SKILL.md": `the steps of ${name}\n` },
      { name },
    );
  shell.onWrite = (operation) => {
    const skillId = String(operation.skillId);
    states.set(skillId, "done");
    shell.skills = [...shell.skills, listedSkill({ skillId })];
    read();
    return answered({ outcome: "live", skillId, version: "v3" });
  };
  return shell;
}

async function openHistoryOf(
  shell: SkillStoreShell,
  role: "admin" | "editor" | "viewer",
): Promise<{ user: UserEvent; table: HTMLElement }> {
  mountSkillsPage(shell, "team", role);
  const user = userEvent.setup();
  return { user, table: await openHistory(user) };
}

function happenedOnly(table: HTMLElement): string {
  return readRow(rowsOf(table)[0]).happened;
}

function restoreIn(element: HTMLElement): HTMLElement | null {
  return within(element).queryByRole("button", { name: RESTORE_NAME });
}

function pressOf(shell: SkillStoreShell): unknown[] {
  return shell.callsTo("write").map((call) => call.body.press);
}

describe("restoring a deletion from History", () => {
  it("brings the skill back from the deletion, though the skills can't be read: it says the change may have been made where the answer is lost, sends one write while one is on its way, and keeps the keyboard in the window", async () => {
    const shell = shellWithDeleted(["notes"]);
    shell.failing.set("list", { kind: "no_response" });
    const { user, table } = await openHistoryOf(shell, "admin");
    const opener = openerOf(rowsOf(table)[0]);
    if (opener === null) throw new Error("the row opens nothing");
    act(() => opener.focus());
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("the steps of notes")).toBeTruthy();
    const restore = (): HTMLElement =>
      within(dialog).getByRole("button", { name: RESTORE_NAME });

    shell.failing.set("write", { kind: "no_response" });
    act(() => restore().focus());
    await user.keyboard("{Enter}");
    const lost = await findNotice("Couldn't reach Traycer.");
    expect(
      within(lost).getByText("The change may have been made."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(restore().getAttribute("aria-disabled")).toBeNull(),
    );

    shell.failing.delete("write");
    const release = shell.hold("write");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(restore().getAttribute("aria-disabled")).toBe("true"),
    );
    await user.keyboard("{Enter}");
    release();
    await findNotice("Restored");

    // The first press failed; the second sent the only write that took effect.
    expect(shell.writes()).toEqual(
      Array.from({ length: 2 }, () => ({
        kind: "restore",
        skillId: "notes",
        base: "notes-gone",
        version: "notes-v1",
        reason: "Restored",
      })),
    );
    await waitFor(() => expect(restoreIn(dialog)).toBeNull());
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe("BUTTON");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await waitFor(() => expect(happenedOnly(table)).toBe("Deleted"));
  });

  it("restores one skill of a deletion of several, then all that are still gone as one press", async () => {
    const shell = shellWithDeleted(["a", "b", "c"]);
    const { user, table } = await openHistoryOf(shell, "admin");
    const dialog = await openRow(user, rowsOf(table)[0]);
    const one = (name: string) =>
      within(dialog).queryByRole("button", { name: `Restore ${name}` });
    const all = () =>
      within(dialog).queryByRole("button", { name: "Restore all" });
    const said = () =>
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent);

    await user.click(within(dialog).getByRole("button", { name: "Restore a" }));
    await findNotice("Restored");
    await waitFor(() => expect(one("a")).toBeNull());
    // Beside the others, "Deleted" is said once over the list.
    expect(said()).toEqual(["aRestored", "bRestore", "cRestore"]);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe("BUTTON");

    const restoreAll = all();
    if (restoreAll === null) throw new Error("no Restore all");
    act(() => restoreAll.focus());
    await user.keyboard("{Enter}");
    await findNotice("Restored 2 skills.");

    expect(shell.writes().map((write) => write.skillId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    const [single, second, third] = pressOf(shell);
    expect(single).toBeUndefined();
    expect(second).toEqual(expect.any(String));
    expect(third).toBe(second);
    await waitFor(() =>
      expect(said()).toEqual(["aRestored", "bRestored", "cRestored"]),
    );
    expect(all()).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe("BUTTON");
    await closeDialog(user, dialog);
    await waitFor(() => expect(happenedOnly(table)).toBe("Deleted"));
  });

  it.each([
    {
      role: "editor" as const,
      states: { a: "admins_only", b: "open" } as const,
      reason: "Only admins and editors change this.",
      offered: "b",
    },
    {
      role: "viewer" as const,
      states: { a: "admins_only", b: "open" } as const,
      reason: "Only admins and editors change this.",
      offered: null,
    },
  ])(
    "greys Restore with its reason for a $role who may not restore, and Restore all with it",
    async ({ role, states, reason, offered }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = false;
      shell.log = [deletionOf(20, states)];
      const { user, table } = await openHistoryOf(shell, role);
      const dialog = await openRow(user, rowsOf(table)[0]);
      const named = (name: string) =>
        within(dialog).getByRole("button", { name });

      for (const name of ["Restore a", "Restore b", "Restore all"]) {
        if (offered !== null && name === `Restore ${offered}`) continue;
        expect(named(name).getAttribute("aria-disabled")).toBe("true");
        expect(await tooltipOf(named(name))).toBe(reason);
        await user.click(named(name));
      }
      expect(shell.writes()).toEqual([]);
      if (offered === null) return;
      await user.click(named(`Restore ${offered}`));
      await waitFor(() =>
        expect(shell.writes().map((write) => write.skillId)).toEqual([offered]),
      );
    },
  );

  it("has no Restore for a deletion that was undone or that its repository made, also once a later read says so", async () => {
    const shell = new SkillStoreShell();
    shell.log = [
      deletionOf(1, { gone: "open" }),
      deletionOf(2, { undone: "done" }),
      deletionOf(3, { theirs: "in_repository" }),
      deletionOf(4, { x: "open", y: "done", z: "in_repository" }),
    ];
    for (const name of ["gone", "undone", "theirs"])
      shell.addVersion(
        `${name}-v1`,
        { "SKILL.md": `the steps of ${name}\n` },
        { name },
      );
    const { user, table } = await openHistoryOf(shell, "admin");
    const row = (name: string) =>
      rowsOf(table).filter((each) => readRow(each).name === name)[0];
    expect(rowsOf(table).map((each) => readRow(each).happened)).toEqual([
      "Deleted · can be restored",
      "Deleted",
      "Deleted",
      "Deleted · can be restored",
    ]);

    for (const name of ["undone", "theirs"]) {
      const dialog = await openRow(user, row(name));
      await within(dialog).findByText(`the steps of ${name}`);
      expect(restoreIn(dialog)).toBeNull();
      await closeDialog(user, dialog);
    }
    // One of three is still gone: a Restore for it, and none for all.
    const several = await openRow(user, row("3 skills"));
    expect(
      within(several)
        .getAllByRole("button", { name: /^Restore/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Restore x"]);
    await closeDialog(user, several);

    const dialog = await openRow(user, row("gone"));
    await within(dialog).findByText("the steps of gone");
    expect(restoreIn(dialog)).not.toBeNull();
    shell.log = [deletionOf(1, { gone: "done" }), ...shell.log.slice(1)];
    fireEvent.focus(window);
    await waitFor(() => expect(restoreIn(dialog)).toBeNull());
  });
});

describe("restoring a deletion older than the 30 days, which History lists only while the skill is gone", () => {
  /** Lists the deletions that are still gone, made 40 days ago; a restore takes the skill's line out, and the entry with its last. */
  function shellWithOldDeletion(names: readonly string[]): SkillStoreShell {
    const shell = new SkillStoreShell();
    const gone = new Set(names);
    const read = (): void => {
      shell.log =
        gone.size === 0
          ? []
          : [
              deletionOf(
                40 * 24 * 60,
                Object.fromEntries([...gone].map((name) => [name, "open"])),
              ),
            ];
    };
    read();
    for (const name of names)
      shell.addVersion(
        `${name}-v1`,
        { "SKILL.md": `the steps of ${name}\n` },
        { name },
      );
    shell.onWrite = (operation) => {
      const skillId = String(operation.skillId);
      gone.delete(skillId);
      shell.skills = [...shell.skills, listedSkill({ skillId })];
      read();
      return answered({ outcome: "live", skillId, version: "v3" });
    };
    return shell;
  }

  async function expectNoRestoreLeft(dialog: HTMLElement): Promise<void> {
    // History has been read again, and lists nothing now.
    await waitFor(() => {
      expect(
        screen.queryByRole("table", { name: "History", hidden: true }),
      ).toBeNull();
    });
    expect(
      within(dialog).queryByRole("button", { name: /^Restore( |$)/ }),
    ).toBeNull();
    expect(screen.getByRole("dialog")).toBe(dialog);
  }

  it("keeps the window open and takes Restore away once History lists it no more", async () => {
    const shell = shellWithOldDeletion(["notes"]);
    const { user, table } = await openHistoryOf(shell, "admin");
    const dialog = await openRow(user, rowsOf(table)[0]);

    await user.click(
      await within(dialog).findByRole("button", { name: RESTORE_NAME }),
    );

    await findNotice("Restored");
    await expectNoRestoreLeft(dialog);
    expect(within(dialog).getByText("the steps of notes")).toBeTruthy();
  });

  it("does the same for several restored at once", async () => {
    const shell = shellWithOldDeletion(["a", "b"]);
    const { user, table } = await openHistoryOf(shell, "admin");
    const dialog = await openRow(user, rowsOf(table)[0]);

    await user.click(
      within(dialog).getByRole("button", { name: "Restore all" }),
    );

    await findNotice("Restored 2 skills.");
    await expectNoRestoreLeft(dialog);
  });

  it("does the same for one skill of several, opened by itself", async () => {
    const shell = shellWithOldDeletion(["a", "b"]);
    const { user, table } = await openHistoryOf(shell, "admin");
    await groupHistoryBy(user, "Skill");
    const dialog = await openRow(user, rowsOf(table)[0]);
    expect(await within(dialog).findByText("the steps of a")).toBeTruthy();

    await user.click(
      within(dialog).getByRole("button", { name: RESTORE_NAME }),
    );

    await findNotice("Restored");
    await waitFor(() => {
      expect(
        within(dialog).queryByRole("button", { name: RESTORE_NAME }),
      ).toBeNull();
    });
    expect(screen.getByRole("dialog")).toBe(dialog);
  });
});

describe("why an opened deletion was made", () => {
  /** Opens the row of `notes`, deleted by the version `removal` describes. */
  async function openDeletion(shell: SkillStoreShell): Promise<{
    readonly user: UserEvent;
    readonly dialog: HTMLElement;
  }> {
    const { user, table } = await openHistoryOf(shell, "admin");
    const dialog = await openRow(user, rowsOf(table)[0]);
    await within(dialog).findByText("the steps of notes");
    return { user, dialog };
  }

  const agent = byAgent({});

  it.each<{
    readonly how: string;
    readonly removal: Partial<HistoryVersion>;
    readonly why: string | null;
  }>([
    {
      how: "an agent deleted the skill",
      removal: { by: agent, reason: "Folded into release-notes." },
      why: "Why: Folded into release-notes.",
    },
    {
      how: "an agent asked to and an admin approved",
      removal: {
        by: byPerson("Dana"),
        reason: "Approved",
        settled: { took: "request", by: agent, reason: "Nobody uses it." },
      },
      why: "Why: Nobody uses it.",
    },
    {
      how: "a person deleted it",
      removal: { by: byPerson("Dana"), reason: "Deleted" },
      why: null,
    },
  ])("is said over the rest where $how", async ({ removal, why }) => {
    const shell = shellWithDeleted(["notes"]);
    shell.histories.set("notes", [
      // The version that deleted it, after the one it takes away.
      historyVersion({ ...removal, version: "notes-v1-gone" }),
      historyVersion({ version: "notes-v1" }),
    ]);

    const { dialog } = await openDeletion(shell);

    const said = within(dialog).queryByText(/^Why:/);
    expect(said?.textContent ?? null).toBe(why);
    if (said !== null)
      expect(
        said.compareDocumentPosition(
          within(dialog).getByText("the steps of notes"),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });

  it("is left out where the skill's history can't be read, and the deletion opens and restores all the same", async () => {
    const shell = shellWithDeleted(["notes"]);
    shell.failing.set("history", { kind: "no_response" });

    const { user, dialog } = await openDeletion(shell);

    expect(within(dialog).queryByText(/^Why:/)).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: RESTORE_NAME }),
    );
    expect(await findNotice("Restored")).toBeTruthy();
  });
});
