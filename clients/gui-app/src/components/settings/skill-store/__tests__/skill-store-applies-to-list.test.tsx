import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  PLANNER,
  RELEASE_BOT,
  REVIEW_BOT,
  ROADMAP,
  TYPING_PAUSE_MS,
  acmeBotRow,
  paneOf,
  rowsIn,
  shellWithSkill,
  skillAppliedTo,
  teamSkill,
  openPicker,
  pickOnly,
  press,
  applyButton,
} from "./skill-store-applies-to-test-support";
import {
  ACME_PLACE,
  PICKER_NAME,
  appliesToButton,
  environmentRow,
  taskRow,
  unmountSkillsPage,
  whoChoice,
} from "./skill-store-test-support";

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
