/**
 * A webhook's recent requests for the suites that open them: the lines a
 * server keeps, the open list, and the reads the list makes.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { expect, vi } from "vitest";
import type { ConnectorWebhookRequest } from "@traycer/protocol/environment/connector-webhooks";
import {
  OWNER_ID,
  dialogState,
  openDialogAtTab,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ALERTS,
  ALERTS_ID,
  webhookServer,
  type WebhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";

export function request(
  id: string,
  title: string | null,
  outcome: ConnectorWebhookRequest["outcome"],
): ConnectorWebhookRequest {
  return {
    id,
    at: "2026-12-20T09:00:00.000Z",
    title,
    outcome,
    reason: null,
    count: 1,
    cut: false,
    landed: null,
    canSend: outcome === "paused" || outcome === "expired",
  };
}

export function refused(
  id: string,
  reason: NonNullable<ConnectorWebhookRequest["reason"]>,
  count: number,
): ConnectorWebhookRequest {
  return { ...request(id, null, "refused"), reason, count };
}

/** Alerts' recent requests, opened from its ⋯. */
export async function openServer(
  webhooks: WebhookServer,
): Promise<{ readonly server: Server; readonly user: UserEvent }> {
  const server = createServer({ channels: [], webhooks });
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "More for Alerts" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
  await screen.findByRole("list");
  return { server, user };
}

export function openRequests(
  requests: ReadonlyArray<ConnectorWebhookRequest>,
): Promise<{ readonly server: Server; readonly user: UserEvent }> {
  const webhooks = webhookServer([ALERTS]);
  webhooks.requests = { [ALERTS_ID]: requests };
  return openServer(webhooks);
}

export function keep(
  server: Server,
  requests: ReadonlyArray<ConnectorWebhookRequest>,
): void {
  server.state.webhooks.requests = { [ALERTS_ID]: requests };
}

export function lines(): HTMLElement[] {
  return within(
    screen.getByRole("region", { name: "Alerts: recent requests" }),
  ).getAllByRole("listitem");
}

export function lineAt(index: number): HTMLElement {
  const line = lines().at(index);
  if (line === undefined) throw new Error(`no request line at ${index}`);
  return line;
}

export async function settled(): Promise<void> {
  await waitFor(() => {
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

export async function pass(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

/** Every call under way has answered, and the list shows it. */
export async function drawn(): Promise<void> {
  await settled();
  await pass(1);
}

export const NEWEST_AT = Date.parse("2026-12-20T10:00:00.000Z");

/** So many delivered requests, a second apart, newest first. */
export function history(count: number): ConnectorWebhookRequest[] {
  return Array.from({ length: count }, (_, index) => ({
    ...request(`r-${index}`, `Request ${index}`, "delivered"),
    at: new Date(NEWEST_AT - index * 1_000).toISOString(),
  }));
}

/** So many requests after all of `history`, newest first. */
export function arrivals(count: number): ConnectorWebhookRequest[] {
  return Array.from({ length: count }, (_, index) => ({
    ...request(
      `a-${count - 1 - index}`,
      `Arrival ${count - 1 - index}`,
      "delivered",
    ),
    at: new Date(NEWEST_AT + (count - index) * 1_000).toISOString(),
  }));
}

/** The same lines, with another outcome for the one at `index`. */
export function withOutcome(
  kept: ReadonlyArray<ConnectorWebhookRequest>,
  index: number,
  outcome: ConnectorWebhookRequest["outcome"],
): ConnectorWebhookRequest[] {
  return kept.map((line, at) =>
    at === index
      ? { ...request(line.id, line.title, outcome), at: line.at }
      : line,
  );
}

export function cursorOf(line: ConnectorWebhookRequest): string {
  return `${Date.parse(line.at)}.${line.id}`;
}

/** Where each read of the list started; undefined for the newest lines. */
export function cursorsRead(server: Server): Array<string | undefined> {
  return opsOf(server, "webhooks.requests").map(({ before }) => before);
}

/** The next ten-second poll, answered and drawn: where its reads started. */
export async function poll(server: Server): Promise<Array<string | undefined>> {
  const earlier = cursorsRead(server).length;
  await pass(10_000);
  await drawn();
  return cursorsRead(server).slice(earlier);
}

export function returnToWindow(): void {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

/** A request's title, as `history` and `arrivals` name them. */
export const TITLE = /^(?:Request|Arrival) \d+$/;

/** The titles on screen, from the newest line down. */
export function titles(): Array<string | null> {
  return screen.getAllByText(TITLE).map((title) => title.textContent);
}

export function titlesOf(
  kept: ReadonlyArray<ConnectorWebhookRequest>,
): Array<string | null> {
  return kept.map(({ title }) => title);
}

export async function showOlder(
  user: UserEvent,
  expected: number,
): Promise<void> {
  await user.click(screen.getByText("Show older"));
  await waitFor(() => {
    expect(titles()).toHaveLength(expected);
    expect(screen.queryByText("Show older")?.hasAttribute("disabled")).not.toBe(
      true,
    );
  });
}

/** The list with its first `pages` pages of `kept` loaded. */
export async function openPages(
  kept: ReadonlyArray<ConnectorWebhookRequest>,
  pages: number,
): Promise<{ readonly server: Server; readonly user: UserEvent }> {
  const opened = await openRequests(kept);
  for (let page = 2; page <= pages; page += 1) {
    await showOlder(opened.user, Math.min(page * 50, kept.length));
  }
  return opened;
}
