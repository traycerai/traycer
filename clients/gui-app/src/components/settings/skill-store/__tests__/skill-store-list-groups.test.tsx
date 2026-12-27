import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { OWN_SOURCE_NAME } from "@/lib/skill-store/skill-store-words";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  RELEASE_TASK,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
} from "./skill-list-world";
import {
  PERSONAL_ENVIRONMENT_ID,
  SkillStoreShell,
  chooseMode,
  findListRow,
  mountSkillsPage,
  rowAround,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";
import {
  WORLD_NAMES,
  box,
  chips,
  groupBy,
  heading,
  hotfixBot,
  mountWorld,
  openFilter,
  searchBox,
  showsRows,
  skill,
  sortBy,
  sortOf,
  sortedBy,
  table,
  world,
} from "./skill-store-list-test-support";

afterEach(() => {
  unmountSkillsPage();
});

async function pressInGroupMenu(user: UserEvent, item: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

function headingIsOpen(label: string): boolean {
  return heading(label).getAttribute("aria-expanded") === "true";
}

describe("Group by", () => {
  it("puts the rows under headings by who gets it, each with its count and a dot where something waits, which fold", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      ...world(),
      {
        ...skill("zeta", [RELEASE_TASK, hotfixBot], 30),
        waiting: [waitingChange({ version: "w1" })],
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("gamma");

    await groupBy(user, "Who gets it");

    await waitFor(() => {
      expect(heading("Release 2.1").textContent).toContain("3");
    });
    expect(
      within(heading("Release 2.1")).getByText("A change needs approval."),
    ).toBeTruthy();
    expect(
      within(heading("All of Acme")).queryByText("A change needs approval."),
    ).toBeNull();
    // Where the heading is a row's only place, its cell says nothing more.
    expect(
      within(await findListRow("gamma")).queryByText("All of Acme", {
        selector: "[aria-hidden] *",
      }),
    ).toBeNull();
    for (const opener of screen.getAllByRole("button", { name: "zeta" }))
      expect(rowAround(opener).textContent).toContain("Hotfix bot");

    await user.click(heading("All of Acme"));
    await showsRows("alpha", "delta", "beta", "epsilon");
    expect(headingIsOpen("All of Acme")).toBe(false);
  });

  it("starts every heading open, says how a repository comes in by all its skills, folds or opens them all from the menu, and leaves nothing that a search finds under a folded one", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      ...world(),
      {
        ...skill("copied", [WHOLE_ENVIRONMENT], 40),
        source: { kind: "repo", label: "acme/skills", home: "traycer" },
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("gamma");

    await groupBy(user, "Source");

    await showsRows(...WORLD_NAMES);
    expect(headingIsOpen(OWN_SOURCE_NAME)).toBe(true);
    expect(headingIsOpen("acme/skills")).toBe(true);
    expect(heading("acme/skills").textContent).toContain("Followed");
    // The source is in the heading, so the row's cell is empty.
    expect((await findListRow("gamma")).textContent).not.toContain(
      OWN_SOURCE_NAME,
    );

    // A search that leaves only the imported one still says it is followed.
    await user.type(searchBox(), "copied");
    await waitFor(() => {
      expect(heading("acme/skills").textContent).toContain("1");
    });
    expect(heading("acme/skills").textContent).toContain("Followed");
    await user.clear(searchBox());

    await pressInGroupMenu(user, "Fold all");
    await showsRows();
    expect(headingIsOpen(OWN_SOURCE_NAME)).toBe(false);

    await user.type(searchBox(), "copied");
    expect(await screen.findByRole("button", { name: "copied" })).toBeTruthy();
    // It can still be folded.
    await user.click(heading("acme/skills"));
    expect(screen.queryByRole("button", { name: "copied" })).toBeNull();
    await user.clear(searchBox());

    await pressInGroupMenu(user, "Open all");
    await showsRows(...WORLD_NAMES);
  });

  it("puts them under their mode, as Filter counts them, and under on or off, where Traycer's that are off stand too", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      { ...skill("gamma", [WHOLE_ENVIRONMENT], 5), mode: "frozen" },
      skill("alpha", [WHOLE_ENVIRONMENT], 10),
    ];
    shell.traycerSkills = [
      traycerSkill({ name: "traycer-debate" }),
      traycerSkill({ name: "traycer-review", off: { by: "Dana", at: 1 } }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("gamma");

    // Traycer's are on the mode of a skill the app updates.
    const filter = await openFilter(user);
    expect(box(filter, "Auto-update").textContent).toBe("Auto-update2");
    await user.keyboard("{Escape}");

    await groupBy(user, "Mode");
    await waitFor(() => {
      expect(heading("Frozen").textContent).toBe("Frozen1");
    });
    expect(heading("Self-evolving").textContent).toBe("Self-evolving1");
    expect(heading("Auto-update").textContent).toBe("Auto-update2");

    await groupBy(user, "On or off");
    await waitFor(() => {
      expect(heading("On").textContent).toBe("On3");
    });
    expect(heading("Off").textContent).toBe("Off1");
  });
});

describe("the table's row numbers", () => {
  /** The `aria-rowindex` of every row the table holds, top to bottom. */
  function rowIndexes(): number[] {
    return within(table())
      .getAllByRole("row")
      .map((row) => Number(row.getAttribute("aria-rowindex")));
  }

  function upTo(count: number): number[] {
    return Array.from({ length: count }, (_, index) => index + 1);
  }

  it("number the heads and every row, and with headings each heading too, but not what a folded one holds", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    expect(table().getAttribute("aria-rowcount")).toBe("6");
    expect(rowIndexes()).toEqual(upTo(6));

    await groupBy(user, "Who gets it");
    // The heads, four headings and five rows.
    await waitFor(() => {
      expect(table().getAttribute("aria-rowcount")).toBe("10");
    });
    expect(rowIndexes()).toEqual(upTo(10));

    await user.click(heading("Release 2.1"));
    await waitFor(() => {
      expect(table().getAttribute("aria-rowcount")).toBe("8");
    });
    expect(rowIndexes()).toEqual(upTo(8));
  });
});

describe("a heading that folds", () => {
  it("scrolls into view, since a long group folded from its middle ends above it", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    const user = mountWorld();
    await findListRow("gamma");
    await groupBy(user, "Who gets it");
    const folded = heading("Release 2.1");
    scrolled.mockClear();

    await user.click(folded);

    expect(scrolled.mock.contexts).toEqual([folded]);
    scrolled.mockRestore();
  });
});

describe("what was set on the list", () => {
  it("survives a visit to another tab, and another environment starts plain", async () => {
    const shell = new SkillStoreShell();
    shell.skills = world();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillOn(TEAM_OWNER, "personal-one", [WHOLE_ENVIRONMENT]),
    ]);
    mountSkillsPage(shell, "team", "admin");
    // The case goes to Personal too.
    shell.environmentId = null;
    const user = userEvent.setup();
    await findListRow("gamma");
    await sortBy(user, "Name");
    await groupBy(user, "Who gets it");
    const filter = await openFilter(user);
    await user.click(box(filter, "Release 2.1"));
    await user.keyboard("{Escape}");
    await user.click(heading("Release 2.1"));
    await showsRows();

    await user.click(screen.getByRole("tab", { name: "History" }));
    await user.click(screen.getByRole("tab", { name: "Shared" }));

    expect([sortedBy(), sortOf("Skill")]).toEqual(["Name", "ascending"]);
    expect(chips()).toEqual(["Release 2.1"]);
    expect(headingIsOpen("Release 2.1")).toBe(false);

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });

    await findListRow("personal-one");
    expect([sortedBy(), sortOf("Skill")]).toEqual(["Last changed", "none"]);
    expect(chips()).toEqual([]);
  });
});

describe("the keyboard after a save in an opened skill", () => {
  it("is on the skill's row when its window closes, also where the save moved it under another heading", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skill("gamma", [WHOLE_ENVIRONMENT], 5),
      { ...skill("alpha", [WHOLE_ENVIRONMENT], 10), mode: "supervised" },
    ];
    const answer = shell.onWrite;
    shell.onWrite = (operation) => {
      shell.skills = shell.skills.map((each) =>
        each.skillId === operation.skillId
          ? { ...each, mode: "supervised" }
          : each,
      );
      return answer(operation);
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("gamma");
    await groupBy(user, "Mode");
    await user.click(screen.getByRole("button", { name: "gamma" }));
    const dialog = await screen.findByRole("dialog", { name: "gamma" });

    await chooseMode(user, dialog, "Mode", "Supervised");
    // Behind the window, gamma's row is now under alpha's heading.
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /^Supervised/, hidden: true })
          .textContent,
      ).toBe("Supervised2");
    });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "gamma" }),
      ),
    );
  });
});
