import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openSkillActivity,
  openSkillsNeedsApproval,
} from "@/components/settings/skill-store/open-skills-page";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  encoder,
  makeFile,
  shownSkill,
  skillMarkdown,
} from "./add-skill-test-support";
import {
  openHistory,
  readRow,
  rowsOf,
  skillLine,
  textEdit,
} from "./history-test-support";
import {
  HOME,
  computer,
  computers,
  laptop,
  on,
  queryClient,
} from "./skill-installed-test-support";
import { ordinaryChangeSkill } from "./skill-needs-approval-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import { box, chips, openFilter } from "./skill-store-list-test-support";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SkillStoreShell,
  answered,
  byPerson,
  dropFiles,
  logEntry,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButtons,
  openNeedsApproval,
  openPageTab,
  said,
  unmountSkillsPage,
  type LogEntry,
} from "./skill-store-test-support";

// Installed lists the computers below; the rest of the module is as it is.
vi.mock("@/components/settings/host-scope/use-host-scope", async (original) => {
  const { useHostScopeForComputers } =
    await import("./skill-installed-test-support");
  const actual = await original<Record<string, unknown>>();
  return { ...actual, useHostScopeFor: useHostScopeForComputers };
});

beforeEach(() => {
  computers.list = [];
});

afterEach(() => {
  unmountSkillsPage();
  queryClient.clear();
});

const ACME = { environmentId: ENVIRONMENT_ID, name: "Acme", personal: false };

function press(by: string, name: string, minutes: number): LogEntry {
  return logEntry({
    at: minutesAgo(minutes),
    by: byPerson(by),
    lines: [skillLine(name, textEdit("v1", "v2"))],
  });
}

/** Three changes waiting in the team, and three things that happened. */
function shellWithBoth(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    ordinaryChangeSkill("alpha", "alpha-w1", "Alpha.", minutesAgo(10)),
    ordinaryChangeSkill("beta", "beta-w1", "Beta.", minutesAgo(30)),
    ordinaryChangeSkill("gamma", "gamma-w1", "Gamma.", minutesAgo(20)),
  ];
  shell.log = [
    press("Dana", "release", 5),
    press("Eli", "rollback", 6),
    press("Dana", "triage", 7),
  ];
  return shell;
}

function mount(shell: SkillStoreShell): UserEvent {
  mountSkillsPage(shell, "team", "admin");
  return userEvent.setup();
}

function searchBox(name: string): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("searchbox", { name });
}

/** Folds the heading that starts with `name`, once the grouping has drawn it. */
async function fold(
  user: UserEvent,
  table: HTMLElement,
  name: RegExp,
): Promise<void> {
  await user.click(await within(table).findByRole("button", { name }));
}

function isFolded(table: HTMLElement, name: RegExp): boolean {
  return (
    within(table)
      .getByRole("button", { name })
      .getAttribute("aria-expanded") === "false"
  );
}

async function groupBy(user: UserEvent, choice: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

/** What waits, in the order it stands. */
function waitingIn(table: HTMLElement): string[] {
  return needsApprovalRowButtons(table, false).map(said);
}

/** The column the rows are sorted by, and which way. */
function sortedBy(table: HTMLElement): string[] {
  return within(table)
    .getAllByRole("columnheader")
    .flatMap((column) => {
      const order = column.getAttribute("aria-sort") ?? "none";
      return order === "none" ? [] : [`${column.textContent} ${order}`];
    });
}

describe("PG1: what was set on a tab", () => {
  it("is still there on Needs approval after a visit to another tab: the search, the filter, the grouping, a folded heading and the sort", async () => {
    const user = mount(shellWithBoth());
    let table = await openNeedsApproval();
    await user.click(within(table).getByRole("button", { name: "Skill" }));
    await user.type(searchBox("Search changes"), "a");
    await user.click(box(await openFilter(user), "Change"));
    await user.keyboard("{Escape}");
    await groupBy(user, "What");
    await fold(user, table, /^Change/);

    await openPageTab("Shared");
    table = await openNeedsApproval();

    expect(searchBox("Search changes").value).toBe("a");
    expect(chips()).toEqual(["Change"]);
    expect(isFolded(table, /^Change/)).toBe(true);
    expect(sortedBy(table)).toEqual(["Skill ascending"]);
  });

  it("is still there on History after a visit to another tab: the search, the filter, the grouping and a folded heading", async () => {
    const user = mount(shellWithBoth());
    let table = await openHistory(user);
    await user.type(searchBox("Search history"), "r");
    await user.click(box(await openFilter(user), "Dana"));
    await user.keyboard("{Escape}");
    await groupBy(user, "Who");
    await fold(user, table, /^Dana/);

    await openPageTab("Shared");
    table = await openHistory(user);

    expect(searchBox("Search history").value).toBe("r");
    expect(chips()).toEqual(["Dana"]);
    expect(isFolded(table, /^Dana/)).toBe(true);
  });

  it("is still there on Installed after a visit to another tab, with the computer picked there", async () => {
    laptop();
    computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: [`${HOME}/.codex/skills/lint`] }),
    });
    const user = mount(new SkillStoreShell());
    await openPageTab("Installed");
    await user.click(await screen.findByTestId("settings-host-switcher"));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    await screen.findByText("lint");
    await user.type(searchBox("Search installed skills"), "li");

    await openPageTab("Shared");
    await openPageTab("Installed");

    expect((await screen.findByText("lint")).isConnected).toBe(true);
    expect(searchBox("Search installed skills").value).toBe("li");
    expect(screen.getByTestId("settings-host-switcher").textContent).toContain(
      "Studio",
    );
  });

  it("is not carried into another environment, which starts afresh", async () => {
    const shell = shellWithBoth();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, []);
    const user = mount(shell);
    // The case goes to Personal too.
    shell.environmentId = null;
    await openHistory(user);
    await user.type(searchBox("Search history"), "release");
    await user.click(box(await openFilter(user), "Dana"));
    await user.keyboard("{Escape}");

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    await openHistory(user);

    await waitFor(() => {
      expect(searchBox("Search history").value).toBe("");
    });
    expect(chips()).toEqual([]);
  });
});

describe("PG1: what would hide what was just told of", () => {
  it("is cleared on Needs approval by the bell's press that opens it", async () => {
    const user = mount(shellWithBoth());
    let table = await openNeedsApproval();
    await user.type(searchBox("Search changes"), "beta");
    await waitFor(() => expect(waitingIn(table)).toEqual(["beta"]));
    await openPageTab("Shared");

    act(() => openSkillsNeedsApproval(ACME));

    table = await screen.findByRole("table", { name: "Needs approval" });
    expect(searchBox("Search changes").value).toBe("");
    expect(waitingIn(table)).toEqual(["alpha", "gamma", "beta"]);
  });

  it("is cleared on History by the bell's press that opens it", async () => {
    const user = mount(shellWithBoth());
    await openHistory(user);
    await user.click(box(await openFilter(user), "Eli"));
    await user.keyboard("{Escape}");
    await openPageTab("Shared");

    act(() => openSkillActivity(ACME));

    const table = await screen.findByRole("table", { name: "History" });
    expect(chips()).toEqual([]);
    expect(rowsOf(table).map((row) => readRow(row).name)).toEqual([
      "release",
      "rollback",
      "triage",
    ]);
  });

  it("is cleared on History after Add skill went out as a pull request", async () => {
    const shell = shellWithBoth();
    shell.newSkillsIn = { sourceId: "source-1" };
    shell.repositories = [{ mayPropose: true, skills: [] }];
    shell.onWrite = () =>
      answered({
        outcome: "raised",
        skillId: null,
        repository: "acme/skills",
        number: 7,
        url: "https://github.com/acme/skills/pull/7",
        joined: false,
        stillOpen: null,
      });
    const user = mount(shell);
    await openHistory(user);
    await user.type(searchBox("Search history"), "triage");
    await openPageTab("Shared");
    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await shownSkill(dialog, "deploy-notes");
    const open = await within(dialog).findByRole("button", {
      name: "Open pull request",
    });
    await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));

    await user.click(open);

    await screen.findByRole("table", { name: "History" });
    expect(searchBox("Search history").value).toBe("");
  });
});
