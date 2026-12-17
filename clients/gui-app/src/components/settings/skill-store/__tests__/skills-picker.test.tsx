import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OWN_LOOK,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SkillStoreShell,
  environmentRow,
  findListRow,
  listedSkill,
  mountSkillsPageInApp,
  openPicker,
  pickInPicker,
  pickerRow,
  pickerRowNames,
  placesInTwoEnvironments,
  spriteIn,
  taskBotRow,
  taskRow,
  unmountSkillsPage,
  waitingChange,
  type MountedSkillsPage,
  type PlaceRow,
} from "./skill-store-test-support";

/** Each search goes to the server once the person pauses typing. */
const TYPING_PAUSE_MS = 200;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

function typingUser(): UserEvent {
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

/** The page opened on Acme, with the server knowing `placesInTwoEnvironments`. */
function mountOnAcme(shell: SkillStoreShell): MountedSkillsPage {
  shell.places = placesInTwoEnvironments();
  useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
  return mountSkillsPageInApp(shell, "admin");
}

function searchField(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole("searchbox", {
    name: "Search environments, tasks and bots",
  });
}

async function typeAndPause(
  user: UserEvent,
  panel: HTMLElement,
  text: string,
): Promise<void> {
  await user.type(searchField(panel), text);
  await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);
}

function filter(panel: HTMLElement, name: string): HTMLElement {
  return within(panel).getByRole("button", { name });
}

/** What the picker last sent the server. */
function lastSearch(
  shell: SkillStoreShell,
): Record<string, unknown> | undefined {
  return shell.callsTo("places").at(-1)?.body;
}

async function waitForTrigger(name: string | RegExp): Promise<HTMLElement> {
  await waitFor(() => {
    expect(
      screen.queryByRole("dialog", { name: "Show skills for" }),
    ).toBeNull();
  });
  return screen.findByRole("button", { name });
}

describe("the picker's button", () => {
  it("names the pick, and for a task or a bot its environment as well", async () => {
    mountOnAcme(new SkillStoreShell());
    const user = typingUser();

    expect(await screen.findByRole("button", { name: "Acme" })).toBeTruthy();

    await pickInPicker(user, "Acme", "Scribe");
    const bot = await waitForTrigger(/^Scribe/);

    expect(within(bot).getByText("Acme")).toBeTruthy();

    await pickInPicker(user, /^Scribe/, "Journal");
    const task = await waitForTrigger(/^Journal/);

    expect(within(task).getByText("Personal")).toBeTruthy();
  });
});

describe("opening the picker", () => {
  it("shows its heading, the search field, the four filters and the list, with no short list or Browse all", async () => {
    mountOnAcme(new SkillStoreShell());
    const user = typingUser();

    const panel = await openPicker(user, "Acme");

    expect(within(panel).getByText("Show skills for")).toBeTruthy();
    expect(
      within(panel).getByPlaceholderText("Search environments, tasks and bots"),
    ).toBeTruthy();
    const filters = within(
      within(panel).getByRole("group", { name: "Kind" }),
    ).getAllByRole("button");
    expect(filters.map((button) => button.textContent)).toEqual([
      "All",
      "Environments",
      "Tasks",
      "Bots",
    ]);
    expect(filter(panel, "All").getAttribute("aria-pressed")).toBe("true");
    expect(await within(panel).findByText("Roadmap")).toBeTruthy();
    expect(within(panel).queryByText(/browse all/i)).toBeNull();
  });

  it("lists the environments first, then tasks and bots in the order the server answers, each naming its environment, with the current pick ticked", async () => {
    mountOnAcme(new SkillStoreShell());
    const user = typingUser();

    const panel = await openPicker(user, "Acme");

    await within(panel).findByText("Roadmap");
    expect(pickerRowNames(panel)).toEqual([
      "Personal",
      "Acme",
      "Roadmap",
      "Scribe",
      "Journal",
    ]);
    expect(within(pickerRow(panel, "Roadmap")).getByText("Acme")).toBeTruthy();
    expect(within(pickerRow(panel, "Scribe")).getByText("Acme")).toBeTruthy();
    expect(
      within(pickerRow(panel, "Journal")).getByText("Personal"),
    ).toBeTruthy();
    expect(pickerRow(panel, "Acme").getAttribute("aria-current")).toBe("true");
    for (const other of ["Personal", "Roadmap", "Scribe", "Journal"])
      expect(pickerRow(panel, other).hasAttribute("aria-current")).toBe(false);
  });

  it("ticks the bot, and not its environment, when a bot is the pick", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    const user = typingUser();
    await pickInPicker(user, "Acme", "Scribe");
    await waitForTrigger(/^Scribe/);

    const panel = await openPicker(user, /^Scribe/);

    await within(panel).findByText("Roadmap");
    expect(pickerRow(panel, "Scribe").getAttribute("aria-current")).toBe(
      "true",
    );
    expect(pickerRow(panel, "Acme").hasAttribute("aria-current")).toBe(false);
  });

  it("closes on Escape", async () => {
    mountOnAcme(new SkillStoreShell());
    const user = typingUser();
    await openPicker(user, "Acme");

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Show skills for" }),
      ).toBeNull();
    });
  });
});

describe("searching in the picker", () => {
  it("sends what is typed to the server in the case it was typed, once the person pauses, and lists the rows it answers with their environments", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    const user = typingUser();
    const panel = await openPicker(user, "Acme");
    await within(panel).findByText("Roadmap");

    await typeAndPause(user, panel, "SCR");

    await waitFor(() => {
      expect(pickerRowNames(panel)).toEqual(["Scribe"]);
    });
    expect(within(pickerRow(panel, "Scribe")).getByText("Acme")).toBeTruthy();
    expect(lastSearch(shell)).toEqual({
      query: "SCR",
      kind: "all",
      environmentId: null,
      taskId: null,
      cursor: null,
    });
    expect([
      ...new Set(shell.callsTo("places").map((call) => call.body.query)),
    ]).toEqual(["", "SCR"]);
  });

  it("keeps the words when a filter is chosen, and the filter when the words change", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    const user = typingUser();
    const panel = await openPicker(user, "Acme");
    await typeAndPause(user, panel, "r");
    await waitFor(() => {
      expect(pickerRowNames(panel)).toEqual([
        "Personal",
        "Roadmap",
        "Scribe",
        "Journal",
      ]);
    });

    await user.click(filter(panel, "Tasks"));

    await waitFor(() => {
      expect(pickerRowNames(panel)).toEqual(["Roadmap", "Journal"]);
    });
    expect(lastSearch(shell)).toMatchObject({ query: "r", kind: "tasks" });
    expect(filter(panel, "Tasks").getAttribute("aria-pressed")).toBe("true");

    await typeAndPause(user, panel, "o");

    await waitFor(() => {
      expect(pickerRowNames(panel)).toEqual(["Roadmap"]);
    });
    expect(lastSearch(shell)).toMatchObject({ query: "ro", kind: "tasks" });
    expect(filter(panel, "Tasks").getAttribute("aria-pressed")).toBe("true");
  });

  it("says No matches for a search with no result, and Clear search and filters empties the field and returns to All", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    const user = typingUser();
    const panel = await openPicker(user, "Acme");
    await user.click(filter(panel, "Bots"));
    await typeAndPause(user, panel, "zzz");

    expect(await within(panel).findByText("No matches")).toBeTruthy();

    await user.click(
      within(panel).getByRole("button", { name: "Clear search and filters" }),
    );

    await waitFor(() => {
      expect(pickerRowNames(panel)).toHaveLength(5);
    });
    expect(searchField(panel)).toHaveProperty("value", "");
    expect(filter(panel, "All").getAttribute("aria-pressed")).toBe("true");
    expect(lastSearch(shell)).toMatchObject({ query: "", kind: "all" });
  });

  it("says the list is loading while results come", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    const user = typingUser();
    const release = shell.hold("places");

    const panel = await openPicker(user, "Acme");

    expect(await within(panel).findByText("Loading…")).toBeTruthy();
    release();
    expect(await within(panel).findByText("Roadmap")).toBeTruthy();
    expect(within(panel).queryByText("Loading…")).toBeNull();
  });

  it("offers Retry when the search fails, and lists the rows once the retry answers", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    const user = typingUser();
    shell.failing.set("places", { kind: "no_response" });
    const panel = await openPicker(user, "Acme");
    const retry = await within(panel).findByRole("button", { name: "Retry" });
    expect(within(panel).getByText(/Couldn't load/)).toBeTruthy();

    shell.failing.delete("places");
    await user.click(retry);

    expect(await within(panel).findByText("Roadmap")).toBeTruthy();
  });

  it("shows no rows of an earlier opening when the picker is opened again, though its read was still on its way when it closed", async () => {
    const shell = new SkillStoreShell();
    const mounted = mountOnAcme(shell);
    const user = typingUser();
    const answerLate = shell.hold("places");
    const first = await openPicker(user, "Acme");
    await within(first).findByText("Loading…");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Show skills for" }),
      ).toBeNull();
    });
    answerLate();
    await waitFor(() => {
      expect(mounted.harness.queryClient.isFetching()).toBe(0);
    });
    shell.places = [
      environmentRow(ACME_PLACE),
      taskRow("task-newer", "Newer", ACME_PLACE),
    ];
    const answerAgain = shell.hold("places");

    const second = await openPicker(user, "Acme");

    expect(await within(second).findByText("Loading…")).toBeTruthy();
    expect(within(second).queryByText("Roadmap")).toBeNull();
    answerAgain();
    expect(await within(second).findByText("Newer")).toBeTruthy();
  });

  it("asks for the next page when the list is scrolled to its end, and for none after the last", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    shell.places = Array.from({ length: 7 }, (_, index) =>
      taskRow(`task-${String(index)}`, `Task ${String(index)}`, ACME_PLACE),
    );
    shell.placesPageSize = 3;
    const user = typingUser();
    const panel = await openPicker(user, "Acme");
    await user.click(filter(panel, "Tasks"));
    await waitFor(() => {
      expect(pickerRowNames(panel)).toEqual(["Task 0", "Task 1", "Task 2"]);
    });
    const list = within(panel).getByRole("list").parentElement;
    if (list === null) throw new Error("the list has no scrolling region");
    const scrollTo = (scrollTop: number): void => {
      Object.defineProperty(list, "scrollHeight", {
        configurable: true,
        value: 400,
      });
      Object.defineProperty(list, "clientHeight", {
        configurable: true,
        value: 100,
      });
      Object.defineProperty(list, "scrollTop", {
        configurable: true,
        writable: true,
        value: scrollTop,
      });
      fireEvent.scroll(list);
    };

    scrollTo(100);
    await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);
    expect(shell.callsTo("places").at(-1)?.body.cursor).toBeNull();

    scrollTo(300);
    await waitFor(() => {
      expect(pickerRowNames(panel)).toHaveLength(6);
    });
    scrollTo(300);
    await waitFor(() => {
      expect(pickerRowNames(panel)).toHaveLength(7);
    });
    scrollTo(300);
    await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);

    expect(
      shell
        .callsTo("places")
        .filter((call) => call.body.kind === "tasks")
        .map((call) => call.body.cursor),
    ).toEqual([null, "3", "6"]);
  });
});

describe("a bot's row", () => {
  const ROADMAP_BOT = "chat-scribe-roadmap";
  const RELEASE_BOT = "chat-scribe-release";

  /** A task, then two bots of one name in two tasks of Acme: one with a saved look, one with none. */
  function twoScribes(): PlaceRow[] {
    return [
      environmentRow(PERSONAL_PLACE),
      environmentRow(ACME_PLACE),
      taskRow("task-roadmap", "Roadmap", ACME_PLACE),
      taskBotRow({
        taskId: "task-roadmap",
        taskName: "Roadmap",
        chatId: ROADMAP_BOT,
        name: "Scribe",
        appearance: OWN_LOOK,
        environment: ACME_PLACE,
      }),
      taskBotRow({
        taskId: "task-release",
        taskName: "Release 2.1",
        chatId: RELEASE_BOT,
        name: "Scribe",
        appearance: null,
        environment: ACME_PLACE,
      }),
    ];
  }

  async function openPickerOn(places: PlaceRow[]): Promise<{
    readonly panel: HTMLElement;
    readonly user: UserEvent;
  }> {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    shell.places = places;
    const user = typingUser();
    const panel = await openPicker(user, "Acme");
    await within(panel).findAllByRole("button", { name: /^Scribe/ });
    return { panel, user };
  }

  /** What a row says, with the spaces its separators are drawn with read as spaces. */
  function said(row: HTMLElement): string {
    return row.textContent.replaceAll(" ", " ");
  }

  it("draws the bot's sprite in its saved look, as the app draws it elsewhere, and a bot with none as its id alone draws it", async () => {
    const { panel } = await openPickerOn(twoScribes());

    const [withLook, withoutLook] = within(panel).getAllByRole("button", {
      name: /^Scribe/,
    });

    expect(spriteIn(withLook, ROADMAP_BOT)).toBe(
      mascotMarkup(ROADMAP_BOT, OWN_LOOK, "xs"),
    );
    expect(spriteIn(withLook, ROADMAP_BOT)).not.toBe(
      mascotMarkup(ROADMAP_BOT, null, "xs"),
    );
    expect(spriteIn(withoutLook, RELEASE_BOT)).toBe(
      mascotMarkup(RELEASE_BOT, null, "xs"),
    );
  });

  it("names its task and environment at the row's right, so two bots of one name in different tasks differ, and picks the one pressed", async () => {
    const { panel, user } = await openPickerOn(twoScribes());

    const [inRoadmap, inRelease] = within(panel).getAllByRole("button", {
      name: /^Scribe/,
    });

    expect(said(inRoadmap)).toMatch(/^Scribe.*Roadmap · Acme$/);
    expect(said(inRelease)).toMatch(/^Scribe.*Release 2\.1 · Acme$/);
    await user.click(inRelease);
    await waitFor(() => {
      expect(useSkillsPickStore.getState().pick).toMatchObject({
        kind: "bot",
        taskId: "task-release",
        chatId: RELEASE_BOT,
        name: "Scribe",
        appearance: null,
      });
    });
  });

  it("leaves the environment and task rows as they were, with no sprite and no task named, and the rows in the order the server answers", async () => {
    const { panel } = await openPickerOn(twoScribes());

    expect(pickerRowNames(panel)).toEqual([
      "Personal",
      "Acme",
      "Roadmap",
      "Scribe",
      "Scribe",
    ]);
    for (const name of ["Personal", "Acme", "Roadmap"]) {
      const row = pickerRow(panel, name);
      expect(within(row).queryByTestId(/^bot-mascot-/)).toBeNull();
      expect(said(row)).not.toContain("·");
    }
    expect(said(pickerRow(panel, "Roadmap"))).toBe("RoadmapAcme");
  });

  it("draws a bot from a server that sends neither its task nor its look as it was drawn, with the sprite its id alone gives", async () => {
    const shell = new SkillStoreShell();
    mountOnAcme(shell);
    const user = typingUser();
    const panel = await openPicker(user, "Acme");
    await within(panel).findByText("Roadmap");

    const scribe = pickerRow(panel, "Scribe");

    expect(said(scribe)).toBe("ScribeAcme");
    expect(spriteIn(scribe, "chat-scribe")).toBe(
      mascotMarkup("chat-scribe", null, "xs"),
    );
  });

  describe("once picked", () => {
    it("draws the picked bot's sprite with its task and environment, and the other twin's when that one is picked, so the two buttons differ", async () => {
      const { panel, user } = await openPickerOn(twoScribes());
      await user.click(
        within(panel).getAllByRole("button", { name: /^Scribe/ })[0],
      );

      const inRoadmap = await waitForTrigger(/Roadmap/);

      const roadmapButton = said(inRoadmap);
      expect(roadmapButton).toMatch(/^Scribe.*Roadmap · Acme$/);
      expect(spriteIn(inRoadmap, ROADMAP_BOT)).toBe(
        mascotMarkup(ROADMAP_BOT, OWN_LOOK, "xs"),
      );
      const reopened = await openPicker(user, /Roadmap/);
      await user.click(
        (
          await within(reopened).findAllByRole("button", { name: /^Scribe/ })
        )[1],
      );

      const inRelease = await waitForTrigger(/Release 2\.1/);

      expect(said(inRelease)).toMatch(/^Scribe.*Release 2\.1 · Acme$/);
      expect(spriteIn(inRelease, RELEASE_BOT)).toBe(
        mascotMarkup(RELEASE_BOT, null, "xs"),
      );
      expect(
        within(inRelease).queryByTestId(`bot-mascot-${ROADMAP_BOT}`),
      ).toBeNull();
      expect(said(inRelease)).not.toBe(roadmapButton);
    });

    it("draws the sprite, the name and the environment of a picked bot whose row named no task, and no task", async () => {
      mountOnAcme(new SkillStoreShell());
      const user = typingUser();

      await pickInPicker(user, "Acme", "Scribe");

      const button = await waitForTrigger(/^Scribe/);
      expect(said(button)).toBe("ScribeAcme");
      expect(spriteIn(button, "chat-scribe")).toBe(
        mascotMarkup("chat-scribe", null, "xs"),
      );
    });
  });

  describe("with a task name too long for the row", () => {
    const LONG_TASK = "Release 2.1";

    /** jsdom lays nothing out: this stands for a name the row cuts short, or one that fits. */
    function stubTaskNameWidth(cut: boolean): () => void {
      const measuring = (element: HTMLElement): boolean =>
        element.textContent === LONG_TASK && element.children.length === 0;
      Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
        configurable: true,
        get(this: HTMLElement) {
          return measuring(this) && cut ? 320 : 40;
        },
      });
      Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get(this: HTMLElement) {
          return measuring(this) ? 80 : 0;
        },
      });
      return () => {
        for (const key of ["scrollWidth", "clientWidth"] as const)
          Object.defineProperty(HTMLElement.prototype, key, {
            configurable: true,
            get: () => 0,
          });
      };
    }

    it("shows the task's name in full in its tooltip once it is cut", async () => {
      const restore = stubTaskNameWidth(true);
      try {
        const { panel } = await openPickerOn(twoScribes());

        expect(tooltipTextNear(within(panel).getByText(LONG_TASK))).toBe(
          LONG_TASK,
        );
      } finally {
        restore();
      }
    });

    it("shows no tooltip for a task's name that fits", async () => {
      const restore = stubTaskNameWidth(false);
      try {
        const { panel } = await openPickerOn(twoScribes());

        expect(tooltipTextNear(within(panel).getByText(LONG_TASK))).toBeNull();
      } finally {
        restore();
      }
    });
  });
});

describe("a kind with nothing in it", () => {
  /** The page opened on Acme, with the server knowing no place of `kind`. */
  function mountOnAcmeWithout(
    shell: SkillStoreShell,
    kind: PlaceRow["kind"],
  ): void {
    mountOnAcme(shell);
    shell.places = shell.places.filter((row) => row.kind !== kind);
  }

  it.each([
    { chosen: "Tasks", kind: "task", says: "No tasks yet." },
    { chosen: "Bots", kind: "bot", says: "No bots yet." },
  ] as const)(
    "says $says, with nothing to clear, when $chosen is chosen and nothing is typed",
    async ({ chosen, kind, says }) => {
      mountOnAcmeWithout(new SkillStoreShell(), kind);
      const user = typingUser();
      const panel = await openPicker(user, "Acme");

      await user.click(filter(panel, chosen));

      expect(await within(panel).findByText(says)).toBeTruthy();
      expect(within(panel).queryByText("No matches")).toBeNull();
      expect(
        within(panel).queryByRole("button", {
          name: "Clear search and filters",
        }),
      ).toBeNull();
    },
  );

  it("keeps saying No matches until the pause after the search is cleared, then says No bots yet.", async () => {
    mountOnAcmeWithout(new SkillStoreShell(), "bot");
    const user = typingUser();
    const panel = await openPicker(user, "Acme");
    await user.click(filter(panel, "Bots"));
    await typeAndPause(user, panel, "zzz");
    expect(await within(panel).findByText("No matches")).toBeTruthy();

    await user.clear(searchField(panel));

    // The list still holds the answer to "zzz", so a field that is already
    // empty must not turn it into "No bots yet.".
    expect(within(panel).getByText("No matches")).toBeTruthy();
    expect(within(panel).queryByText("No bots yet.")).toBeNull();

    await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);

    expect(await within(panel).findByText("No bots yet.")).toBeTruthy();
  });
});

describe("what the picker's rows say is waiting", () => {
  function waitingSkill(skillId: string, waiting: number, reviewer: boolean) {
    return listedSkill({
      skillId,
      reviewer,
      waiting: Array.from({ length: waiting }, (_, index) =>
        waitingChange({
          version: `${skillId}-w${String(index)}`,
          name: skillId,
        }),
      ),
    });
  }

  async function waitForEveryListRead(
    mounted: MountedSkillsPage,
  ): Promise<void> {
    await waitFor(() => {
      expect(mounted.shell.environmentsListed()).toEqual(
        expect.arrayContaining([PERSONAL_ENVIRONMENT_ID, ENVIRONMENT_ID]),
      );
    });
    await waitFor(() => {
      expect(mounted.harness.queryClient.isFetching()).toBe(0);
    });
  }

  it("shows an environment where the viewer decides the number of changes waiting, with its tooltip, and none on the other rows", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(ENVIRONMENT_ID, [waitingSkill("team-notes", 2, true)]);
    const mounted = mountOnAcme(shell);
    const user = typingUser();
    await waitForEveryListRead(mounted);

    const panel = await openPicker(user, "Acme");

    const count = await within(panel).findByTestId(
      "skills-picker-waiting-count",
    );
    expect(pickerRow(panel, "Acme").contains(count)).toBe(true);
    expect(count.textContent).toBe("2 waiting");
    expect(tooltipTextNear(count)).toBe("Changes waiting for you to decide.");
    expect(
      within(panel).getAllByTestId("skills-picker-waiting-count"),
    ).toHaveLength(1);
  });

  it("shows a member no count on a team's row", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(ENVIRONMENT_ID, [waitingSkill("team-notes", 2, false)]);
    const mounted = mountOnAcme(shell);
    const user = typingUser();
    await waitForEveryListRead(mounted);

    const panel = await openPicker(user, "Acme");

    await within(panel).findByText("Roadmap");
    expect(
      within(panel).queryByTestId("skills-picker-waiting-count"),
    ).toBeNull();
  });
});

describe("picking in the picker", () => {
  it("closes the picker on a task or a bot, shows the skills of its environment, and moves the sidebar's Environment picker to it", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(ENVIRONMENT_ID, [
      listedSkill({ skillId: "acme-notes" }),
    ]);
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      listedSkill({ skillId: "journal-notes" }),
    ]);
    mountOnAcme(shell);
    const user = typingUser();
    expect(await findListRow("acme-notes")).toBeTruthy();

    await pickInPicker(user, "Acme", "Journal");

    await waitForTrigger(/^Journal/);
    expect(await findListRow("journal-notes")).toBeTruthy();
    expect(screen.queryByText("acme-notes")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });

    await pickInPicker(user, /^Journal/, "Scribe");

    await waitForTrigger(/^Scribe/);
    expect(await findListRow("acme-notes")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
  });

  it("sets the sidebar's Environment picker to an environment picked on the page", async () => {
    mountOnAcme(new SkillStoreShell());
    const user = typingUser();

    await pickInPicker(user, "Acme", "Personal");

    await waitForTrigger("Personal");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });

    await pickInPicker(user, "Personal", "Acme");

    await waitForTrigger("Acme");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
  });
});
