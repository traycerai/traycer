import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import { githubConnectedResult } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  BOT,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  addPress,
  descriptor,
  githubServer,
  OFF,
  returnFromGithub,
  setupGithubWorld,
} from "@/components/task-bots/bot-channels/github/__tests__/github-channel-test-support";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";

const world = setupGithubWorld();

afterEach(() => {
  act(() => {
    closeBotSettings();
  });
});

describe("GitHub in BotSettingsDialog", () => {
  it("keeps connecting when switching tabs and adds the bot even while Profile is active", async () => {
    world.state.accounts = [];
    world.openTask();
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    let finished = false;
    const { wire, runtime } = await world.mountSurface(
      <BotConnectorSettingsClientContext value={server.client}>
        <EpicViewTabContext value="tab-1">
          <TooltipProvider>
            <BotSettingsDialogMount epicId={BOT.taskId} />
          </TooltipProvider>
        </EpicViewTabContext>
      </BotConnectorSettingsClientContext>,
      {
        attempt: (call, operation) =>
          operation === "status" && finished
            ? wireEnvelope(call, githubConnectedResult(ACME), WIRE_PHASE_ID)
            : null,
      },
    );

    act(() => {
      openBotSettings(BOT.taskId, BOT.botChatId, null, null);
    });
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));

    await user.click(await addPress());
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    await screen.findByText("Waiting for GitHub");

    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    await waitFor(() =>
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
    );

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    await screen.findByText("Waiting for GitHub");

    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    await waitFor(() =>
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
    );

    finished = true;
    world.state.accounts = [ACME];
    server.state.descriptors = [descriptor([ACME])];
    server.state.mentions = OFF;
    returnFromGithub({ wire, runtime });

    await waitFor(() =>
      expect(
        opsOf(server, "mentions.update").map(({ write }) => write),
      ).toEqual([expect.objectContaining({ scopeKeys: ["all"] })]),
    );

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    await screen.findByRole("button", { name: "GitHub settings" });
  });
});
