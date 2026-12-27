import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ChatBotMenu } from "@/components/settings/environment/chat-bot-menu";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "../../bot-settings-dialog-store";
import type { ChannelService } from "../channel-row";
import { BOT } from "./bot-channels-test-fixtures";

/** Press the Settings item before mounting the bot's own Channels. */
export async function removeFromConnectors(
  provider: ChannelService,
  installKey: string | null,
): Promise<void> {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ChatBotMenu
          bot={{ ...BOT, title: "Triage Bot" }}
          provider={provider}
          installKey={installKey}
          pause={{
            paused: true,
            pending: false,
            failed: false,
            toggle: () => {},
          }}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const page = render(<RouterProvider router={router} />);
  onTestFinished(() => closeBotSettings());
  fireEvent.keyDown(
    await screen.findByRole("button", { name: "More for Triage Bot" }),
    { key: "Enter" },
  );
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: `Remove from ${connectorProviderLabel(provider)}`,
    }),
  );
  expect(useBotSettingsDialogStore.getState().target).toMatchObject({
    ...BOT,
    initialTab: "channels",
    removeFrom: { provider, installKey },
  });
  page.unmount();
}
