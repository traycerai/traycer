import { useState, type ReactNode } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { historyTask } from "@/components/epics/__tests__/history-item-fixture";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  requestBotChoice,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { AddToBotButton } from "../add-to-bot-button";
import {
  AddConnectorBotButton,
  ConnectorBotList,
  ConnectorBotsButton,
} from "../connector-bots";
import type { ConnectorUse } from "../connector-list-model";
import { NewBotWindowHost } from "../new-bot-window";

const USER_ID = "user-new-bot";

const TASK: HistoryItem = historyTask("task-release", "Ship the release", {
  permissionRole: "owner",
});

const USING_BOT: ConnectorUsageBot = {
  taskId: "task-a",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Build bot",
};

const EDITABLE_BOT: ConnectorEditableBot = {
  ...USING_BOT,
  taskTitle: "Checkout",
};

const fakes = vi.hoisted(() => ({
  searches: [] as UseHistoryQueryParams[],
}));

vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: (params: UseHistoryQueryParams) => {
    fakes.searches.push(params);
    return {
      data: { items: [TASK] },
      hasNextPage: false,
      isFetchingNextPage: false,
      isPending: false,
      cloudPagePending: false,
      error: null,
      fetchNextPage: vi.fn<() => void>(),
      refetch: () => Promise.resolve(undefined),
    };
  },
}));

vi.mock("@/hooks/environment/use-configuration-host-list-query", () => ({
  useConfigurationHostListQuery: () => ({
    data: { hosts: [{ hostId: "host-a", reachable: true }] },
    error: null,
  }),
}));

vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useLandingDraftHostPin: () => ({ resolvedHostId: "host-a" }),
}));

vi.mock("@/components/task-bots/use-usage-bot-status", () => ({
  useHeldTaskStatus: () => "ready",
}));

vi.mock("../held-task-session", () => ({
  HeldTaskSession: (props: { readonly children: ReactNode }) => props.children,
}));

function botServer(bots: readonly ConnectorEditableBot[]) {
  const askedEnvironments: string[] = [];
  const signIn = { identity: USER_ID, session: 1, credential: 1 };
  const answer: BotConnectorSettingsResult = {
    kind: "ok",
    answer: { op: "bots.list", bots: [...bots] },
  };
  const client: BotConnectorSettingsClient = {
    signIn: () => signIn,
    subscribe: () => () => undefined,
    send: (request) => {
      if (request.op === "bots.list") {
        askedEnvironments.push(request.query.environmentId);
        return Promise.resolve(answer);
      }
      return Promise.resolve({ kind: "not_found" });
    },
  };
  return { client, askedEnvironments };
}

function idle(queryClient: QueryClient): Promise<void> {
  if (queryClient.isFetching() === 0) return Promise.resolve();
  return new Promise<void>((done) => {
    const stop = queryClient.getQueryCache().subscribe(() => {
      if (queryClient.isFetching() > 0) return;
      stop();
      notifyManager.schedule(done);
    });
  });
}

let activeQueryClient: QueryClient | null = null;

async function draw(
  editableBots: readonly ConnectorEditableBot[],
  view: () => ReactNode,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  activeQueryClient = queryClient;
  const server = botServer(editableBots);
  const router = createRouter({
    routeTree: createRootRoute({ component: view }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        <RouterProvider router={router} />
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>,
  );
  await act(() => idle(queryClient));
  return { server, queryClient };
}

function usedBy(
  environmentId: string,
  bots: readonly ConnectorUsageBot[],
  place: string | null,
): ConnectorUse {
  return {
    environmentId,
    installKey: "install-sentry",
    connectedBy: null,
    connected: true,
    bots,
    more: 0,
    place,
  };
}

const addButton = (): HTMLElement =>
  screen.getByRole("button", { name: "Add a bot" });

const firstMessage = (): HTMLTextAreaElement =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "First message" });

const lastEnvironmentIds = (): readonly string[] | undefined =>
  fakes.searches[fakes.searches.length - 1]?.search.environmentIds;

beforeEach(() => {
  fakes.searches.length = 0;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: "Owner", email: "owner@example.com" },
    contextMetadata: { userId: USER_ID, username: "Owner" },
  });
  useSettingsStore.setState({ defaultPermission: "auto" });
});

afterEach(() => {
  cleanup();
  closeBotSettings();
  activeQueryClient?.clear();
  activeQueryClient = null;
  useConnectorsPageStore.setState({ botChoice: null });
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

describe("making a new bot from Add a bot", () => {
  it.each([
    {
      site: "an unused Sentry row",
      environmentId: "env-sentry-unused",
      renderRow: (environmentId: string): ReactNode => (
        <>
          <ConnectorBotsButton
            usedBy={usedBy(environmentId, [], "Acme")}
            expanded={false}
            onToggle={() => undefined}
          />
          <AddConnectorBotButton
            usedBy={usedBy(environmentId, [], "Acme")}
            catalogueId="sentry"
            canEdit
            adding={null}
            held={false}
          />
        </>
      ),
    },
    {
      site: "a Sentry row's bot list",
      environmentId: "env-sentry-listed",
      renderRow: (environmentId: string): ReactNode => (
        <>
          <ConnectorBotList
            usedBy={usedBy(environmentId, [USING_BOT], "Acme")}
            catalogueId="sentry"
            canEdit
            adding={null}
          />
          <AddConnectorBotButton
            usedBy={usedBy(environmentId, [USING_BOT], "Acme")}
            catalogueId="sentry"
            canEdit
            adding={null}
            held={false}
          />
        </>
      ),
    },
  ])(
    "opens NewBotWindow for the row's environment from $site and prefills Sentry's message",
    async ({ environmentId, renderRow }) => {
      await draw([EDITABLE_BOT], () => (
        <NewBotWindowHost>{renderRow(environmentId)}</NewBotWindowHost>
      ));

      await userEvent.click(addButton());
      const menu = screen.getByRole("menu", { name: "Add Sentry to a bot" });
      await userEvent.click(
        within(menu).getByRole("menuitem", { name: "New bot" }),
      );

      expect(screen.queryByRole("menu")).toBeNull();
      expect(
        screen.getByRole("dialog", { name: "New bot: choose a task" }),
      ).toBeTruthy();
      expect(lastEnvironmentIds()).toEqual([environmentId]);

      await userEvent.click(
        screen.getByRole("button", { name: "Ship the release" }),
      );

      expect(firstMessage().value).toBe("Add yourself to Sentry, in Acme.");
      expect(firstMessage().selectionStart).toBe(0);
      expect(firstMessage().selectionEnd).toBe(firstMessage().value.length);

      await userEvent.keyboard("Check the latest issue");

      expect(firstMessage().value).toBe("Check the latest issue");
      expect(screen.getByRole("dialog", { name: /^New bot/u })).toBeTruthy();
    },
  );

  it("prefills the first message for Linear with its organization", async () => {
    await draw([EDITABLE_BOT], () => (
      <NewBotWindowHost>
        <AddToBotButton
          title="Add Linear to a bot"
          environmentId="env-linear"
          catalogueId="linear"
          place="Acme"
          triggersOn={null}
          using={[]}
          adding={null}
          held={false}
        />
      </NewBotWindowHost>
    ));

    await userEvent.click(addButton());
    const menu = screen.getByRole("menu", { name: "Add Linear to a bot" });
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "New bot" }),
    );

    expect(
      screen.getByRole("dialog", { name: "New bot: choose a task" }),
    ).toBeTruthy();
    expect(lastEnvironmentIds()).toEqual(["env-linear"]);

    await userEvent.click(
      screen.getByRole("button", { name: "Ship the release" }),
    );

    expect(firstMessage().value).toBe("Add yourself to Linear, in Acme.");
  });

  it("still opens NewBotWindow when every bot has PagerDuty already, and gives the focus back", async () => {
    await draw([EDITABLE_BOT], () => (
      <NewBotWindowHost>
        <AddConnectorBotButton
          usedBy={usedBy("env-pagerduty", [USING_BOT], "Acme")}
          catalogueId="pagerduty"
          canEdit
          adding={null}
          held={false}
        />
      </NewBotWindowHost>
    ));
    const button = addButton();
    await userEvent.click(button);
    const picker = within(
      screen.getByRole("dialog", { name: "Add PagerDuty to a bot" }),
    );
    expect(
      picker
        .getByRole("option", { name: /Build bot.*Added/u })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    await userEvent.click(picker.getByRole("option", { name: "New bot" }));

    const dialog = screen.getByRole("dialog", {
      name: "New bot: choose a task",
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(lastEnvironmentIds()).toEqual(["env-pagerduty"]);
    await userEvent.click(
      screen.getByRole("button", { name: "Ship the release" }),
    );
    expect(firstMessage().value).toBe("Add yourself to PagerDuty, in Acme.");

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("skips the picker and opens NewBotWindow immediately when the environment has no editable bots", async () => {
    const { server } = await draw([], () => (
      <NewBotWindowHost>
        <AddConnectorBotButton
          usedBy={usedBy("env-empty", [], null)}
          catalogueId="sentry"
          canEdit
          adding={null}
          held={false}
        />
      </NewBotWindowHost>
    ));

    await userEvent.click(addButton());

    expect(server.askedEnvironments).toEqual(["env-empty"]);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "New bot: choose a task" }),
    ).toBeTruthy();
    expect(lastEnvironmentIds()).toEqual(["env-empty"]);

    await userEvent.click(
      screen.getByRole("button", { name: "Ship the release" }),
    );

    expect(firstMessage().value).toBe("Add yourself to Sentry.");
  });

  it("stays shown and focusable while its row is held, and opens nothing", async () => {
    await draw([EDITABLE_BOT], () => (
      <AddConnectorBotButton
        usedBy={usedBy("env-held", [], null)}
        catalogueId="sentry"
        canEdit
        adding={null}
        held
      />
    ));
    const button = addButton();
    button.focus();

    await userEvent.click(button);

    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("returns focus to the pressed Add a bot button when Escape closes NewBotWindow", async () => {
    await draw([EDITABLE_BOT], () => (
      <NewBotWindowHost>
        <AddConnectorBotButton
          usedBy={usedBy("env-focus", [USING_BOT], null)}
          catalogueId="sentry"
          canEdit
          adding={null}
          held={false}
        />
      </NewBotWindowHost>
    ));
    const button = addButton();

    await userEvent.click(button);
    await userEvent.click(
      within(screen.getByRole("menu")).getByRole("menuitem", {
        name: "New bot",
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "New bot: choose a task",
    });
    expect(dialog.contains(document.activeElement)).toBe(true);

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("opens no choice of a bot over NewBotWindow, and opens it again once that is closed", async () => {
    await draw([EDITABLE_BOT], () => (
      <NewBotWindowHost>
        <AddConnectorBotButton
          usedBy={usedBy("env-asked", [USING_BOT], null)}
          catalogueId="sentry"
          canEdit
          adding={null}
          held={false}
        />
      </NewBotWindowHost>
    ));
    const askForChoice = () =>
      act(() => {
        requestBotChoice({
          environmentId: "env-asked",
          catalogueId: "sentry",
          addToBot: true,
          act: useSettingsEnvironmentPickStore.getState().acts,
        });
      });
    await userEvent.click(addButton());
    await userEvent.click(
      within(screen.getByRole("menu")).getByRole("menuitem", {
        name: "New bot",
      }),
    );

    askForChoice();

    expect(screen.queryByRole("menu", { hidden: true })).toBeNull();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    askForChoice();

    expect(
      screen.getByRole("menu", { name: "Add Sentry to a bot" }),
    ).toBeTruthy();
  });

  it("keeps NewBotWindow and typed text intact when AddToBotButton unmounts on a redraw", async () => {
    let redraw: (next: {
      readonly era: number;
      readonly bots: readonly ConnectorUsageBot[];
    }) => void = () => undefined;

    function LiveRow(): ReactNode {
      const [row, setRow] = useState<{
        readonly era: number;
        readonly bots: readonly ConnectorUsageBot[];
      }>({ era: 1, bots: [] });
      redraw = setRow;
      return (
        <div key={row.era}>
          <ConnectorBotsButton
            usedBy={usedBy("env-redraw", row.bots, null)}
            expanded={false}
            onToggle={() => undefined}
          />
          <AddConnectorBotButton
            usedBy={usedBy("env-redraw", row.bots, null)}
            catalogueId="sentry"
            canEdit
            adding={null}
            held={false}
          />
        </div>
      );
    }

    await draw([], () => (
      <NewBotWindowHost>
        <LiveRow />
      </NewBotWindowHost>
    ));

    const addBeforeRedraw = addButton();
    await userEvent.click(addBeforeRedraw);
    await userEvent.click(
      screen.getByRole("button", { name: "Ship the release" }),
    );
    expect(firstMessage().value).toBe("Add yourself to Sentry.");
    expect(firstMessage().selectionStart).toBe(0);
    expect(firstMessage().selectionEnd).toBe(firstMessage().value.length);
    await userEvent.keyboard("Review this issue");
    expect(firstMessage().value).toBe("Review this issue");

    act(() => {
      redraw({ era: 2, bots: [USING_BOT] });
    });

    expect(addBeforeRedraw.isConnected).toBe(false);
    const addAfterRedraw = screen.getByRole("button", {
      name: "Add a bot",
      hidden: true,
    });
    expect(addAfterRedraw).not.toBe(addBeforeRedraw);
    const count = screen.getByRole("button", { name: "1 bot", hidden: true });
    expect(addAfterRedraw.parentElement).toBe(count.parentElement);
    expect(count).toBeTruthy();
    expect(screen.getByRole("dialog", { name: /New bot/u })).toBeTruthy();
    expect(firstMessage().value).toBe("Review this issue");
  });
});
