/**
 * `openBotListening`: the bot's settings opened on Channels with what it hears
 * beside them.
 */
import {
  BOT_ID,
  EPIC_ID,
  openWindowWith,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
} from "@/__tests__/browser/bot-teams-app-states";
import {
  DISABLED_SLACK,
  ENABLED_TELEGRAM,
  createServer,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { resetPersonLinkCloud } from "@/components/task-bots/bot-channels/__tests__/person-link-cloud-mock";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  openBotListening,
  openBotSettings,
  openBotTeamsList,
  setBotSettingsAside,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";

vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: vi.fn(() => true),
  }),
);

vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: (
      await import("@/components/task-bots/bot-channels/__tests__/person-link-cloud-mock")
    ).useEnvironmentCloud,
  }),
);

setupDialogChannelsHooks();

beforeEach(resetPersonLinkCloud);

const PANEL = "Listening in Slack";
const QUESTION = "Save changes to Triage Bot?";

function listeningServer(): Server {
  return createServer({
    channels: [DISABLED_SLACK, ENABLED_TELEGRAM],
    slackApp: {
      state: "connected",
      installKey: "22222222-2222-4222-8222-222222222222",
      name: "Triage Bot",
      openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
    },
    teamsApp: TEAMS_PAGE_STATES.on.app,
    places: placesPage({
      places: [
        placeRow({
          place: "C1",
          name: "#ops",
          posts: { count: 2, more: false },
        }),
      ],
    }),
  });
}

function showTab(name: string): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0,
    ctrlKey: false,
  });
}

describe("opening a bot's listening", () => {
  it.each([
    ["Slack", "slack", PANEL],
    ["Teams", "teams", "Listening in Teams"],
    ["Telegram", "telegram", "Telegram"],
  ] as const)(
    "opens Channels with %s's panel alone, once",
    async (name, provider, panel) => {
      const user = userEvent.setup();
      openWindowWith(listeningServer(), "user-1", () => {
        openBotListening(EPIC_ID, BOT_ID, provider, document.body);
      });
      await screen.findByRole("dialog", { name: panel });
      for (const other of [PANEL, "Listening in Teams", "Telegram"])
        if (other !== panel)
          expect(screen.queryByRole("dialog", { name: other })).toBeNull();
      expect(
        screen
          .getByRole("tab", { name: "Channels", hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");

      await user.click(screen.getByRole("button", { name: `Close ${panel}` }));
      showTab("Profile");
      showTab("Channels");

      await screen.findByRole("button", { name: `${name} settings` });
      expect(screen.queryByRole("dialog", { name: panel })).toBeNull();
    },
  );

  it("gives way to Telegram's code to scan, and that to it", async () => {
    const scan = { name: "Scan to open it on your phone" };
    // The code's own panel has the same name.
    const places = { name: "What it hears" };
    const user = userEvent.setup();
    openWindowWith(listeningServer(), "user-1", () => {
      openBotListening(EPIC_ID, BOT_ID, "telegram", document.body);
    });
    await screen.findByRole("list", places);

    await user.click(screen.getByRole("button", { name: "Open in Telegram" }));
    await screen.findByRole("img", scan);
    expect(screen.queryByRole("list", places)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Telegram settings" }));
    await screen.findByRole("list", places);
    expect(screen.queryByRole("img", scan)).toBeNull();
  });

  it("does nothing while the bot's settings are already open", () => {
    openWindowWith(listeningServer(), "user-1", () => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
      openBotListening(EPIC_ID, BOT_ID, "slack", document.body);
    });

    expect(useBotSettingsDialogStore.getState().target?.listening).toBe(
      undefined,
    );
  });

  it("waits for a window that is aside, and keeps what it hears for the next window", () => {
    openBotSettings(EPIC_ID, BOT_ID, null, null);
    const opening = useBotSettingsDialogStore.getState().target?.opening;
    if (opening === undefined) throw new Error("expected an open window");
    setBotSettingsAside(opening, true);

    openBotListening(EPIC_ID, "other-bot", "slack", document.body);

    expect(useBotSettingsDialogStore.getState().waiting).toMatchObject({
      botChatId: "other-bot",
      listening: "slack",
    });
  });
});

describe("opening a bot's list of teams", () => {
  it("opens Channels with the list, once", async () => {
    const user = userEvent.setup();
    const app = TEAMS_PAGE_STATES.on.app;
    if (app.state !== "connected") throw new Error("expected a connected app");
    openWindowWith(
      createServer({
        channels: [DISABLED_SLACK],
        teamsApp: { ...app, teams: [] },
        teamsChoices: TEAMS_PAGE_CHOICES,
      }),
      "user-1",
      () => {
        openBotTeamsList(EPIC_ID, BOT_ID);
      },
    );
    const list = { name: /^Add @.+ to$/ };
    await screen.findByRole("dialog", list);
    expect(
      screen
        .getByRole("tab", { name: "Channels", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", list)).toBeNull();
    showTab("Profile");
    showTab("Channels");

    await screen.findByRole("button", { name: "Choose teams" });
    expect(screen.queryByRole("dialog", list)).toBeNull();
  });
});

describe("leaving for the chat that gets a channel's messages", () => {
  /** Presses the receiver with a name typed over, and gives the question. */
  async function leaveUnsaved(user: UserEvent): Promise<HTMLElement> {
    vi.mocked(openTaskChat).mockClear();
    openWindowWith(listeningServer(), "user-1", () => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
    });
    showTab("Profile");
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Release Bot" },
    });
    showTab("Channels");
    await user.click(
      await screen.findByRole("button", { name: "Slack settings" }),
    );
    const panel = await screen.findByRole("dialog", { name: PANEL });
    await user.click(
      await within(panel).findByRole("button", { name: "Triage Bot" }),
    );
    const asked = await screen.findByRole("dialog", { name: QUESTION });
    expect(openTaskChat).not.toHaveBeenCalled();
    return asked;
  }

  it("asks about unsaved changes, and opens the chat once they are discarded", async () => {
    const user = userEvent.setup();
    const asked = await leaveUnsaved(user);

    await user.click(within(asked).getByRole("button", { name: "Discard" }));

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(openTaskChat).toHaveBeenCalledExactlyOnceWith(EPIC_ID, BOT_ID, null);
  });

  it("forgets the chat on Cancel, and gives the link its focus back", async () => {
    const user = userEvent.setup();
    const asked = await leaveUnsaved(user);

    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    const link = within(screen.getByRole("dialog", { name: PANEL })).getByRole(
      "button",
      { name: "Triage Bot" },
    );
    await waitFor(() => expect(document.activeElement).toBe(link));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(openTaskChat).not.toHaveBeenCalled();
  });
});
