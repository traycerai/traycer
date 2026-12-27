import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENTS_SWITCH,
  followedSkill,
  openSources,
  pickMore,
  shellWith,
} from "./skill-settings-test-support";
import {
  dismissNotices,
  loseAnswersOnly,
  loseBeforeArrival,
  saysFailed,
  saysNotKnown,
} from "./skill-store-lost-answers-test-support";
import { writableRepository } from "./skill-repository-world";
import {
  SkillStoreShell,
  answered,
  findNotice,
  listedSkill,
  mountSkillsPage,
  selectionBar,
  turnable,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

describe("a change in Sources whose answer is lost", () => {
  it("Stop following says nobody knows, then that it failed, then that it stopped", async () => {
    const shell = shellWith([writableRepository()]);
    shell.skills = [followedSkill("held", "auto_update", "acme/skills", "")];
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const stop = async (): Promise<void> => {
      // A stop that failed leaves its question up.
      if (screen.queryByRole("dialog") === null)
        await pickMore(user, "acme/skills", "Stop following…");
      const question = await screen.findByRole("dialog", {
        name: "Stop following acme/skills?",
      });
      const confirm = within(question).getByRole("button", {
        name: "Stop following",
      });
      await waitFor(() => {
        expect(confirm.hasAttribute("disabled")).toBe(false);
      });
      await user.click(confirm);
    };

    loseBeforeArrival(shell, "repository/stop", ["repository/list"]);
    await stop();
    await saysNotKnown();
    await dismissNotices();
    loseBeforeArrival(shell, "repository/stop", []);
    await stop();
    await saysFailed("Couldn't stop following acme/skills.");
    await dismissNotices();
    loseAnswersOnly(shell, "repository/stop");
    await stop();

    expect(await findNotice("Stopped following acme/skills.")).toBeTruthy();
    expect(shell.callsTo("repository/stop")).toHaveLength(3);
  });

  it("a setting says nobody knows, then that it failed, then stands as it was set", async () => {
    const shell = shellWith([writableRepository()]);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const agents = await screen.findByRole("switch", { name: AGENTS_SWITCH });
    const press = async (): Promise<void> => {
      await waitFor(() => {
        expect(agents.getAttribute("aria-disabled")).toBeNull();
      });
      await user.click(agents);
    };
    const line = "Couldn't stop agents from adding and editing skills.";

    loseBeforeArrival(shell, "settings", ["list"]);
    await press();
    await saysNotKnown();
    await dismissNotices();
    loseBeforeArrival(shell, "settings", []);
    await press();
    await saysFailed(line);
    await dismissNotices();
    loseAnswersOnly(shell, "settings");
    await press();

    await waitFor(() => {
      expect(agents.getAttribute("aria-checked")).toBe("false");
    });
    expect(document.body.textContent).not.toContain(line);
    expect(shell.callsTo("settings")).toHaveLength(3);
  });
});

describe("several at once, where one answer is lost", () => {
  it.each([
    {
      what: "that one was made",
      made: true,
      unread: false,
      said: "Turned off 2 skills.",
    },
    {
      what: "that one was not",
      made: false,
      unread: false,
      said: "Turned off 1 skill. 1 changed meanwhile or couldn't be saved.",
    },
    {
      what: "nothing can tell",
      made: true,
      unread: true,
      said: "Turned off 1 skill. 1 changed meanwhile or may not be saved.",
    },
  ])("says $what", async ({ made, unread, said }) => {
    const shell = new SkillStoreShell();
    shell.skills = ["alpha", "beta"].map((skillId) =>
      turnable(listedSkill({ skillId }), true),
    );
    // By itself the stand-in turns the skill, and answers that it did.
    const turn = shell.onWrite;
    shell.onWrite = (operation) => {
      const lost = operation.skillId === "beta";
      if (lost) shell.losing.add("write");
      else shell.losing.delete("write");
      if (lost && unread) loseBeforeArrival(shell, "list", []);
      return lost && !made
        ? answered({ outcome: "turned", skillId: "beta", on: false })
        : turn(operation);
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    for (const name of ["alpha", "beta"])
      await user.click(
        await screen.findByRole("checkbox", { name: `Select ${name}` }),
      );

    await user.click(
      within(selectionBar()).getByRole("button", { name: "Turn off" }),
    );

    expect(await findNotice(said)).toBeTruthy();
    expect(shell.writes()).toHaveLength(2);
  });
});
