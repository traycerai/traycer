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
import { writableRepository } from "./skill-repository-world";
import {
  ADMINS_ONLY,
  STILL_ARRIVE,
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
  moreFor,
  newFrom,
  onHover,
  openSources,
  picker,
  pressesSent,
  queryPicker,
  settingsSent,
  shellWith,
  sourceNames,
  sourceRow,
  sourcesTable,
  HANDLE,
  reach,
  teamShell,
  underSwitch,
} from "./skill-settings-test-support";
import {
  mountSkillsPage,
  openPageTab,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const SKILLS_UNREAD = "Couldn't read Acme's skills.";
const REPOSITORIES_UNREAD = "Couldn't read Acme's repositories.";

function more(): HTMLElement {
  return screen.getByRole("button", { name: moreFor(HANDLE) });
}

describe("SO1: whether agents add and edit skills", () => {
  it("is a switch over the table: off, what still arrives stands in place of how new skills start, the rows stay, and on brings the pick back", async () => {
    const shell = teamShell();
    shell.newSkillsMode = "supervised";
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const rows = () => sourceNames().map((name) => sourceRow(name).textContent);
    const rowsBefore = rows();
    expect(isOn(agentsSwitch())).toBe(true);
    expect(isDrawn(screen.getByText(AGENTS_OFF_LINE))).toBe(false);
    expect(isDrawn(screen.getByText(STILL_ARRIVE))).toBe(false);

    await user.click(agentsSwitch());

    await waitFor(() => {
      expect(isDrawn(screen.getByText(AGENTS_OFF_LINE))).toBe(true);
    });
    expect(isOn(agentsSwitch())).toBe(false);
    expect(isDrawn(screen.getByText(STILL_ARRIVE))).toBe(true);
    expect(queryPicker(NEW_FROM_AGENTS)).toBeNull();
    // It stands over the table, in no row, and the mark for "paused" with it.
    expect(sourcesTable().contains(agentsSwitch())).toBe(false);
    expect(sourcesTable().querySelector(".lucide-pause")).toBeNull();
    expect(
      screen.getByText(AGENTS_OFF_LINE).querySelector(".lucide-pause"),
    ).toBeTruthy();
    expect(rows()).toEqual(rowsBefore);
    expect(settingsSent(shell)).toEqual([
      { setting: "agents_change_skills", on: false },
    ]);

    await user.click(agentsSwitch());

    await waitFor(() => {
      expect(isDrawn(screen.getByText(STILL_ARRIVE))).toBe(false);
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

describe("SO1: under the switch", () => {
  it("says nothing of updates from GitHub where no repository is followed or imported from", async () => {
    const shell = shellWith([]);
    await openSources(shell, "admin");
    const user = userEvent.setup();

    await user.click(agentsSwitch());

    await waitFor(() => {
      expect(queryPicker(NEW_FROM_AGENTS)).toBeNull();
    });
    expect(screen.queryByText(STILL_ARRIVE)).toBeNull();
    // The sentence is out of sight, and its place stays.
    expect(underSwitch().textContent).toContain(
      "New skills from agents start as Self-evolving",
    );
  });

  it("shuts the picker's list as somebody else turns the switch off, and saves nothing from it", async () => {
    const shell = teamShell();
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();
    await user.click(picker(NEW_FROM_AGENTS));
    expect(screen.getByRole("listbox")).toBeTruthy();

    shell.agentsChangeSkills = false;
    await act(() => harness.queryClient.invalidateQueries());

    await waitFor(() => {
      expect(screen.queryByRole("listbox")).toBeNull();
    });
    await user.keyboard("{ArrowDown}{Enter}");
    expect(settingsSent(shell)).toEqual([]);

    // Nor is it open again once agents may.
    shell.agentsChangeSkills = true;
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() => {
      expect(picker(NEW_FROM_AGENTS)).toBeTruthy();
    });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("has the picker's words behind the switch and not in the table, whose rows are numbered from its titles", async () => {
    await openSources(teamShell(), "admin");

    expect(underSwitch().contains(picker(NEW_FROM_AGENTS))).toBe(true);
    expect(
      within(sourcesTable())
        .getAllByRole("row")
        .map((row) => row.getAttribute("aria-rowindex")),
    ).toEqual(["1", "2", "3"]);
    expect(sourcesTable().getAttribute("aria-rowcount")).toBe("3");
    expect(
      within(sourcesTable())
        .getAllByRole("columnheader")
        .map((title) => title.textContent),
    ).toEqual(["Source", "When a skill is added there", "More"]);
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
        "off until you turn it on",
      );
      for (const control of adminControls()) {
        expect(isLocked(control)).toBe(true);
        expect(control.getAttribute("aria-description")).toContain(
          "Only admins and editors",
        );
      }
      for (const control of [agentsSwitch(), more()])
        expect(await onHover(control)).toContain("Only admins and editors");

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
    expect(sourceNames()).toEqual([HANDLE, TRAYCER_SOURCE]);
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
    expect(sourceNames()).toEqual([TRAYCER_SOURCE]);
    expect(queryPicker(NEW_FROM_AGENTS)).toBeNull();
    expect(agentsSwitch()).toBeTruthy();
    expect(picker(NEW_FROM_TRAYCER)).toBeTruthy();
  });
});
