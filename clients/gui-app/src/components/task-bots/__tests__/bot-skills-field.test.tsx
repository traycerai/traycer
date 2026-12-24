import { Toaster } from "sonner";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  SkillStoreShell,
  botRow,
  signInAsPerson,
  taskBotRow,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import { OWN_LOOK } from "./chat-mark-fixture";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

const TASK_ID = "task-roadmap";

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
  resetTeamPageHarness();
  setSystemTabModalApi(null);
  settings.openSettings.mockClear();
  resetSettingsOpenIntentForTests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

/** The bot whose skills the Skills page was asked to open, with its computer, or null. */
function askedFor(): unknown {
  const opens = useSettingsOpenIntentStore.getState().intent?.page?.opens;
  return typeof opens === "object" ? opens : null;
}

function mountField(shell: SkillStoreShell): TeamPageHarness {
  const harness = mountTeamPage(personalPoolSource(), {});
  signInAsPerson(harness, shell);
  setSystemTabModalApi(settings);
  render(
    <harness.Wrapper>
      <BotSkillsField taskId={TASK_ID} chatId="chat-scribe" hostId="host-a" />
      <Toaster />
    </harness.Wrapper>,
  );
  return harness;
}

describe("a bot's Skills line", () => {
  it("opens Settings on Skills for the bot, with its saved look, found by the search among its task's bots", async () => {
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
    expect(askedFor()).toMatchObject({
      skillsOf: {
        kind: "bot",
        taskId: TASK_ID,
        chatId: "chat-scribe",
        name: "Scribe",
        appearance: OWN_LOOK,
        environment: ACME_PLACE,
      },
      hostId: "host-a",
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
      expect(askedFor()).toMatchObject({
        skillsOf: {
          kind: "bot",
          taskId: TASK_ID,
          chatId: "chat-scribe",
          name: "Scribe",
          appearance: null,
          environment: ACME_PLACE,
        },
        hostId: "host-a",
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
    expect(askedFor()).toBeNull();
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
    expect(askedFor()).toBeNull();
  });
});
