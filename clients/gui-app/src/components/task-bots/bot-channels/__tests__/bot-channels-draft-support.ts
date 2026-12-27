import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

export const FAST_WAIT = { interval: 5 };

export function setupUser(): UserEvent {
  return userEvent.setup({ delay: null });
}

export function saveResult(): string {
  return screen.getByRole("status", { name: "Save result" }).textContent;
}

export async function loadedSection(): Promise<HTMLElement> {
  await screen.findByText("channels loaded", {}, FAST_WAIT);
  return screen.getByRole("region", { name: "Channels" });
}

export function ruleCheckbox(rule: HTMLElement, name: string): HTMLElement {
  return within(rule).getByRole("checkbox", { name });
}

export function ruleTextbox(rule: HTMLElement, name: string): HTMLInputElement {
  const input = within(rule).getByRole("textbox", { name });
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`${name} is not an HTMLInputElement`);
  }
  return input;
}

export function slackSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Slack" });
}

/** Slack can be switched: the rules it would start are read. */
export async function slackSwitchReady(): Promise<void> {
  await waitFor(() => {
    expect(slackSwitch().hasAttribute("disabled")).toBe(false);
  }, FAST_WAIT);
}

function handleTextbox(service: HTMLElement): HTMLInputElement {
  const input = within(service).getByRole("textbox", { name: "Handle" });
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Handle is not an HTMLInputElement");
  }
  return input;
}

export async function addChannelNamed(
  user: UserEvent,
  name: RegExp,
): Promise<void> {
  if (screen.queryByRole("textbox", { name: "Handle" }) !== null) {
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  await user.click(
    within(service).getByRole("button", { name: "Add channel" }),
  );
  const picker = await screen.findByRole(
    "dialog",
    { name: "Add channel" },
    FAST_WAIT,
  );
  await user.click(within(picker).getByRole("button", { name }));
}

export async function openSlackService(user: UserEvent): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  const region = await loadedSection();
  await user.click(within(region).getByRole("button", { name: "Slack" }));
  return screen.findByRole("dialog", { name: "Slack" }, FAST_WAIT);
}

export async function openSlackRule(
  user: UserEvent,
  channel: string,
): Promise<HTMLElement> {
  const openGroup = screen.queryByRole("group", { name: /Starts on for / });
  if (openGroup !== null) {
    if (openGroup.getAttribute("aria-label") === `Starts on for ${channel}`) {
      return openGroup;
    }
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  await user.click(
    await within(service).findByRole(
      "button",
      {
        name: new RegExp(`Starts on for ${channel}:`),
      },
      FAST_WAIT,
    ),
  );
  return screen.findByRole(
    "group",
    { name: `Starts on for ${channel}` },
    FAST_WAIT,
  );
}

export async function openHandleEditor(
  user: UserEvent,
): Promise<HTMLInputElement> {
  if (screen.queryByRole("group", { name: /Starts on for / }) !== null) {
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  const shown = within(service).queryByRole("textbox", { name: "Handle" });
  if (shown instanceof HTMLInputElement) return shown;
  await user.click(
    within(service).getByRole("button", { name: "Edit handle" }),
  );
  return handleTextbox(service);
}
