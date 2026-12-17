import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetTeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  OWN_LOOK,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { openSkill } from "@/components/settings/skill-store/open-skills-page";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  RELEASE_BOT,
  RELEASE_TASK_PICK,
  TEAM_OWNER,
  TEAM_PICK,
  skillOn,
} from "./skill-list-world";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SkillStoreShell,
  byBot,
  findListRow,
  listedSkill,
  mountSkillsPageForPick,
  mountSkillsPageInApp,
  pickInPicker,
  placesInTwoEnvironments,
  shippedSkillsHandlers,
  spriteIn,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  window.localStorage.clear();
});

/** Personal and Acme each have a skill of their own, so the page shows which environment it reads. */
function shellOfTwoEnvironments(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.places = placesInTwoEnvironments();
  shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
    listedSkill({ skillId: "own-notes" }),
  ]);
  shell.skillsIn.set(ENVIRONMENT_ID, [listedSkill({ skillId: "acme-notes" })]);
  return shell;
}

describe("where the Skills page opens", () => {
  it("opens on Personal the first time", async () => {
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(
      await screen.findByRole("button", { name: "Personal" }),
    ).toBeTruthy();
    expect(await findListRow("own-notes")).toBeTruthy();
    expect(screen.queryByText("acme-notes")).toBeNull();
  });

  it("opens on the bot chosen last when Settings is left and opened again, with the sidebar's Environment picker on the bot's environment", async () => {
    const user = userEvent.setup();
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("own-notes");
    await pickInPicker(user, "Personal", "Scribe");
    await findListRow("acme-notes");
    cleanup();
    resetTeamPageHarness();
    useSettingsEnvironmentPickStore.setState({ pick: null });

    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    const bot = await screen.findByRole("button", { name: /^Scribe/ });
    expect(bot.textContent).toContain("Acme");
    expect(await findListRow("acme-notes")).toBeTruthy();
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: ENVIRONMENT_ID,
      });
    });
  });
});

describe("a bot pick stored by an earlier build", () => {
  /** What the pick button says, with the spaces its separators are drawn with read as spaces. */
  function said(button: HTMLElement): string {
    return button.textContent.replaceAll("\u00a0", " ");
  }

  it.each([
    {
      stored: "before a bot's look and its task's name were kept",
      extra: {},
      look: null,
    },
    {
      stored: "after its look was kept, and before its task's name was",
      extra: { appearance: OWN_LOOK },
      look: OWN_LOOK,
    },
  ])(
    "opens the page on that bot, drawn with its sprite and its environment and no task, as stored $stored",
    async ({ extra, look }) => {
      const shell = shellOfTwoEnvironments();
      window.localStorage.setItem(
        String(useSkillsPickStore.persist.getOptions().name),
        JSON.stringify({
          state: {
            pick: {
              kind: "bot",
              taskId: "task-roadmap",
              chatId: "chat-scribe",
              name: "Scribe",
              ...extra,
              environment: ACME_PLACE,
            },
          },
          version: useSkillsPickStore.persist.getOptions().version,
        }),
      );
      await useSkillsPickStore.persist.rehydrate();

      mountSkillsPageInApp(shell, "admin");

      const button = await screen.findByRole("button", { name: /^Scribe/ });
      expect(said(button)).toBe("ScribeAcme");
      expect(spriteIn(button, "chat-scribe")).toBe(
        mascotMarkup("chat-scribe", look, "xs"),
      );
      expect(await findListRow("acme-notes")).toBeTruthy();
      expect(screen.queryByText("own-notes")).toBeNull();
    },
  );
});

describe("a bot picked from its sub-heading", () => {
  async function pickReleaseBotFrom(
    pick: Parameters<typeof mountSkillsPageForPick>[1],
  ): Promise<string> {
    const shell = new SkillStoreShell();
    shell.skills = [skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT])];
    mountSkillsPageForPick(shell, pick, "admin", shippedSkillsHandlers([]));
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Bot · Release bot" }),
    );

    const button = await screen.findByRole("button", { name: /^Release bot/ });
    expect(spriteIn(button, "chat-release")).toBe(
      mascotMarkup("chat-release", null, "xs"),
    );
    return button.textContent.replaceAll("\u00a0", " ");
  }

  it("names the task on the pick button when it is picked in that task's list", async () => {
    expect(await pickReleaseBotFrom(RELEASE_TASK_PICK)).toMatch(
      /^Release bot.*Release 2\.1 · traycerai$/,
    );
  });

  it("names no task on the pick button when it is picked in an environment's list", async () => {
    expect(await pickReleaseBotFrom(TEAM_PICK)).toBe("Release bottraycerai");
  });
});

describe("the page and the sidebar's Environment picker", () => {
  it("moves the page to the environment the sidebar's picker is changed to", async () => {
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("own-notes");

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });

    expect(await findListRow("acme-notes")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
    expect(useSkillsPickStore.getState().pick).toEqual(
      environmentPick(ACME_PLACE),
    );
  });

  it("shows Personal, and leaves the sidebar's picker on the computer chosen, when it is put on a computer that has not moved its settings", async () => {
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");
    const computer = {
      kind: "local",
      hostId: "host-old",
      hostName: "Old laptop",
    } as const;

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(computer);
    });

    expect(await findListRow("own-notes")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Personal" })).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(computer);
  });

  it("moves the sidebar's picker to Personal when the page opens while it is on a computer that has not moved its settings", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-old", hostName: "Old laptop" },
    });

    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(await findListRow("own-notes")).toBeTruthy();
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "personal",
      });
    });
  });

  it("shows the environment itself, and not a task in it, when the sidebar's picker is changed", async () => {
    useSkillsPickStore.setState({
      pick: {
        kind: "task",
        taskId: "task-journal",
        name: "Journal",
        environment: PERSONAL_PLACE,
      },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await screen.findByRole("button", { name: /^Journal/ });

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "local", hostId: "host-old", hostName: "Old laptop" });
    });

    expect(
      await screen.findByRole("button", { name: "Personal" }),
    ).toBeTruthy();
    expect(useSkillsPickStore.getState().pick).toEqual(
      environmentPick(PERSONAL_PLACE),
    );
  });

  it("starts afresh for another account: the sidebar's picker follows what that account last picked on the page", async () => {
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: ENVIRONMENT_ID,
      });
    });

    // What the account switch brings: the other account's remembered pick
    // on the page, and its own picker choice (none yet) in the sidebar.
    act(() => {
      useAuthStore.setState({
        profile: {
          userId: "user-other",
          userName: "Other",
          email: "other@example.test",
        },
        contextMetadata: { userId: "user-other", username: "other" },
      });
      useSkillsPickStore.setState({ pick: environmentPick(PERSONAL_PLACE) });
      useSettingsEnvironmentPickStore.setState({ pick: null });
    });

    expect(
      await screen.findByRole("button", { name: "Personal" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "personal",
      });
    });
  });
});

describe("a Review from the bell", () => {
  it("opens the Skills page on the review's environment, with the review of that change open", async () => {
    const shell = shellOfTwoEnvironments();
    shell.skillsIn.set(ENVIRONMENT_ID, [
      listedSkill({
        skillId: "notes",
        shared: "v1",
        inUse: {
          version: "v1",
          name: "notes",
          description: null,
          places: [{ kind: "environment" }],
          changedAt: 1_000,
        },
        waiting: [
          waitingChange({
            version: "w1",
            name: "notes",
            at: 1_000,
            by: byBot("Scribe"),
          }),
        ],
      }),
    ]);
    shell.addVersion("v1", { "SKILL.md": "old line\n" }, {});
    shell.addVersion("w1", { "SKILL.md": "new line\n" }, { name: "notes" });
    mountSkillsPageInApp(shell, "admin");
    await findListRow("own-notes");

    act(() => {
      openSkill(ACME_PLACE, "notes", { kind: "review", version: "w1" });
    });

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    // The review dialog hides the page behind it from assistive tech, not from the person.
    expect(
      screen.getByRole("button", { name: "Acme", hidden: true }),
    ).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
  });
});
