import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeSettingsEscape } from "@/components/settings/settings-escape-consumers";
import {
  ACME_OWNER,
  EVERYWHERE,
  PERSONAL_OWNER,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import { groupBy, heading, searchBox } from "./skill-store-list-test-support";
import {
  SkillStoreShell,
  UNAVAILABLE_WHILE_WAITING,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  minutesAgo,
  querySelectionBar,
  selectionBar,
} from "./skill-store-test-support";
import {
  DEPLOY,
  box,
  isTicked,
  noDialogIsOpen,
  press,
  shellOfEveryKind,
  tick,
} from "./skill-store-row-controls-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

describe("the skills that are ticked", () => {
  it("are counted in a bar after the table, under heads that stay, and none is opened", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "deploy");

    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();
    // Not in the table, so that no row moves for it.
    expect(
      screen
        .getByRole("table", { name: "Skills" })
        .compareDocumentPosition(selectionBar()),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByRole("button", { name: "Mode" })).toBeTruthy();
    expect(noDialogIsOpen()).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: "Clear selection" }));
    expect(querySelectionBar()).toBeNull();

    await user.click(
      screen.getByRole("checkbox", { name: "Select all skills shown" }),
    );
    expect(screen.getByText("5 selected")).toBeTruthy();
  });

  it.each<{ way: string; takeOff: (user: UserEvent) => Promise<void> }>([
    {
      way: "Clear",
      takeOff: (user) =>
        user.click(
          within(selectionBar()).getByRole("button", { name: "Clear" }),
        ),
    },
    { way: "Escape", takeOff: (user) => user.keyboard("{Escape}") },
    {
      way: "the box over the table",
      takeOff: (user) =>
        user.click(screen.getByRole("checkbox", { name: "Clear selection" })),
    },
  ])(
    "lose every tick to $way, which leaves the keyboard on the box over the table",
    async ({ takeOff }) => {
      mountSkillsPage(shellOfEveryKind(), "team", "admin");
      const user = userEvent.setup();
      await tick(user, "notes", "deploy");

      await takeOff(user);

      expect(querySelectionBar()).toBeNull();
      expect([isTicked("notes"), isTicked("deploy")]).toEqual([false, false]);
      expect(document.activeElement).toBe(
        screen.getByRole("checkbox", { name: "Select all skills shown" }),
      );
    },
  );

  it("leave the keyboard on the box of the last row that is unticked by hand", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes");

    await user.keyboard(" ");

    expect(querySelectionBar()).toBeNull();
    expect(document.activeElement).toBe(box("notes"));
  });

  it("take the Escape that would close the Settings window while the keyboard is in the table", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await findListRow("notes");
    // The window asks this before it closes.
    const taken = (): boolean => {
      let answer = false;
      act(() => {
        answer = consumeSettingsEscape();
      });
      return answer;
    };
    act(() => box("notes").focus());
    expect(taken()).toBe(false);

    await user.keyboard(" ");
    act(() => searchBox().focus());
    expect(taken()).toBe(false);
    expect(isTicked("notes")).toBe(true);
    // With something in the search, it empties that first.
    await user.type(searchBox(), "notes");
    expect(taken()).toBe(true);
    expect(searchBox()).toHaveProperty("value", "");
    expect(taken()).toBe(false);

    act(() => box("notes").focus());
    expect(taken()).toBe(true);
    expect(querySelectionBar()).toBeNull();
  });

  it("leave out what a folded heading hides when all that is shown is selected", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await findListRow("deploy");
    await groupBy(user, "Source");
    await user.click(heading("acme/skills"));
    const all = screen.getByRole("checkbox", {
      name: "Select all skills shown",
    });

    await user.click(all);

    expect(screen.getByText("3 selected")).toBeTruthy();
    expect(all.getAttribute("aria-checked")).toBe("true");
    await user.click(heading("acme/skills"));
    await findListRow("deploy");
    expect(isTicked("deploy")).toBe(false);
    expect(all.getAttribute("aria-checked")).toBe("mixed");
  });

  it("leave a member no box on a followed skill, and a viewer none at all", async () => {
    const shell = shellOfEveryKind();
    shell.reviewer = false;
    shell.skills = shell.skills.map((skill) => ({ ...skill, reviewer: false }));
    mountSkillsPage(shell, "team", "editor");
    await findListRow("deploy");
    expect(box("notes")).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: "Select deploy" }),
    ).toBeNull();
    unmountSkillsPage();

    mountSkillsPage(shell, "team", "viewer");
    await findListRow("deploy");
    await waitFor(() => {
      expect(screen.queryByRole("checkbox")).toBeNull();
    });
  });

  it("are changed once by two presses in one frame", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "checks");
    await press(user, "Delete");
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Delete" },
    );

    act(() => {
      confirm.click();
      confirm.click();
    });

    await findNotice("Deleted 2 skills.");
    expect(shell.writes()).toHaveLength(2);
  });

  it("are deleted where they can be, once a question that names those is answered", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "checks", "deploy");

    await press(user, "Delete 2");
    const question = await screen.findByRole("dialog", {
      name: "Delete 2 skills?",
    });
    const which = within(question).getByText(/^Agents stop using/).textContent;
    expect(
      ["notes", "checks", "deploy"].filter((name) => which.includes(name)),
    ).toEqual(["notes", "checks"]);
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(shell.writes()).toEqual([]);
    expect(screen.getByText("3 selected")).toBeTruthy();

    await press(user, "Delete 2");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await findNotice("Deleted 2 skills.");
    expect(shell.skills).toEqual([DEPLOY]);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "notes" })).toBeNull();
    });
    expect(isTicked("deploy")).toBe(false);
    expect(noDialogIsOpen()).toBe(true);
  });

  it("says that a team's among them, in Personal, goes for everyone in the team", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillOn(PERSONAL_OWNER, "notes", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "handover", [EVERYWHERE]),
    ];
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    await tick(user, "notes", "handover");

    await press(user, "Delete");

    expect(
      within(
        await screen.findByRole("dialog", { name: "Delete 2 skills?" }),
      ).getByText(/^Agents stop using/).textContent,
    ).toMatch(/ handover goes for everyone in traycerai\. /);
  });

  it("says so beside one that an admin of another team decides on, whose name it leaves out of that", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillOn(TEAM_OWNER, "handover", [EVERYWHERE]),
      {
        // Changed before "handover", so that the list and the sentence name it second.
        ...skillWithCopy(ACME_OWNER, "releases", {
          places: [EVERYWHERE],
          changedAt: minutesAgo(20),
        }),
        reviewer: false,
      },
    ];
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    await tick(user, "handover", "releases");

    await press(user, "Delete");

    expect(
      within(
        await screen.findByRole("dialog", { name: "Delete 2 skills?" }),
      ).getByText(/^Agents stop using/).textContent,
    ).toBe(
      "Agents stop using handover and releases. handover goes for everyone in traycerai. Where an admin or editor has to approve first, one is asked.",
    );
  });

  it.each([
    {
      of: "Traycer's",
      ticked: ["traycer-review", "traycer-debate"],
      why: "Traycer's skills can be turned off, not deleted.",
    },
    {
      of: "a followed repository's",
      ticked: ["deploy"],
      why: "Delete them in their repository, or stop following it.",
    },
    {
      of: "those and Traycer's",
      ticked: ["deploy", "traycer-review"],
      why: "None of these can be deleted.",
    },
    {
      of: "one with a change that waits",
      ticked: ["held"],
      why: UNAVAILABLE_WHILE_WAITING,
    },
  ])(
    "cannot be deleted while they are only $of, and Delete says why",
    async ({ ticked, why }) => {
      const shell = shellOfEveryKind();
      shell.skills = [
        ...shell.skills,
        listedSkill({
          skillId: "held",
          waiting: [waitingChange({ version: "held-w1" })],
        }),
      ];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await tick(user, ...ticked);
      const bin = screen.getByRole("button", { name: "Delete" });

      expect(await tooltipOf(bin)).toBe(why);
      await user.click(bin);

      expect(noDialogIsOpen()).toBe(true);
    },
  );
});
