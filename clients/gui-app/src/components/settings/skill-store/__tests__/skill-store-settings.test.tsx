import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it } from "vitest";
import { writableRepository } from "./skill-repository-world";
import {
  ADMINS_ONLY,
  AGENTS_ADD_NONE,
  AGENTS_OFF_LINE,
  NEW_FROM_AGENTS,
  NEW_FROM_TRAYCER,
  NO_ANSWER,
  TRAYCER_SOURCE,
  agentsSwitch,
  changesAsked,
  isDisabled,
  isDrawn,
  isOn,
  isSpinning,
  moreFor,
  newFrom,
  onHover,
  openSources,
  pick,
  picker,
  pressesSent,
  queryPicker,
  settingsSent,
  shellWith,
  sourceNames,
  sourceRow,
  sourcesTable,
  REFUSED,
} from "./skill-settings-test-support";
import {
  ACME_PLACE,
  SkillStoreShell,
  botRow,
  environmentRow,
  findNotice,
  mountSkillsPage,
  noticeIsShown,
  openPageTab,
  PICKER_NAME,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const SKILLS_UNREAD = "Couldn't read Acme's skills.";
const REPOSITORIES_UNREAD = "Couldn't read Acme's repositories.";

const HANDLE = "acme/skills";

/** Picks "only some" in the open "Who gets it", with these tasks and bots. */
async function pickOnly(
  user: UserEvent,
  boxes: readonly string[],
): Promise<void> {
  const panel = await screen.findByRole("dialog", { name: PICKER_NAME });
  await user.click(
    within(panel).getByRole("radio", { name: "Only some tasks and bots" }),
  );
  for (const box of boxes)
    await user.click(await within(panel).findByRole("checkbox", { name: box }));
  await user.click(within(panel).getByRole("button", { name: "Apply" }));
}

/** The button that says who gets the skills that `acme/skills` adds later. */
function reach(): HTMLElement {
  return within(sourceRow(HANDLE)).getByRole("button", {
    name: new RegExp(`^${PICKER_NAME}`),
  });
}

function more(): HTMLElement {
  return screen.getByRole("button", { name: moreFor(HANDLE) });
}

/** A team following `acme/skills`, with every setting a control can show, and a bot to pick. */
function teamShell(): SkillStoreShell {
  const shell = shellWith([writableRepository()]);
  shell.places = [
    environmentRow(ACME_PLACE),
    botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
  ];
  return shell;
}

describe("SO1: whether agents add and edit skills", () => {
  it("is a switch over the table: off, the Made here row says agents add none, the other rows stay, and on brings the pick back", async () => {
    const shell = teamShell();
    shell.newSkillsMode = "supervised";
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const others = () =>
      sourceNames()
        .filter((name) => name !== "Made here")
        .map((name) => sourceRow(name).textContent);
    const othersBefore = others();
    expect(isOn(agentsSwitch())).toBe(true);
    expect(isDrawn(screen.getByText(AGENTS_OFF_LINE))).toBe(false);
    expect(isDrawn(screen.getByText(AGENTS_ADD_NONE))).toBe(false);

    await user.click(agentsSwitch());

    await waitFor(() => {
      expect(isDrawn(screen.getByText(AGENTS_OFF_LINE))).toBe(true);
    });
    expect(isOn(agentsSwitch())).toBe(false);
    expect(isDrawn(screen.getByText(AGENTS_ADD_NONE))).toBe(true);
    expect(queryPicker(NEW_FROM_AGENTS)).toBeNull();
    // It stands over the table, in no row, and the mark for "paused" with it.
    expect(sourcesTable().contains(agentsSwitch())).toBe(false);
    expect(sourcesTable().querySelector(".lucide-pause")).toBeNull();
    expect(
      screen.getByText(AGENTS_OFF_LINE).querySelector(".lucide-pause"),
    ).toBeTruthy();
    expect(others()).toEqual(othersBefore);
    expect(settingsSent(shell)).toEqual([
      { setting: "agents_change_skills", on: false },
    ]);

    await user.click(agentsSwitch());

    await waitFor(() => {
      expect(isDrawn(screen.getByText(AGENTS_ADD_NONE))).toBe(false);
    });
    expect(picker(NEW_FROM_AGENTS).textContent).toBe("Supervised");
    expect(settingsSent(shell)[1]).toEqual({
      setting: "agents_change_skills",
      on: true,
    });
    // Each press is one of its own, so History has two entries.
    expect(new Set(pressesSent(shell)).size).toBe(2);
    expect(changesAsked(shell)).toEqual(["settings", "settings"]);
  });
});

describe("SO1: while the press on the switch is on its way", () => {
  it("keeps the keyboard on it and sends nothing for a second press", async () => {
    const shell = teamShell();
    const release = shell.hold("settings");
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();

    await user.click(agentsSwitch());
    await waitFor(() => {
      expect(agentsSwitch().getAttribute("aria-disabled")).toBe("true");
    });
    expect(isDisabled(agentsSwitch())).toBe(false);
    expect(document.activeElement).toBe(agentsSwitch());
    await user.click(agentsSwitch());
    await user.keyboard(" ");
    release();

    await waitFor(() => {
      expect(agentsSwitch().getAttribute("aria-disabled")).toBeNull();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(settingsSent(shell)).toEqual([
      { setting: "agents_change_skills", on: false },
    ]);
    expect(isOn(agentsSwitch())).toBe(false);
  });
});

/** Every control of the team's that only an admin changes. */
function adminControls(): HTMLElement[] {
  return [
    agentsSwitch(),
    picker(NEW_FROM_AGENTS),
    picker(newFrom(HANDLE)),
    picker(NEW_FROM_TRAYCER),
    reach(),
    more(),
  ];
}

/** Off for this person, and still there for the keyboard. */
function isLocked(control: HTMLElement): boolean {
  return control.getAttribute("aria-disabled") === "true";
}

describe("Sources for someone who is no admin", () => {
  it.each([
    { role: "editor" as const, who: "a member" },
    { role: "viewer" as const, who: "a viewer" },
  ])(
    "shows $who every setting with its value, off and saying why, and nothing can be changed",
    async ({ role }) => {
      const shell = teamShell();
      shell.reviewer = false;
      shell.laterTraycerSkillsOn = false;
      await openSources(shell, role);

      expect(isOn(agentsSwitch())).toBe(true);
      expect(picker(NEW_FROM_AGENTS).textContent).toBe("Self-evolving");
      expect(picker(newFrom(HANDLE)).textContent).toBe("Auto-update");
      expect(picker(NEW_FROM_TRAYCER).textContent).toBe(
        "off until you turn them on",
      );
      for (const control of adminControls()) {
        expect(isLocked(control)).toBe(true);
        expect(control.getAttribute("aria-description")).toContain(
          "Only admins",
        );
      }
      for (const control of [agentsSwitch(), more()])
        expect(await onHover(control)).toContain("Only admins");

      for (const control of adminControls()) fireEvent.click(control);

      expect(screen.queryByRole("listbox")).toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(changesAsked(shell)).toEqual([]);
    },
  );

  it("lets a member reach each by Tab, where it says why, and no key changes or opens anything", async () => {
    const shell = teamShell();
    shell.reviewer = false;
    await openSources(shell, "editor");
    const user = userEvent.setup();
    const controls = adminControls();
    const reached = new Set<HTMLElement>();

    for (let press = 0; press < 24; press += 1) {
      await user.tab();
      const control = controls.find((each) => each === document.activeElement);
      if (control === undefined) continue;
      reached.add(control);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        ADMINS_ONLY,
      );
      expect(control.getAttribute("aria-description")).toBe(ADMINS_ONLY);
      for (const key of ["{Enter}", " ", "s"]) await user.keyboard(key);
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    }

    expect(controls.filter((control) => !reached.has(control))).toEqual([]);
    expect(isOn(agentsSwitch())).toBe(true);
    expect(changesAsked(shell)).toEqual([]);
  });

  it("says to a member that only admins change it", async () => {
    const shell = teamShell();
    shell.reviewer = false;
    await openSources(shell, "editor");

    expect(await onHover(picker(NEW_FROM_AGENTS))).toBe(ADMINS_ONLY);
  });

  it("leaves a person's own Personal theirs to change", async () => {
    const shell = shellWith([writableRepository()]);
    mountSkillsPage(shell, "personal", "owner");
    await openPageTab("Sources");
    await screen.findByRole("table", { name: "Sources" });

    expect(
      adminControls().filter(
        (control) => isLocked(control) || isDisabled(control),
      ),
    ).toEqual([]);
  });
});

describe("a change on Sources while it is slow, and when it fails", () => {
  interface Setting {
    readonly control: string;
    readonly at: () => HTMLElement;
    /** Where it says that it is saving. */
    readonly region: () => HTMLElement;
    readonly press: (user: UserEvent) => Promise<void>;
    readonly shows: () => string;
    readonly before: string;
    readonly picked: string;
    readonly failure: string;
  }

  const SETTINGS: readonly Setting[] = [
    {
      control: "the switch",
      at: agentsSwitch,
      region: () => agentsSwitch().closest("div") ?? document.body,
      press: (user) => user.click(agentsSwitch()),
      shows: () => (isOn(agentsSwitch()) ? "on" : "off"),
      before: "on",
      picked: "off",
      failure: "Couldn't stop agents from adding and editing skills.",
    },
    {
      control: "how agents' new skills start",
      at: () => picker(NEW_FROM_AGENTS),
      region: () => sourceRow("Made here"),
      press: (user) => pick(user, NEW_FROM_AGENTS, "Supervised"),
      shows: () => picker(NEW_FROM_AGENTS).textContent,
      before: "Self-evolving",
      picked: "Supervised",
      failure: "Couldn't change how new skills start.",
    },
    {
      control: "how a repository's later skills start",
      at: () => picker(newFrom(HANDLE)),
      region: () => sourceRow(HANDLE),
      press: (user) =>
        pick(user, newFrom(HANDLE), "Off until you turn them on"),
      shows: () => picker(newFrom(HANDLE)).textContent,
      before: "Auto-update",
      picked: "off until you turn them on",
      failure: "Couldn't change how new skills start.",
    },
    {
      control: "Traycer's later skills",
      at: () => picker(NEW_FROM_TRAYCER),
      region: () => sourceRow(TRAYCER_SOURCE),
      press: (user) => pick(user, NEW_FROM_TRAYCER, "Off until"),
      shows: () => picker(NEW_FROM_TRAYCER).textContent,
      before: "used right away",
      picked: "off until you turn them on",
      failure: "Couldn't change how new skills start.",
    },
    {
      control: "who gets a repository's later skills",
      at: reach,
      region: () => sourceRow(HANDLE),
      press: async (user) => {
        await user.click(reach());
        await pickOnly(user, ["Release bot"]);
      },
      shows: () =>
        reach().textContent.includes("Release bot") ? "the bot" : "everyone",
      before: "everyone",
      picked: "the bot",
      failure: "Couldn't change who gets new skills.",
    },
  ];

  it.each(SETTINGS)(
    "shows the pick on $control while it saves, keeps the keyboard there, and puts it back with why it failed",
    async ({ at, region, press, shows, before, picked, failure }) => {
      const shell = teamShell();
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const release = shell.hold("settings");
      shell.failing.set("settings", REFUSED);
      expect(shows()).toBe(before);

      await press(user);

      await waitFor(() => {
        expect(shows()).toBe(picked);
      });
      expect(isSpinning(region())).toBe(true);
      expect(document.activeElement).toBe(at());
      expect(isDisabled(at())).toBe(false);

      release();

      const notice = await findNotice(failure);
      expect(
        within(notice).getByText("Only an admin can do this."),
      ).toBeTruthy();
      await waitFor(() => {
        expect(shows()).toBe(before);
        expect(isSpinning(region())).toBe(false);
      });
    },
  );

  it.each(SETTINGS)(
    "keeps the pick on $control and says nothing where the change arrived and only its answer was lost",
    async ({ region, press, shows, picked, failure }) => {
      const shell = teamShell();
      const { harness } = await openSources(shell, "admin");
      const user = userEvent.setup();
      shell.losing.add("settings");

      await press(user);

      await waitFor(() => {
        expect(shell.callsTo("settings")).not.toEqual([]);
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      expect(shows()).toBe(picked);
      expect(isSpinning(region())).toBe(false);
      // A notice of this case's own, drawn after any the change raised.
      act(() => {
        toast.info("after the change");
      });
      await findNotice("after the change");
      expect(noticeIsShown(failure)).toBe(false);
    },
  );

  it.each(SETTINGS)(
    "shows the pick on $control where it was saved and the lists can't be read again",
    async ({ press, shows, picked }) => {
      const shell = teamShell();
      const { harness } = await openSources(shell, "admin");
      const user = userEvent.setup();
      // The change is answered; from here on neither list can be read.
      shell.failing.set("list", NO_ANSWER);
      shell.failing.set("repository/list", NO_ANSWER);

      await press(user);

      await waitFor(() => {
        expect(shell.callsTo("settings")).not.toEqual([]);
        expect(harness.queryClient.isMutating()).toBe(0);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(shows()).toBe(picked);
    },
  );

  it("sends two quick picks one after the other, and the last one holds", async () => {
    const shell = teamShell();
    const release = shell.hold("settings");
    await openSources(shell, "admin");
    const user = userEvent.setup();

    await pick(user, NEW_FROM_AGENTS, "Supervised");
    await pick(user, NEW_FROM_AGENTS, "Self-evolving");
    // The second waits for the first.
    expect(settingsSent(shell)).toEqual([
      { setting: "new_skills", start: { as: "supervised" } },
    ]);
    release();

    await waitFor(() => {
      expect(settingsSent(shell)).toHaveLength(2);
    });
    await waitFor(() => {
      expect(shell.newSkillsMode).toBe("self_evolving");
    });
    expect(picker(NEW_FROM_AGENTS).textContent).toBe("Self-evolving");
  });
});

describe("a read that failed on Sources", () => {
  it("draws no setting while the list can't be read, and draws them once Retry reads it", async () => {
    const shell = teamShell();
    shell.failing.set("list", NO_ANSWER);
    mountSkillsPage(shell, "team", "admin");
    await openPageTab("Sources");
    const user = userEvent.setup();

    expect(await screen.findByText(SKILLS_UNREAD)).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Sources" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();

    shell.failing.delete("list");
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByRole("table", { name: "Sources" });
    expect(picker(NEW_FROM_AGENTS).textContent).toBe("Self-evolving");
  });

  it("says when only the repositories can't be read, keeps what works without them, and reads them again on Retry", async () => {
    const shell = teamShell();
    const { harness } = mountSkillsPage(shell, "team", "admin");
    await openPageTab("Sources");
    await screen.findByRole("table", { name: "Sources" });
    const user = userEvent.setup();
    shell.failing.set("repository/list", NO_ANSWER);
    await act(() => harness.queryClient.invalidateQueries());

    expect(await screen.findByText(REPOSITORIES_UNREAD)).toBeTruthy();
    expect(screen.queryByText(SKILLS_UNREAD)).toBeNull();
    // Read before, the rows stay: only the line over them is new.
    expect(sourceNames()).toEqual(["Made here", HANDLE, TRAYCER_SOURCE]);
    await user.click(agentsSwitch());
    await waitFor(() => {
      expect(isOn(agentsSwitch())).toBe(false);
    });

    shell.failing.clear();
    const release = shell.hold("repository/list");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    release();

    await waitFor(() => {
      expect(screen.queryByText(REPOSITORIES_UNREAD)).toBeNull();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Sources" }),
    );
  });

  it("shows the rows it can when the repositories never came, without how agents' new skills start", async () => {
    const shell = teamShell();
    shell.failing.set("repository/list", NO_ANSWER);
    mountSkillsPage(shell, "team", "admin");
    await openPageTab("Sources");

    expect(await screen.findByText(REPOSITORIES_UNREAD)).toBeTruthy();
    expect(sourceNames()).toEqual(["Made here", TRAYCER_SOURCE]);
    expect(queryPicker(NEW_FROM_AGENTS)).toBeNull();
    expect(agentsSwitch()).toBeTruthy();
    expect(picker(NEW_FROM_TRAYCER)).toBeTruthy();
  });
});
