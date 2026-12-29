import {
  ACME,
  botCountOf,
  client,
  discord,
  discordCloud,
  failedTrip,
  finishPage,
  mountPage,
  opened,
  pickBot,
  rowSaying,
  standings,
} from "./environment-connectors-discord-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  createServer,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { discordPage } from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { chatMascot, savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import {
  choose,
  connectorsNamed,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";

describe("connecting Discord from the list", () => {
  it("adds the picked bot to the server that Discord's page ends in", async () => {
    const client = await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { server, trip } = discordPage.starts[0];
    expect(server).toBeNull();
    expect(trip).toMatchObject({
      botName: "Checkout Reviewer",
      serverId: null,
    });
    await finishPage(ACME);

    const row = await rowSaying("Connected · Acme HQ · 1 bot");
    expect(standingOf(row)).toBe("Connected · Acme HQ");
    expect(botCountOf(row)).toBe("1 bot");
    await userEvent.click(
      within(row).getByRole("button", { name: "More for Discord" }),
    );
    const openBot = await screen.findByRole("menuitem", {
      name: "Open Checkout Reviewer",
    });
    expect(openBot.classList.contains("truncate")).toBe(false);
    expect(
      await screen.findByRole("menuitem", { name: "Open in Discord" }),
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitForOffer(() =>
      expect(
        offeredBy(row).filter((action) => action !== "Open in Discord"),
      ).toEqual(["Add a bot", "Open Checkout Reviewer", "Disconnect for Acme"]),
    );
    expect(client.writes.map(({ op }) => op)).toEqual([
      "discord.add",
      "discord.add",
    ]);
    expect(client.writes[1].write).toMatchObject({
      serverId: null,
      waitingId: trip?.waitingId,
    });
  });

  it("shows only the connected server after a first trip expires with a known empty prior server list", async () => {
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { trip } = discordPage.starts[0];

    // This live trip knows there were no prior servers, so the newly read
    // server can satisfy it when Discord's page has expired.
    discord.join(ACME, 1, {});
    if (!trip) throw new Error("the Discord trip was not started");
    discordPage.attempt = {
      ...failedTrip({ discord: trip }),
      failure: {
        code: "connector_state_expired",
        reason: null,
        approvalUrl: null,
      },
    };
    act(() => discordPage.starts[0].onEnd("attempt_failed"));

    await rowSaying("Connected · Acme HQ · 1 bot");
    expect(standings()).toEqual(["Connected · Acme HQ"]);
    expect(botCountOf(connectorsNamed("Discord")[0])).toBe("1 bot");
  });

  it("keeps its own refusal when the same bot appears on a newly read server", async () => {
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { trip } = discordPage.starts[0];
    if (!trip) throw new Error("the Discord trip was not started");
    discord.join(ACME, 1, {});
    discordPage.attempt = {
      ...failedTrip({ discord: trip, ownReturn: true }),
      failure: {
        code: "connector_access_denied",
        reason: null,
        approvalUrl: null,
      },
    };
    act(() => discordPage.starts[0].onEnd("attempt_failed"));

    await rowSaying("Connected · Acme HQ · 1 bot");
    expect(standings()).toHaveLength(2);
    expect(offeredBy(connectorsNamed("Discord")[0])).toContain("Try again");
  });

  it.each(["restored", "Channels"])(
    "keeps a failure when an old server has the bot and prior servers are unknown (%s)",
    async (source) => {
      const requestedBot = discord.bots.find(
        ({ title }) => title === "Checkout Reviewer",
      );
      if (requestedBot === undefined)
        throw new Error("Discord has no bot to request");
      // Neither source records where this bot was answering before the trip.
      discord.join(ACME, 1, {});
      discordPage.attempt = {
        ...failedTrip(
          source === "restored"
            ? { bots: [requestedBot] }
            : {
                discord: {
                  bot: requestedBot,
                  botName: requestedBot.title,
                  serverId: null,
                  waitingId: "waiting",
                },
              },
        ),
        failure: {
          code: "connector_access_denied",
          reason: null,
          approvalUrl: null,
        },
      };

      await mountPage("editor");

      await rowSaying("Connected · Acme HQ · 1 bot");
      expect(standings()).toHaveLength(2);
      expect(offeredBy(connectorsNamed("Discord")[0])).toContain("Try again");
      expect(discordPage.starts).toEqual([]);
    },
  );

  it("keeps a Discord request for a different bot when another bot's first server connects", async () => {
    const bot = discord.bots.find(({ title }) => title === "Release Notes");
    if (!bot) throw new Error("missing Release Notes bot");
    // The connected server has Checkout Reviewer, while this trip asks for
    // Release Notes. A first server alone cannot satisfy the named request.
    discordPage.attempt = {
      ...failedTrip({
        discord: {
          bot,
          botName: bot.title,
          serverId: null,
          waitingId: "waiting",
          priorServers: new Map(),
        },
      }),
      state: { kind: "waiting", copied: false },
      failure: null,
    };
    discord.join(ACME, 1, {});
    await mountPage("editor");
    await rowSaying("Connected · Acme HQ · 1 bot");
    expect(standings()).toHaveLength(2);
    expect(offeredBy(connectorsNamed("Discord")[0])).toContain("Cancel");
  });

  it("stores the picture of a bot whose task is not open, then adds it", async () => {
    discord.join(ACME, 1, {});
    const appearance = {
      ...savedChatAppearance("chat-1", null),
      color: "#123456",
    };
    discord.bots = discord.bots.map((bot) =>
      bot.botChatId === "chat-1" ? { ...bot, appearance } : bot,
    );
    const pictures = createServer({});
    const gate = Promise.withResolvers<void>();
    pictures.state.pictureUpdateGate = gate.promise;
    const client = await mountPage("editor");
    client.pictures = pictures;

    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    await pickBot("Release Notes");

    await waitFor(() =>
      expect(opsOf(pictures, "picture.update")).toHaveLength(1),
    );
    expect(opsOf(pictures, "picture.stage")).toMatchObject([
      {
        upload: {
          taskId: "task-1",
          botOwnerKey: "owner-1",
          botChatId: "chat-1",
          pngBase64: encodeBase64(mascotPng(chatMascot("chat-1", appearance))),
          source: await botPictureSourceOf(appearance),
        },
      },
    ]);
    expect(client.writes).toEqual([]);
    act(() => gate.resolve());

    await rowSaying("Connected · Acme HQ · 2 bots");
    expect(client.writes.map(({ op }) => op)).toEqual(["discord.add"]);
  });

  it("is a tile again after a cancel, and leaves the wait to Discord's page", async () => {
    const client = await mountPage("editor");
    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));

    act(() => discordPage.starts[0].onEnd("cancelled"));

    await waitFor(() => expect(standings()).toEqual([]));
    expect(client.writes.map(({ op }) => op)).toEqual(["discord.add"]);
  });

  it("tries a failed trip again for the same bot and the same wait", async () => {
    const client = await mountPage("editor");
    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { trip } = discordPage.starts[0];
    discordPage.attempt = failedTrip({ discord: trip });
    act(() => discordPage.starts[0].onEnd("attempt_failed"));

    const row = connectorsNamed("Discord")[0];
    await waitFor(() =>
      expect(offeredBy(row)).toEqual(["Try again", "Dismiss"]),
    );
    choose(row, "Try again");

    await waitFor(() => expect(discordPage.starts).toHaveLength(2));
    expect(client.writes.map(({ write }) => write)).toEqual([
      expect.objectContaining({ botChatId: "chat-0", waitingId: null }),
      expect.objectContaining({
        botChatId: "chat-0",
        waitingId: trip?.waitingId,
      }),
    ]);
  });

  it("adds a bot to the server whose menu asked, without Discord's page", async () => {
    discord.join(ACME, 1, {});
    discord.join("Pixel Club", 1, {});
    const client = await mountPage("editor");

    choose(await rowSaying("Connected · Pixel Club · 1 bot"), "Add a bot");
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: /Checkout Reviewer/u }),
    ).toBeNull();
    await pickBot("Release Notes");

    await rowSaying("Connected · Pixel Club · 2 bots");
    const acme = connectorsNamed("Discord").find(
      (row) => standingOf(row) === "Connected · Acme HQ",
    );
    expect(acme).toBeDefined();
    expect(botCountOf(acme as HTMLElement)).toBe("1 bot");
    expect(discordPage.starts).toEqual([]);
    expect(client.writes).toHaveLength(1);
  });

  it("takes the result from the server of the add, not an older refusal", async () => {
    discord.join(ACME, 0, {
      bots: [
        {
          taskId: "task-1",
          botOwnerKey: "owner-1",
          botChatId: "chat-1",
          title: "Release Notes",
          id: "77777777-0000-4000-8000-000000000002",
          canEdit: true,
          state: "adding",
          name: "Release Notes",
          refusal: {
            kind: "name_taken",
            serverName: ACME,
            name: "Release Notes",
            suggestion: "Release Notes 2",
          },
        },
      ],
    });
    discord.join("Pixel Club", 0, {});
    await mountPage("editor");

    choose(await rowSaying("Connected · Pixel Club"), "Add a bot");
    await pickBot("Release Notes");

    const row = await rowSaying("Connected · Pixel Club · 1 bot");
    expect(offeredBy(row)).toContain("Open Release Notes");
    expect(standings()).toContain("Connected · Acme HQ");
  });

  it("says why Discord refused the bot, and opens that bot's channels", async () => {
    discord.join(ACME, 1, {});
    discord.refusal = "name_taken";
    await mountPage("editor");

    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    await pickBot("Release Notes");
    const row = await rowSaying("Acme HQ already has @Release Notes");
    choose(row, "Open Release Notes");

    await waitFor(() =>
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        botChatId: "chat-1",
        initialTab: "channels",
      }),
    );
  });
});

describe("Discord while its servers aren't read", () => {
  it("says that they couldn't be loaded, and Retry reads them again", async () => {
    discord.join(ACME, 2, {});
    discord.fail("discord.servers");
    await mountPage("editor");

    const row = await rowSaying("Couldn't load Discord.");
    expect(offeredBy(row)).toEqual(["Retry"]);
    const answer = client.hold("discord.servers");
    expect(within(row).queryByTestId("discord-retry-reading")).toBeNull();
    choose(row, "Retry");
    await waitFor(() =>
      expect(
        within(row)
          .getByRole("button", { name: /Retry/ })
          .hasAttribute("disabled"),
      ).toBe(true),
    );
    within(row).getByTestId("discord-retry-reading");
    discord.fail(null);
    answer();

    await rowSaying("Connected · Acme HQ · 2 bots");
  });

  it("is no tile where a server is connected, and then that server's row", async () => {
    discord.join(ACME, 2, {});
    const installKey = "11111111-1111-4111-8111-111111111111";
    discordCloud.summary = {
      events: {
        status: "connected",
        installs: [
          {
            id: installKey,
            environmentId: "env-a",
            provider: "discord",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: "connected",
            statusReason: null,
          },
        ],
      },
      actionSnapshot: {
        tools: null,
        install: {
          installKey,
          ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
          credentialRevision: 7,
        },
      },
    };
    const answer = client.hold("discord.servers");
    await mountPage("editor");

    expect(connectorsNamed("Discord")).toEqual([]);
    answer();

    await rowSaying("Connected · Acme HQ · 2 bots");
  });

  it("asks which bot as soon as they are, after an earlier press", async () => {
    const answer = client.hold("discord.servers");
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    const dialog = await opened("Which bot should be in Discord?");
    within(dialog).getByText("Loading bots");
    answer();

    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
  });
});

describe("a server whose bots answer as Traycer", () => {
  it("opens that server's page for no bot", async () => {
    discord.join(ACME, 2, { answersAsTraycer: true });
    const client = await mountPage("editor");

    choose(
      await rowSaying("Bots answer as Traycer in Acme HQ"),
      "Fix in Discord",
    );

    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    expect(discordPage.starts[0]).toMatchObject({
      server: {
        install: { installKey: "66666666-0000-4000-8000-000000000001" },
      },
      trip: null,
    });
    expect(client.writes).toEqual([]);
  });
});

describe("a trip that was open when Settings closed", () => {
  it("is in its server's row, not in one of its own", async () => {
    discord.join(ACME, 2, { answersAsTraycer: true });
    discordPage.attempt = failedTrip({
      discordInstall: "66666666-0000-4000-8000-000000000001",
    });
    await mountPage("editor");

    await waitFor(() => expect(standings()).toHaveLength(1));
    expect(offeredBy(connectorsNamed("Discord")[0])).toEqual([
      "Try again",
      "Dismiss",
    ]);
  });
});
