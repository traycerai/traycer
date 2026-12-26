import { act, configure, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import {
  closeBotSettings,
  openBotAdding,
  settleUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  createServer,
  mount,
  opsOf,
  sectionLoaded,
  slackService,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

const NONE: SlackAppState = { state: "none", refusal: null };
const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";

/** Opens the bot's settings the way "Add a bot to Slack" does. */
function openToAdd(): void {
  act(() => {
    const request = openBotAdding(BOT, "slack");
    if (request === null) throw new Error("settings are open already");
    settleUsageBotSettings(
      request,
      useEpicCanvasStore
        .getState()
        .openEpicTabInBackground(BOT.taskId, undefined),
    );
  });
}

function asked(): boolean {
  return useBotSettingsDialogStore.getState().target?.adding === "slack";
}

function connects(server: Server): number {
  return opsOf(server, "slack-app.connect").length;
}

beforeEach(openToAdd);

afterEach(() => {
  configure({ reactStrictMode: false });
  act(() => {
    closeBotSettings();
    useEpicCanvasStore.getState().closeTabsForEpics([BOT.taskId]);
  });
});

describe("Channels opened to add the bot to Slack", () => {
  it.each(["partial", "whole"])(
    "never starts Add with %s status failure",
    async (failure) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: NONE,
        chatServices: [],
        chatServicesFailed: failure === "partial" ? ["slack"] : [],
      });
      if (failure === "whole")
        server.state.chatServicesFailure = { kind: "unavailable" };
      mount(server, EDITABLE);
      await screen.findByText("Couldn't load Slack.");
      expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
      expect(asked()).toBe(false);
      expect(connects(server)).toBe(0);
    },
  );

  it.each([false, true])(
    "sends the add once, in Strict Mode %s",
    async (reactStrictMode) => {
      configure({ reactStrictMode });
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: NONE,
      });
      const view = mount(server, EDITABLE);

      await screen.findByRole("button", { name: "More for Slack" });
      await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));

      expect(connects(server)).toBe(1);
      expect(asked()).toBe(false);
    },
  );

  it("sends nothing when Channels opens again", async () => {
    const first = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
    });
    const view = mount(first, EDITABLE);
    await screen.findByRole("button", { name: "More for Slack" });
    view.unmount();

    const again = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
    });
    mount(again, EDITABLE);
    await screen.findByRole("button", { name: "Add to Slack" });

    expect(connects(again)).toBe(0);
  });

  it.each<[string, Parameters<typeof createServer>[0]]>([
    [
      "the bot is in Slack already",
      {
        slackApp: {
          state: "connected",
          installKey: INSTALL_KEY,
          name: "Triage Bot",
          openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
        },
      },
    ],
    [
      "its add waits for Slack's admins",
      { slackApp: { state: "waiting", installKey: INSTALL_KEY } },
    ],
    [
      "the workspace has not approved Traycer yet",
      {
        slackApp: NONE,
        chatServices: [
          slackService({
            waiting: { for: "workspace", turnedDown: false },
          }),
        ],
      },
    ],
    [
      "Slack refused it",
      { slackApp: { state: "none", refusal: "admin_denied" } },
    ],
  ])("leaves the row as it is when %s", async (_case, state) => {
    const server = createServer({ channels: [DISABLED_SLACK], ...state });
    mount(server, EDITABLE);
    await sectionLoaded();

    await waitFor(() => expect(asked()).toBe(false));

    expect(connects(server)).toBe(0);
  });

  it.each(["slackApp", "chatServices"] as const)(
    "waits for both reads, with the %s one last",
    async (last) => {
      const slackApp = Promise.withResolvers<void>();
      const chatServices = Promise.withResolvers<void>();
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: NONE,
        slackAppGetGate: slackApp.promise,
        chatServicesGate: chatServices.promise,
      });
      const view = mount(server, EDITABLE);
      const gates = { slackApp, chatServices };
      const first = last === "slackApp" ? chatServices : slackApp;
      // Only the last read is left to answer.
      act(() => first.resolve());
      await screen.findByText("channels loading");
      await waitFor(() => expect(view.queryClient.isFetching()).toBe(1));
      expect(connects(server)).toBe(0);
      expect(asked()).toBe(true);

      act(() => gates[last].resolve());

      await waitFor(() => expect(connects(server)).toBe(1));
    },
  );
});
