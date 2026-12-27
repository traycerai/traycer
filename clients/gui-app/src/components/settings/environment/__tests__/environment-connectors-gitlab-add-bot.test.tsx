import {
  act,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import { ConnectorLinkBridge } from "@/components/layout/bridges/connector-link-bridge";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { gitlabBot } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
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
  if (bots !== null && bots > 0)
    client.details = {
      taskId: REVIEWER.taskId,
      botOwnerKey: REVIEWER.botOwnerKey,
      botChatId: REVIEWER.botChatId,
      title: REVIEWER.title,
    };
  return client;
}

const row = () => connectorNamed("GitLab");
const addButton = () =>
  within(row()).queryByRole("button", { name: "Add a bot" });
const picker = () => screen.queryByRole("menu", { name: PICKER });
const offeredBot = () => screen.findByRole("menuitem", { name: /Reviewer/u });
const adds = (client: GitlabBotsClient) =>
  client.sent.filter(({ op }) => op === "gitlab.add");

/** Answers what is asked about the picture of a bot that has none. */
function answerPictures(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  const none = { pictureUrl: null, source: null, updatedAt: null };
  switch (request.op) {
    case "picture.get":
      return {
        kind: "ok",
        answer: { op: request.op, picture: { ...none, pictureId: null } },
      };
    case "picture.stage":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          pending: { pictureId: "picture-1", expectedUpdatedAt: null },
        },
      };
    case "picture.update":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          picture: { ...none, pictureId: "picture-1" },
        },
      };
    default:
      return { kind: "not_found" };
  }
}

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

/** The app beside the open page: answers with the shell handing it a link. */
async function linksReach(harness: TeamPageHarness): Promise<() => void> {
  const listen = vi.spyOn(harness.runnerHost, "onConnectorLink");
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  render(<ConnectorLinkBridge />, { wrapper: harness.Wrapper });
  await waitFor(() => expect(listen).toHaveBeenCalled());
  const [handler] = listen.mock.calls[0];
  return () =>
    act(() => handler({ catalogueId: "gitlab", environmentId: null }));
}

function answerServices(harness: TeamPageHarness, shape: GitlabShape): void {
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    json(200, { connectors: [gitlabService(shape)] }),
  );
}

/** Asks which bots are on GitLab again. */
function readBotsAgain(harness: TeamPageHarness): void {
  act(() => {
    void refreshConnectorUsage(harness.queryClient);
  });
}

afterEach(() => {
  closeBotSettings();
  coolAllEpics();
  useConnectorLinkStore.getState().clear();
  setSystemTabModalApi(null);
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
      shown: true,
    },
    {
      title: "for a viewer",
      bots: 0,
      role: "viewer" as const,
      shape: CONNECTED,
      shown: false,
    },
    {
      title: "while GitLab needs a reconnect",
      bots: 0,
      role: "editor" as const,
      shape: { ...CONNECTED, ended: true },
      shown: false,
    },
  ])("is $title", async ({ bots, role, shape, shown }) => {
    await openRow(botsClient(bots), role, shape);

    expect(addButton() !== null).toBe(shown);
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
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: REVIEWER.taskId,
        botChatId: REVIEWER.botChatId,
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
    // It opens over Settings, which stays where it is.
    expect(navigation.activated).not.toHaveBeenCalled();
  });

  const LISTED_LOOK = {
    ...savedChatAppearance(REVIEWER.botChatId, null),
    color: "#6aa7f5",
  };
  const NEWER_LOOK = { ...LISTED_LOOK, color: "#e3ad55" };

  it.each([
    { from: "the list's look", recorded: null, look: LISTED_LOOK },
    { from: "its open task's look", recorded: NEWER_LOOK, look: NEWER_LOOK },
  ])("stores its picture from $from before it adds it", async (row) => {
    if (row.recorded !== null)
      warmEpic(REVIEWER.taskId, [
        chatProjection(REVIEWER.botChatId, { appearance: row.recorded }),
      ]);
    const client = botsClient(0);
    client.pictures = answerPictures;
    client.list = () =>
      Promise.resolve({
        kind: "ok",
        answer: {
          op: "bots.list",
          bots: [{ ...REVIEWER, appearance: LISTED_LOOK }],
        },
      });
    await openRow(client, "editor", CONNECTED);
    openPicker();

    fireEvent.click(await offeredBot());

    await waitFor(() => expect(adds(client)).toHaveLength(1));
    expect(
      client.sent
        .map(({ op }) => op)
        .filter((op) => op.startsWith("picture.") || op === "gitlab.add"),
    ).toEqual(["picture.get", "picture.stage", "picture.update", "gitlab.add"]);
    expect(
      client.sent.flatMap((request) =>
        request.op === "picture.stage" ? [request.upload.source] : [],
      ),
    ).toEqual([await botPictureSourceOf(row.look)]);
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
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(navigation.activated).not.toHaveBeenCalled();
    expect(addButton()).toHaveProperty("disabled", false);
    openPicker();
    fireEvent.click(await offeredBot());
    await waitFor(() => expect(adds(client)).toHaveLength(2));
  });

  it.each(["unavailable", "gitlab_unavailable"] as const)(
    "opens the Channels of a bot that was added though the answer was %s",
    async (kind) => {
      const client = botsClient(0);
      client.add = () => {
        client.bots = 1;
        client.bot = gitlabBot({ state: "adding", names: [] });
        return Promise.resolve({ kind });
      };
      const { harness } = await openRow(client, "editor", CONNECTED);
      openPicker();

      fireEvent.click(await offeredBot());

      await waitFor(() =>
        expect(useBotSettingsDialogStore.getState().target).toMatchObject({
          taskId: REVIEWER.taskId,
          botChatId: REVIEWER.botChatId,
          initialTab: "channels",
        }),
      );
      await settled(harness);
      expect(screen.queryByText(/Couldn't add/u)).toBeNull();
      expect(adds(client)).toHaveLength(1);
      // One read for the connection to add to, and one for what became of it.
      expect(client.sent.filter(({ op }) => op === "gitlab.get")).toHaveLength(
        2,
      );
    },
  );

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

  it("opens the picker in strict mode, which cleans up a page as it opens", async () => {
    configure({ reactStrictMode: true });
    onTestFinished(() => configure({ reactStrictMode: false }));
    arrive("env-a");

    await openRow(botsClient(0), "editor", CONNECTED);

    expect(await screen.findByRole("menu", { name: PICKER })).toBeTruthy();
  });

  it("opens the picker for a linked GitLab with a bot, and keeps it open if that bot is removed", async () => {
    const client = botsClient(1);
    arrive(null);
    const { harness } = await openRow(client, "editor", CONNECTED);
    const opened = await screen.findByRole("menu", { name: PICKER });
    expect(
      within(opened).queryByRole("menuitem", { name: /Reviewer/u }),
    ).toBeNull();
    client.bots = 0;

    readBotsAgain(harness);

    await settled(harness);
    expect(picker()).toBe(opened);
    expect(await offeredBot()).toBeTruthy();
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
    answerServices(harness, CONNECTED);

    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      });
    });

    await waitFor(() => expect(addButton()).not.toBeNull());
    expect(picker()).toBeNull();
  });

  it.each([
    {
      title: "GitLab was connected",
      was: { ...CONNECTED, tools: false, events: false },
      botsThen: 0,
      botsNow: 0,
      opens: true,
    },
    {
      title: "its only bot was taken off",
      was: CONNECTED,
      botsThen: 1,
      botsNow: 0,
      opens: true,
    },
    {
      title: "it got its first bot",
      was: CONNECTED,
      botsThen: 0,
      botsNow: 1,
      opens: true,
    },
  ])(
    "judges by what is true now where the page was open before $title",
    async ({ was, botsThen, botsNow, opens }) => {
      const client = botsClient(botsThen);
      const harness = mountGitlab(was, projectsAnswer({}));
      openPageWithBots(harness, "editor", client);
      await screen.findAllByText("GitLab");
      const send = await linksReach(harness);
      await settled(harness);
      answerServices(harness, CONNECTED);
      client.bots = botsNow;
      if (botsNow > 0)
        client.details = {
          taskId: REVIEWER.taskId,
          botOwnerKey: REVIEWER.botOwnerKey,
          botChatId: REVIEWER.botChatId,
          title: REVIEWER.title,
        };
      if (botsNow !== botsThen) {
        readBotsAgain(harness);
        await settled(harness);
      }

      send();

      await waitFor(() =>
        expect(useConnectorLinkStore.getState().link).toBeNull(),
      );
      await settled(harness);
      expect(picker() !== null).toBe(opens);
      if (botsNow > 0) {
        expect(
          screen.queryByRole("menuitem", { name: /Reviewer/u }),
        ).toBeNull();
      }
    },
  );

  it.each([{ environmentId: null }, { environmentId: "env-a" }])(
    "goes with a page that couldn't read the bots, for environment $environmentId",
    async ({ environmentId }) => {
      const client = botsClient(null);
      arrive(environmentId);
      const { harness, page } = await openRow(client, "editor", CONNECTED);
      expect(useConnectorLinkStore.getState().link).not.toBeNull();

      page.unmount();
      client.bots = 0;
      openPageWithBots(harness, "editor", client);

      await waitFor(() => expect(addButton()).not.toBeNull());
      await settled(harness);
      expect(picker()).toBeNull();
    },
  );

  it("outlives the page of another environment than it names", async () => {
    const { harness, page } = await openRow(botsClient(0), "editor", CONNECTED);
    arrive("env-b");
    const { link } = useConnectorLinkStore.getState();

    expect(picker()).toBeNull();
    page.unmount();
    await settled(harness);

    expect(link).not.toBeNull();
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
  it("stays open across usage rereads and excludes a bot once GitLab has it", async () => {
    const client = botsClient(0);
    const { harness } = await openRow(client, "editor", CONNECTED);
    openPicker();
    await offeredBot();
    const opened = picker();
    if (opened === null) throw new Error("The GitLab picker did not open.");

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
    client.details = {
      taskId: REVIEWER.taskId,
      botOwnerKey: REVIEWER.botOwnerKey,
      botChatId: REVIEWER.botChatId,
      title: REVIEWER.title,
    };
    readBotsAgain(harness);
    await settled(harness);
    expect(picker()).toBe(opened);
    expect(
      within(opened).queryByRole("menuitem", { name: /Reviewer/u }),
    ).toBeNull();

    client.bots = 0;
    readBotsAgain(harness);
    await settled(harness);
    expect(picker()).toBe(opened);
    expect(await offeredBot()).toBeTruthy();
  });
});
