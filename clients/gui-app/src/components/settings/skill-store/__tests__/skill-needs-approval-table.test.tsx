import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  RELEASE_BOT,
  TEAM_OWNER,
  TEAM_PICK,
  WHOLE_ENVIRONMENT,
  newSkillWaiting,
  skillOn,
} from "./skill-list-world";
import {
  SkillStoreShell,
  byBot,
  byPerson,
  bySource,
  minutesAgo,
  mountSkillsPageForPick,
  needsApprovalRowButtons,
  openNeedsApproval,
  said,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  selectionBar,
} from "./skill-store-test-support";
import { box, chips, openFilter } from "./skill-store-list-test-support";
import { tickSkill } from "./skill-needs-approval-test-support";

afterEach(unmountSkillsPage);

function waitingOn(
  name: string,
  change: Omit<Parameters<typeof waitingChange>[0], "version">,
): ListedSkill {
  return {
    ...skillOn(TEAM_OWNER, name, [WHOLE_ENVIRONMENT]),
    waiting: [waitingChange({ version: `${name}-w`, ...change })],
  };
}

async function mountWaiting(): Promise<{
  readonly user: UserEvent;
  readonly table: HTMLElement;
}> {
  const shell = new SkillStoreShell();
  shell.skills = [
    waitingOn("alpha", { by: byBot("Scribe"), at: minutesAgo(5) }),
    waitingOn("gamma", {
      by: bySource("acme/skills"),
      places: [RELEASE_BOT],
      at: minutesAgo(60),
    }),
    waitingOn("beta", { by: byPerson("Dana"), at: minutesAgo(180) }),
    newSkillWaiting("delta", [WHOLE_ENVIRONMENT], 30),
  ];
  mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
  return { user: userEvent.setup(), table: await openNeedsApproval() };
}

async function listsInOrder(
  table: HTMLElement,
  ...names: readonly string[]
): Promise<void> {
  await waitFor(() => {
    expect(needsApprovalRowButtons(table, false).map(said)).toEqual(names);
  });
}

describe("the table over Needs approval", () => {
  it("opens with the newest first, which When says, and sorts by a head that is pressed", async () => {
    const { user, table } = await mountWaiting();
    const head = (name: string) => within(table).getByRole("button", { name });
    const sorted = () =>
      within(table)
        .getAllByRole("columnheader")
        .flatMap((column) => {
          const order = column.getAttribute("aria-sort") ?? "none";
          return order === "none" ? [] : [`${column.textContent} ${order}`];
        });
    await listsInOrder(table, "alpha", "delta", "gamma", "beta");
    expect(sorted()).toEqual(["When descending"]);

    await user.click(head("When"));
    await listsInOrder(table, "beta", "gamma", "delta", "alpha");
    expect(sorted()).toEqual(["When ascending"]);
    await user.click(head("When"));
    await listsInOrder(table, "alpha", "delta", "gamma", "beta");
    await user.click(head("Skill"));
    await listsInOrder(table, "alpha", "beta", "delta", "gamma");
    expect(sorted()).toEqual(["Skill ascending"]);
    await user.click(head("When"));
    await listsInOrder(table, "alpha", "delta", "gamma", "beta");
  });

  it("filters by what, whose and who gets it, and keeps the ticks of rows that the filter leaves", async () => {
    const { user, table } = await mountWaiting();
    await tickSkill(user, table, "alpha");
    await tickSkill(user, table, "gamma");
    const filter = await openFilter(user);
    expect(box(filter, "Change").textContent).toBe("Change2");

    await user.click(box(filter, "Change"));
    await listsInOrder(table, "alpha", "beta");
    expect(within(selectionBar()).getByText("1 selected")).toBeTruthy();
    await user.click(box(filter, "Dana"));
    await listsInOrder(table, "beta");
    await user.keyboard("{Escape}");
    expect(chips()).toEqual(["Change", "Dana"]);

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await listsInOrder(table, "alpha", "delta", "gamma", "beta");
    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();
  });

  it("finds a skill by its name, and says so when none matches", async () => {
    const { user, table } = await mountWaiting();
    const search = screen.getByRole("searchbox", { name: "Search changes" });

    await user.type(search, "gam");
    await listsInOrder(table, "gamma");
    await user.type(search, "x");
    expect(await within(table).findByText("Nothing matches.")).toBeTruthy();

    await user.click(within(table).getByRole("button", { name: "Clear" }));
    await listsInOrder(table, "alpha", "delta", "gamma", "beta");
    expect(document.activeElement).toBe(search);
  });

  it("has a heading for a deletion that is in effect here, whose skill nobody here gets", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      waitingOn("alpha", { at: minutesAgo(5) }),
      {
        ...waitingOn("legacy", {
          name: "legacy",
          gone: true,
          at: minutesAgo(60),
        }),
        inUse: null,
      },
    ];
    mountSkillsPageForPick(shell, TEAM_PICK, "admin", {});
    const user = userEvent.setup();
    const table = await openNeedsApproval();

    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Who gets it" }),
    );

    await listsInOrder(table, "alpha", "legacy");
    expect(
      within(table)
        .getAllByRole("button", { expanded: true })
        .map((heading) => heading.textContent),
    ).toContain("Not in use1");
  });

  it("selects only what no folded heading hides", async () => {
    const { user, table } = await mountWaiting();
    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "What" }),
    );
    await user.click(
      await within(table).findByRole("button", { name: /^Change/ }),
    );

    await user.click(
      within(table).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );

    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();
  });

  it("puts the rows under headings by what waits", async () => {
    const { user, table } = await mountWaiting();

    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "What" }),
    );

    await waitFor(() => {
      expect(
        within(table)
          .getAllByRole("button", { expanded: true })
          .map((heading) => heading.textContent),
      ).toEqual(["Change2", "New skill1", "Update1"]);
    });
  });
});
