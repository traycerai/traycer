import { Toaster } from "sonner";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  ACME_PLACE,
  PERSONAL_PLACE,
  SkillStoreShell,
  botRow,
  listedSkill,
  shippedSkillsHandlers,
  signInAsPerson,
  taskBotRow,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import { skillListQueryOptions } from "@/hooks/skill-store/use-skill-store-reads";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { OWN_LOOK } from "./chat-mark-fixture";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

const TASK_ID = "task-roadmap";

const viewport = vi.hoisted(() => ({ isMobile: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return { ...actual, useIsMobileViewport: () => viewport.isMobile };
});

const settings = {
  active: null,
  openSettings: vi.fn(),
  openHistory: vi.fn(),
  close: vi.fn(),
  setSection: vi.fn(),
  isOverlayActive: () => false,
};

afterEach(() => {
  cleanup();
  viewport.isMobile = false;
  resetTeamPageHarness();
  setSystemTabModalApi(null);
  settings.openSettings.mockClear();
  useSkillsPickStore.setState({ pick: null });
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

function mountField(shell: SkillStoreShell): TeamPageHarness {
  const harness = mountTeamPage(personalPoolSource(), {});
  signInAsPerson(harness, shell);
  setSystemTabModalApi(settings);
  render(
    <harness.Wrapper>
      <BotSkillsField taskId={TASK_ID} chatId="chat-scribe" />
      <Toaster />
    </harness.Wrapper>,
  );
  return harness;
}

describe("a bot's Skills line", () => {
  it("opens Settings on Skills with the bot picked, with its saved look, found by the search among its task's bots", async () => {
    const shell = new SkillStoreShell();
    shell.places = [
      taskBotRow({
        taskId: TASK_ID,
        taskName: "Roadmap",
        chatId: "chat-other",
        name: "Courier",
        appearance: null,
        environment: ACME_PLACE,
      }),
      taskBotRow({
        taskId: TASK_ID,
        taskName: "Roadmap",
        chatId: "chat-scribe",
        name: "Scribe",
        appearance: OWN_LOOK,
        environment: ACME_PLACE,
      }),
    ];
    mountField(shell);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Browse" }));

    await waitFor(() => {
      expect(settings.openSettings).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ section: "skills" }),
      );
    });
    expect(shell.callsTo("places")).toHaveLength(1);
    expect(shell.callsTo("places")[0]?.body).toEqual({
      query: "",
      kind: "bots",
      environmentId: null,
      taskId: TASK_ID,
      cursor: null,
    });
    expect(useSkillsPickStore.getState().pick).toMatchObject({
      kind: "bot",
      taskId: TASK_ID,
      chatId: "chat-scribe",
      name: "Scribe",
      appearance: OWN_LOOK,
      environment: ACME_PLACE,
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME_PLACE.environmentId,
    });
  });

  it("follows the search's pages until it finds the bot, which a server that sends no saved look names with none", async () => {
    const shell = new SkillStoreShell();
    shell.placesPageSize = 1;
    shell.places = [
      botRow(TASK_ID, "chat-other", "Courier", ACME_PLACE),
      botRow(TASK_ID, "chat-scribe", "Scribe", ACME_PLACE),
    ];
    mountField(shell);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Browse" }));

    await waitFor(() => {
      expect(useSkillsPickStore.getState().pick).toMatchObject({
        kind: "bot",
        taskId: TASK_ID,
        chatId: "chat-scribe",
        name: "Scribe",
        appearance: null,
        environment: ACME_PLACE,
      });
    });
    expect(shell.callsTo("places").map((call) => call.body.cursor)).toEqual([
      null,
      "1",
    ]);
    expect(settings.openSettings).toHaveBeenCalledOnce();
  });

  it("opens nothing, and says so, when the bot is on none of the search's pages", async () => {
    const shell = new SkillStoreShell();
    shell.placesPageSize = 1;
    shell.places = [
      botRow(TASK_ID, "chat-other", "Courier", ACME_PLACE),
      botRow(TASK_ID, "chat-another", "Postman", ACME_PLACE),
    ];
    mountField(shell);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Browse" }));

    expect(
      await screen.findByText("Couldn't open this bot's skills."),
    ).toBeTruthy();
    expect(shell.callsTo("places").map((call) => call.body.cursor)).toEqual([
      null,
      "1",
    ]);
    expect(settings.openSettings).not.toHaveBeenCalled();
    expect(useSkillsPickStore.getState().pick).toBeNull();
  });

  it("opens nothing when the bot's settings are closed before the search answers", async () => {
    const shell = new SkillStoreShell();
    shell.places = [botRow(TASK_ID, "chat-scribe", "Scribe", ACME_PLACE)];
    const harness = mountField(shell);
    const answer = shell.hold("places");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Browse" }));
    await waitFor(() => {
      expect(shell.callsTo("places")).toHaveLength(1);
    });

    cleanup();
    answer();
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });

    expect(settings.openSettings).not.toHaveBeenCalled();
    expect(useSkillsPickStore.getState().pick).toBeNull();
  });
});

describe("the number beside a bot's Skills", () => {
  /**
   * The bot's settings, with the Skills page open on the bot when asked. The
   * counts are kept by chat for the window's life, so each case names its own.
   */
  function mountBesidePage(
    shell: SkillStoreShell,
    chatId: string,
    builtIns: Parameters<typeof mountTeamPage>[1],
  ): {
    readonly showPage: (open: boolean) => void;
    readonly rereadList: () => Promise<void>;
    readonly settled: () => Promise<void>;
    readonly forgetBuiltIns: () => void;
  } {
    const source = personalPoolSource();
    if (source.kind !== "pool") throw new Error("Personal is a pool.");
    const harness = mountTeamPage(source, {
      "environment.list": () => ({
        environments: [
          {
            environmentId: PERSONAL_PLACE.environmentId,
            ownerKind: "user",
            ownerId: "user-me",
            roomId: source.roomId,
            label: PERSONAL_PLACE.name,
            effectiveRole: "owner",
            kind: "personal",
            hostCount: 1,
            providerHandle: null,
          },
        ],
      }),
      ...builtIns,
    });
    shell.environmentId = source.environmentId;
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    useSkillsPickStore.setState({
      pick: {
        kind: "bot",
        taskId: TASK_ID,
        chatId,
        name: "Scribe",
        appearance: null,
        taskName: "Roadmap",
        environment: PERSONAL_PLACE,
      },
    });
    signInAsPerson(harness, shell);
    setSystemTabModalApi(settings);
    const tree = (open: boolean) => (
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          {open ? <SkillsSettingsPage /> : null}
          <BotSkillsField taskId={TASK_ID} chatId={chatId} />
        </RunnerHostProvider>
      </harness.Wrapper>
    );
    const view = render(tree(false));
    return {
      showPage: (open) => view.rerender(tree(open)),
      settled: () =>
        waitFor(() => expect(harness.queryClient.isFetching()).toBe(0)),
      forgetBuiltIns: () =>
        harness.queryClient.removeQueries({
          predicate: (query) =>
            JSON.stringify(query.queryKey).includes(
              "environment.builtInSkills.list",
            ),
        }),
      rereadList: async () => {
        const userId = useAuthStore.getState().profile?.userId ?? null;
        await act(() =>
          harness.queryClient.fetchQuery({
            ...skillListQueryOptions(
              harness.auth,
              userId,
              PERSONAL_PLACE.environmentId,
            ),
            staleTime: 0,
          }),
        );
      },
    };
  }

  /** The Skills line's label, with its number when one is shown. */
  function fieldLabel(): string | null {
    const browse = screen.getByRole("button", { name: "Browse" });
    const group = browse.closest("[aria-labelledby]");
    const labelId = group?.getAttribute("aria-labelledby") ?? "";
    return document.getElementById(labelId)?.textContent ?? null;
  }

  function skillsNumbered(count: number): SkillStoreShell["skills"] {
    return Array.from({ length: count }, (_unused, index) =>
      listedSkill({ skillId: `skill-${index}` }),
    );
  }

  function shellWithSkills(count: number): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = skillsNumbered(count);
    return shell;
  }

  /** Waits for the page's tab to count `count`, then for the field to. */
  async function bothCount(count: number): Promise<void> {
    await screen.findByRole("tab", {
      name: new RegExp(`^Skills\\s*${count}$`),
    });
    await waitFor(() => expect(fieldLabel()).toBe(`Skills ${count}`));
  }

  it("asks the store for nothing, and shows no number, until the Skills page has listed the bot", () => {
    const shell = shellWithSkills(2);
    mountBesidePage(shell, "chat-unlisted", shippedSkillsHandlers([]));

    expect(fieldLabel()).toBe("Skills");
    expect(shell.calls).toEqual([]);
  });

  it("shows the page's Skills count, keeps it through an unchanged re-read, and drops it once the list changes", async () => {
    const shell = shellWithSkills(2);
    const { showPage, rereadList } = mountBesidePage(
      shell,
      "chat-counted",
      shippedSkillsHandlers([]),
    );

    showPage(true);
    await bothCount(2);
    showPage(false);
    expect(fieldLabel()).toBe("Skills 2");

    const reads = shell.callsTo("list").length;
    await rereadList();
    expect(shell.callsTo("list")).toHaveLength(reads + 1);
    expect(fieldLabel()).toBe("Skills 2");

    shell.skills = skillsNumbered(3);
    await rereadList();
    await waitFor(() => expect(fieldLabel()).toBe("Skills"));

    showPage(true);
    await bothCount(3);
  });

  it("still shows the number after the list changes twice under the open page", async () => {
    const shell = shellWithSkills(2);
    const { showPage, rereadList } = mountBesidePage(
      shell,
      "chat-changing",
      shippedSkillsHandlers([]),
    );
    showPage(true);
    await bothCount(2);

    for (const count of [3, 4]) {
      shell.skills = skillsNumbered(count);
      await rereadList();
      await bothCount(count);
    }
  });

  it("keeps no count from a page with no computer to read the built-ins from", async () => {
    const shell = shellWithSkills(2);
    mountBesidePage(shell, "chat-no-computer", {
      "environment.host.list": () => ({ hosts: [] }),
    }).showPage(true);

    await screen.findByRole("tab", { name: /^Skills\s*2$/ });
    expect(fieldLabel()).toBe("Skills");
  });

  it("drops the number when the list can't be read again, though the last answer is still held", async () => {
    const shell = shellWithSkills(2);
    const { showPage, rereadList } = mountBesidePage(
      shell,
      "chat-reread-failed",
      shippedSkillsHandlers([]),
    );
    showPage(true);
    await bothCount(2);
    showPage(false);

    shell.failing.set("list", { kind: "no_response" });
    await expect(rereadList()).rejects.toThrow();

    await waitFor(() => expect(fieldLabel()).toBe("Skills"));
  });

  it.each([
    "built-ins fail",
    "built-ins never answer",
    "Deleted fails",
    "Deleted never answers",
  ])(
    "drops an earlier visit's number when on the next visit the %s",
    async (problem) => {
      const shell = shellWithSkills(2);
      const listed = shippedSkillsHandlers([]);
      const builtIns = { answer: "listed" };
      const { showPage, settled, forgetBuiltIns } = mountBesidePage(
        shell,
        `chat-${problem}`,
        {
          ...listed,
          "environment.builtInSkills.list": () => {
            if (builtIns.answer === "fails") throw new Error("unread");
            const answer = {
              outcome: "listed" as const,
              release: "app-v1",
              skills: [],
            };
            return builtIns.answer === "never"
              ? new Promise<typeof answer>(() => undefined)
              : answer;
          },
        },
      );
      showPage(true);
      await bothCount(2);
      await settled();
      showPage(false);

      if (problem.startsWith("built-ins")) {
        builtIns.answer = problem === "built-ins fail" ? "fails" : "never";
        forgetBuiltIns();
      }
      if (problem === "Deleted fails")
        shell.failing.set("deleted", { kind: "no_response" });
      if (problem === "Deleted never answers") shell.hold("deleted");
      showPage(true);

      await waitFor(() => expect(fieldLabel()).toBe("Skills"));
      showPage(false);
      expect(fieldLabel()).toBe("Skills");
    },
  );

  it("shows no number, not a 0, once the page counts no skills", async () => {
    const shell = shellWithSkills(2);
    const { showPage, rereadList, settled } = mountBesidePage(
      shell,
      "chat-empty",
      shippedSkillsHandlers([]),
    );
    showPage(true);
    await bothCount(2);

    shell.skills = [];
    await rereadList();
    await screen.findByRole("tab", { name: "Skills" });
    await settled();

    expect(fieldLabel()).toBe("Skills");
  });

  it("shows no number on a phone", async () => {
    const { showPage } = mountBesidePage(
      shellWithSkills(2),
      "chat-phone",
      shippedSkillsHandlers([]),
    );
    showPage(true);
    await bothCount(2);

    viewport.isMobile = true;
    showPage(false);

    expect(fieldLabel()).toBe("Skills");
  });
});
