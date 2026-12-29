import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  CANNOT_OPEN,
  PLANNER,
  REVIEW_BOT,
  ROADMAP,
  WHOLE_TASK,
  acmeBotRow,
  chosenCount,
  lossLine,
  rowsIn,
  shellWithSkill,
  skillAppliedTo,
  teamSkill,
  openPicker,
  pickOnly,
  press,
  applyButton,
  roadmapRows,
} from "./skill-store-applies-to-test-support";
import {
  ACME_PLACE,
  PICKER_NAME,
  answered,
  appliesToButton,
  environmentRow,
  findNotice,
  taskRow,
  unmountSkillsPage,
  whoChoice,
  type Place,
} from "./skill-store-test-support";

const HIDDEN_BOT: Place = {
  kind: "bot",
  taskId: "task-secret",
  chatId: "chat-secret",
  name: null,
};
const HIDDEN_TASK: Place = {
  kind: "factory",
  taskId: "task-plans",
  name: null,
};

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  vi.useRealTimers();
});

describe("only some tasks and bots", () => {
  it("stand each bot under its task, and one found by its name alone under the task's name, which has no box and says why while the bot is locked", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    // Each bot answered apart from its task, before it or after.
    shell.places = [
      environmentRow(ACME_PLACE),
      acmeBotRow(REVIEW_BOT),
      taskRow(ROADMAP.taskId, ROADMAP.name, ACME_PLACE),
      taskRow(REVIEW_BOT.taskId, REVIEW_BOT.taskName, ACME_PLACE),
      acmeBotRow(PLANNER),
    ];
    const { user, panel } = await openPicker(shell, "All of Acme");
    await pickOnly(user, panel);

    expect(rowsIn(panel)).toEqual([
      "[ ] Code review",
      "[ ] Review bot",
      "[ ] Roadmap",
      "[ ] Planner",
    ]);
    expect(roadmapRows(panel)).toEqual(["[ ] Roadmap", "[ ] Planner"]);

    const search = within(panel).getByRole("searchbox");
    await user.type(search, "planner");

    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(["Roadmap", "[ ] Planner"]);
    });

    await user.clear(search);
    await press(user, panel, "Roadmap");
    await user.type(search, "planner");

    await waitFor(() => {
      expect(rowsIn(panel)).toEqual([
        `Roadmap${WHOLE_TASK}`,
        "[x] Planner, locked",
      ]);
    });
  });

  it("lock a ticked task's bots as ticked, drop one picked by itself, and leave them unticked with the task", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { user, panel } = await openPicker(shell, "All of Acme");
    await pickOnly(user, panel);

    await press(user, panel, "Planner");
    expect(roadmapRows(panel)).toEqual(["[ ] Roadmap", "[x] Planner"]);

    await press(user, panel, "Roadmap");
    expect(roadmapRows(panel)).toEqual(["[x] Roadmap", "[x] Planner, locked"]);
    // The task alone is picked: the bot is in it.
    expect(chosenCount(panel)).toBe("1 chosen");

    await press(user, panel, "Roadmap");
    expect(roadmapRows(panel)).toEqual(["[ ] Roadmap", "[ ] Planner"]);
    expect(chosenCount(panel)).toBe("0 chosen");

    await press(user, panel, "Planner");
    await press(user, panel, "Roadmap");
    await user.click(applyButton(panel));

    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toMatchObject([
      {
        appliesTo: {
          kind: "only",
          places: [{ kind: "factory", taskId: "task-roadmap" }],
        },
      },
    ]);
  });

  it("stay ticked while a wide choice is looked at, and stand on top on the way back", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { user, panel } = await openPicker(shell, "All of Acme");
    await pickOnly(user, panel);
    await press(user, panel, "Release bot");
    await press(user, panel, "Review bot");

    await user.click(whoChoice(panel, "environment"));
    await pickOnly(user, panel);

    expect(rowsIn(panel)).toEqual([
      "[ ] Release 2.1",
      "[x] Release bot",
      "[ ] Code review",
      "[x] Review bot",
      "[ ] Roadmap",
      "[ ] Planner",
    ]);
    expect(chosenCount(panel)).toBe("2 chosen");
  });

  it("count what is picked beside Apply, which is off while that is nothing", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { user, panel } = await openPicker(shell, "All of Acme");
    await pickOnly(user, panel);

    expect(chosenCount(panel)).toBe("0 chosen");
    expect(applyButton(panel).hasAttribute("disabled")).toBe(true);

    await press(user, panel, "Planner");
    await press(user, panel, "Review bot");
    expect(chosenCount(panel)).toBe("2 chosen");
    expect(applyButton(panel).hasAttribute("disabled")).toBe(false);

    await press(user, panel, "Planner");
    await press(user, panel, "Review bot");
    // A wide choice needs nothing ticked.
    await user.click(whoChoice(panel, "all_users"));
    expect(applyButton(panel).hasAttribute("disabled")).toBe(false);
  });

  it("hold one the person cannot open ticked and locked, with its reason, and never under another's task", async () => {
    const shell = shellWithSkill(
      skillAppliedTo([REVIEW_BOT, HIDDEN_BOT, HIDDEN_TASK]),
    );
    const { user, panel } = await openPicker(shell, "Only Review bot +2");
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    const onTop = [
      "[ ] Code review",
      "[x] Review bot",
      "A task",
      "[x] A bot, locked",
      "[x] A task, locked",
    ];

    expect(rowsIn(panel).slice(0, onTop.length)).toEqual(onTop);
    expect(within(panel).getAllByText(CANNOT_OPEN)).toHaveLength(2);
    expect(chosenCount(panel)).toBe("1 chosen");

    await user.click(whoChoice(panel, "environment"));
    await pickOnly(user, panel);
    expect(rowsIn(panel).slice(0, onTop.length)).toEqual(onTop);
  });

  it("never send one the person cannot open, which keeps the skill, and leave Apply off when only such are left", async () => {
    const shell = shellWithSkill(skillAppliedTo([REVIEW_BOT, HIDDEN_BOT]));
    shell.addVersion("notes-v2", { "SKILL.md": "Notes.\n" }, {});
    shell.onWrite = () =>
      answered({ outcome: "live", skillId: "notes", version: "notes-v2" });
    const { user, panel } = await openPicker(shell, "Only Review bot +1");
    const dialog = screen.getByRole("dialog", { name: "notes" });

    await press(user, panel, "Review bot");
    expect(chosenCount(panel)).toBe("0 chosen");
    expect(applyButton(panel).hasAttribute("disabled")).toBe(true);

    await press(user, panel, "Release bot");
    expect(lossLine(panel)).toBe("Removed from Review bot.");
    // What the button says next is what the write left, not a new read.
    shell.hold("list");
    await user.click(applyButton(panel));

    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "notes",
        base: "notes-v1",
        appliesTo: {
          kind: "only",
          places: [
            { kind: "bot", taskId: "task-release", chatId: "chat-release" },
          ],
        },
        reason: `${PICKER_NAME}: Only Release bot +1`,
      },
    ]);
    expect(appliesToButton(dialog, "Only Release bot +1")).toBeTruthy();
  });
});
