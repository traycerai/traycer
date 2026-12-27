import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { ConnectorBotList, ConnectorBotsButton } from "../connector-bots";
import type { ConnectorUse } from "../connector-list-model";

const hooks = vi.hoisted(() => ({
  telegramRemove: vi.fn(),
  webhookRemove: vi.fn(),
  linksEdit: vi.fn(),
  webhooks: [
    {
      bindingId: "binding-alerts",
      name: "Alerts",
      address: "https://example.test/hooks/alerts",
    },
    {
      bindingId: "binding-builds",
      name: "Builds",
      address: "https://example.test/hooks/builds",
    },
  ],
}));

vi.mock("@/hooks/bot-connectors/use-bot-telegram", () => ({
  useBotTelegram: () => ({
    standing: { kind: "connected", username: "triage_bot", groups: [] },
    canEdit: true,
    removing: false,
    reading: false,
    remove: hooks.telegramRemove,
  }),
}));

vi.mock("@/hooks/bot-connectors/use-bot-webhooks", () => ({
  useBotWebhooksQuery: () => ({
    data: hooks.webhooks,
    isPending: false,
    isError: false,
    isSuccess: true,
    refetch: vi.fn(),
  }),
}));

vi.mock(
  "@/components/task-bots/bot-triggers/webhook/use-webhook-actions",
  () => ({
    useWebhookActions: () => ({
      writing: null,
      remove: () => {
        hooks.webhookRemove();
        return Promise.resolve("done");
      },
    }),
  }),
);

vi.mock("../use-usage-bot-links", () => ({
  useUsageBotLinks: () => ({
    editing: false,
    opened: null,
    edit: hooks.linksEdit,
    openChat: vi.fn(),
    openDelivery: vi.fn(),
    draft: vi.fn(),
  }),
}));

vi.mock("../bot-trigger-activity", () => ({
  BotTriggerActivity: () => null,
}));

vi.mock("../usage-bot-mascot", () => ({
  UsageBotMascot: () => null,
}));

vi.mock("@/hooks/environment/use-environment-members-query", () => ({
  useEnvironmentMembers: () => () => null,
}));

const BOT: ConnectorUsageBot = {
  taskId: "task-a",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Build bot",
};

const BOTS: ConnectorUse["bots"] = [BOT];

function ExpandedConnector(props: {
  readonly service: "telegram" | "webhook";
}): ReactNode {
  const [open, setOpen] = useState(false);
  const usedBy: ConnectorUse = {
    environmentId: "env-a",
    installKey: null,
    connectedBy: null,
    connected: true,
    bots: BOTS,
    more: 0,
  };
  return (
    <section aria-label={`${props.service} connector`}>
      <ConnectorBotsButton
        usedBy={usedBy}
        expanded={open}
        onToggle={() => setOpen((value) => !value)}
      />
      {open ? (
        <ConnectorBotList
          usedBy={usedBy}
          catalogueId={props.service}
          canEdit
          adding={null}
        />
      ) : null}
    </section>
  );
}

afterEach(() => {
  cleanup();
  hooks.telegramRemove.mockReset();
  hooks.webhookRemove.mockReset();
  hooks.linksEdit.mockReset();
  hooks.webhooks = [
    {
      bindingId: "binding-alerts",
      name: "Alerts",
      address: "https://example.test/hooks/alerts",
    },
    {
      bindingId: "binding-builds",
      name: "Builds",
      address: "https://example.test/hooks/builds",
    },
  ];
});

describe("removing a bot service from its expanded connector row", () => {
  it("asks before removing Telegram from the bot, then removes only after confirmation", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ExpandedConnector service="telegram" />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "1 bot" }));
    const botRow = screen.getByText("Build bot").closest("li");
    expect(botRow).not.toBeNull();
    await user.click(
      within(botRow as HTMLElement).getByRole("button", {
        name: "Remove from Telegram",
      }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Remove Telegram from Build bot?",
    });
    expect(hooks.telegramRemove).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(hooks.telegramRemove).toHaveBeenCalledTimes(1);
  });

  it("asks before removing the selected webhook from the bot, then removes that binding on confirmation", async () => {
    const user = userEvent.setup();
    render(<ExpandedConnector service="webhook" />);

    await user.click(screen.getByRole("button", { name: "1 bot" }));
    const botRow = screen.getByText("Build bot").closest("li");
    expect(botRow).not.toBeNull();
    await user.click(
      within(botRow as HTMLElement).getByRole("button", {
        name: "Remove webhook",
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Alerts" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Remove Alerts?",
    });
    expect(hooks.webhookRemove).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(hooks.webhookRemove).toHaveBeenCalledTimes(1);
  });

  it("opens the bot's triggers when its webhooks have ambiguous duplicate names", async () => {
    hooks.webhooks = [
      {
        bindingId: "binding-notify-one",
        name: "Notify",
        address: "https://example.test/hooks/notify-one",
      },
      {
        bindingId: "binding-notify-two",
        name: "Notify",
        address: "https://example.test/hooks/notify-two",
      },
    ];
    const user = userEvent.setup();
    render(<ExpandedConnector service="webhook" />);

    await user.click(screen.getByRole("button", { name: "1 bot" }));
    const botRow = screen.getByText("Build bot").closest("li");
    expect(botRow).not.toBeNull();
    await user.click(
      within(botRow as HTMLElement).getByRole("button", {
        name: "Remove webhook",
      }),
    );

    expect(screen.queryByRole("menuitem", { name: "Notify" })).toBeNull();
    await waitFor(() => expect(hooks.linksEdit).toHaveBeenCalledTimes(1));
    expect(hooks.linksEdit).toHaveBeenCalledWith(
      BOT,
      "triggers",
      expect.any(HTMLButtonElement),
      null,
    );
    expect(hooks.webhookRemove).not.toHaveBeenCalled();
  });
});
