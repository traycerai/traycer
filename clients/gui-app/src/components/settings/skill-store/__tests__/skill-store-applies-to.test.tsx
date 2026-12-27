import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  EVERY_ROW,
  PLANNER,
  ROADMAP,
  choicesOf,
  chosenCount,
  lossLine,
  openSkillAndPanel,
  pickedChoices,
  rowsIn,
  setupUser,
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
  appliesToButton,
  findNotice,
  listedSkill,
  mountSkillsPage,
  unmountSkillsPage,
  whoChoice,
  type Place,
} from "./skill-store-test-support";

const EVERYONE: Place = { kind: "all_users" };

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

describe("the choices of who gets a skill", () => {
  it("are three, the skill's own picked, with the search and its list under the third alone", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { user, panel } = await openPicker(shell, "All of Acme");

    expect(choicesOf(panel)).toEqual(["environment", "all_users", "only"]);
    expect(pickedChoices(panel)).toEqual(["environment"]);
    expect(within(panel).queryByRole("searchbox")).toBeNull();
    expect(rowsIn(panel)).toEqual([]);

    await pickOnly(user, panel);
    expect(pickedChoices(panel)).toEqual(["only"]);
    expect(within(panel).getByRole("searchbox")).toBeTruthy();
    expect(rowsIn(panel)).toEqual(EVERY_ROW);

    await user.click(whoChoice(panel, "all_users"));
    expect(pickedChoices(panel)).toEqual(["all_users"]);
    expect(within(panel).queryByRole("searchbox")).toBeNull();
    expect(rowsIn(panel)).toEqual([]);
  });

  it.each([
    {
      skill: "everyone",
      places: [EVERYONE],
      reach: "Acme and everyone's Personal",
      picked: "all_users",
      searches: false,
    },
    {
      skill: "a task",
      places: [ROADMAP],
      reach: "Only Roadmap",
      picked: "only",
      searches: true,
    },
  ])(
    "start on the one that says where a skill on $skill is",
    async ({ places, reach, picked, searches }) => {
      const shell = shellWithSkill(skillAppliedTo(places));
      const { panel } = await openPicker(shell, reach);

      expect(pickedChoices(panel)).toEqual([picked]);
      expect(within(panel).queryByRole("searchbox") !== null).toBe(searches);
    },
  );

  it("are two for a Personal skill, the third listing Personal's tasks", async () => {
    const shell = shellWithSkill(
      listedSkill({
        skillId: "own-notes",
        owner: { kind: "user", name: null },
      }),
    );
    mountSkillsPage(shell, "personal", "owner");
    const user = setupUser();
    const panel = await openSkillAndPanel(user, "own-notes", "All your agents");

    expect(choicesOf(panel)).toEqual(["environment", "only"]);
    await user.click(whoChoice(panel, "only"));
    expect(
      await within(panel).findByRole("checkbox", { name: "Journal" }),
    ).toBeTruthy();
  });
});

describe("who loses the skill", () => {
  it.each([
    {
      move: "from everyone to the environment",
      places: [EVERYONE],
      reach: "Acme and everyone's Personal",
      choice: "environment",
      boxes: [],
      line: "Members' own agents lose it.",
    },
    {
      move: "from everyone to one bot",
      places: [EVERYONE],
      reach: "Acme and everyone's Personal",
      choice: "only",
      boxes: ["Planner"],
      line: "Every other agent loses it.",
    },
    {
      move: "from a task to one of its bots",
      places: [ROADMAP],
      reach: "Only Roadmap",
      choice: "only",
      boxes: ["Roadmap", "Planner"],
      line: "Removed from the rest of Roadmap.",
    },
  ] as const)(
    "is said before a move $move is applied, which Apply then sends, leaving the keyboard on Who gets it",
    async ({ places, reach, choice, boxes, line }) => {
      const shell = shellWithSkill(skillAppliedTo(places));
      const { user, panel } = await openPicker(shell, reach);
      const button = appliesToButton(
        screen.getByRole("dialog", { name: "notes" }),
        reach,
      );

      await user.click(whoChoice(panel, choice));
      for (const name of boxes) await press(user, panel, name);
      expect(lossLine(panel)).toBe(line);
      expect(shell.writes()).toEqual([]);

      await user.click(applyButton(panel));

      expect(await findNotice("Applied")).toBeTruthy();
      expect(shell.writes()).toHaveLength(1);
      await waitFor(() => {
        expect(document.activeElement).toBe(button);
      });
    },
  );

  it.each([
    {
      move: "a bot moves to its whole task",
      places: [PLANNER],
      reach: "Only Planner",
      boxes: ["Roadmap"],
    },
    {
      move: "a task and its bot are applied as is",
      places: [ROADMAP, PLANNER],
      reach: "Only Roadmap +1",
      boxes: [],
    },
  ])(
    "is nobody where $move: the task alone is sent, at once and without a word",
    async ({ places, reach, boxes }) => {
      const shell = shellWithSkill(skillAppliedTo(places));
      const { user, panel } = await openPicker(shell, reach);
      await within(panel).findByRole("checkbox", { name: "Planner" });

      for (const name of boxes) await press(user, panel, name);
      expect(roadmapRows(panel)).toEqual([
        "[x] Roadmap",
        "[x] Planner, locked",
      ]);
      expect(chosenCount(panel)).toBe("1 chosen");
      expect(lossLine(panel)).toBeNull();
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
    },
  );
});
