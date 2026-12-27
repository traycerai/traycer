import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import type { SkillsRoute } from "@traycer-clients/shared/host-client/skills-request";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEN_MINUTES_AGO, notes } from "./skill-store-actions-test-support";
import {
  dismissNotices,
  loseAnswersOnly,
  loseBeforeArrival,
  saysFailed,
  saysNotKnown,
} from "./skill-store-lost-answers-test-support";
import {
  PICKER_NAME,
  SkillStoreShell,
  answered,
  appliesToButton,
  binOf,
  chooseSkillMode,
  findListRow,
  findNotice,
  mountSkillsPage,
  traycerSkill,
  turnable,
  unmountSkillsPage,
  versionOf,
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

/** `text`'s fingerprint as the store makes it, which the page compares with its own. */
async function sha256Of(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function anEdit(): Promise<Control> {
  const shell = shellOfNotes();
  const edited = `${SKILL_MD}Date them.`;
  const sha256 = await sha256Of(edited);
  shell.onWrite = () => {
    shell.versions.set("v2", {
      ...versionOf("v2", { "SKILL.md": edited }, { name: "notes" }),
      files: [{ path: "SKILL.md", sha256 }],
    });
    shell.skills = [
      turnable(
        notes({
          shared: "v2",
          inUse: {
            version: "v2",
            name: "notes",
            description: null,
            places: [{ kind: "environment" }],
            changedAt: TEN_MINUTES_AGO,
          },
        }),
        true,
      ),
    ];
    return answered({ outcome: "live", skillId: "notes", version: "v2" });
  };
  const { user, dialog } = await openNotes(shell);
  await user.click(await within(dialog).findByRole("button", { name: "Edit" }));
  await user.type(
    within(dialog).getByRole("textbox", { name: "Text of SKILL.md" }),
    "Date them.",
  );
  return {
    shell,
    press: async () => {
      const save = within(dialog).getByRole("button", { name: /^Save/ });
      await isBack(save);
      await user.click(save);
    },
    shown: async () => {
      await findNotice("Saved");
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
    readonly line: string;
  }>([
    {
      what: "its switch",
      open: () => switchOf(shellOfNotes(), "notes"),
      route: "write",
      line: "Couldn't turn notes off.",
    },
    {
      what: "its mode",
      open: theMode,
      route: "write",
      line: "Couldn't update notes.",
    },
    {
      what: "who gets it",
      open: whoGetsIt,
      route: "write",
      line: "Couldn't change where notes applies.",
    },
    {
      what: "an edit",
      open: anEdit,
      route: "write",
      line: "Couldn't save notes.",
    },
    {
      what: "a deletion",
      open: aDeletion,
      route: "write",
      line: "Couldn't delete notes.",
    },
  ])(
    "$what: says it failed where nothing was made, and what a success says where only the answer was lost",
    async ({ open, route, line }) => {
      const { shell, press, shown } = await open();

      loseBeforeArrival(shell, route, []);
      await press();
      await saysFailed(line);
      await dismissNotices();
      loseAnswersOnly(shell, route);
      await press();
      await shown();

      expect(document.body.textContent).not.toContain(line);
      // Each press was sent once.
      expect(shell.callsTo(route)).toHaveLength(2);
    },
  );

  it("the switch of one of Traycer's: says nobody knows where the skills can't be read, then that it failed, then nothing where it was made", async () => {
    const shell = new SkillStoreShell();
    shell.traycerSkills = [traycerSkill({ name: "traycer-review" })];
    const { press, shown } = await switchOf(shell, "traycer-review");

    loseBeforeArrival(shell, "traycer-skill", ["list"]);
    await press();
    await saysNotKnown();
    await dismissNotices();
    loseBeforeArrival(shell, "traycer-skill", []);
    await press();
    await saysFailed("Couldn't turn traycer-review off.");
    await dismissNotices();
    loseAnswersOnly(shell, "traycer-skill");
    await press();
    await shown();

    expect(document.body.textContent).not.toContain("Couldn't");
    expect(shell.callsTo("traycer-skill")).toHaveLength(3);
  });
});
