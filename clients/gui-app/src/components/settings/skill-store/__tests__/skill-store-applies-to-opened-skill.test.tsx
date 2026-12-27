import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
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
  PLANNER,
  RELEASE_BOT,
  REVIEW_BOT,
  acmeBotRow,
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
} from "./skill-store-applies-to-test-support";
import { world } from "./skill-store-list-test-support";
import {
  ENVIRONMENT_ID,
  PICKER_NAME,
  SIGNED_IN_USER,
  UNAVAILABLE_WHILE_WAITING,
  WHOLE_ENVIRONMENT,
  answered,
  appliesToButton,
  dropFiles,
  findListRow,
  findNotice,
  minutesAgo,
  mountSkillsPage,
  tooltipOf,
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

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  vi.useRealTimers();
});

describe("Who gets it in an opened skill", () => {
  it("says who loses it from the panel as it stands, and sends on the base seen when the panel opened", async () => {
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

  it("sends a widening with no line about who loses it", async () => {
    const shell = shellWithSkill(skillAppliedTo([RELEASE_BOT]));
    const { user, panel } = await openPicker(shell, "Only Release bot");

    await user.click(whoChoice(panel, "environment"));
    expect(lossLine(panel)).toBeNull();
    await user.click(applyButton(panel));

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

  it("is where Tab goes from the skill's Close", async () => {
    mountSkillsPage(
      shellWithSkill(teamSkill({ skillId: "notes" })),
      "team",
      "admin",
    );
    const user = setupUser();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    act(() => within(dialog).getByRole("button", { name: "Close" }).focus());
    await user.tab();

    expect(document.activeElement).toBe(appliesToButton(dialog, "All of Acme"));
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

    await user.click(
      await within(dialog).findByRole("button", {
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
