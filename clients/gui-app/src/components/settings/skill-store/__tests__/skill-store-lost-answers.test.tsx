import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import type { SkillsRoute } from "@traycer-clients/shared/host-client/skills-request";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deletion,
  openHistory,
  openRow,
  rowsOf,
  skillLine,
} from "./history-test-support";
import { TEN_MINUTES_AGO, notes } from "./skill-store-actions-test-support";
import {
  NO_REACH,
  dismissNotices,
  loseAnswersOnly,
  loseBeforeArrival,
  saysNotKnown,
} from "./skill-store-lost-answers-test-support";
import {
  PICKER_NAME,
  SkillStoreShell,
  RESTORE_NAME,
  answered,
  byPerson,
  listedSkill,
  logEntry,
  minutesAgo,
  noticeIsShown,
  appliesToButton,
  binOf,
  chooseSkillMode,
  findListRow,
  findNotice,
  mountSkillsPage,
  traycerSkill,
  turnable,
  type ListedSkill,
  unmountSkillsPage,
  waitingChange,
  whoChoice,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const SKILL_MD =
  "---\nname: notes\ndescription: Notes.\n---\nKeep the notes.\n";

/** The team's `notes`, on, with its text. */
function shellOfNotes(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [turnable(notes({}), true)];
  shell.addVersion("v1", { "SKILL.md": SKILL_MD }, { name: "notes" });
  return shell;
}

interface Control {
  readonly shell: SkillStoreShell;
  /** Presses for the change, from wherever the last press left the page. */
  readonly press: () => Promise<void>;
  /** Until the page shows what it shows of a change that was made. */
  readonly shown: () => Promise<void>;
}

/** Until a control that a write had turned off takes a press again. */
async function isBack(control: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(control.getAttribute("aria-disabled")).toBeNull();
  });
}

async function switchOf(
  shell: SkillStoreShell,
  name: string,
): Promise<Control> {
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  const onOff = within(await findListRow(name)).getByRole("switch");
  return {
    shell,
    press: async () => {
      await isBack(onOff);
      await user.click(onOff);
    },
    shown: () =>
      waitFor(() => {
        expect(onOff.getAttribute("aria-checked")).toBe("false");
      }),
  };
}

async function openNotes(shell: SkillStoreShell) {
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  await user.click(await findListRow("notes"));
  const dialog = await screen.findByRole("dialog", { name: "notes" });
  return { user, dialog };
}

async function theMode(): Promise<Control> {
  const shell = shellOfNotes();
  shell.onWrite = () => {
    shell.skills = [turnable(notes({ mode: "frozen" }), true)];
    return answered({
      outcome: "mode_set",
      skillId: "notes",
      mode: "frozen",
      held: [],
      released: [],
    });
  };
  const { dialog } = await openNotes(shell);
  return {
    shell,
    press: async () => {
      await waitFor(() => chooseSkillMode(dialog, "frozen"));
    },
    shown: async () => {
      await findNotice("Set to Frozen.");
    },
  };
}

async function whoGetsIt(): Promise<Control> {
  const shell = shellOfNotes();
  shell.onWrite = () => {
    shell.skills = [
      turnable(
        notes({
          inUse: {
            version: "v1",
            name: "notes",
            description: null,
            places: [{ kind: "all_users" }],
            changedAt: TEN_MINUTES_AGO,
          },
        }),
        true,
      ),
    ];
    return answered({ outcome: "live", skillId: "notes", version: "v1" });
  };
  const { user, dialog } = await openNotes(shell);
  const button = appliesToButton(dialog, "All of Acme");
  return {
    shell,
    press: async () => {
      await isBack(button);
      await user.click(button);
      const panel = await screen.findByRole("dialog", { name: PICKER_NAME });
      await user.click(whoChoice(panel, "all_users"));
      await user.click(within(panel).getByRole("button", { name: "Apply" }));
    },
    shown: async () => {
      await findNotice("Applied");
    },
  };
}

async function aDeletion(): Promise<Control> {
  const shell = shellOfNotes();
  shell.onWrite = () => {
    shell.skills = [];
    return answered({ outcome: "live", skillId: "notes", version: "gone-1" });
  };
  const { user, dialog } = await openNotes(shell);
  return {
    shell,
    press: async () => {
      // A deletion that failed leaves its question up.
      if (screen.queryByRole("dialog", { name: "Delete notes?" }) === null)
        await user.click(binOf(dialog, "notes"));
      const question = await screen.findByRole("dialog", {
        name: "Delete notes?",
      });
      const confirm = within(question).getByRole("button", { name: "Delete" });
      await isBack(confirm);
      await user.click(confirm);
    },
    shown: async () => {
      await findNotice("Deleted");
    },
  };
}

describe("a write on a skill whose answer is lost", () => {
  it.each<{
    readonly what: string;
    readonly open: () => Promise<Control>;
    readonly route: SkillsRoute;
  }>([
    {
      what: "its switch",
      open: () => switchOf(shellOfNotes(), "notes"),
      route: "write",
    },
    {
      what: "its mode",
      open: theMode,
      route: "write",
    },
    {
      what: "who gets it",
      open: whoGetsIt,
      route: "write",
    },
    {
      what: "a deletion",
      open: aDeletion,
      route: "write",
    },
  ])(
    "$what: says it may have been made where it never arrived, and what a success says where only the answer was lost",
    async ({ open, route }) => {
      const { shell, press, shown } = await open();

      loseBeforeArrival(shell, route, []);
      await press();
      await saysNotKnown();
      await dismissNotices();
      loseAnswersOnly(shell, route);
      await press();
      await shown();

      expect(document.body.textContent).not.toContain(NO_REACH);
      // Each press was sent once.
      expect(shell.callsTo(route)).toHaveLength(2);
    },
  );

  it("the switch of one of Traycer's: says it may have been made where the skills can't be read either and where it never arrived, and nothing where it was made", async () => {
    const shell = new SkillStoreShell();
    shell.traycerSkills = [traycerSkill({ name: "traycer-review" })];
    const { press, shown } = await switchOf(shell, "traycer-review");

    loseBeforeArrival(shell, "traycer-skill", ["list"]);
    await press();
    await saysNotKnown();
    await dismissNotices();
    loseBeforeArrival(shell, "traycer-skill", []);
    await press();
    await saysNotKnown();
    await dismissNotices();
    loseAnswersOnly(shell, "traycer-skill");
    await press();
    await shown();

    expect(document.body.textContent).not.toContain(NO_REACH);
    expect(shell.callsTo("traycer-skill")).toHaveLength(3);
  });
});

/** `notes` in use and shared at `version`. */
function settledNotes(version: string): ListedSkill {
  return notes({
    shared: version,
    inUse: {
      version,
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: TEN_MINUTES_AGO,
    },
  });
}

/** The team's `notes` as History lists it once deleted: what it held, and the version that took it away. */
function shellWithNotesDeleted(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.addVersion("v1", { "SKILL.md": "the steps\n" }, { name: "notes" });
  shell.addVersion("gone-1", {}, { name: "notes", gone: true });
  shell.log = [
    logEntry({
      at: minutesAgo(20),
      by: byPerson("Dana"),
      lines: [
        skillLine(
          "notes",
          deletion("v1", { state: "open", base: "gone-1", version: "v1" }),
        ),
      ],
    }),
  ];
  return shell;
}

/** Restore on the one row of History, pressed once the window offers it. */
async function openRestore(
  shell: SkillStoreShell,
  kind: "team" | "personal",
): Promise<() => Promise<void>> {
  mountSkillsPage(shell, kind, kind === "team" ? "admin" : "owner");
  const user = userEvent.setup();
  const table = await openHistory(user);
  const dialog = await openRow(user, rowsOf(table)[0]);
  return async () => {
    const restore = await within(dialog).findByRole("button", {
      name: RESTORE_NAME,
    });
    await isBack(restore);
    await user.click(restore);
  };
}

describe("a restore of a deleted skill whose answer is lost", () => {
  it("says it may have been made where it never arrived, and Restored where only the answer was lost", async () => {
    const shell = shellWithNotesDeleted();
    shell.onWrite = () => {
      shell.addVersion("v3", { "SKILL.md": "the steps\n" }, { name: "notes" });
      shell.skills = [settledNotes("v3")];
      return answered({ outcome: "live", skillId: "notes", version: "v3" });
    };
    const press = await openRestore(shell, "team");

    loseBeforeArrival(shell, "write", []);
    await press();
    await saysNotKnown();
    await dismissNotices();
    loseAnswersOnly(shell, "write");
    await press();

    expect(await findNotice("Restored")).toBeTruthy();
    expect(shell.writes()).toHaveLength(2);
  });

  it("says no Restored in Personal where the restore never arrived, the team's version unchanged and the skill still not in use there", async () => {
    const shell = shellWithNotesDeleted();
    // Deleted by this person for themselves: the team's version stands, and the
    // skill is listed for the change that waits on it, with nothing in use.
    shell.skills = [
      {
        ...listedSkill({ skillId: "notes", shared: "v1" }),
        inUse: null,
        waiting: [waitingChange({ version: "w1", name: "notes" })],
      },
    ];
    const press = await openRestore(shell, "personal");

    loseBeforeArrival(shell, "write", []);
    await press();

    await saysNotKnown();
    expect(noticeIsShown("Restored")).toBe(false);
    expect(shell.writes()).toHaveLength(1);
  });
});
