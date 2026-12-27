import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  BOT_ID,
  OWNER_ID,
  dialogState,
  host,
  openDialogAtTab,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { beforeEach, expect } from "vitest";
import {
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";

setupDialogChannelsHooks();

beforeEach(() => {
  host.methods.add("epic.setChatAppearance");
  host.methods.add("epic.setChatDescription");
  dialogState.storedAppearance = savedChatAppearance(BOT_ID, null);
});

export const QUESTION = "Save changes to Triage Bot?";

export function windowDialog(): HTMLElement {
  return screen.getByRole("dialog", { name: /settings$/ });
}

export function tab(name: "Profile" | "Channels" | "Triggers"): HTMLElement {
  return screen.getByRole("tab", { name: new RegExp(`^${name}`) });
}

export function selected(name: "Profile" | "Channels" | "Triggers"): boolean {
  return tab(name).getAttribute("aria-selected") === "true";
}

export function nameField(): HTMLInputElement {
  const field = screen.getByRole("textbox", { name: "Name" });
  if (!(field instanceof HTMLInputElement)) throw new Error("Name");
  return field;
}

export function typeName(text: string): void {
  fireEvent.change(nameField(), { target: { value: text } });
}

/** A default colour the bot does not wear now. */
export async function pickOtherColour(user: UserEvent): Promise<void> {
  const swatch = screen
    .getAllByRole("button", { name: /^Mascot: / })
    .find((button) => button.getAttribute("aria-pressed") === "false");
  if (swatch === undefined) throw new Error("no other mascot colour");
  await user.click(swatch);
}

/** The window's reads have been asked and have all answered. */
export async function readsAnswered(server: Server): Promise<void> {
  await waitFor(() => {
    expect(opsOf(server, "channels.list")).not.toHaveLength(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

export function open(): boolean {
  return useBotSettingsDialogStore.getState().target !== null;
}

export function question(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: QUESTION });
}

/** The window on Profile, with the bot's name typed over. */
export async function openDirty(server: Server): Promise<UserEvent> {
  const user = setupConnectorUser();
  openDialogAtTab(server, OWNER_ID, false, "profile");
  await readsAnswered(server);
  typeName("Release Bot");
  return user;
}
