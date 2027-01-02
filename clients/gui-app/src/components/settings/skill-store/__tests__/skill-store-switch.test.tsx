import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  EVERYWHERE,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
} from "./skill-list-world";
import { box, openFilter } from "./skill-store-list-test-support";
import {
  SkillStoreShell,
  findListRow,
  listedSkill,
  mountSkillsPage,
  selectionBar,
  tooltipOf,
  traycerSkill,
  turnable,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

function switchIn(row: HTMLElement): HTMLElement {
  return within(row).getByRole("switch");
}

function isOn(onOff: HTMLElement): boolean {
  return onOff.getAttribute("aria-checked") === "true";
}

/** Until the write of `onOff`'s press has been answered. */
async function isDone(onOff: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(onOff.getAttribute("aria-disabled")).toBeNull();
  });
}

describe("a skill's switch", () => {
  it("turns it off with one write and no notice, and leaves its row, dimmed, under a filter for On, where the same switch turns it on", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [turnable(listedSkill({ skillId: "notes" }), true)];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("notes");
    await user.click(box(await openFilter(user), "On"));
    await user.keyboard("{Escape}");
    const row = await findListRow("notes");
    const onOff = switchIn(row);
    const name = within(row).getByRole("button", { name: "notes" });

    await user.click(onOff);
    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    await isDone(onOff);

    expect(isOn(onOff)).toBe(false);
    expect(await findListRow("notes")).toBe(row);
    expect(name.classList.contains("text-muted-foreground")).toBe(true);

    await user.click(onOff);
    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    await isDone(onOff);

    expect(isOn(onOff)).toBe(true);
    expect(name.classList.contains("text-muted-foreground")).toBe(false);
    expect(shell.writes()).toEqual([
      { kind: "turn", skillId: "notes", on: false, reason: "Turned off" },
      { kind: "turn", skillId: "notes", on: true, reason: "Turned on" },
    ]);
    // One switch is not one of several presses that History shows as one.
    for (const { body } of shell.callsTo("write"))
      expect(body).not.toHaveProperty("press");
    // The first press's notice would be up by the time the second is answered.
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
  });

  it.each([
    {
      who: "an editor",
      role: "editor",
      mode: "self_evolving",
      why: "Only admins and editors change this.",
    },
    {
      who: "a viewer",
      role: "viewer",
      mode: "self_evolving",
      why: "Only admins and editors change this.",
    },
    {
      who: "a viewer",
      role: "viewer",
      mode: "supervised",
      why: "Only admins and editors change this.",
    },
  ] as const)(
    "is greyed for $who on a $mode skill, says why, and a press does nothing",
    async ({ role, mode, why }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = false;
      // The team's, which says the environment whose viewers it has.
      shell.skills = [
        {
          ...skillOn(TEAM_OWNER, "notes", [WHOLE_ENVIRONMENT]),
          mode,
          reviewer: false,
        },
      ];
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      const onOff = switchIn(await findListRow("notes"));

      expect(await tooltipOf(onOff)).toBe(why);
      expect(onOff.getAttribute("aria-description")).toBe(why);
      await user.click(onOff);

      expect(isOn(onOff)).toBe(true);
      expect(shell.writes()).toEqual([]);
    },
  );

  it("is not there on a server from before a skill could be off", async () => {
    const shell = new SkillStoreShell();
    // Such a server says of nobody that they may turn it, an admin included.
    shell.skills = [listedSkill({ skillId: "notes" })];
    mountSkillsPage(shell, "team", "admin");

    const row = await findListRow("notes");

    expect(within(row).getByRole("combobox")).toBeTruthy();
    expect(within(row).queryByRole("switch")).toBeNull();
  });

  it("asks before a team's skill is turned off in Personal, sends nothing on Cancel, and never asks to turn it on", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      turnable(skillOn(TEAM_OWNER, "handover", [EVERYWHERE]), true),
    ];
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    const onOff = switchIn(await findListRow("handover"));
    const answer = async (name: string) => {
      const question = await screen.findByRole("dialog", {
        name: "Turn off handover?",
      });
      await user.click(within(question).getByRole("button", { name }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };

    await user.click(onOff);
    await answer("Cancel");
    expect(isOn(onOff)).toBe(true);
    expect(shell.writes()).toEqual([]);

    await user.click(onOff);
    await answer("Turn off");
    await isDone(onOff);
    expect(isOn(onOff)).toBe(false);

    await user.click(onOff);
    await waitFor(() => expect(isOn(onOff)).toBe(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shell.writes()).toMatchObject([{ on: false }, { on: true }]);
  });

  it("takes its question away when the person may not turn it any more", async () => {
    const shell = new SkillStoreShell();
    const handover = skillOn(TEAM_OWNER, "handover", [EVERYWHERE]);
    shell.skills = [turnable(handover, true)];
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    await user.click(switchIn(await findListRow("handover")));
    await screen.findByRole("dialog", { name: "Turn off handover?" });

    // Without `turnable`, nobody may turn it.
    shell.skills = [{ ...handover, reviewer: false }];
    fireEvent(window, new Event("focus"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shell.writes()).toEqual([]);
  });
});

describe("two presses in one frame on the switch of one of Traycer's", () => {
  it("send one write", async () => {
    const shell = new SkillStoreShell();
    shell.traycerSkills = [traycerSkill({ name: "traycer-review" })];
    mountSkillsPage(shell, "team", "admin");
    const onOff = switchIn(await findListRow("traycer-review"));

    act(() => {
      onOff.click();
      onOff.click();
    });

    await waitFor(() => expect(isOn(onOff)).toBe(false));
    await isDone(onOff);
    expect(shell.callsTo("traycer-skill")).toHaveLength(1);
  });
});

describe("Turn off and Turn on for the ticked skills", () => {
  it("count only those they change, and send them all, Traycer's with the store's, under one press", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      turnable(listedSkill({ skillId: "notes" }), true),
      turnable(listedSkill({ skillId: "checks" }), false),
    ];
    shell.traycerSkills = [
      traycerSkill({ name: "traycer-review" }),
      traycerSkill({ name: "traycer-debate", off: { by: "Dana", at: 1 } }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("notes");
    await findListRow("traycer-debate");
    for (const name of ["notes", "checks", "traycer-review", "traycer-debate"])
      await user.click(
        screen.getByRole("checkbox", { name: `Select ${name}` }),
      );
    const bar = within(selectionBar());

    expect(bar.getByRole("button", { name: "Turn on 2" })).toBeTruthy();
    await user.click(bar.getByRole("button", { name: "Turn off 2" }));
    await waitFor(() => {
      expect(shell.callsTo("write")).toHaveLength(1);
      expect(shell.callsTo("traycer-skill")).toHaveLength(1);
    });

    const stores = shell.callsTo("write")[0].body;
    const traycers = shell.callsTo("traycer-skill")[0].body;
    expect(stores).toMatchObject({
      operation: { kind: "turn", skillId: "notes", on: false },
    });
    expect(traycers).toMatchObject({ name: "traycer-review", enabled: false });
    expect(stores.press).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(traycers.press).toBe(stores.press);
  });
});
