import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { gitlabBot } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import {
  json,
  servicesReads,
} from "./environment-connectors-github-test-support";
import { CONNECTOR_SERVICES_PATH } from "./environment-connectors-support";
import {
  settled,
  SLACK_INSTALL_KEY,
} from "./environment-connectors-plain-row-support";
import { connectorNamed, standingOf } from "./connector-list-test-support";
import {
  CONNECTED,
  GITLAB_CONNECTED,
  GitlabBotsClient,
  gitlabService,
  mountGitlab,
  openPageWithBots,
  projectsAnswer,
  type GitlabShape,
} from "./environment-connectors-gitlab-projects-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const navigation = vi.hoisted(() => ({ activated: vi.fn() }));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: navigation.activated,
}));

const REVIEWER: ConnectorEditableBot = {
  taskId: "task-review",
  botOwnerKey: "owner-review",
  botChatId: "chat-review",
  title: "Reviewer",
  taskTitle: "Review merge requests",
};
const LISTED: BotConnectorSettingsResult = {
  kind: "ok",
  answer: { op: "bots.list", bots: [REVIEWER] },
};
const ADDED: BotConnectorSettingsResult = {
  kind: "ok",
  answer: {
    op: "gitlab.add",
    gitlab: {
      connection: GITLAB_CONNECTED,
      bot: gitlabBot({ state: "adding", names: [] }),
    },
  },
};
const PICKER = "Add a bot to GitLab";

/** A client over `bots` bots on GitLab, with the Reviewer to pick. */
function botsClient(bots: number | null): GitlabBotsClient {
  const client = new GitlabBotsClient(bots);
  client.list = () => Promise.resolve(LISTED);
  client.add = () => Promise.resolve(ADDED);
  return client;
}

const row = () => connectorNamed("GitLab");
const addButton = () =>
  within(row()).queryByRole("button", { name: "Add a bot" });
const picker = () => screen.queryByRole("menu", { name: PICKER });
const offeredBot = () => screen.findByRole("menuitem", { name: /Reviewer/u });
const adds = (client: GitlabBotsClient) =>
  client.sent.filter(({ op }) => op === "gitlab.add");

/** The page over a connected GitLab, its row read. */
async function openRow(
  client: GitlabBotsClient,
  role: "editor" | "viewer",
  shape: GitlabShape,
) {
  const harness = mountGitlab(shape, projectsAnswer({}));
  const page = openPageWithBots(harness, role, client);
  await screen.findByText(/sam-acme/u);
  await settled(harness);
  return { harness, page };
}

function openPicker(): void {
  const button = addButton();
  if (button === null) throw new Error("No Add a bot button");
  fireEvent.keyDown(button, { key: "Enter" });
}

function closePicker(): void {
  fireEvent.keyDown(screen.getByRole("menu", { name: PICKER }), {
    key: "Escape",
  });
}

/** A link to GitLab's connector arrives, as the bridge hands it on. */
function arrive(environmentId: string | null): void {
  act(() => {
    useConnectorLinkStore
      .getState()
      .arrive({ catalogueId: "gitlab", environmentId });
  });
}

/** Asks which bots are on GitLab again. */
function readBotsAgain(harness: TeamPageHarness): void {
  act(() => {
    void refreshConnectorUsage(harness.queryClient);
  });
}

afterEach(() => {
  closeBotSettings();
  useConnectorLinkStore.getState().clear();
  navigation.activated.mockReset();
});

describe("GitLab's Add a bot button", () => {
  it("stands on the row of a GitLab with no bot", async () => {
    await openRow(botsClient(0), "editor", CONNECTED);

    expect(addButton()).not.toBeNull();
  });

  it.each([
    {
      title: "with a bot on GitLab",
      bots: 1,
      role: "editor" as const,
      shape: CONNECTED,
    },
    {
      title: "for a viewer",
      bots: 0,
      role: "viewer" as const,
      shape: CONNECTED,
    },
    {
      title: "while GitLab needs a reconnect",
      bots: 0,
      role: "editor" as const,
      shape: { ...CONNECTED, ended: true },
    },
  ])("is not there $title", async ({ bots, role, shape }) => {
    await openRow(botsClient(bots), role, shape);

    expect(addButton()).toBeNull();
  });

  it("waits for the bots to be read", async () => {
    const client = botsClient(0);
    const release = client.holdUsage();
    openPageWithBots(
      mountGitlab(CONNECTED, projectsAnswer({})),
      "editor",
      client,
    );
    await waitFor(() => expect(standingOf(row())).toBe("Connected · sam-acme"));
    expect(addButton()).toBeNull();

    release();

    await waitFor(() => expect(addButton()).not.toBeNull());
  });
});

describe("picking a bot for GitLab", () => {
  it("adds it to this connection, then opens its Channels", async () => {
    const client = botsClient(0);
    await openRow(client, "editor", CONNECTED);
    openPicker();

    fireEvent.click(await offeredBot());

    await waitFor(() =>
      expect(useBotSettingsDialogStore.getState().pendingUsage).toMatchObject({
        bot: REVIEWER,
        initialTab: "channels",
      }),
    );
    expect(adds(client)).toStrictEqual([
      {
        op: "gitlab.add",
        write: {
          taskId: REVIEWER.taskId,
          botOwnerKey: REVIEWER.botOwnerKey,
          botChatId: REVIEWER.botChatId,
          installKey: SLACK_INSTALL_KEY,
        },
      },
    ]);
    expect(navigation.activated).toHaveBeenCalledTimes(1);
  });

  it("sends one add for two quick picks, and holds the button meanwhile", async () => {
    const client = botsClient(0);
    const answer = Promise.withResolvers<BotConnectorSettingsResult>();
    client.add = () => answer.promise;
    const { harness } = await openRow(client, "editor", CONNECTED);
    openPicker();
    const item = await offeredBot();

    act(() => {
      fireEvent.click(item);
      fireEvent.click(item);
    });

    await waitFor(() => expect(addButton()).toHaveProperty("disabled", true));
    answer.resolve(ADDED);
    await settled(harness);
    expect(adds(client)).toHaveLength(1);
  });

  it("says a refused add failed, opens nothing and takes another pick", async () => {
    const client = botsClient(0);
    client.add = () => Promise.resolve({ kind: "unavailable" });
    const { harness } = await openRow(client, "editor", CONNECTED);
    openPicker();

    fireEvent.click(await offeredBot());

    expect(
      await screen.findByText("Couldn't add Reviewer to GitLab. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    expect(navigation.activated).not.toHaveBeenCalled();
    expect(addButton()).toHaveProperty("disabled", false);
    openPicker();
    fireEvent.click(await offeredBot());
    await waitFor(() => expect(adds(client)).toHaveLength(2));
  });

  it.each([
    { title: "disconnected", connection: null },
    {
      title: "ended",
      connection: { ...GITLAB_CONNECTED, state: "ended" as const },
    },
  ])(
    "adds nothing to a GitLab $title since, and reads the connectors again",
    async ({ connection }) => {
      const client = botsClient(0);
      const { harness } = await openRow(client, "editor", CONNECTED);
      openPicker();
      const item = await offeredBot();
      client.connection = connection;
      const reads = servicesReads(harness);

      fireEvent.click(item);

      expect(
        await screen.findByText("Couldn't add Reviewer to GitLab. Try again."),
      ).toBeTruthy();
      await settled(harness);
      expect(adds(client)).toEqual([]);
      expect(navigation.activated).not.toHaveBeenCalled();
      expect(servicesReads(harness)).toBeGreaterThan(reads);
    },
  );

  it("says the bots couldn't be read, and reads them again on Retry", async () => {
    const client = botsClient(0);
    client.list = () => Promise.resolve({ kind: "forbidden" });
    await openRow(client, "editor", CONNECTED);
    openPicker();
    expect(await screen.findByText("Couldn't load bots.")).toBeTruthy();
    client.list = () => Promise.resolve(LISTED);

    fireEvent.click(screen.getByRole("menuitem", { name: "Retry" }));

    expect(await offeredBot()).toBeTruthy();
  });
});

describe("the link to GitLab's connector", () => {
  it.each([{ environmentId: null }, { environmentId: "env-a" }])(
    "opens the picker with no bot, for environment $environmentId",
    async ({ environmentId }) => {
      arrive(environmentId);

      await openRow(botsClient(0), "editor", CONNECTED);

      expect(await screen.findByRole("menu", { name: PICKER })).toBeTruthy();
    },
  );

  it("opens only the page with a bot, also once that bot is gone", async () => {
    const client = botsClient(1);
    arrive(null);
    const { harness } = await openRow(client, "editor", CONNECTED);
    expect(picker()).toBeNull();
    client.bots = 0;

    readBotsAgain(harness);

    await waitFor(() => expect(addButton()).not.toBeNull());
    expect(picker()).toBeNull();
  });

  it("waits for the bots to be read", async () => {
    const client = botsClient(0);
    const release = client.holdUsage();
    arrive(null);
    openPageWithBots(
      mountGitlab(CONNECTED, projectsAnswer({})),
      "editor",
      client,
    );
    await waitFor(() => expect(standingOf(row())).toBe("Connected · sam-acme"));
    expect(picker()).toBeNull();

    release();

    expect(await screen.findByRole("menu", { name: PICKER })).toBeTruthy();
  });

  it("leaves no picker for a viewer, also once they may edit", async () => {
    arrive(null);
    const { harness, page } = await openRow(botsClient(0), "viewer", CONNECTED);

    page.becomes("editor");

    await waitFor(() => expect(addButton()).not.toBeNull());
    await settled(harness);
    expect(picker()).toBeNull();
  });

  it("opens only the page while GitLab needs a reconnect, also after it", async () => {
    arrive(null);
    const { harness } = await openRow(botsClient(0), "editor", {
      ...CONNECTED,
      ended: true,
    });
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      json(200, { connectors: [gitlabService(CONNECTED)] }),
    );

    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      });
    });

    await waitFor(() => expect(addButton()).not.toBeNull());
    expect(picker()).toBeNull();
  });

  it("is left alone when it names another environment", async () => {
    arrive("env-b");
    const link = useConnectorLinkStore.getState().link;

    await openRow(botsClient(0), "editor", CONNECTED);

    expect(picker()).toBeNull();
    expect(useConnectorLinkStore.getState().link).toBe(link);
  });

  it("does not bring back a closed picker, on a later read or visit", async () => {
    const client = botsClient(0);
    arrive(null);
    const { harness, page } = await openRow(client, "editor", CONNECTED);
    await screen.findByRole("menu", { name: PICKER });
    closePicker();

    readBotsAgain(harness);
    await waitFor(() => expect(addButton()).not.toBeNull());
    expect(picker()).toBeNull();

    page.unmount();
    openPageWithBots(harness, "editor", client);
    await waitFor(() => expect(addButton()).not.toBeNull());
    await settled(harness);
    expect(picker()).toBeNull();
  });

  it("opens the picker again when pressed again", async () => {
    arrive(null);
    await openRow(botsClient(0), "editor", CONNECTED);
    await screen.findByRole("menu", { name: PICKER });
    closePicker();
    await waitFor(() => expect(picker()).toBeNull());

    arrive(null);

    expect(await screen.findByRole("menu", { name: PICKER })).toBeTruthy();
  });
});

describe("the open picker while the bots are read again", () => {
  it("stays open, and closes for good once GitLab has a first bot", async () => {
    const client = botsClient(0);
    const { harness } = await openRow(client, "editor", CONNECTED);
    openPicker();
    await offeredBot();
    const opened = picker();

    const release = client.holdUsage();
    const asked = client.sent.length;
    readBotsAgain(harness);
    // Returns once the page has drawn the read as on its way.
    await waitFor(() => expect(client.sent.length).toBeGreaterThan(asked));
    expect(picker()).toBe(opened);
    release();
    await settled(harness);
    // The same menu: it was never taken away and put back.
    expect(picker()).toBe(opened);

    client.bots = 1;
    readBotsAgain(harness);
    await waitFor(() => expect(picker()).toBeNull());
    await settled(harness);
    client.bots = 0;
    readBotsAgain(harness);

    await waitFor(() => expect(addButton()).not.toBeNull());
    expect(picker()).toBeNull();
  });
});
