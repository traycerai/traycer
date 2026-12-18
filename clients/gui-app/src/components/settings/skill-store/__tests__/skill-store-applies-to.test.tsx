import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  botRow,
  environmentRow,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  taskRow,
  tooltipOf,
  UNAVAILABLE_WHILE_WAITING,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

const TYPING_PAUSE_MS = 200;
const VIEWING_HOST = { ...reachableHost, hostId: "mock-remote" };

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

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireViewingHostClient(),
}));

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

function appliesToButton(
  container: HTMLElement,
  reachText: string,
): HTMLElement {
  const escaped = reachText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return within(container).getByRole("button", {
    name: new RegExp(`^Applies to\\s*${escaped}$`),
  });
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

function shippedFiles(
  name: string,
): { readonly path: string; readonly content: string }[] {
  return [
    {
      path: "SKILL.md",
      content: btoa(`---\nname: ${name}\ndescription: Shipped.\n---\nBody.\n`),
    },
  ];
}

function mountBuiltInPage(shell: SkillStoreShell, name: string) {
  return mountSkillsPageWithHandlers(shell, "team", "admin", {
    "environment.host.list": () => ({ hosts: [VIEWING_HOST] }),
    "environment.builtInSkills.list": () => ({
      outcome: "listed",
      release: "app-v1",
      skills: [{ id: name, name, description: "Shipped instructions." }],
    }),
    "environment.builtInSkills.read": () => ({
      outcome: "read",
      id: name,
      release: "app-v1",
      files: shippedFiles(name),
    }),
  });
}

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

describe("Applies to on a built-in that follows Traycer", () => {
  it("writes directly on the copy's shared version when a copy already exists", async () => {
    const shell = new SkillStoreShell();
    shell.places = teamPlaces();
    shell.skills = [
      teamSkill({
        skillId: "copy-1",
        shared: "copy-v1",
        builtIn: {
          name: "traycer-plan",
          settled: "app-v1",
          places: [WHOLE_ENVIRONMENT],
        },
        inUse: null,
        waiting: [],
      }),
    ];
    mountBuiltInPage(shell, "traycer-plan");
    const user = setupUser();

    await user.click(await findListRow("traycer-plan"));
    const dialog = await screen.findByRole("dialog", { name: "traycer-plan" });
    const trigger = appliesToButton(dialog, "All of Acme");
    await waitFor(() => {
      expect(trigger.hasAttribute("disabled")).toBe(false);
    });

    await user.click(trigger);
    const panel = await screen.findByRole("dialog", { name: "Applies to" });
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Narrow traycer-plan?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Narrow" }));

    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "copy-1",
        base: "copy-v1",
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

  it("adopts first and then writes when the built-in has no copy yet", async () => {
    const shell = new SkillStoreShell();
    shell.places = teamPlaces();
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        shell.skills = [
          teamSkill({
            skillId: "adopted-1",
            shared: "adopted-v1",
            builtIn: {
              name: "traycer-plan",
              settled: "adopted-v1",
              places: [WHOLE_ENVIRONMENT],
            },
            inUse: null,
            waiting: [],
          }),
        ];
        return answered({
          outcome: "adopted",
          skillId: "adopted-1",
          version: "adopted-v1",
        });
      }
      return answered({ outcome: "live", skillId: "adopted-1" });
    };
    mountBuiltInPage(shell, "traycer-plan");
    const user = setupUser();

    await user.click(await findListRow("traycer-plan"));
    const dialog = await screen.findByRole("dialog", { name: "traycer-plan" });
    const trigger = appliesToButton(dialog, "All of Acme");
    await waitFor(() => {
      expect(trigger.hasAttribute("disabled")).toBe(false);
    });

    await user.click(trigger);
    const panel = await screen.findByRole("dialog", { name: "Applies to" });
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Narrow traycer-plan?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Narrow" }));

    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "adopt",
        builtInId: "traycer-plan",
        release: "app-v1",
        files: shippedFiles("traycer-plan"),
      },
      {
        kind: "place",
        skillId: "adopted-1",
        base: "adopted-v1",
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
});

describe("Applies to on a built-in's copy, for the agents a narrowing leaves out", () => {
  const BUILT_IN_COPY = {
    name: "traycer-plan",
    settled: "app-v1",
    places: [WHOLE_ENVIRONMENT],
  };

  /** Narrows the built-in `traycer-plan` from all of Acme by ticking Release bot, up to the panel's Apply. */
  async function tickReleaseBot(
    user: UserEvent,
  ): Promise<{ readonly panel: HTMLElement; readonly apply: HTMLElement }> {
    await user.click(await findListRow("traycer-plan"));
    const dialog = await screen.findByRole("dialog", { name: "traycer-plan" });
    const trigger = appliesToButton(dialog, "All of Acme");
    await waitFor(() => {
      expect(trigger.hasAttribute("disabled")).toBe(false);
    });
    await user.click(trigger);
    const panel = await screen.findByRole("dialog", { name: "Applies to" });
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    return {
      panel,
      apply: within(panel).getByRole("button", { name: "Apply" }),
    };
  }

  it("names no loss and asks no question when the owner changed the built-in, since the agents left out keep Traycer's own", async () => {
    const shell = shellWithSkill(
      teamSkill({
        skillId: "copy-1",
        shared: "copy-v2",
        builtIn: BUILT_IN_COPY,
        inUse: {
          version: "copy-v2",
          name: "traycer-plan",
          description: null,
          places: [WHOLE_ENVIRONMENT],
          changedAt: minutesAgo(10),
        },
        waiting: [],
      }),
    );
    mountBuiltInPage(shell, "traycer-plan");
    const user = setupUser();

    const { panel, apply } = await tickReleaseBot(user);
    expect(within(panel).queryByText(/Removed from/)).toBeNull();
    await user.click(apply);

    expect(
      screen.queryByRole("dialog", { name: "Narrow traycer-plan?" }),
    ).toBeNull();
    expect(await findNotice("Applied")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "copy-1",
        base: "copy-v2",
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

  it("still says who loses an unchanged built-in, in the panel and in the question", async () => {
    const shell = new SkillStoreShell();
    shell.places = teamPlaces();
    shell.skills = [
      teamSkill({
        skillId: "copy-1",
        shared: "copy-v1",
        builtIn: BUILT_IN_COPY,
        inUse: null,
        waiting: [],
      }),
    ];
    mountBuiltInPage(shell, "traycer-plan");
    const user = setupUser();

    const { panel, apply } = await tickReleaseBot(user);
    expect(
      within(panel).getByText("Removed from every other agent in Acme."),
    ).toBeTruthy();
    await user.click(apply);

    const confirm = await screen.findByRole("dialog", {
      name: "Narrow traycer-plan?",
    });
    expect(
      within(confirm).getByText("Removed from every other agent in Acme."),
    ).toBeTruthy();
  });
});
