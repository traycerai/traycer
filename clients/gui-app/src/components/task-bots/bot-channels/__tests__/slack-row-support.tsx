import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, vi } from "vitest";
import type {
  SlackAppRefusal,
  SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BOT,
  buttonNamed,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "./bot-channels-support";
import { slackPage } from "./slack-page-mock";

setupBotChannelsHooks();

export function setupUser(): UserEvent {
  return userEvent.setup({ delay: null, skipHover: true });
}

export const BOT_B = { ...BOT, botChatId: "chat-2" };
export const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
export const OPEN_URL = "https://slack.com/app_redirect?app=A1&team=T1";
export const INSTALL_URL = "https://slack.com/oauth/v2/authorize?client_id=1";

export const CONNECT_FAILED = "Couldn't connect.";
export const CANCEL_FAILED = "Couldn't cancel. Try again.";
export const REMOVE_FAILED = "Couldn't remove it. Try again.";
export const TURNED_DOWN = "A Slack admin turned this down.";
export const NONE: SlackAppState = { state: "none", refusal: null };
export const SIGN_IN: SlackAppState = { state: "sign_in" };
export const CONNECTED = {
  state: "connected",
  installKey: INSTALL_KEY,
  name: "Triage Bot",
  openUrl: OPEN_URL,
} satisfies SlackAppState;
export const TELEGRAM: BotChannel = {
  provider: "telegram",
  state: "connected",
  installKey: "TG1",
  enabled: true,
  handle: "triage_bot",
};
export const DISCONNECT = {
  op: "slack-app.disconnect",
  write: { ...BOT, installKey: INSTALL_KEY },
} as const;

export const REFUSALS: ReadonlyArray<[SlackAppRefusal, string]> = [
  ["name_needs_latin", "Slack needs a name in Latin letters."],
  ["name_reserved", "Slack doesn't allow this name."],
  ["admin_denied", "A Slack admin turned this down."],
  ["app_limit", "This workspace has reached Slack's app limit."],
  ["guest", "A Slack guest can't do this."],
];

/** An answer to Connect that leaves what the server's reads say as it is. */
export function connectAnswer(
  slackApp: SlackAppState,
): BotConnectorSettingsResult {
  return { kind: "ok", answer: { op: "slack-app.connect", slackApp } };
}

/**
 * Ends a trip to Slack's page that the row asked for: there, or with a Cancel
 * pressed in the app.
 */
export function endTrip(
  index: number,
  end:
    | "connected"
    | "cancelled"
    | "failed"
    | "attempt_failed"
    | "cancelled here",
): void {
  const trip = slackPage.trips.at(index);
  if (trip === undefined) throw new Error(`no trip ${index}`);
  act(() =>
    end === "cancelled here"
      ? trip.onEnd("cancelled", true)
      : trip.onEnd(end, false),
  );
}

/** The tile that adds the bot to Slack; null while Slack has a row. */
export function tile(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Add to Slack" });
}

export function findTile(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Add to Slack" });
}

/** The row's "⋯", which only a bot in Slack has. */
export function more(): HTMLElement | null {
  return screen.queryByRole("button", { name: "More for Slack" });
}

export async function inSlack(): Promise<void> {
  await screen.findByRole("button", { name: "More for Slack" });
}

export async function askToRemove(user: UserEvent): Promise<HTMLElement> {
  await user.click(buttonNamed("More for Slack"));
  await user.click(
    await screen.findByRole("menuitem", { name: "Remove from Slack" }),
  );
  return screen.findByRole("dialog", {
    name: "Remove @Triage Bot from Slack?",
  });
}

export async function remove(user: UserEvent): Promise<void> {
  const asked = await askToRemove(user);
  await user.click(within(asked).getByRole("button", { name: "Remove" }));
}

/** Moves the fake clock, with the reads and writes it lets through. */
export async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

export function reads(server: Server): number {
  return opsOf(server, "slack-app.get").length;
}

/** Presses the tile under fake timers and waits for Connect to be sent. */
export async function pressConnect(server: Server): Promise<void> {
  act(() => {
    fireEvent.click(buttonNamed("Add to Slack"));
  });
  // The picture step before the request is real async work, which the fake
  // clock does not drive.
  await act(async () => {
    await vi.waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
    });
  });
}
