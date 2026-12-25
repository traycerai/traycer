/**
 * `openBotListening`: the bot's settings opened on Channels with what it hears
 * beside them.
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import {
  BOT_ID,
  EPIC_ID,
  openWindowWith,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";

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
    ["Telegram", "telegram", "Telegram"],
  ] as const)(
    "opens Channels with %s's panel, once",
    async (name, provider, panel) => {
      const user = userEvent.setup();
      openWindowWith(listeningServer(), "user-1", () => {
        openBotListening(EPIC_ID, BOT_ID, provider, document.body);
      });
      await screen.findByRole("dialog", { name: panel });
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

  it("forgets the chat on Cancel", async () => {
    const user = userEvent.setup();
    const asked = await leaveUnsaved(user);

    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(openTaskChat).not.toHaveBeenCalled();
  });
});
