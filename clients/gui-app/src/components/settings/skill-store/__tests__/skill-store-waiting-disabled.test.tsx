import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import {
  SkillStoreShell,
  UNAVAILABLE_WHILE_WAITING,
  binOf,
  chooseSkillMode,
  expectBinOffForWaiting,
  historyVersion,
  minutesAgo,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  type ListedSkill,
  PICKER_NAME,
  whoGetsItButtonName,
  whoChoice,
} from "./skill-store-test-support";
import {
  aChangeWaiting,
  notes,
  shellOf,
  openNotes,
  serverMovesOnTo,
} from "./skill-store-waiting-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

function appliesToOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: whoGetsItButtonName() });
}

/** Whether a control is drawn off for `reason`: pressable for its tooltip, not natively disabled, and describing the reason at rest. */
function isOffWith(control: HTMLElement, reason: string): boolean {
  return (
    control.getAttribute("aria-disabled") === "true" &&
    control.getAttribute("aria-description") === reason &&
    !control.hasAttribute("disabled")
  );
}

/** {@link isOffWith} a waiting change. */
function isOffForWaiting(control: HTMLElement): boolean {
  return isOffWith(control, UNAVAILABLE_WHILE_WAITING);
}

/** Whether a control is off the way a write on its way draws Restore this version: natively disabled, with no tooltip and no description. */
function isOffInSilence(control: HTMLElement): boolean {
  return (
    control.hasAttribute("disabled") &&
    control.getAttribute("aria-disabled") === null &&
    !control.hasAttribute("aria-description") &&
    tooltipTextNear(control) === null
  );
}

/** Whether "Who gets it" is off without a word: by `aria-disabled` alone, so it can take the keyboard back, with no tooltip and no description. */
function isAppliesToOffInSilence(control: HTMLElement): boolean {
  return (
    control.getAttribute("aria-disabled") === "true" &&
    !control.hasAttribute("disabled") &&
    !control.hasAttribute("aria-description") &&
    tooltipTextNear(control) === null
  );
}

describe("a change that waits on an opened skill", () => {
  const WHO = [
    { who: "a reviewer", reviewer: true, role: "admin" },
    { who: "a member", reviewer: false, role: "editor" },
  ] as const;

  it.each([
    { ...WHO[0], reason: UNAVAILABLE_WHILE_WAITING },
    { ...WHO[1], reason: "Only admins change this." },
  ])(
    "draws Who gets it off for $who, saying why by focus and by hover, and a press opens no panel",
    async ({ reviewer, role, reason }) => {
      const shell = shellOf(
        notes("v2", { reviewer, waiting: aChangeWaiting() }),
      );
      shell.reviewer = reviewer;
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      const dialog = await openNotes(user);
      const appliesTo = appliesToOf(dialog);

      expect(isOffWith(appliesTo, reason)).toBe(true);
      expect(await tooltipOf(appliesTo)).toBe(reason);
      await user.hover(appliesTo);
      expect((await screen.findByRole("tooltip")).textContent).toBe(reason);
      await user.click(appliesTo);
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
      expect(shell.writes()).toEqual([]);
    },
  );

  it.each(WHO)(
    "draws Delete off for $who, saying why by focus and by hover, and a press asks nothing",
    async ({ reviewer, role }) => {
      const shell = shellOf(
        notes("v2", { reviewer, waiting: aChangeWaiting() }),
      );
      shell.reviewer = reviewer;
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      const bin = binOf(await openNotes(user), "notes");

      expectBinOffForWaiting(bin);
      expect(await tooltipOf(bin)).toBe(UNAVAILABLE_WHILE_WAITING);
      await user.hover(bin);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        UNAVAILABLE_WHILE_WAITING,
      );
      await user.click(bin);
      await user.keyboard("{Enter}");
      await user.keyboard(" ");
      expect(
        screen.queryByRole("dialog", { name: "Delete notes?" }),
      ).toBeNull();
      expect(shell.writes()).toEqual([]);
    },
  );
});

describe("History while a change waits on the skill", () => {
  /** The skill was deleted at v2, brought back at v3 and edited at v4. */
  function deletedThenRestored(skill: ListedSkill): SkillStoreShell {
    const shell = shellOf(skill);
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
    return shell;
  }

  async function openHistory(user: UserEvent): Promise<HTMLElement> {
    const dialog = await openNotes(user);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await within(dialog).findAllByRole("listitem");
    return dialog;
  }

  const restoreThisVersion = (dialog: HTMLElement): HTMLElement | null =>
    within(dialog).queryByRole("button", { name: "Restore this version" });

  it("draws Restore this version off on an older version, saying why, and a press sends no restore; the current version and the deletion have none", async () => {
    const shell = deletedThenRestored(
      notes("v4", { waiting: aChangeWaiting() }),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openHistory(user);

    await user.click(
      within(dialog).getByRole("button", { name: /First draft/ }),
    );
    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    expect(isOffForWaiting(restore)).toBe(true);
    expect(await tooltipOf(restore)).toBe(UNAVAILABLE_WHILE_WAITING);
    await user.click(restore);
    await user.keyboard("{Enter}");
    expect(shell.writes()).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: /Deleted/ }));
    await within(dialog).findByText(/Agents stopped using it/);
    expect(restoreThisVersion(dialog)).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: /Second draft/ }),
    );
    await within(dialog).findByText("This version");
    expect(restoreThisVersion(dialog)).toBeNull();
  });
});

describe("what a waiting change leaves out of a skill because it does not apply", () => {
  it("draws no Restore this version on a reviewer's skill with nothing shared, and Who gets it is off without a word", async () => {
    const shell = shellOf(
      notes("v2", { shared: null, waiting: aChangeWaiting() }),
    );
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);

    expect(isAppliesToOffInSilence(appliesToOf(dialog))).toBe(true);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    await within(dialog).findByText("This version");
    expect(
      within(dialog).queryByRole("button", { name: "Restore this version" }),
    ).toBeNull();
  });
});

describe("a control that is off for a reason other than a waiting change", () => {
  it("is off without a reason while a write is on its way: Who gets it, Restore this version and Delete", async () => {
    const shell = shellOf(notes("v3", {}));
    shell.histories.set("notes", [
      historyVersion({
        version: "v1",
        reason: "First draft",
        at: minutesAgo(120),
      }),
      historyVersion({
        version: "v3",
        reason: "Second draft",
        at: minutesAgo(60),
      }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    expect(restore.hasAttribute("disabled")).toBe(false);
    const finishWrite = shell.hold("write");

    chooseSkillMode(dialog, "frozen");

    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
    expect(isAppliesToOffInSilence(appliesToOf(dialog))).toBe(true);
    expect(isOffInSilence(restore)).toBe(true);
    const bin = binOf(dialog, "notes");
    expect(bin.getAttribute("aria-disabled")).toBe("true");
    expect(bin.hasAttribute("aria-description")).toBe(false);
    expect(await tooltipOf(bin)).toBe("Delete");
    await user.click(bin);
    expect(screen.queryByRole("dialog", { name: "Delete notes?" })).toBeNull();
    finishWrite();
  });
});

describe("a change that starts waiting while the person is answering something", () => {
  /** The skill, with a bot to narrow it to, opened on its Who gets it panel. */
  async function openPanel(user: UserEvent): Promise<{
    readonly shell: SkillStoreShell;
    readonly harness: TeamPageHarness;
    readonly dialog: HTMLElement;
    readonly panel: HTMLElement;
  }> {
    const shell = shellOf(notes("v2", {}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const dialog = await openNotes(user);
    await user.click(appliesToOf(dialog));
    const panel = await screen.findByRole("dialog", { name: PICKER_NAME });
    return { shell, harness, dialog, panel };
  }

  const waitingNotes = (): ListedSkill =>
    notes("v2", { waiting: aChangeWaiting() });

  it("closes the Who gets it panel", async () => {
    const user = userEvent.setup();
    const { shell, harness, dialog } = await openPanel(user);

    await serverMovesOnTo(shell, harness, waitingNotes());

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
    });
    expect(isOffForWaiting(appliesToOf(dialog))).toBe(true);
    expect(shell.writes()).toEqual([]);
  });

  it("closes the question Narrow notes? and sends nothing", async () => {
    const user = userEvent.setup();
    const { shell, harness, panel } = await openPanel(user);
    await user.click(whoChoice(panel, "only"));
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    await screen.findByRole("dialog", { name: "Narrow notes?" });

    await serverMovesOnTo(shell, harness, waitingNotes());

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Narrow notes?" }),
      ).toBeNull();
    });
    expect(shell.writes()).toEqual([]);
  });

  it("closes the question Delete notes? and sends nothing", async () => {
    const shell = shellOf(notes("v2", {}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    await user.click(binOf(dialog, "notes"));
    await screen.findByRole("dialog", { name: "Delete notes?" });

    await serverMovesOnTo(shell, harness, waitingNotes());

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Delete notes?" }),
      ).toBeNull();
    });
    expect(shell.writes()).toEqual([]);
    // The bin has the keyboard again, and with it its tooltip open.
    expect(isOffForWaiting(binOf(dialog, "notes"))).toBe(true);
  });
});
