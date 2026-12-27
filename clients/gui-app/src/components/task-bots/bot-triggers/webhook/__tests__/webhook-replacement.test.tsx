import {
  openFromMenu,
  keyWindow,
  question,
  settled,
  setupWebhookRowHooks,
} from "./webhook-rows-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import {
  OWNER_ID,
  dialogState,
  openDialogAtTab,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ALERTS,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";

setupWebhookRowHooks();
/** Which Copy stands out as the one to press. */
function toPress(): string[] {
  return ["address", "key"].filter((part) => {
    const copy = screen.queryByRole("button", { name: `Copy ${part}` });
    return copy?.getAttribute("data-variant") === "default";
  });
}

async function pick(
  user: UserEvent,
  item: "Key" | "Replace address",
): Promise<void> {
  await user.click(screen.getByRole("button", { name: "More for Alerts" }));
  await user.click(screen.getByRole("menuitem", { name: item }));
}

/** Presses Replace in the question on screen. */
async function confirm(user: UserEvent): Promise<void> {
  await user.click(within(question()).getByRole("button", { name: "Replace" }));
}

async function replaceKey(user: UserEvent): Promise<void> {
  await pick(user, "Key");
  await user.click(
    within(keyWindow()).getByRole("button", { name: "Replace" }),
  );
  await confirm(user);
}

async function replaceAddress(user: UserEvent): Promise<void> {
  await pick(user, "Replace address");
  await confirm(user);
}

async function turnOffKey(user: UserEvent): Promise<void> {
  await pick(user, "Key");
  await user.click(within(keyWindow()).getByRole("radio", { name: "No key" }));
  await user.click(
    within(keyWindow()).getByRole("button", { name: "Turn off key" }),
  );
}

async function windowsClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(screen.queryByTestId("webhook-key-dialog")).toBeNull();
  });
  await settled();
}

/** The webhook as the server holds it now. */
function stored(server: Server): ConnectorWebhook {
  return server.state.webhooks.webhooks[0];
}

/** Has the app read the webhook as this. */
async function read(server: Server, webhook: ConnectorWebhook): Promise<void> {
  server.state.webhooks.webhooks = [webhook];
  await act(() => dialogState.queryClient.invalidateQueries());
  await settled();
}

async function copy(user: UserEvent, part: "address" | "key"): Promise<void> {
  await user.click(screen.getByRole("button", { name: `Copy ${part}` }));
}

describe("a second Replace before the first was copied", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers the new key, then the address still not copied", async () => {
    const { server, user } = await openFromMenu(ALERTS, "Replace address");
    await confirm(user);
    await windowsClosed();
    await replaceKey(user);
    await windowsClosed();

    expect(server.state.webhooks.writes).toBe(2);
    await waitFor(() => expect(toPress()).toEqual(["key"]));
    await copy(user, "key");
    await waitFor(() => expect(toPress()).toEqual(["address"]));
    await copy(user, "address");
    await waitFor(() => expect(toPress()).toEqual([]));
  });

  it("drops the key not copied once the webhook has none", async () => {
    const { server, user } = await openFromMenu(ALERTS, "Key");
    await user.click(
      within(keyWindow()).getByRole("button", { name: "Replace" }),
    );
    await confirm(user);
    await windowsClosed();
    await turnOffKey(user);
    await windowsClosed();

    await waitFor(() => expect(toPress()).toEqual(["address"]));
    await copy(user, "address");
    await waitFor(() => expect(toPress()).toEqual([]));

    // Somebody else turns the key on again: its line is back.
    await read(server, { ...stored(server), keyKind: "key", keyHint: "m4t7" });
    await screen.findByRole("button", { name: "Copy key" });
    expect(toPress()).toEqual([]);
  });

  it("leaves out an address a request has since come to", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { server, user } = await openFromMenu(ALERTS, "Replace address");
    await confirm(user);
    await windowsClosed();
    await read(server, {
      ...stored(server),
      lastDelivered: new Date(Date.now() + 3_000).toISOString(),
    });
    vi.setSystemTime(Date.now() + 60_000);

    await replaceKey(user);
    await windowsClosed();

    await waitFor(() => expect(toPress()).toEqual(["key"]));
    await copy(user, "key");
    await waitFor(() => expect(toPress()).toEqual([]));
  });
});

const NEW_ADDRESS = "https://hooks.example.test/m2v7c5zt8y";

function madeNow(
  what: "key" | "address",
  changes: Partial<ConnectorWebhook>,
): ConnectorWebhook {
  return {
    ...ALERTS,
    changed: { what, at: new Date().toISOString() },
    ...changes,
  };
}

/** Waits for the window to say nothing answered. */
async function unanswered(window: () => HTMLElement): Promise<void> {
  await within(window()).findByRole("alert");
  await settled();
}

async function cancel(
  user: UserEvent,
  window: () => HTMLElement,
  name: "Cancel" | "Close",
): Promise<void> {
  await user.click(within(window()).getByRole("button", { name }));
}

async function loseAddress(user: UserEvent): Promise<void> {
  await replaceAddress(user);
  await unanswered(question);
  await cancel(user, question, "Cancel");
}

async function loseKey(user: UserEvent): Promise<void> {
  await replaceKey(user);
  await unanswered(question);
  await cancel(user, question, "Cancel");
  await cancel(user, keyWindow, "Close");
}

async function loseTurnOff(user: UserEvent): Promise<void> {
  await turnOffKey(user);
  await unanswered(keyWindow);
  await cancel(user, keyWindow, "Cancel");
}

describe("a Replace whose answer was lost, its window closed", () => {
  /** The settings on Triggers, with no Replace answering. */
  async function open(): Promise<{
    readonly server: Server;
    readonly user: UserEvent;
  }> {
    const server = createServer({
      channels: [],
      webhooks: webhookServer([ALERTS]),
    });
    server.state.webhooks.failures["webhooks.address.replace"] = {
      kind: "unavailable",
    };
    server.state.webhooks.failures["webhooks.key.change"] = {
      kind: "unavailable",
    };
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await screen.findByRole("button", { name: "More for Alerts" });
    return { server, user: setupConnectorUser() };
  }

  /** Reads the webhook as this, and opens its row. */
  async function readAndShow(
    server: Server,
    user: UserEvent,
    webhook: ConnectorWebhook,
  ): Promise<void> {
    await windowsClosed();
    await read(server, webhook);
    await user.click(screen.getByRole("button", { name: "Alerts" }));
    await screen.findByRole("button", { name: "Copy address" });
  }

  it.each([
    {
      press: "Replace address",
      lose: loseAddress,
      made: () => madeNow("address", { address: NEW_ADDRESS }),
      offered: ["address"],
    },
    {
      press: "Replace key",
      lose: loseKey,
      made: () => madeNow("key", { keyHint: "8qz2" }),
      offered: ["key"],
    },
    {
      press: "Turn off key",
      lose: loseTurnOff,
      made: () => madeNow("address", { keyKind: "none", keyHint: null }),
      offered: ["address"],
    },
  ])(
    "offers what $press made once a read shows it",
    async ({ lose, made, offered }) => {
      const { server, user } = await open();

      await lose(user);
      await readAndShow(server, user, made());

      await waitFor(() => expect(toPress()).toEqual(offered));
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      expect(screen.queryByTestId("webhook-key-dialog")).toBeNull();
    },
  );

  it("offers both of two that were lost", async () => {
    const { server, user } = await open();

    await loseAddress(user);
    await loseKey(user);
    await readAndShow(
      server,
      user,
      madeNow("key", { address: NEW_ADDRESS, keyHint: "8qz2" }),
    );

    await waitFor(() => expect(toPress()).toEqual(["key"]));
    await copy(user, "key");
    await waitFor(() => expect(toPress()).toEqual(["address"]));
  });

  it("offers nothing for one that was not made", async () => {
    const { server, user } = await open();

    await loseAddress(user);
    await loseKey(user);
    await readAndShow(server, user, ALERTS);

    expect(toPress()).toEqual([]);
  });
});
