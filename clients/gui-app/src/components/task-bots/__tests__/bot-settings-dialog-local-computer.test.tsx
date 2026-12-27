import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOST_ID,
  OWNER_ID,
  openDialogAtTab,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  opsOf,
  telegramConnected,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { ALERTS } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  open,
  openAt,
  rowNamed,
  serverWith,
  settled,
  setupWebhookRowHooks,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-rows-support";

const LOCAL = { resolved: true, local: true, reachable: true };
const ASKED = { resolved: false, local: false, reachable: true };
const UNREACHABLE = { resolved: false, local: false, reachable: false };

const computer = vi.hoisted(() => ({
  says: { resolved: true, local: true, reachable: true },
}));

// No computer runs here, so what it says is each test's to choose.
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({
    environmentId: null,
    resolved: computer.says.resolved,
    failed: false,
    local: computer.says.local,
    moving: false,
    retry: () => {},
  }),
}));
vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({
    hostIds: computer.says.reachable ? [HOST_ID] : [],
    resolved: true,
  }),
}));

setupWebhookRowHooks();

beforeEach(() => {
  computer.says = LOCAL;
});

function telegramServer() {
  return createServer({
    channels: [{ provider: "telegram", state: "not_connected" }],
  });
}

describe.each([
  { computerIs: "kept local", says: LOCAL },
  { computerIs: "yet to say where it is", says: ASKED },
])("on a computer $computerIs", ({ says }) => {
  beforeEach(() => {
    computer.says = says;
  });

  it("offers the Webhook tile only when Local is confirmed", async () => {
    open(serverWith([]));
    await screen.findByText("Event triggers");
    await settled();

    if (says.local) {
      expect(
        await screen.findByRole("button", { name: "Webhook" }),
      ).not.toBeNull();
    } else {
      expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
    }
  });

  it("adds no webhook when the settings are opened to add one", async () => {
    const server = serverWith([]);
    openAt(server, { kind: "add" });
    await screen.findByText("Event triggers");
    await settled();

    expect(opsOf(server, "webhooks.create")).toHaveLength(0);
  });

  it("offers the Telegram tile only when Local is confirmed", async () => {
    openDialogAtTab(telegramServer(), OWNER_ID, false, "channels");
    await settled();

    if (says.local) {
      expect(
        await screen.findByRole("button", { name: "Add to Telegram" }),
      ).not.toBeNull();
    } else {
      expect(
        screen.queryByRole("button", { name: "Add to Telegram" }),
      ).toBeNull();
    }
  });
});

describe("on a computer that can't be reached to say where it is", () => {
  beforeEach(() => {
    computer.says = UNREACHABLE;
  });

  it("offers Webhook", async () => {
    open(serverWith([]));

    expect(
      await screen.findByRole("button", { name: "Add by hand" }),
    ).not.toBeNull();
  });

  it("offers Telegram", async () => {
    openDialogAtTab(telegramServer(), OWNER_ID, false, "channels");

    expect(
      await screen.findByRole("button", { name: "Add to Telegram" }),
    ).not.toBeNull();
  });
});

describe("what is already there on a computer kept local", () => {
  it("keeps a webhook, with its switch", async () => {
    open(serverWith([ALERTS]));

    const row = await rowNamed("Alerts");
    await settled();
    expect(within(row).getByRole("switch")).toHaveProperty("disabled", false);
  });

  it("keeps a connected Telegram bot", async () => {
    const server = telegramServer();
    server.state.telegram = telegramRead(telegramConnected({}));
    openDialogAtTab(server, OWNER_ID, false, "channels");

    expect(await screen.findByText("@triage_bot")).not.toBeNull();
  });
});
