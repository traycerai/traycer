import "../../../../../__tests__/test-browser-apis";
import { OWN_SOURCE_NAME } from "@/lib/skill-store/skill-store-words";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  PERSONAL_OWNER,
  RELEASE_BOT,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  botPictureIn,
  findListRow,
  rowAround,
  searchBoxText,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  turnable,
} from "./skill-store-test-support";
import {
  box,
  chips,
  columnHead,
  groupBy,
  heading,
  openFilter,
  releaseBot,
  searchBox,
  showsRows,
  showsRowsInOrder,
  sortBy,
  sortedBy,
  sortsOffered,
  sortOf,
  table,
  world,
} from "./skill-store-list-test-support";
import {
  browseReleaseBot,
  mountBesideReleaseBot,
  releaseBotRow,
  shellWithReleaseBot,
  wholeListLink,
} from "./skill-bot-table-test-support";

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

/** What "Filter" offers of where a skill comes from, with how many have it. */
function inheritedFrom(filter: HTMLElement): readonly string[] {
  const section = within(filter).getByText("Inherited from").closest("section");
  if (section === null) throw new Error("no such column in Filter");
  return within(section)
    .getAllByRole("checkbox")
    .map((checkbox) => checkbox.textContent);
}

/**
 * Makes what the page is drawn in the Settings pane it scrolls in, left
 * scrolled down. jsdom's scrollTop holds no value, so this one does.
 */
function paneScrolledDown(): HTMLElement {
  const pane = screen
    .getByRole("tab", { name: "Shared" })
    .closest<HTMLElement>("body > div");
  if (pane === null) throw new Error("the page is drawn in nothing");
  pane.setAttribute("data-settings-panel-pane", "");
  let offset = 400;
  Object.defineProperty(pane, "scrollTop", {
    configurable: true,
    get: () => offset,
    set: (value: number) => {
      offset = value;
    },
  });
  return pane;
}

describe("a bot's table", () => {
  it("opens at the top of the Settings pane each time, though the list was left scrolled down", async () => {
    const shell = shellWithReleaseBot();
    shell.skills = world();
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("epsilon");
    const pane = paneScrolledDown();

    await browseReleaseBot(user, "Acme");

    await waitFor(() => expect(pane.scrollTop).toBe(0));
    pane.scrollTop = 250;
    await browseReleaseBot(user, "Acme");

    await waitFor(() => expect(pane.scrollTop).toBe(0));
  });

  it("stands in place of the list with what reaches the bot, nearest first, each row saying where it comes from", async () => {
    // The world has one skill of another task's bot besides these four.
    const shell = shellWithReleaseBot();
    shell.skills = world();
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("epsilon");

    await browseReleaseBot(user, "Acme");

    await showsRowsInOrder("delta", "alpha", "gamma", "beta");
    const crumb = wholeListLink("Acme")?.parentElement;
    if (!crumb) throw new Error("no line above the bot's table");
    expect(crumb.textContent).toBe("Skills in AcmeRelease bot");
    // Before the bot's name is its picture.
    expect(botPictureIn(crumb, RELEASE_BOT.chatId)).not.toBeNull();
    expect(
      within(table())
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual([
      "",
      "Skill",
      "Inherited from",
      "Source",
      "Mode",
      "On or off, and delete",
    ]);
    expect(sortOf("Inherited from")).toBe("ascending");
    expect(sortedBy()).toBe("Inherited from");
    expect(await sortsOffered(user)).toEqual([
      "Inherited from",
      "Last changed",
      "Name",
      "Source",
      "Mode",
    ]);
    expect(screen.getByText("4 skills")).toBeTruthy();

    // A row says where it comes from twice: what shows, then what the tooltip
    // and a screen reader say. The bot's own shows nothing.
    const own = await findListRow("delta");
    expect(within(own).getByText("Own").className).toContain("sr-only");
    expect(own.textContent).not.toContain("Release bot");
    expect((await findListRow("alpha")).textContent).toContain(
      "Release 2.1Task · Release 2.1",
    );
    const environments = await findListRow("gamma");
    expect(environments.textContent).toContain("AcmeEvery agent in Acme.");
    expect((await findListRow("beta")).textContent).toContain(
      "Acme and everyone's PersonalEvery agent in Acme, and each member's own agents.",
    );
    expect(await tooltipOf(within(environments).getByText("Acme"))).toBe(
      "Every agent in Acme.",
    );

    await user.click(columnHead("Inherited from"));
    await showsRowsInOrder("beta", "gamma", "alpha", "delta");
    expect(sortOf("Inherited from")).toBe("descending");
    expect(sortedBy()).toBe("Inherited from");

    await sortBy(user, "Last changed");
    await showsRowsInOrder("gamma", "alpha", "delta", "beta");
    expect(sortOf("Inherited from")).toBe("none");
    // A head's third press goes back to how a bot's table opens.
    for (const press of ["its own order", "turned round", "as it opened"]) {
      await user.click(columnHead("Skill"));
      expect([press, sortedBy()]).toEqual([
        press,
        press === "as it opened" ? "Inherited from" : "Name",
      ]);
    }
  });

  it("filters and groups by where each comes from", async () => {
    const shell = shellWithReleaseBot();
    shell.skills = world();
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("epsilon");
    await browseReleaseBot(user, "Acme");

    expect(inheritedFrom(await openFilter(user))).toEqual([
      "Own1",
      "Release 2.11",
      "Acme1",
      "Acme and everyone's Personal1",
    ]);
    await user.keyboard("{Escape}");

    await groupBy(user, "Inherited from");

    await showsRows("delta", "alpha", "gamma", "beta");
    for (const label of [
      "Own",
      "Release 2.1",
      "Acme1",
      "Acme and everyone's Personal",
    ])
      expect(heading(label).getAttribute("aria-expanded")).toBe("true");
    // Under its heading a row's cell shows nothing, the task's too.
    expect((await findListRow("alpha")).textContent).not.toContain(
      "Release 2.1Task",
    );

    await user.click(
      box(await openFilter(user), "Acme and everyone's Personal"),
    );
    await user.keyboard("{Escape}");

    await showsRows("beta");
    expect(
      heading("Acme and everyone's Personal").getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByText("1 of 4")).toBeTruthy();

    await user.type(searchBox(), "nothing like it");
    const nothing = await screen.findByText("No skills match.");
    await user.click(
      within(nothing.parentElement ?? nothing).getByRole("button", {
        name: "Clear",
      }),
    );

    await screen.findByText("4 skills");
    expect(wholeListLink("Acme")).toBeTruthy();
  });

  it("leaves the whole list as it was for the way back, keeps its own through a visit to History, and opens clean the next time", async () => {
    const shell = shellWithReleaseBot();
    shell.skills = world();
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("epsilon");
    await user.type(searchBox(), "eps");
    await groupBy(user, "Source");
    await user.click(box(await openFilter(user), OWN_SOURCE_NAME));
    await user.keyboard("{Escape}");

    await browseReleaseBot(user, "Acme");

    expect(searchBoxText()).toBe("");
    expect(chips()).toEqual([]);
    await showsRows("delta", "alpha", "gamma", "beta");
    await user.type(searchBox(), "delta");
    await user.click(screen.getByRole("tab", { name: "History" }));
    await user.click(screen.getByRole("tab", { name: "Shared" }));
    expect(wholeListLink("Acme")).toBeTruthy();
    expect(searchBoxText()).toBe("delta");

    await user.click(screen.getByRole("button", { name: "Skills in Acme" }));

    expect(wholeListLink("Acme")).toBeNull();
    expect(searchBoxText()).toBe("eps");
    expect(columnHead("Who gets it")).toBeTruthy();
    expect(chips()).toEqual([OWN_SOURCE_NAME]);
    expect(heading(OWN_SOURCE_NAME)).toBeTruthy();

    await browseReleaseBot(user, "Acme");

    expect(searchBoxText()).toBe("");
    await showsRows("delta", "alpha", "gamma", "beta");
    expect(
      within(table()).queryByRole("button", {
        name: new RegExp(`^${OWN_SOURCE_NAME}`),
      }),
    ).toBeNull();
  });

  it("asks before turning one of Traycer's off there, where others get it too, and keeps it in place for the same switch to turn on", async () => {
    const shell = shellWithReleaseBot();
    shell.traycerSkills = [traycerSkill({ name: "traycer-review" })];
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("traycer-review");
    await browseReleaseBot(user, "Acme");
    const onOff = within(await findListRow("traycer-review")).getByRole(
      "switch",
    );

    await user.click(onOff);
    const question = await screen.findByRole("dialog", {
      name: "Turn off traycer-review?",
    });
    await user.click(
      within(question).getByRole("button", { name: "Turn off" }),
    );

    await waitFor(() => {
      expect(shell.traycerSkills[0].off).not.toBeNull();
      expect(onOff.getAttribute("aria-checked")).toBe("false");
    });
    expect(
      within(await findListRow("traycer-review")).getByRole("switch"),
    ).toBe(onOff);
  });

  it("asks before turning off a skill that others get too, and turns one off at once that only the bot gets", async () => {
    const shell = shellWithReleaseBot();
    shell.skills = [
      turnable(
        skillOn(TEAM_OWNER, "shared", [releaseBot, WHOLE_ENVIRONMENT]),
        true,
      ),
      turnable(skillOn(TEAM_OWNER, "own", [releaseBot]), true),
    ];
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("own");
    await browseReleaseBot(user, "Acme");

    await user.click(within(await findListRow("shared")).getByRole("switch"));
    const question = await screen.findByRole("dialog", {
      name: "Turn off shared?",
    });
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(within(await findListRow("own")).getByRole("switch"));

    await waitFor(() => {
      expect(shell.writes()).toMatchObject([{ kind: "turn", on: false }]);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("can be filtered and grouped by on or off", async () => {
    const shell = shellWithReleaseBot();
    shell.skills = [
      turnable(skillOn(TEAM_OWNER, "alpha", [releaseBot]), true),
      turnable(skillOn(TEAM_OWNER, "beta", [releaseBot]), false),
    ];
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("beta");
    await browseReleaseBot(user, "Acme");

    await user.click(box(await openFilter(user), "Off"));
    await user.keyboard("{Escape}");
    await showsRows("beta");
    await user.click(box(await openFilter(user), "Off"));
    await user.keyboard("{Escape}");
    await groupBy(user, "On or off");

    await waitFor(() => {
      expect(heading("On").textContent).toBe("On1");
    });
    expect(heading("Off").textContent).toBe("Off1");
  });

  it("marks a skill the bot does not use, having a nearer one of its name, and counts it", async () => {
    const shell = shellWithReleaseBot();
    shell.skills = [
      skillWithCopy(TEAM_OWNER, "gamma", {
        places: [releaseBot],
        name: "review",
      }),
      skillWithCopy(TEAM_OWNER, "beta", {
        places: [WHOLE_ENVIRONMENT],
        name: "review",
      }),
    ];
    const user = mountBesideReleaseBot(shell, "admin");
    await screen.findAllByRole("button", { name: /^review/ });
    expect(screen.queryByText("not in use")).toBeNull();

    await browseReleaseBot(user, "Acme");

    const marked = await screen.findByText("not in use");
    expect(rowAround(marked).textContent).toContain("Every agent in Acme.");
    expect(await tooltipOf(marked)).toBe(
      "Another skill with this name is used instead.",
    );
    expect(screen.getByText("2 skills")).toBeTruthy();
  });

  it("opens on Personal's page for a bot there, and names Personal's own Personal", async () => {
    const shell = shellWithReleaseBot();
    shell.places = [releaseBotRow(PERSONAL_PLACE)];
    shell.skills = world();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillOn(PERSONAL_OWNER, "gamma", [WHOLE_ENVIRONMENT]),
    ]);
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("epsilon");

    await browseReleaseBot(user, "Personal");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    const row = await findListRow("gamma");
    expect(row.textContent).toContain("PersonalEvery agent in your Personal.");
    expect(await tooltipOf(within(row).getByText("Personal"))).toBe(
      "Every agent in your Personal.",
    );
    expect(inheritedFrom(await openFilter(user))).toEqual(["Personal1"]);
  });

  it("gives way to the whole list of an environment picked in the sidebar, and does not come back with the first one", async () => {
    const shell = shellWithReleaseBot();
    shell.skills = world();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillOn(PERSONAL_OWNER, "personal-one", [WHOLE_ENVIRONMENT]),
    ]);
    const user = mountBesideReleaseBot(shell, "admin");
    await findListRow("epsilon");
    await browseReleaseBot(user, "Acme");

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });

    await findListRow("personal-one");
    expect(wholeListLink("Personal")).toBeNull();
    expect(columnHead("Who gets it")).toBeTruthy();

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });

    await findListRow("epsilon");
    expect(wholeListLink("Acme")).toBeNull();
  });
});
