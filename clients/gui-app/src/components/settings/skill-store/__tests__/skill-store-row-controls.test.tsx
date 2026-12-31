import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  binOf,
  chooseMode,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  turnable,
} from "./skill-store-test-support";
import {
  CHECKS,
  DEPLOY,
  NOTES,
  noDialogIsOpen,
  shellOfEveryKind,
} from "./skill-store-row-controls-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

function switchOf(row: HTMLElement, name: string): HTMLElement {
  return within(row).getByRole("switch", { name });
}

describe("a skill's controls in its row", () => {
  // Not the mode, whose list gives it the keyboard back whatever the row does.
  it.each<{
    readonly control: string;
    readonly skill: string;
    readonly of: (row: HTMLElement) => HTMLElement;
  }>([
    {
      control: "box",
      skill: "notes",
      of: (row) => within(row).getByRole("checkbox", { name: "Select notes" }),
    },
    {
      control: "switch",
      skill: "traycer-review",
      of: (row) => switchOf(row, "traycer-review"),
    },
    { control: "bin", skill: "notes", of: (row) => binOf(row, "notes") },
  ])(
    "keep the keyboard on a pressed $control, which is not handed to the name",
    async ({ control: kind, skill, of }) => {
      mountSkillsPage(shellOfEveryKind(), "team", "admin");
      const user = userEvent.setup();
      const control = of(await findListRow(skill));

      await user.click(control);
      // The bin's question opens over the row.
      if (kind === "bin") await user.keyboard("{Escape}");

      await waitFor(() => expect(noDialogIsOpen()).toBe(true));
      await waitFor(() => expect(document.activeElement).toBe(control));
    },
  );

  it("set its mode without opening it", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("notes");

    await chooseMode(user, row, "Mode of notes", "Frozen");

    await findNotice("Set to Frozen.");
    expect(labeledModeSelectOf(row, "Mode of notes").textContent).toBe(
      "Frozen",
    );
    expect(noDialogIsOpen()).toBe(true);
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "notes",
        mode: "frozen",
        reason: "Set to Frozen",
      },
    ]);
  });

  it("open it for a press beside its mode, in the mode's own cell", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("notes");
    const cell = labeledModeSelectOf(row, "Mode of notes").closest(
      "[role=cell]",
    );
    if (cell === null) throw new Error("the mode stands in a cell");

    await user.click(cell);

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
  });

  it("ask before Auto-update replaces the edits made here, and Cancel gives the keyboard back to the mode", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("checks");

    await chooseMode(user, row, "Mode of checks", "Auto-update");
    const question = await screen.findByRole("dialog", {
      name: "Replace your team's edits?",
    });
    await user.click(within(question).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(noDialogIsOpen()).toBe(true));
    expect(document.activeElement).toBe(
      labeledModeSelectOf(row, "Mode of checks"),
    );
    expect(shell.writes()).toEqual([]);
  });

  it.each([
    { kind: "made here", name: "notes" },
    { kind: "imported", name: "checks" },
  ])(
    "delete one $kind once asked, and the keyboard goes to the open tab",
    async ({ name }) => {
      const shell = shellOfEveryKind();
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const row = await findListRow(name);
      expect(await tooltipOf(binOf(row, name))).toBe("Delete");

      await user.click(binOf(row, name));
      const question = await screen.findByRole("dialog");
      expect(within(question).getByText(`Delete ${name}?`)).toBeTruthy();
      await user.click(
        within(question).getByRole("button", { name: "Delete" }),
      );

      await findNotice("Deleted");
      await waitFor(() => {
        expect(screen.queryByRole("button", { name })).toBeNull();
        expect(document.activeElement).toBe(
          screen.getByRole("tab", { name: /^Shared/ }),
        );
      });
      expect(noDialogIsOpen()).toBe(true);
      expect(shell.writes()).toMatchObject([{ kind: "delete", skillId: name }]);
    },
  );

  it("keep the bin of a followed one off and say why, while its switch turns it off", async () => {
    const shell = shellOfEveryKind();
    shell.skills = [NOTES, CHECKS, turnable(DEPLOY, true)];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("deploy");

    expect(await tooltipOf(binOf(row, "deploy"))).toBe(
      "Comes from acme/skills. Turn it off here, or delete it there.",
    );
    await user.click(binOf(row, "deploy"));
    expect(noDialogIsOpen()).toBe(true);
    await user.click(switchOf(row, "deploy"));

    await waitFor(() => {
      expect(switchOf(row, "deploy").getAttribute("aria-checked")).toBe(
        "false",
      );
    });
    expect(shell.writes()).toMatchObject([
      { kind: "turn", skillId: "deploy", on: false },
    ]);
  });

  it("turn one of Traycer's off, and leave it in the list; its bin is off and says why", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("traycer-review");
    const onOff = switchOf(row, "traycer-review");
    expect(await tooltipOf(onOff)).toBe("On. Agents use it.");
    expect(await tooltipOf(binOf(row, "traycer-review"))).toBe(
      "Comes with Traycer. Turn it off instead.",
    );
    await user.click(binOf(row, "traycer-review"));
    expect(noDialogIsOpen()).toBe(true);

    await user.click(onOff);

    await waitFor(() => {
      expect(shell.traycerSkills[0].off).not.toBeNull();
      expect(within(row).queryByTestId("pending-spinner")).toBeNull();
    });
    expect(await tooltipOf(onOff)).toBe("Off. Me turned it off.");
    expect(await findListRow("traycer-review")).toBe(row);
    expect(noDialogIsOpen()).toBe(true);
  });
});
