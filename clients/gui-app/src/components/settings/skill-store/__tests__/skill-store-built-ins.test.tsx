import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  SkillStoreShell,
  findListRow,
  levelPill,
  listedSkill,
  mountSidebarCount,
  mountSkillsPage,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const READ_FAILED = "Couldn't read Acme's skills.";

/** This environment's copy of a skill Traycer ships, following the app: nothing in use. */
function followingBuiltIn(name: string): ListedSkill {
  return listedSkill({
    skillId: `${name}-copy`,
    builtIn: { name, settled: "app-1" },
    inUse: null,
    waiting: [],
  });
}

function shellWith(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return shell;
}

describe("a built-in's copy in the person's list", () => {
  it("is read beside an ordinary skill even with nothing in use and nothing waiting", async () => {
    mountSkillsPage(
      shellWith(followingBuiltIn("bundled"), listedSkill({ skillId: "notes" })),
      "team",
      "admin",
    );

    expect(await findListRow("notes")).toBeTruthy();
    expect(screen.queryByText(READ_FAILED)).toBeNull();
  });

  it("does not excuse an ordinary skill with nothing in use and nothing waiting, which still fails the read", async () => {
    mountSkillsPage(
      shellWith(
        listedSkill({ skillId: "notes" }),
        listedSkill({ skillId: "empty", inUse: null, waiting: [] }),
      ),
      "team",
      "admin",
    );

    expect(await screen.findByText(READ_FAILED)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Retry" })).not.toHaveLength(
      0,
    );
  });

  it("is not a row, is not found by search and is in no count, while an ordinary skill beside it is", async () => {
    const ordinary = listedSkill({ skillId: "bundled" });
    const copyInUse = listedSkill({
      skillId: "bundled-copy",
      builtIn: { name: "bundled", settled: "app-1" },
      inUse: ordinary.inUse,
    });
    mountSkillsPage(
      shellWith(copyInUse, listedSkill({ skillId: "notes" })),
      "team",
      "admin",
    );
    const user = userEvent.setup();

    await findListRow("notes");
    expect(
      screen.queryByRole("button", { name: /^bundled/, hidden: true }),
    ).toBeNull();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toContain(
      "Skills1",
    );
    expect(levelPill("All", 1)).toBeTruthy();

    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "bundled",
    );

    expect(
      screen.queryByRole("button", { name: /^bundled/, hidden: true }),
    ).toBeNull();
    expect(screen.queryByText("notes")).toBeNull();
  });

  it("shows a change waiting on it in Needs approval under the built-in's name", async () => {
    mountSkillsPage(
      shellWith(
        listedSkill({
          skillId: "bundled-copy",
          builtIn: { name: "bundled", settled: "app-1" },
          inUse: null,
          waiting: [waitingChange({ version: "w1", name: "bundled" })],
        }),
      ),
      "team",
      "admin",
    );

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(within(strip).getByText("bundled")).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Review" })).toBeTruthy();
  });

  it("counts a change waiting on it in the sidebar for a reviewer", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "bundled-copy",
        builtIn: { name: "bundled", settled: "app-1" },
        inUse: null,
        waiting: [waitingChange({ version: "w1" })],
        reviewer: true,
      }),
    );

    mountSidebarCount(shell);

    expect(await screen.findByText("1")).toBeTruthy();
    expect(screen.getByText("waiting")).toBeTruthy();
  });
});
