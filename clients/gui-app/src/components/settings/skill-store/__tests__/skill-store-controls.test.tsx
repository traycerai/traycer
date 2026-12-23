import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import {
  SkillStoreShell,
  answered,
  chooseSkillMode,
  expectRemoveOffForWaiting,
  findNotice,
  historyVersion,
  listedSkill,
  modeLabelOf,
  modeSelectOf,
  findListRow,
  mountSkillsPage,
  needsApprovalRowButton,
  openMoreMenu,
  tooltipOf,
  UNAVAILABLE_WHILE_WAITING,
  unmountSkillsPage,
  waitingChange,
  type SkillMode,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

/**
 * A skill with two versions in its history, so a version other than the
 * current one can be chosen. `waiting` puts a change on it.
 */
function shellWithOneSkill(options: {
  readonly reviewer: boolean;
  readonly mode: SkillMode;
  readonly waiting: boolean;
}): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.reviewer = options.reviewer;
  shell.skills = [
    listedSkill({
      skillId: "release-notes",
      reviewer: options.reviewer,
      mode: options.mode,
      shared: "v2",
      inUse: {
        version: "v2",
        name: "release-notes",
        description: "Writes the release notes.",
        places: [{ kind: "environment" }],
        changedAt: Date.now() - 600_000,
      },
      waiting: options.waiting
        ? [
            waitingChange({
              version: "w1",
              by: { person: null, bot: { name: "Scribe" } },
            }),
          ]
        : [],
    }),
  ];
  shell.addVersion("v1", { "SKILL.md": "# Notes\nfirst\n" }, {});
  shell.addVersion("v2", { "SKILL.md": "# Notes\nsecond\n" }, {});
  shell.addVersion("w1", { "SKILL.md": "# Notes\nproposed\n" }, {});
  shell.histories.set("release-notes", [
    historyVersion({ version: "v1", reason: "First draft" }),
    historyVersion({ version: "v2", reason: "Second draft" }),
  ]);
  return shell;
}

async function openSkill(user: UserEvent) {
  await user.click(await findListRow("release-notes"));
  return screen.findByRole("dialog");
}

async function chooseOlderVersion(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<void> {
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  await user.click(
    await within(dialog).findByRole("button", { name: /First draft/ }),
  );
  // The chosen version's comparison carries Restore this version, so it is
  // drawn, or not, only once the comparison is.
  await within(dialog).findByText("This version");
}

const MEMBER_SETTING_TOOLTIP = "Only admins change this.";

describe("a skill's setting dropdown follows its reviewer flag alone, and Remove and Restore are anyone's", () => {
  // An editor may change other settings and is still not a reviewer; a
  // viewer's seat says nothing against a skill whose reviewer flag is set.
  it.each([
    { role: "editor", reviewer: false },
    { role: "viewer", reviewer: true },
    { role: "admin", reviewer: true },
    { role: "admin", reviewer: false },
  ] as const)(
    "a $role seat on a skill with reviewer $reviewer",
    async ({ role, reviewer }) => {
      const shell = shellWithOneSkill({
        reviewer,
        mode: "supervised",
        waiting: false,
      });
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();

      const dialog = await openSkill(user);

      // A person who may not decide still sees how the skill is set.
      const select = modeSelectOf(dialog);
      expect(modeLabelOf(dialog)).toBe("Supervised");
      expect(select.hasAttribute("disabled")).toBe(!reviewer);
      expect(tooltipTextNear(select)).toBe(
        reviewer ? null : MEMBER_SETTING_TOOLTIP,
      );
      expect(within(dialog).getByRole("button", { name: "More" })).toBeTruthy();

      await chooseOlderVersion(user, dialog);
      expect(
        within(dialog).getByRole("button", { name: "Restore this version" }),
      ).toBeTruthy();
    },
  );

  it("turns Restore this version off on a Frozen skill, saying why, and restores once an admin sets it to Supervised", async () => {
    const shell = shellWithOneSkill({
      reviewer: true,
      mode: "frozen",
      waiting: false,
    });
    shell.onWrite = (operation) => {
      if (operation.kind !== "set_mode")
        return answered({
          outcome: "live",
          skillId: "release-notes",
          version: "v3",
        });
      shell.skills = shell.skills.map((skill) => ({
        ...skill,
        mode: "supervised",
      }));
      return answered({
        outcome: "mode_set",
        skillId: "release-notes",
        mode: "supervised",
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);
    await chooseOlderVersion(user, dialog);
    const refused = within(dialog).getByRole("button", {
      name: "Restore this version",
    });
    expect(refused.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(refused)).toBe("Unavailable while it is Frozen.");
    await user.click(refused);
    expect(shell.writes()).toEqual([]);

    chooseSkillMode(dialog, "supervised");
    await findNotice("Set to Supervised.");
    const restore = () =>
      within(dialog).getByRole("button", { name: "Restore this version" });
    await waitFor(() => {
      expect(restore().hasAttribute("aria-disabled")).toBe(false);
      expect(restore().hasAttribute("disabled")).toBe(false);
    });
    await user.click(restore());

    await findNotice("Restored");
    expect(shell.writes().at(-1)).toEqual({
      kind: "restore",
      skillId: "release-notes",
      base: "v2",
      version: "v1",
      reason: "Restored",
    });
  });

  it("offers Remove in the menu to the reviewer", async () => {
    const shell = shellWithOneSkill({
      reviewer: true,
      mode: "self_evolving",
      waiting: false,
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openSkill(user);
    await user.click(within(dialog).getByRole("button", { name: "More" }));

    expect(
      await screen.findByRole("menuitem", { name: "Remove" }),
    ).toBeTruthy();
  });

  it("has no Restore this version on the current version, even for the reviewer", async () => {
    const shell = shellWithOneSkill({
      reviewer: true,
      mode: "self_evolving",
      waiting: false,
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openSkill(user);
    expect(
      dialog.classList.contains(
        "sm:max-w-[min(92vw,52rem,var(--safe-area-width))]",
      ),
    ).toBe(true);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));

    expect(await within(dialog).findByText("Current")).toBeTruthy();
    expect(await within(dialog).findByText("This version")).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Restore this version" }),
    ).toBeNull();
  });

  it("leaves a reviewer the setting and Review, Remove in the menu off and Restore this version off, each saying why, while a change waits", async () => {
    const shell = shellWithOneSkill({
      reviewer: true,
      mode: "self_evolving",
      waiting: true,
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openSkill(user);

    expect(
      within(dialog).getByText("Scribe wants to change this."),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Review" })).toBeTruthy();
    expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false);
    expectRemoveOffForWaiting(await openMoreMenu(user, dialog));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await chooseOlderVersion(user, dialog);
    const restore = within(dialog).getByRole("button", {
      name: "Restore this version",
    });
    expect(restore.getAttribute("aria-disabled")).toBe("true");
    expect(restore.hasAttribute("disabled")).toBe(false);
    expect(restore.getAttribute("aria-description")).toBe(
      UNAVAILABLE_WHILE_WAITING,
    );
    expect(await tooltipOf(restore)).toBe(UNAVAILABLE_WHILE_WAITING);
    await user.click(restore);
    expect(shell.writes()).toEqual([]);
  });
});

describe("a waiting change on the Needs approval strip", () => {
  it.each([{ reviewer: true }, { reviewer: false }])(
    "shows the right controls for a skill with reviewer $reviewer",
    async ({ reviewer }) => {
      const shell = shellWithOneSkill({
        reviewer,
        mode: "supervised",
        waiting: true,
      });
      mountSkillsPage(shell, "team", "editor");

      const strip = await screen.findByRole("region", {
        name: "Needs approval",
      });

      expect(
        needsApprovalRowButton(strip, "release-notes", false),
      ).toBeTruthy();
      expect(
        within(strip).queryByRole("checkbox", {
          name: "Select release-notes",
        }) !== null,
      ).toBe(reviewer);
      expect(
        within(strip).queryByRole("button", { name: "Accept" }) !== null,
      ).toBe(reviewer);
      expect(
        within(strip).queryByRole("button", { name: "Decline" }) !== null,
      ).toBe(reviewer);
      expect(
        within(strip).queryByRole("button", {
          name: "Review with an agent",
        }) !== null,
      ).toBe(reviewer);
      expect(
        within(strip).queryByRole("button", { name: "An admin decides." }) !==
          null,
      ).toBe(!reviewer);
    },
  );

  it("gives the person selection checkboxes and header actions in their own environment", async () => {
    const shell = shellWithOneSkill({
      reviewer: true,
      mode: "supervised",
      waiting: true,
    });
    // A change to a team's skill is the team's to decide, so Personal lists
    // only the person's own.
    shell.skills = shell.skills.map((skill) => ({
      ...skill,
      owner: { kind: "user", name: null },
    }));
    mountSkillsPage(shell, "personal", "owner");

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(
      within(strip).getByRole("checkbox", { name: "Select release-notes" }),
    ).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Decline" })).toBeTruthy();
    expect(
      within(strip).getByRole("button", { name: "Review with an agent" }),
    ).toBeTruthy();
    expect(
      within(strip).queryByRole("button", { name: "An admin decides." }),
    ).toBeNull();
  });
});

describe("the review of a waiting change", () => {
  it("gives the reviewer Decline and Accept, and leaves the change waiting on Close", async () => {
    const shell = shellWithOneSkill({
      reviewer: true,
      mode: "supervised",
      waiting: true,
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(needsApprovalRowButton(strip, "release-notes", false));
    const review = await screen.findByRole("dialog");

    expect(within(review).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();

    await user.click(within(review).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shell.writes()).toEqual([]);
    expect(
      needsApprovalRowButton(
        screen.getByRole("region", { name: "Needs approval" }),
        "release-notes",
        false,
      ),
    ).toBeTruthy();
  });

  it("shows anyone else the same change with no Accept or Decline and no notes about a decision", async () => {
    // Self-evolving: a reviewer would see the "Already in use" note; a member does not.
    const shell = shellWithOneSkill({
      reviewer: false,
      mode: "self_evolving",
      waiting: true,
    });
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(needsApprovalRowButton(strip, "release-notes", false));
    const review = await screen.findByRole("dialog");

    expect(
      within(review).getByText("Change from Scribe", { exact: false }),
    ).toBeTruthy();
    expect(within(review).getByText("Tightened the steps.")).toBeTruthy();
    expect(within(review).getByText("Waiting for an admin")).toBeTruthy();
    expect(within(review).queryByRole("button", { name: "Accept" })).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Decline" }),
    ).toBeNull();
    expect(within(review).queryByText(/Already in use/)).toBeNull();

    const closes = within(review).getAllByRole("button", { name: "Close" });
    await user.click(closes[closes.length - 1]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
