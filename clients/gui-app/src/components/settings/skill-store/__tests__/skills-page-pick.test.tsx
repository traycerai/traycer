import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetTeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  OWN_LOOK,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { openSkill } from "@/components/settings/skill-store/open-skills-page";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  environmentPick,
  skillsPickSchema,
  type SkillsPick,
} from "@/lib/skill-store/skills-pick";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  RELEASE_BOT,
  RELEASE_TASK_ID,
  RELEASE_TASK_PICK,
  TEAM_ENVIRONMENT,
  TEAM_OWNER,
  TEAM_PICK,
  skillOn,
} from "./skill-list-world";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SIGNED_IN_USER,
  SkillStoreShell,
  byBot,
  findListRow,
  listedSkill,
  mountSkillsPageForPick,
  mountSkillsPageInApp,
  openPicker,
  pickInPicker,
  placesInTwoEnvironments,
  said,
  shippedSkillsHandlers,
  spriteIn,
  taskBotRow,
  unmountSkillsPage,
  waitForTrigger,
  waitingChange,
  whenQueryState,
  type MountedSkillsPage,
  type PlaceRow,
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

/** The look a bot has once changed: a figure of its own, apart from {@link OWN_LOOK}'s. */
const CHANGED_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "flame" },
  color: "#3e63dd",
};

/** Scribe's row as the picker's search answers it now: in its task Roadmap, drawn with `appearance`. */
function scribeRowNow(appearance: ChatAppearance | null): PlaceRow {
  return taskBotRow({
    taskId: "task-roadmap",
    taskName: "Roadmap",
    chatId: "chat-scribe",
    name: "Scribe",
    appearance,
    environment: ACME_PLACE,
  });
}

/** What the pick store holds for a row of the search: the bot as the page draws it. */
function pickOf(row: PlaceRow): SkillsPick {
  return skillsPickSchema.parse(row);
}

/**
 * Stores `pick` as the pick store's persisted bucket holds it and reads it back
 * as a rehydrate does: what an earlier build wrote, or another window.
 */
async function rehydratePickStoredAs(pick: object): Promise<void> {
  window.localStorage.setItem(
    String(useSkillsPickStore.persist.getOptions().name),
    JSON.stringify({
      state: { pick },
      version: useSkillsPickStore.persist.getOptions().version,
    }),
  );
  await useSkillsPickStore.persist.rehydrate();
}

/** The search the page follows a picked Scribe by: the bots of Roadmap, its task. */
const BOTS_OF_ROADMAP = {
  query: "",
  kind: "bots",
  environmentId: null,
  taskId: "task-roadmap",
} as const;

function readsOfRoadmapBots(shell: SkillStoreShell): number {
  return shell
    .callsTo("places")
    .filter((call) => call.body.kind === BOTS_OF_ROADMAP.kind).length;
}

/**
 * Resolves, with the page having drawn it, once the `readNumber`th read of the
 * bots of Roadmap has ended as `ended` says.
 */
async function afterRoadmapBotsRead(
  mounted: MountedSkillsPage,
  readNumber: number,
  ended: "success" | "error",
): Promise<void> {
  await waitFor(() => {
    expect(readsOfRoadmapBots(mounted.shell)).toBe(readNumber);
  });
  const key = skillStoreQueryKeys.places(SIGNED_IN_USER, BOTS_OF_ROADMAP);
  const { queryClient } = mounted.harness;
  await act(async () => {
    await whenQueryState(mounted.harness, key, () => {
      const state = queryClient.getQueryState(key);
      return state?.status === ended && state.fetchStatus === "idle";
    });
  });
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

  it("reopens on the bot chosen last within the active environment when Settings is reopened on that environment", async () => {
    const user = userEvent.setup();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");
    await pickInPicker(user, "Acme", "Scribe");
    await screen.findByRole("button", { name: /^Scribe/ });
    cleanup();
    resetTeamPageHarness();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });

    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    const bot = await screen.findByRole("button", { name: /^Scribe/ });
    expect(bot.textContent).toContain("Acme");
    expect(await findListRow("acme-notes")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
  });
});

describe("a bot pick stored by an earlier build", () => {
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
    "opens the page on that bot, drawn with its sprite and its environment and no task, as stored $stored, and then as its row reads now",
    async ({ extra, look }) => {
      const shell = shellOfTwoEnvironments();
      shell.places = [scribeRowNow(CHANGED_LOOK)];
      const rowRead = shell.hold("places");
      await rehydratePickStoredAs({
        kind: "bot",
        taskId: "task-roadmap",
        chatId: "chat-scribe",
        name: "Scribe",
        ...extra,
        environment: ACME_PLACE,
      });
      // The page shows only the sidebar's environment, which the pick names.
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: ENVIRONMENT_ID },
      });

      mountSkillsPageInApp(shell, "admin");

      const button = await screen.findByRole("button", { name: /^Scribe/ });
      expect(said(button)).toBe("ScribeAcme");
      expect(spriteIn(button, "chat-scribe")).toBe(
        mascotMarkup("chat-scribe", look, "xs"),
      );
      expect(await findListRow("acme-notes")).toBeTruthy();
      expect(screen.queryByText("own-notes")).toBeNull();

      rowRead();

      const refreshed = await screen.findByRole("button", {
        name: /^Scribe.*Roadmap/,
      });
      expect(said(refreshed)).toMatch(/^Scribe.*Roadmap · Acme$/);
      expect(spriteIn(refreshed, "chat-scribe")).toBe(
        mascotMarkup("chat-scribe", CHANGED_LOOK, "xs"),
      );
    },
  );
});

describe("a picked bot follows its row", () => {
  const pickedEarlier: SkillsPick = {
    kind: "bot",
    taskId: "task-roadmap",
    chatId: "chat-scribe",
    name: "Scribe",
    appearance: OWN_LOOK,
    taskName: null,
    environment: ACME_PLACE,
  };

  /** The page opened on `pick`, with the search answering `answer`. */
  function mountOnScribe(
    pick: SkillsPick,
    answer: readonly PlaceRow[],
  ): MountedSkillsPage {
    const shell = shellOfTwoEnvironments();
    shell.places = [...answer];
    return mountSkillsPageForPick(
      shell,
      pick,
      "admin",
      shippedSkillsHandlers([]),
    );
  }

  it("draws the look and the task its row has now when they changed since it was picked, as the picker's row for it does", async () => {
    const shell = shellOfTwoEnvironments();
    shell.places = [scribeRowNow(CHANGED_LOOK)];
    const rowRead = shell.hold("places");
    mountSkillsPageForPick(
      shell,
      pickedEarlier,
      "admin",
      shippedSkillsHandlers([]),
    );
    const user = userEvent.setup();
    const asPicked = await screen.findByRole("button", { name: /^Scribe/ });
    expect(said(asPicked)).toBe("ScribeAcme");
    expect(spriteIn(asPicked, "chat-scribe")).toBe(
      mascotMarkup("chat-scribe", OWN_LOOK, "xs"),
    );

    rowRead();

    const button = await screen.findByRole("button", {
      name: /^Scribe.*Roadmap/,
    });
    expect(said(button)).toMatch(/^Scribe.*Roadmap · Acme$/);
    expect(spriteIn(button, "chat-scribe")).toBe(
      mascotMarkup("chat-scribe", CHANGED_LOOK, "xs"),
    );
    const panel = await openPicker(user, /^Scribe/);
    const row = await within(panel).findByRole("button", { name: /^Scribe/ });
    expect(said(row)).toBe(said(button));
    expect(spriteIn(row, "chat-scribe")).toBe(spriteIn(button, "chat-scribe"));
  });

  it("keeps the bot as it was picked when the search answers its task's other bots and not it", async () => {
    const mounted = mountOnScribe(pickedEarlier, [
      taskBotRow({
        taskId: "task-roadmap",
        taskName: "Roadmap",
        chatId: "chat-editor",
        name: "Editor",
        appearance: CHANGED_LOOK,
        environment: ACME_PLACE,
      }),
    ]);

    await afterRoadmapBotsRead(mounted, 1, "success");

    expect(
      mounted.shell.callsTo("places").map((call) => call.body),
    ).toMatchObject([BOTS_OF_ROADMAP]);
    const button = screen.getByRole("button", { name: /^Scribe/ });
    expect(said(button)).toBe("ScribeAcme");
    expect(spriteIn(button, "chat-scribe")).toBe(
      mascotMarkup("chat-scribe", OWN_LOOK, "xs"),
    );
    expect(useSkillsPickStore.getState().pick).toEqual(pickedEarlier);
  });

  it("keeps the bot as it was stored when the read of its row fails", async () => {
    const shell = shellOfTwoEnvironments();
    shell.places = [scribeRowNow(CHANGED_LOOK)];
    shell.failing.set("places", { kind: "no_response" });
    const mounted = mountSkillsPageForPick(
      shell,
      pickedEarlier,
      "admin",
      shippedSkillsHandlers([]),
    );

    await afterRoadmapBotsRead(mounted, 1, "error");

    const button = screen.getByRole("button", { name: /^Scribe/ });
    expect(said(button)).toBe("ScribeAcme");
    expect(spriteIn(button, "chat-scribe")).toBe(
      mascotMarkup("chat-scribe", OWN_LOOK, "xs"),
    );
    expect(useSkillsPickStore.getState().pick).toEqual(pickedEarlier);
  });

  it("draws the bot as picked from the picker, and never gives the store the row read before, from the pick until the read made for it answers", async () => {
    const mounted = mountOnScribe(pickOf(scribeRowNow(OWN_LOOK)), [
      scribeRowNow(OWN_LOOK),
    ]);
    const user = userEvent.setup();
    await afterRoadmapBotsRead(mounted, 1, "success");
    // The bot was changed since that read, and the picker's search says so.
    mounted.shell.places = [scribeRowNow(CHANGED_LOOK)];
    const answerFollower = mounted.shell.holdPlaces("bots");
    const picksGiven: (SkillsPick | null)[] = [];
    const stopWatching = useSkillsPickStore.subscribe((state) => {
      picksGiven.push(state.pick);
    });
    const panel = await openPicker(user, /^Scribe/);
    await user.click(
      await within(panel).findByRole("button", { name: /^Scribe/ }),
    );

    const whileItIsRead = await waitForTrigger(/^Scribe/);

    expect(spriteIn(whileItIsRead, "chat-scribe")).toBe(
      mascotMarkup("chat-scribe", CHANGED_LOOK, "xs"),
    );
    expect(picksGiven).toEqual([pickOf(scribeRowNow(CHANGED_LOOK))]);
    answerFollower();
    await afterRoadmapBotsRead(mounted, 2, "success");
    stopWatching();
    expect(
      spriteIn(screen.getByRole("button", { name: /^Scribe/ }), "chat-scribe"),
    ).toBe(mascotMarkup("chat-scribe", CHANGED_LOOK, "xs"));
    expect(picksGiven).toEqual([pickOf(scribeRowNow(CHANGED_LOOK))]);
  });

  it("settles on a pick another window stored, with no write of its own and no read after the one made for it", async () => {
    const mounted = mountOnScribe(pickOf(scribeRowNow(OWN_LOOK)), [
      scribeRowNow(OWN_LOOK),
    ]);
    await afterRoadmapBotsRead(mounted, 1, "success");
    // The other window changed the bot's look, and the search answers it here too.
    mounted.shell.places = [scribeRowNow(CHANGED_LOOK)];
    const picksStored: (SkillsPick | null)[] = [];
    const stopWatching = useSkillsPickStore.subscribe((state) => {
      picksStored.push(state.pick);
    });

    await act(async () => {
      await rehydratePickStoredAs(pickOf(scribeRowNow(CHANGED_LOOK)));
    });
    await afterRoadmapBotsRead(mounted, 2, "success");
    stopWatching();

    expect(picksStored).toEqual([pickOf(scribeRowNow(CHANGED_LOOK))]);
    expect(readsOfRoadmapBots(mounted.shell)).toBe(2);
    expect(
      spriteIn(screen.getByRole("button", { name: /^Scribe/ }), "chat-scribe"),
    ).toBe(mascotMarkup("chat-scribe", CHANGED_LOOK, "xs"));
  });

  it("brings a pick another window stored to the bot's row in one write, and reads no more once it is there", async () => {
    const mounted = mountOnScribe(pickOf(scribeRowNow(OWN_LOOK)), [
      scribeRowNow(OWN_LOOK),
    ]);
    await afterRoadmapBotsRead(mounted, 1, "success");
    // The search has moved on again since the other window stored its pick.
    const newestLook: ChatAppearance = {
      mark: { kind: "mascot", shape: "flame" },
      color: "#30a46c",
    };
    mounted.shell.places = [scribeRowNow(newestLook)];
    const picksStored: (SkillsPick | null)[] = [];
    const stopWatching = useSkillsPickStore.subscribe((state) => {
      picksStored.push(state.pick);
    });

    await act(async () => {
      await rehydratePickStoredAs(pickOf(scribeRowNow(CHANGED_LOOK)));
    });
    await afterRoadmapBotsRead(mounted, 3, "success");
    stopWatching();

    expect(picksStored).toEqual([
      pickOf(scribeRowNow(CHANGED_LOOK)),
      pickOf(scribeRowNow(newestLook)),
    ]);
    expect(readsOfRoadmapBots(mounted.shell)).toBe(3);
    expect(
      spriteIn(screen.getByRole("button", { name: /^Scribe/ }), "chat-scribe"),
    ).toBe(mascotMarkup("chat-scribe", newestLook, "xs"));
  });
});

describe("a bot picked from its sub-heading", () => {
  /** Mounts the page on `pick` with the search's answer held back, and presses the Release bot's sub-heading. */
  async function pressReleaseBotHeading(pick: SkillsPick): Promise<{
    readonly pressed: string;
    readonly answerSearch: () => void;
  }> {
    const shell = new SkillStoreShell();
    shell.skills = [skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT])];
    shell.places = [
      taskBotRow({
        taskId: RELEASE_TASK_ID,
        taskName: "Release 2.1",
        chatId: "chat-release",
        name: "Release bot",
        appearance: null,
        environment: TEAM_ENVIRONMENT,
      }),
    ];
    const answerSearch = shell.hold("places");
    mountSkillsPageForPick(shell, pick, "admin", shippedSkillsHandlers([]));
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Bot · Release bot" }),
    );

    const button = await screen.findByRole("button", { name: /^Release bot/ });
    expect(spriteIn(button, "chat-release")).toBe(
      mascotMarkup("chat-release", null, "xs"),
    );
    return { pressed: said(button), answerSearch };
  }

  it("names the task on the pick button when it is picked in that task's list", async () => {
    const { pressed } = await pressReleaseBotHeading(RELEASE_TASK_PICK);

    expect(pressed).toMatch(/^Release bot.*Release 2\.1 · traycerai$/);
  });

  it("names no task on the pick button when it is picked in an environment's list, until its row is read and names the bot's task", async () => {
    const { pressed, answerSearch } = await pressReleaseBotHeading(TEAM_PICK);
    expect(pressed).toBe("Release bottraycerai");

    answerSearch();

    const button = await screen.findByRole("button", {
      name: /^Release bot.*Release 2\.1/,
    });
    expect(said(button)).toMatch(/^Release bot.*Release 2\.1 · traycerai$/);
  });
});

describe("the page and the sidebar's active Environment", () => {
  it("moves the page to the environment the sidebar's active pick is changed to", async () => {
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

  it("renders local provider skills instead of Personal's cloud Skill Store on a Local pick, without changing the sidebar pick", async () => {
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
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

    expect(screen.queryByText("own-notes")).toBeNull();
    expect(screen.queryByText("acme-notes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Personal" })).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(computer);
  });

  it("keeps the sidebar on the Local computer when Skills opens while on a Local pick", () => {
    const computer = {
      kind: "local",
      hostId: "host-old",
      hostName: "Old laptop",
    } as const;
    useSettingsEnvironmentPickStore.setState({ pick: computer });

    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(screen.queryByText("own-notes")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(computer);
  });

  it("resets a task sub-scope back to the new environment itself when the sidebar environment changes", async () => {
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
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });

    expect(await screen.findByRole("button", { name: "Acme" })).toBeTruthy();
    expect(useSkillsPickStore.getState().pick).toEqual(
      environmentPick(ACME_PLACE),
    );
  });

  it("leaves a task's cloud skills when the sidebar moves to a Local computer", async () => {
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
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "host-old",
        hostName: "Old laptop",
      });
    });

    expect(screen.queryByText("own-notes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Personal" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Journal/ })).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-old",
      hostName: "Old laptop",
    });
  });

  it("follows the new account's default Personal environment on account switch without cross-environment sidebar mutation", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");

    act(() => {
      useAuthStore.setState({
        profile: {
          userId: "user-other",
          userName: "Other",
          email: "other@example.test",
        },
        contextMetadata: { userId: "user-other", username: "other" },
      });
      useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
      useSettingsEnvironmentPickStore.setState({ pick: null });
    });

    expect(
      await screen.findByRole("button", { name: "Personal" }),
    ).toBeTruthy();
    expect(await findListRow("own-notes")).toBeTruthy();
  });

  it("draws no More button while a team is not named, and keeps the menu once an environment is", async () => {
    useSkillsPickStore.setState({ pick: null });
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-unnamed" },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(
      await screen.findByText("These settings are no longer available."),
    ).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-unnamed",
    });
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add skill" })).toBeTruthy();

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More" }));
    expect(await screen.findByText("New skills in Acme")).toBeTruthy();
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
    expect(
      screen.getByRole("button", { name: "Acme", hidden: true }),
    ).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
  });
});
