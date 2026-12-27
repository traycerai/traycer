import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import { encoder, makeFile, skillMarkdown } from "./add-skill-test-support";
import {
  browseReleaseBot,
  mountBesideReleaseBot,
  shellWithReleaseBot,
} from "./skill-bot-table-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  CANNOT_OPEN,
  EVERY_ROW,
  PLANNER,
  RELEASE_BOT,
  REVIEW_BOT,
  ROADMAP,
  TYPING_PAUSE_MS,
  WHOLE_TASK,
  acmeBotRow,
  choicesOf,
  chosenCount,
  lossLine,
  openSkillAndPanel,
  paneOf,
  pickedChoices,
  rowsIn,
  setupUser,
  shellWithSkill,
  skillAppliedTo,
  teamSkill,
} from "./skill-store-applies-to-test-support";
import { world } from "./skill-store-list-test-support";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PICKER_NAME,
  SIGNED_IN_USER,
  UNAVAILABLE_WHILE_WAITING,
  WHOLE_ENVIRONMENT,
  answered,
  appliesToButton,
  dropFiles,
  environmentRow,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  taskRow,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  whoChoice,
  type Place,
  type SkillStoreShell,
} from "./skill-store-test-support";

const EVERYONE: Place = { kind: "all_users" };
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

/** An admin's picker of the team's skill `notes`, opened where its button says `reach`. */
async function openPicker(
  shell: SkillStoreShell,
  reach: string,
): Promise<{ readonly user: UserEvent; readonly panel: HTMLElement }> {
  mountSkillsPage(shell, "team", "admin");
  const user = setupUser();
  const panel = await openSkillAndPanel(user, "notes", reach);
  return { user, panel };
}

/** Picks "only some tasks and bots", and waits for the list. */
async function pickOnly(user: UserEvent, panel: HTMLElement): Promise<void> {
  await user.click(whoChoice(panel, "only"));
  await within(panel).findByRole("checkbox", { name: "Roadmap" });
}

/** Presses the box of the task or bot `name`, once it is listed. */
async function press(
  user: UserEvent,
  panel: HTMLElement,
  name: string,
): Promise<void> {
  await user.click(await within(panel).findByRole("checkbox", { name }));
}

function applyButton(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole("button", { name: "Apply" });
}

/** The Roadmap task and its bot, as the list holds them together. */
function roadmapRows(panel: HTMLElement): readonly string[] {
  return rowsIn(within(panel).getByRole("list", { name: ROADMAP.name }));
}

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
    await user.click(await screen.findByRole("button", { name: "Narrow" }));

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

  it("keep their places while boxes are ticked, and are told anew when the panel opens again", async () => {
    const shell = shellWithSkill(skillAppliedTo([REVIEW_BOT]));
    const { user, panel } = await openPicker(shell, "Only Review bot");

    await press(user, panel, "Review bot");
    await press(user, panel, "Release bot");
    expect(rowsIn(panel)).toEqual([
      "[ ] Code review",
      "[ ] Review bot",
      "[ ] Roadmap",
      "[ ] Planner",
      "[ ] Release 2.1",
      "[x] Release bot",
    ]);

    shell.skills = [skillAppliedTo([RELEASE_BOT])];
    await user.click(applyButton(panel));
    await user.click(await screen.findByRole("button", { name: "Narrow" }));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(
      await waitFor(() => appliesToButton(dialog, "Only Release bot")),
    );
    const again = await screen.findByRole("dialog", { name: PICKER_NAME });
    await within(again).findByRole("checkbox", { name: "Roadmap" });
    expect(rowsIn(again)).toEqual([
      "[ ] Release 2.1",
      "[x] Release bot",
      "[ ] Roadmap",
      "[ ] Planner",
      "[ ] Code review",
      "[ ] Review bot",
    ]);
  });

  it("give way to the matches of a search, in their own order, and are back when the search is empty", async () => {
    const shell = shellWithSkill(skillAppliedTo([REVIEW_BOT]));
    const { user, panel } = await openPicker(shell, "Only Review bot");
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    const search = within(panel).getByRole("searchbox");

    await user.type(search, "bot");
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual([
        "Release 2.1",
        "[ ] Release bot",
        "Code review",
        "[x] Review bot",
      ]);
    });

    await user.clear(search);
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual([
        "[ ] Code review",
        "[x] Review bot",
        "[ ] Roadmap",
        "[ ] Planner",
        "[ ] Release 2.1",
        "[ ] Release bot",
      ]);
    });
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
    await user.click(await screen.findByRole("button", { name: "Narrow" }));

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

describe("the pages of the list", () => {
  it("is all there is to see until it is there, then what the skill is on stands above the others, once", async () => {
    const shell = shellWithSkill(skillAppliedTo([REVIEW_BOT, ROADMAP]));
    // Each page is a task with its bot, as the server sends them.
    shell.places = [
      taskRow(RELEASE_BOT.taskId, RELEASE_BOT.taskName, ACME_PLACE),
      acmeBotRow(RELEASE_BOT),
      taskRow(ROADMAP.taskId, ROADMAP.name, ACME_PLACE),
      acmeBotRow(PLANNER),
      taskRow(REVIEW_BOT.taskId, REVIEW_BOT.taskName, ACME_PLACE),
      acmeBotRow(REVIEW_BOT),
    ];
    shell.placesPageSize = 2;
    const letTheListLoad = shell.hold("places");
    const { panel } = await openPicker(shell, "Only Review bot +1");

    expect(rowsIn(panel)).toEqual([]);
    expect(within(panel).getByText("Loading…")).toBeTruthy();

    letTheListLoad();
    await within(panel).findByRole("checkbox", { name: "Release bot" });
    expect(rowsIn(panel)).toEqual([
      "Code review",
      "[x] Review bot",
      "[x] Roadmap",
      "[ ] Release 2.1",
      "[ ] Release bot",
    ]);
    expect(within(panel).queryByText("Loading…")).toBeNull();

    fireEvent.scroll(paneOf(panel));
    await within(panel).findByRole("checkbox", { name: "Planner" });
    expect(rowsIn(panel)).toEqual([
      "Code review",
      "[x] Review bot",
      "[x] Roadmap",
      "[x] Planner, locked",
      "[ ] Release 2.1",
      "[ ] Release bot",
    ]);

    fireEvent.scroll(paneOf(panel));
    await within(panel).findByRole("checkbox", { name: "Code review" });
    expect(rowsIn(panel)).toEqual([
      "[ ] Code review",
      "[x] Review bot",
      "[x] Roadmap",
      "[x] Planner, locked",
      "[ ] Release 2.1",
      "[ ] Release bot",
    ]);
  });

  it("gives way to what the skill is on, with Retry, when it cannot be read", async () => {
    const shell = shellWithSkill(skillAppliedTo([REVIEW_BOT, ROADMAP]));
    shell.failing.set("places", { kind: "no_response" });
    const { user, panel } = await openPicker(shell, "Only Review bot +1");
    const retry = await within(panel).findByRole("button", { name: "Retry" });

    expect(rowsIn(panel)).toEqual([
      "Code review",
      "[x] Review bot",
      "[x] Roadmap",
    ]);

    shell.failing.delete("places");
    const answer = shell.hold("places");
    await user.click(retry);
    expect(within(panel).getByText("Loading…")).toBeTruthy();
    expect(rowsIn(panel)).toEqual([]);

    answer();
    await within(panel).findByRole("checkbox", { name: "Release bot" });
    expect(rowsIn(panel)).toEqual([
      "[ ] Code review",
      "[x] Review bot",
      "[x] Roadmap",
      "[x] Planner, locked",
      "[ ] Release 2.1",
      "[ ] Release bot",
    ]);
  });

  it("keeps its rows while a later page is on its way, and when that fails, until Retry", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    shell.placesPageSize = 3;
    const { user, panel } = await openPicker(shell, "All of Acme");
    await pickOnly(user, panel);
    const firstPage = ["[ ] Roadmap", "[ ] Planner"];
    const answer = shell.hold("places");

    fireEvent.scroll(paneOf(panel));
    await within(panel).findByText("Loading…");
    expect(rowsIn(panel)).toEqual(firstPage);

    shell.failing.set("places", { kind: "no_response" });
    answer();
    const retry = await within(panel).findByRole("button", { name: "Retry" });
    expect(rowsIn(panel)).toEqual(firstPage);

    fireEvent.scroll(paneOf(panel));
    await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);
    expect(shell.callsTo("places")).toHaveLength(2);

    shell.failing.delete("places");
    await user.click(retry);
    await within(panel).findByRole("checkbox", { name: "Release bot" });
    expect(rowsIn(panel)).toEqual([
      ...firstPage,
      "[ ] Release 2.1",
      "[ ] Release bot",
      "[ ] Code review",
    ]);
  });

  it("says so where the environment has no task", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    shell.places = [environmentRow(ACME_PLACE)];
    const { user, panel } = await openPicker(shell, "All of Acme");

    await user.click(whoChoice(panel, "only"));

    expect(await within(panel).findByText("No tasks or bots")).toBeTruthy();
    expect(within(panel).queryByRole("list")).toBeNull();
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
    "is said before a move $move is applied, and asked about once more",
    async ({ places, reach, choice, boxes, line }) => {
      const shell = shellWithSkill(skillAppliedTo(places));
      const { user, panel } = await openPicker(shell, reach);

      await user.click(whoChoice(panel, choice));
      for (const name of boxes) await press(user, panel, name);
      expect(lossLine(panel)).toBe(line);

      await user.click(applyButton(panel));
      const question = await screen.findByRole("dialog", {
        name: "Narrow notes?",
      });
      expect(within(question).getByText(line)).toBeTruthy();
      expect(shell.writes()).toEqual([]);

      await user.click(
        within(question).getByRole("button", { name: "Narrow" }),
      );
      expect(await findNotice("Applied")).toBeTruthy();
      expect(shell.writes()).toHaveLength(1);
    },
  );

  it("is asked about once: Cancel sends nothing and leaves the keyboard on Who gets it", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { user, panel } = await openPicker(shell, "All of Acme");
    const button = appliesToButton(
      screen.getByRole("dialog", { name: "notes" }),
      "All of Acme",
    );
    await pickOnly(user, panel);
    await press(user, panel, "Planner");
    await user.click(applyButton(panel));
    const question = await screen.findByRole("dialog", {
      name: "Narrow notes?",
    });

    await user.click(within(question).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Narrow notes?" }),
      ).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(button);
    });
    expect(shell.writes()).toEqual([]);
  });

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

      expect(
        screen.queryByRole("dialog", { name: "Narrow notes?" }),
      ).toBeNull();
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

describe("Who gets it in an opened skill", () => {
  it("asks Narrow <name>? with the consequence line and sends on the base seen when the panel opened", async () => {
    const skill = teamSkill({ skillId: "notes", shared: "notes-v1" });
    const shell = shellWithSkill(skill);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    const panel = await openSkillAndPanel(user, "notes", "All of Acme");
    await pickOnly(user, panel);
    const releaseBox = await within(panel).findByRole("checkbox", {
      name: "Release bot",
    });

    // Move the server to v2 while the panel is open.
    shell.skills = [
      teamSkill({
        skillId: "notes",
        shared: "notes-v2",
        inUse: {
          version: "notes-v2",
          name: "notes",
          description: null,
          places: [WHOLE_ENVIRONMENT],
          changedAt: minutesAgo(1),
        },
      }),
    ];
    await harness.queryClient.invalidateQueries({
      queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
    });

    await user.click(releaseBox);
    expect(lossLine(panel)).toBe("Every other agent in Acme loses it.");

    await user.click(applyButton(panel));
    const confirm = await screen.findByRole("dialog", {
      name: "Narrow notes?",
    });
    expect(
      within(confirm).getByText("Every other agent in Acme loses it."),
    ).toBeTruthy();

    await user.click(within(confirm).getByRole("button", { name: "Narrow" }));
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
        reason: `${PICKER_NAME}: Only Release bot`,
      },
    ]);
  });

  it("sends a widening immediately with no line and no question", async () => {
    const shell = shellWithSkill(skillAppliedTo([RELEASE_BOT]));
    const { user, panel } = await openPicker(shell, "Only Release bot");

    await user.click(whoChoice(panel, "environment"));
    expect(lossLine(panel)).toBeNull();
    await user.click(applyButton(panel));

    expect(screen.queryByRole("dialog", { name: "Narrow notes?" })).toBeNull();
    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "notes",
        base: "notes-v1",
        appliesTo: { kind: "environment" },
        reason: `${PICKER_NAME}: All of Acme`,
      },
    ]);
  });

  it.each([
    {
      as: "the environment's",
      places: [WHOLE_ENVIRONMENT],
      reach: "All of Acme",
      boxes: [],
    },
    {
      // Unticked and ticked again, the same two are picked in another order.
      as: "the same two bots'",
      places: [PLANNER, REVIEW_BOT],
      reach: "Only Planner +1",
      boxes: ["Planner", "Planner"],
    },
  ])(
    "writes nothing where the choice is $as, as it was",
    async ({ places, reach, boxes }) => {
      const shell = shellWithSkill(skillAppliedTo(places));
      const { user, panel } = await openPicker(shell, reach);

      for (const name of boxes) await press(user, panel, name);
      await user.click(applyButton(panel));

      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
      });
      expect(
        screen.queryByRole("dialog", { name: "Narrow notes?" }),
      ).toBeNull();
      expect(shell.writes()).toEqual([]);
    },
  );

  it("opens nothing from the button while its change is on the way, and sends no second one", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const finishWrite = shell.hold("write");
    const { user, panel } = await openPicker(shell, "All of Acme");
    await user.click(whoChoice(panel, "all_users"));
    await user.click(applyButton(panel));
    const button = appliesToButton(
      screen.getByRole("dialog", { name: "notes" }),
      "All of Acme",
    );
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("true");
    });

    await user.click(button);
    button.focus();
    await user.keyboard("{Enter}");

    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
    expect(shell.writes()).toHaveLength(1);
    finishWrite();
  });

  it.each(["live_here", "waiting"] as const)(
    "shows Sent for approval when the server answers %s",
    async (outcome) => {
      const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
      shell.onWrite = () => answered({ outcome, skillId: "notes" });
      mountSkillsPage(shell, "team", "editor");
      const user = setupUser();

      const panel = await openSkillAndPanel(user, "notes", "All of Acme");
      await user.click(whoChoice(panel, "all_users"));
      await user.click(applyButton(panel));

      expect(await findNotice("Sent for approval")).toBeTruthy();
    },
  );

  it("says why a bot's own copy under a Traycer skill's name cannot be widened by hand, and gives the button back", async () => {
    const shell = shellWithSkill(
      teamSkill({
        skillId: "copy-review",
        inUse: {
          version: "copy-review-v1",
          name: "traycer-review",
          description: null,
          places: [RELEASE_BOT],
          changedAt: minutesAgo(10),
        },
      }),
    );
    shell.onWrite = () => ({
      status: 409,
      body: { code: "skill_name_bots_and_tasks_only" },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    const panel = await openSkillAndPanel(
      user,
      "traycer-review",
      "Only Release bot",
    );
    await user.click(whoChoice(panel, "environment"));
    await user.click(applyButton(panel));

    const notice = await findNotice(
      "Couldn't change where traycer-review applies.",
    );
    expect(
      within(notice).getByText(
        "Under this name it can apply only to bots and tasks.",
      ),
    ).toBeTruthy();
    const button = appliesToButton(
      screen.getByRole("dialog", { name: "traycer-review" }),
      "Only Release bot",
    );
    await waitFor(() => {
      expect(button.hasAttribute("aria-disabled")).toBe(false);
    });
  });

  it("draws Who gets it off, saying why, while a visible change waits, and opens no panel when it is pressed", async () => {
    const shell = shellWithSkill(
      teamSkill({
        skillId: "notes",
        waiting: [waitingChange({ version: "notes-w1", name: "notes" })],
      }),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    const trigger = appliesToButton(dialog, "All of Acme");

    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(trigger.hasAttribute("disabled")).toBe(false);
    expect(trigger.getAttribute("aria-description")).toBe(
      UNAVAILABLE_WHILE_WAITING,
    );
    expect(await tooltipOf(trigger)).toBe(UNAVAILABLE_WHILE_WAITING);
    await user.click(trigger);
    expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
  });
});

describe("Who gets it in Add skill", () => {
  it("starts on the bot, ticked under the third choice, from that bot's table, and says nobody loses a new skill", async () => {
    const shell = shellWithReleaseBot();
    shell.places.push(acmeBotRow(PLANNER));
    shell.skills = world();
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("epsilon");
    await browseReleaseBot(user, "Acme");
    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");

    await user.click(
      within(dialog).getByRole("button", {
        name: `${PICKER_NAME} Only Release bot`,
      }),
    );
    const panel = await screen.findByRole("dialog", { name: PICKER_NAME });

    expect(pickedChoices(panel)).toEqual(["only"]);
    await within(panel).findByRole("checkbox", { name: "Planner" });
    expect(rowsIn(panel)).toContain("[x] Release bot");
    expect(chosenCount(panel)).toBe("1 chosen");

    await press(user, panel, "Release bot");
    await press(user, panel, "Planner");
    expect(lossLine(panel)).toBeNull();
  });
});
