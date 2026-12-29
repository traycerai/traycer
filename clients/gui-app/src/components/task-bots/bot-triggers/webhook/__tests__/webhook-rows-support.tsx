import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { beforeEach, expect } from "vitest";
import {
  BOT_ID,
  EPIC_ID,
  OWNER_ID,
  dialogState,
  deferred,
  openDialogAtTab,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  webhookServer,
  type WebhookOp,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  closeBotSettings,
  openBotWebhook,
  type BotWebhookOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";

/** The dialog's hooks, and a press store of its own for every test. */
export function setupWebhookRowHooks(): void {
  setupDialogChannelsHooks();
  beforeEach(() => {
    useWebhookPressStore.setState(useWebhookPressStore.getInitialState(), true);
  });
}

/** The bot's settings on Triggers, with these webhooks. */
export function open(server: Server): UserEvent {
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  return setupConnectorUser();
}

/** The bot's settings opened at one webhook, or at adding one. */
export function openAt(server: Server, opening: BotWebhookOpening): void {
  openDialogAtTab(server, OWNER_ID, false, "profile");
  act(() => {
    closeBotSettings();
  });
  act(() => {
    openBotWebhook(
      { taskId: EPIC_ID, botOwnerKey: OWNER_ID, botChatId: BOT_ID },
      opening,
      null,
    );
  });
}

export function serverWith(
  webhooks: Parameters<typeof webhookServer>[0],
): Server {
  return createServer({ channels: [], webhooks: webhookServer(webhooks) });
}

export function rowNamed(name: string): Promise<HTMLElement> {
  return screen.findByRole("region", { name });
}

export async function openRow(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  const row = await rowNamed(name);
  await user.click(within(row).getByRole("button", { name }));
  return row;
}

export function textbox(
  scope: HTMLElement,
  name: string,
): HTMLInputElement | HTMLTextAreaElement {
  const element = within(scope).getByRole("textbox", { name });
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return element;
  }
  throw new Error(name);
}

export function expanded(row: HTMLElement, name: string): string | null {
  return within(row)
    .getByRole("button", { name })
    .getAttribute("aria-expanded");
}

export function isOn(row: HTMLElement): string | null {
  return within(row).getByRole("switch").getAttribute("aria-checked");
}

export function closeWindow(user: UserEvent): Promise<void> {
  return user.click(screen.getByRole("button", { name: "Close" }));
}

export async function settled(): Promise<void> {
  await waitFor(() => {
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

export function hold(server: Server, op: WebhookOp): { resolve: () => void } {
  const gate = deferred();
  server.state.webhooks.holds[op] = gate.promise;
  return gate;
}

/** What a row's status line reads out. */
export function announced(row: HTMLElement): string | null {
  return within(within(row).getByTestId("webhook-status")).getByRole("status")
    .textContent;
}

export async function pressAddWebhook(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole("button", { name: "Add by hand" }));
  await user.click(await screen.findByRole("button", { name: "Webhook" }));
}

export function everythingHeld(): string {
  return JSON.stringify([
    dialogState.queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
    dialogState.queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => [mutation.state.data, mutation.state.variables]),
    useWebhookPressStore.getState(),
    document.body.innerHTML,
    [...document.querySelectorAll("input, textarea")].map((field) =>
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value
        : "",
    ),
  ]);
}

/** The settings on Triggers, with one choice of Alerts' ⋯ already made. */
export async function openFromMenu(
  webhook: ConnectorWebhook,
  item: "Key" | "Replace address" | "Remove",
): Promise<{ readonly server: Server; readonly user: UserEvent }> {
  const server = serverWith([webhook]);
  const user = open(server);
  await user.click(
    await screen.findByRole("button", { name: "More for Alerts" }),
  );
  await user.click(screen.getByRole("menuitem", { name: item }));
  return { server, user };
}

export function keyWindow(): HTMLElement {
  return screen.getByTestId("webhook-key-dialog");
}

export function question(): HTMLElement {
  return screen.getByTestId("confirm-destructive-dialog");
}
