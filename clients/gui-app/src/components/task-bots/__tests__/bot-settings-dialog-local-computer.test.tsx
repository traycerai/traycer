import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOST_ID,
  KEY,
  OWNER_ID,
  dialogState,
  openDialogAtTab,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  binding,
  createServer,
  opsOf,
  telegramConnected,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { TRAYCER_EVENTS } from "@/components/task-bots/bot-triggers/__tests__/traycer-trigger-test-support";
import { ALERTS } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  open,
  openAt,
  rowNamed,
  serverWith,
  settled,
  setupWebhookRowHooks,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-rows-support";
import {
  closeBotSettings,
  openBotTriggers,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";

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
vi.mock("@/hooks/sandboxes/use-on-team-sandbox", () => ({
  useHostOwner: () => ({ kind: "user", id: "user-1" }),
  useHostOwnerTeamId: () => null,
  useSandboxHostPayer: () => null,
}));

setupWebhookRowHooks();

afterEach(() => {
  useOnePlanMoveStore.getState().close();
});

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

  it("keeps a connected Telegram row and offers unrelated services immediately", async () => {
    const server = telegramServer();
    server.state.telegram = telegramRead(telegramConnected({}));
    openDialogAtTab(server, OWNER_ID, false, "channels");

    expect(await screen.findByText("@triage_bot")).not.toBeNull();
    await settled();
    expect(
      screen.queryByRole("button", { name: "Add to Telegram" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add to Slack" }),
    ).not.toHaveProperty("disabled", true);
  });
});

describe("local service choices in a task", () => {
  it("disables Local Slack when the viewer loses task edit access", async () => {
    dialogState.role = null;
    openDialogAtTab(serverWith([]), OWNER_ID, false, "channels");
    await settled();
    expect(
      await screen.findByRole("button", { name: "Add to Slack" }),
    ).toHaveProperty("disabled", true);
  });

  it("disables Local Webhook when the viewer loses task edit access", async () => {
    dialogState.role = null;
    openDialogAtTab(serverWith([]), OWNER_ID, false, "triggers");
    await settled();
    expect(
      await screen.findByRole("button", { name: "Webhook" }),
    ).toHaveProperty("disabled", true);
  });

  it.each([
    {
      tab: "channels" as const,
      button: "Add to Slack",
      purpose: "To add this bot to Slack",
    },
    {
      tab: "triggers" as const,
      button: "Webhook",
      purpose: "To add a webhook to this bot",
    },
    {
      tab: "triggers" as const,
      button: "GitHub",
      purpose: "To add a GitHub trigger to this bot",
    },
  ])(
    "opens a move for the bot host from $button",
    async ({ tab, button, purpose }) => {
      useOnePlanMoveStore.setState({ request: null });
      openDialogAtTab(serverWith([]), OWNER_ID, false, tab);
      await settled();
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(useOnePlanMoveStore.getState().request).toMatchObject({
        hostId: HOST_ID,
        purpose,
      });
    },
  );
});

function traycerServer() {
  return createServer({
    channels: [],
    bindings: [
      {
        ...binding("tr1", "all", [{ kind: "notification", parameters: {} }]),
        ...KEY,
        provider: "traycer",
        installKey: "traycer",
      },
    ],
    descriptors: [
      {
        provider: "traycer",
        bindingSchema: TRAYCER_EVENTS,
        installs: [{ installKey: "traycer", accountDisplayName: null }],
      },
    ],
  });
}

it("pauses and removes a stored Traycer trigger without a move", async () => {
  const server = traycerServer();
  const user = open(server);

  await user.click(await screen.findByRole("switch", { name: /^Traycer/ }));
  await settled();
  expect(opsOf(server, "bindings.state").map(({ write }) => write)).toEqual([
    expect.objectContaining({ bindingId: "tr1", paused: true }),
  ]);
  expect(screen.queryByRole("button", { name: "Traycer" })).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Remove Traycer/ }));
  await settled();
  expect(opsOf(server, "bindings.remove")).toHaveLength(1);
  expect(useOnePlanMoveStore.getState().request).toBeNull();
});

it("shows the list, not a form, when opened on a Traycer trigger", async () => {
  openDialogAtTab(traycerServer(), OWNER_ID, false, "profile");
  act(() => closeBotSettings());
  act(() =>
    openBotTriggers(KEY, document.body, { kind: "trigger", bindingId: "tr1" }),
  );

  await screen.findByRole("switch", { name: /^Traycer/ });
  await settled();
  expect(screen.queryByRole("group", { name: /trigger$/ })).toBeNull();
});

it("does not create a webhook when an add opening moves from confirmed Local to Personal", async () => {
  const server = serverWith([]);
  openAt(server, { kind: "add" });
  await screen.findByText("Event triggers");
  await settled();
  expect(opsOf(server, "webhooks.create")).toHaveLength(0);
  const opening = useBotSettingsDialogStore.getState().target?.opening;

  computer.says = { resolved: true, local: false, reachable: true };
  act(() => {
    useBotSettingsDialogStore.setState(({ target }) =>
      target === null ? {} : { target: { ...target } },
    );
  });
  await settled();
  expect(useBotSettingsDialogStore.getState().target?.opening).toBe(opening);
  expect(opsOf(server, "webhooks.create")).toHaveLength(0);
});
