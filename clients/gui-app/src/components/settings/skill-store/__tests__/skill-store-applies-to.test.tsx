import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  appliesToButton,
  botRow,
  environmentRow,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  taskRow,
  tooltipOf,
  UNAVAILABLE_WHILE_WAITING,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

const TYPING_PAUSE_MS = 200;

const RELEASE_BOT: Place = {
  kind: "bot",
  taskId: "task-release",
  chatId: "chat-release",
  name: "Release bot",
};

const REVIEW_BOT: Place = {
  kind: "bot",
  taskId: "task-review",
  chatId: "chat-review",
  name: "Review bot",
};

const HIDDEN_BOT: Place = {
  kind: "bot",
  taskId: "task-secret",
  chatId: "chat-secret",
  name: null,
};

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

function setupUser(): UserEvent {
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

function teamPlaces() {
  return [
    environmentRow(ACME_PLACE),
    environmentRow(PERSONAL_PLACE),
    taskRow("task-roadmap", "Roadmap", ACME_PLACE),
    botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    botRow("task-review", "chat-review", "Review bot", ACME_PLACE),
    taskRow("task-journal", "Journal", PERSONAL_PLACE),
  ];
}

function teamSkill(
  fields: Partial<ListedSkill> & { readonly skillId: string },
): ListedSkill {
  return listedSkill({
    owner: { kind: "team", name: "Acme", environmentId: ENVIRONMENT_ID },
    ...fields,
  });
}

function shellWithSkill(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.places = teamPlaces();
  if (skill.inUse !== null) {
    shell.addVersion(
      skill.inUse.version,
      {
        "SKILL.md": `---\nname: ${skill.inUse.name}\ndescription: Notes.\n---\n`,
      },
      { name: skill.inUse.name },
    );
  }
  return shell;
}

async function openSkillAndPanel(
  user: UserEvent,
  skillName: string,
  reachText: string,
): Promise<HTMLElement> {
  await user.click(await findListRow(skillName));
  const dialog = await screen.findByRole("dialog", { name: skillName });
  await user.click(appliesToButton(dialog, reachText));
  return screen.findByRole("dialog", { name: "Applies to" });
}

/** The panel's tasks and bots from the top down, each with its box; a task that is only named over its bots without one. */
function rowsIn(panel: HTMLElement): readonly string[] {
  return within(panel)
    .queryAllByRole("listitem")
    .map((row) => {
      const box = within(row).queryByRole("checkbox");
      if (box === null) return row.textContent;
      const ticked = box.getAttribute("aria-checked") === "true";
      return `${ticked ? "[x]" : "[ ]"} ${row.textContent}`;
    });
}

/** What scrolls in the panel: the element around its lists. */
function paneOf(panel: HTMLElement): HTMLElement {
  const pane = within(panel).getAllByRole("list")[0].parentElement;
  if (pane === null) throw new Error("the list scrolls in nothing");
  return pane;
}

function skillAppliedTo(places: readonly Place[]): ListedSkill {
  return teamSkill({
    skillId: "notes",
    inUse: {
      version: "notes-v1",
      name: "notes",
      description: null,
      places: [...places],
      changedAt: minutesAgo(10),
    },
  });
}

describe("what a skill applies to now, in the panel", () => {
  it("stands on top, ticked, each bot under its task, before the list has loaded, and not again where the list loads it", async () => {
    const shell = shellWithSkill(
      skillAppliedTo([
        {
          kind: "bot",
          taskId: "task-roadmap",
          chatId: "chat-planner",
          name: "Planner",
          taskName: "Roadmap",
        },
        { ...REVIEW_BOT, taskName: "Code review" },
        { kind: "factory", taskId: "task-roadmap", name: "Roadmap" },
      ]),
    );
    shell.places = [
      environmentRow(ACME_PLACE),
      taskRow("task-journal", "Journal", ACME_PLACE),
      botRow("task-review", "chat-review", "Review bot", ACME_PLACE),
      taskRow("task-roadmap", "Roadmap", ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    shell.placesPageSize = 2;
    const letTheListLoad = shell.hold("places");
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();
    const onTop = [
      "[x] Roadmap",
      "[x] Planner",
      "Code review",
      "[x] Review bot",
    ];

    const panel = await openSkillAndPanel(user, "notes", "Only Planner +2");
    expect(rowsIn(panel)).toEqual(onTop);

    letTheListLoad();
    await within(panel).findByRole("checkbox", { name: "Journal" });
    expect(rowsIn(panel)).toEqual([...onTop, "[ ] Journal"]);

    const pane = paneOf(panel);
    fireEvent.scroll(pane);
    await waitFor(() => {
      expect(shell.callsTo("places")).toHaveLength(2);
    });
    fireEvent.scroll(pane);
    await within(panel).findByRole("checkbox", { name: "Release bot" });
    expect(rowsIn(panel)).toEqual([...onTop, "[ ] Journal", "[ ] Release bot"]);
  });

  it("keeps its place while boxes are ticked and unticked, and is told anew when the panel opens again", async () => {
    const shell = shellWithSkill(
      skillAppliedTo([{ ...REVIEW_BOT, taskName: "Code review" }]),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();
    const panel = await openSkillAndPanel(user, "notes", "Only Review bot");
    await within(panel).findByRole("checkbox", { name: "Roadmap" });

    await user.click(
      within(panel).getByRole("checkbox", { name: "Review bot" }),
    );
    await user.click(
      within(panel).getByRole("checkbox", { name: "Release bot" }),
    );
    expect(rowsIn(panel)).toEqual([
      "Code review",
      "[ ] Review bot",
      "[ ] Roadmap",
      "[x] Release bot",
    ]);

    shell.skills = [
      skillAppliedTo([{ ...RELEASE_BOT, taskName: "Release 2.1" }]),
    ];
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    await user.click(await screen.findByRole("button", { name: "Narrow" }));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(
      await waitFor(() => appliesToButton(dialog, "Only Release bot")),
    );
    const again = await screen.findByRole("dialog", { name: "Applies to" });
    await within(again).findByRole("checkbox", { name: "Roadmap" });
    expect(rowsIn(again)).toEqual([
      "Release 2.1",
      "[x] Release bot",
      "[ ] Roadmap",
      "[ ] Review bot",
    ]);
  });

  it("gives way to the matches of a search, in their own order, and is back when the search is empty", async () => {
    const shell = shellWithSkill(
      skillAppliedTo([{ ...REVIEW_BOT, taskName: "Code review" }]),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();
    const panel = await openSkillAndPanel(user, "notes", "Only Review bot");
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    const search = within(panel).getByRole("searchbox");

    await user.type(search, "bot");
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(["[ ] Release bot", "[x] Review bot"]);
    });

    await user.clear(search);
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual([
        "Code review",
        "[x] Review bot",
        "[ ] Roadmap",
        "[ ] Release bot",
      ]);
    });
  });

  it("names one the person cannot open as the table does, ticked and off, until the skill goes wider, and never under another's task", async () => {
    const shell = shellWithSkill(
      skillAppliedTo([
        { ...REVIEW_BOT, taskName: "Code review" },
        HIDDEN_BOT,
        { kind: "factory", taskId: "task-plans", name: null },
      ]),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();
    const panel = await openSkillAndPanel(user, "notes", "Only Review bot +2");
    await within(panel).findByRole("checkbox", { name: "Roadmap" });

    expect(rowsIn(panel).slice(0, 5)).toEqual([
      "Code review",
      "[x] Review bot",
      "A task",
      "[x] A bot",
      "[x] A task",
    ]);
    const hidden = within(panel).getByRole("checkbox", { name: "A bot" });
    expect(hidden.hasAttribute("disabled")).toBe(true);

    await user.click(
      within(panel).getByRole("checkbox", { name: "All of Acme" }),
    );
    expect(rowsIn(panel).slice(3, 5)).toEqual(["[ ] A bot", "[ ] A task"]);
  });
});

describe("Applies to in an opened skill", () => {
  it("shows Applies to with its reach, replaces Widen to, offers team options and narrows checkboxes via search", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    expect(
      within(dialog).queryByRole("button", { name: /Widen to/i }),
    ).toBeNull();
    const trigger = appliesToButton(dialog, "All of Acme");
    await user.click(trigger);

    const panel = await screen.findByRole("dialog", { name: "Applies to" });
    expect(
      within(panel).getByRole("checkbox", { name: "All of Acme" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("checkbox", { name: "Everywhere" }),
    ).toBeTruthy();
    expect(
      await within(panel).findByRole("checkbox", { name: "Roadmap" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("checkbox", { name: "Release bot" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("checkbox", { name: "Review bot" }),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("checkbox", { name: "Journal" }),
    ).toBeNull();

    const search = within(panel).getByRole("searchbox", {
      name: "Search for specific bots and tasks",
    });
    await user.type(search, "Release");
    await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);

    await waitFor(() => {
      expect(
        within(panel).queryByRole("checkbox", { name: "Roadmap" }),
      ).toBeNull();
    });
    expect(
      within(panel).getByRole("checkbox", { name: "Release bot" }),
    ).toBeTruthy();
  });

  it("omits Everywhere on a Personal skill", async () => {
    const shell = shellWithSkill(
      listedSkill({
        skillId: "own-notes",
        owner: { kind: "user", name: null },
      }),
    );
    mountSkillsPage(shell, "personal", "owner");
    const user = setupUser();

    const panel = await openSkillAndPanel(user, "own-notes", "All of Personal");
    expect(
      within(panel).getByRole("checkbox", { name: "All of Personal" }),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("checkbox", { name: "Everywhere" }),
    ).toBeNull();
    expect(
      await within(panel).findByRole("checkbox", { name: "Journal" }),
    ).toBeTruthy();
  });

  it("disables Apply when nothing is ticked, and writes nothing on an unchanged choice", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    const panel = await openSkillAndPanel(user, "notes", "All of Acme");
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Applies to" })).toBeNull();
    });
    expect(shell.writes()).toEqual([]);

    const reopened = await (async () => {
      const dialog = screen.getByRole("dialog", { name: "notes" });
      await user.click(appliesToButton(dialog, "All of Acme"));
      return screen.findByRole("dialog", { name: "Applies to" });
    })();

    const allOf = within(reopened).getByRole("checkbox", {
      name: "All of Acme",
    });
    await user.click(allOf);
    expect(
      within(reopened)
        .getByRole("button", { name: "Apply" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("asks Narrow <name>? with the consequence line and sends on the base seen when the panel opened", async () => {
    const skill = teamSkill({ skillId: "notes", shared: "notes-v1" });
    const shell = shellWithSkill(skill);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    const panel = await openSkillAndPanel(user, "notes", "All of Acme");
    const releaseBox = await within(panel).findByRole("checkbox", {
      name: "Release bot",
    });

    // Move the server to v2 while the panel is open.
    shell.skills = [
      teamSkill({
        skillId: "notes",
        shared: "notes-v2",
        inUse: {
          version: "notes-v2",
          name: "notes",
          description: null,
          places: [WHOLE_ENVIRONMENT],
          changedAt: minutesAgo(1),
        },
      }),
    ];
    await harness.queryClient.invalidateQueries({
      queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
    });

    await user.click(releaseBox);
    expect(
      within(panel).getByText("Removed from every other agent in Acme."),
    ).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Narrow notes?",
    });
    expect(
      within(confirm).getByText("Removed from every other agent in Acme."),
    ).toBeTruthy();

    await user.click(within(confirm).getByRole("button", { name: "Narrow" }));
    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "notes",
        base: "notes-v1",
        appliesTo: {
          kind: "only",
          places: [
            { kind: "bot", taskId: "task-release", chatId: "chat-release" },
          ],
        },
        reason: "Applies to: Only Release bot",
      },
    ]);
  });

  it("sends a widening immediately with no question", async () => {
    const skill = teamSkill({
      skillId: "notes",
      inUse: {
        version: "notes-v1",
        name: "notes",
        description: null,
        places: [RELEASE_BOT],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWithSkill(skill);
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    const panel = await openSkillAndPanel(user, "notes", "Only Release bot");
    await user.click(
      within(panel).getByRole("checkbox", { name: "All of Acme" }),
    );
    expect(within(panel).queryByText(/Removed from/)).toBeNull();

    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    expect(screen.queryByRole("dialog", { name: "Narrow notes?" })).toBeNull();
    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "notes",
        base: "notes-v1",
        appliesTo: { kind: "environment" },
        reason: "Applies to: All of Acme",
      },
    ]);
  });

  it("opens nothing from the button while its change is on the way, and sends no second one", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();
    const finishWrite = shell.hold("write");
    const panel = await openSkillAndPanel(user, "notes", "All of Acme");
    await user.click(
      within(panel).getByRole("checkbox", { name: "Everywhere" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    const button = appliesToButton(
      screen.getByRole("dialog", { name: "notes" }),
      "All of Acme",
    );
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("true");
    });

    await user.click(button);
    button.focus();
    await user.keyboard("{Enter}");

    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole("dialog", { name: "Applies to" })).toBeNull();
    expect(shell.writes()).toHaveLength(1);
    finishWrite();
  });

  it("omits unnamed places from the wire while keeping the full reach in reason", async () => {
    const skill = teamSkill({
      skillId: "notes",
      inUse: {
        version: "notes-v1",
        name: "notes",
        description: null,
        places: [REVIEW_BOT, HIDDEN_BOT],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWithSkill(skill);
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    const panel = await openSkillAndPanel(user, "notes", "Only Review bot +1");
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Review bot" }),
    );
    await user.click(
      within(panel).getByRole("checkbox", { name: "Release bot" }),
    );
    expect(within(panel).getByText("Removed from Review bot.")).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Narrow notes?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Narrow" }));

    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "notes",
        base: "notes-v1",
        appliesTo: {
          kind: "only",
          places: [
            { kind: "bot", taskId: "task-release", chatId: "chat-release" },
          ],
        },
        reason: "Applies to: Only Release bot +1",
      },
    ]);
  });

  it.each(["live_here", "waiting"] as const)(
    "shows Sent for approval when the server answers %s",
    async (outcome) => {
      const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
      shell.onWrite = () => answered({ outcome, skillId: "notes" });
      mountSkillsPage(shell, "team", "editor");
      const user = setupUser();

      const panel = await openSkillAndPanel(user, "notes", "All of Acme");
      await user.click(
        within(panel).getByRole("checkbox", { name: "Everywhere" }),
      );
      await user.click(within(panel).getByRole("button", { name: "Apply" }));

      expect(await findNotice("Sent for approval")).toBeTruthy();
    },
  );

  it("says why a bot's own copy under a Traycer skill's name cannot be widened by hand", async () => {
    const shell = shellWithSkill(
      teamSkill({
        skillId: "copy-review",
        inUse: {
          version: "copy-review-v1",
          name: "traycer-review",
          description: null,
          places: [RELEASE_BOT],
          changedAt: minutesAgo(10),
        },
      }),
    );
    shell.onWrite = () => ({
      status: 409,
      body: { code: "skill_name_bots_and_tasks_only" },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    const panel = await openSkillAndPanel(
      user,
      "traycer-review",
      "Only Release bot",
    );
    await user.click(
      within(panel).getByRole("checkbox", { name: "All of Acme" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));

    const notice = await findNotice(
      "Couldn't change where traycer-review applies.",
    );
    expect(
      within(notice).getByText(
        "Under this name it can apply only to bots and tasks.",
      ),
    ).toBeTruthy();
  });

  it("draws Applies to off, saying why, while a visible change waits, and opens no panel when it is pressed", async () => {
    const shell = shellWithSkill(
      teamSkill({
        skillId: "notes",
        waiting: [waitingChange({ version: "notes-w1", name: "notes" })],
      }),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();

    await user.click(
      await screen.findByRole("button", {
        name: /A change is waiting\.\s*notes/,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    const trigger = appliesToButton(dialog, "All of Acme");

    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(trigger.hasAttribute("disabled")).toBe(false);
    expect(trigger.getAttribute("aria-description")).toBe(
      UNAVAILABLE_WHILE_WAITING,
    );
    expect(await tooltipOf(trigger)).toBe(UNAVAILABLE_WHILE_WAITING);
    await user.click(trigger);
    expect(screen.queryByRole("dialog", { name: "Applies to" })).toBeNull();
  });
});

/** Searches the panel for `words`, and waits until that search has been sent. */
async function sendSearch(
  shell: SkillStoreShell,
  panel: HTMLElement,
  words: string,
): Promise<void> {
  fireEvent.change(within(panel).getByRole("searchbox"), {
    target: { value: words },
  });
  await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);
  await waitFor(() => {
    expect(shell.callsTo("places").at(-1)?.body.query).toBe(words);
  });
}

/** Each search the panel has sent: what was searched, and the page asked for. */
function searchesSent(shell: SkillStoreShell): readonly unknown[] {
  return shell.callsTo("places").map(({ body }) => [body.query, body.cursor]);
}

describe("the panel's list while a search is on its way", () => {
  const EVERY_ROW = ["[ ] Roadmap", "[ ] Release bot", "[ ] Review bot"];

  /** The panel of a skill all of Acme has, so no task or bot stands on top. */
  async function openPanelWithNothingOnTop(
    shell: SkillStoreShell,
  ): Promise<{ readonly user: UserEvent; readonly panel: HTMLElement }> {
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();
    const panel = await openSkillAndPanel(user, "notes", "All of Acme");
    return { user, panel };
  }

  it("says Loading… until the first answer of an opening, and shows no rows of the opening before", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    shell.placesPageSize = 3;
    const answerFirst = shell.hold("places");
    const { user, panel } = await openPanelWithNothingOnTop(shell);
    expect(rowsIn(panel)).toEqual([]);
    expect(within(panel).getByText("Loading…")).toBeTruthy();

    answerFirst();
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    expect(within(panel).queryByText("Loading…")).toBeNull();

    // Closed with the next page on its way: an unfinished read is what could
    // outlive the panel with rows in it.
    shell.hold("places");
    fireEvent.scroll(paneOf(panel));
    await waitFor(() => {
      expect(searchesSent(shell)).toEqual([
        ["", null],
        ["", "3"],
      ]);
    });
    await user.click(within(panel).getByRole("button", { name: "Cancel" }));
    const dialog = screen.getByRole("dialog", { name: "notes" });
    await user.click(appliesToButton(dialog, "All of Acme"));
    const again = await screen.findByRole("dialog", { name: "Applies to" });

    expect(rowsIn(again)).toEqual([]);
    expect(within(again).getByText("Loading…")).toBeTruthy();
  });

  it("keeps the rows of the search before, in a new scrolling list that asks for no next page, until the answer", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    shell.placesPageSize = 3;
    const { panel } = await openPanelWithNothingOnTop(shell);
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    const before = paneOf(panel);
    const answer = shell.hold("places");

    await sendSearch(shell, panel, "review");

    expect(rowsIn(panel)).toEqual(["[ ] Roadmap", "[ ] Release bot"]);
    expect(within(panel).queryByText("Loading…")).toBeNull();
    // A new element starts at its top, however far the one before was scrolled.
    const pane = paneOf(panel);
    expect(pane).not.toBe(before);
    fireEvent.scroll(pane);
    expect(searchesSent(shell)).toEqual([
      ["", null],
      ["review", null],
    ]);

    answer();
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(["[ ] Review bot"]);
    });
  });

  it("keeps saying No matches until the search after an empty one answers", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { panel } = await openPanelWithNothingOnTop(shell);
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    await sendSearch(shell, panel, "releasex");
    await within(panel).findByText("No matches");
    const answer = shell.hold("places");

    await sendSearch(shell, panel, "release");

    expect(within(panel).getByText("No matches")).toBeTruthy();
    expect(within(panel).queryByText("Loading…")).toBeNull();

    answer();
    await within(panel).findByRole("checkbox", { name: "Release bot" });
    expect(within(panel).queryByText("No matches")).toBeNull();
  });

  it("says Loading… and then shows the list when a search that found nothing is cleared with nothing on top", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { panel } = await openPanelWithNothingOnTop(shell);
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    await sendSearch(shell, panel, "releasex");
    await within(panel).findByText("No matches");
    const answer = shell.hold("places");

    await sendSearch(shell, panel, "");

    expect(within(panel).getByText("Loading…")).toBeTruthy();
    expect(within(panel).queryByText("No matches")).toBeNull();
    expect(rowsIn(panel)).toEqual([]);

    answer();
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(EVERY_ROW);
    });
    expect(within(panel).queryByText("Loading…")).toBeNull();
  });

  it("drops the rows of the search before when the next one fails, and offers Retry", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { panel } = await openPanelWithNothingOnTop(shell);
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    const answer = shell.hold("places");
    await sendSearch(shell, panel, "release");
    expect(rowsIn(panel)).toEqual(EVERY_ROW);

    shell.failing.set("places", { kind: "no_response" });
    answer();

    await within(panel).findByText("Couldn't load.");
    expect(within(panel).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(rowsIn(panel)).toEqual([]);
  });
});
