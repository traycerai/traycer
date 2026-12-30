import {
  ADD,
  BOTS,
  BUILD,
  DOCS,
  RELEASE,
  SCAN,
  YOURS,
  addButton,
  codeDrawn,
  keyOf,
  mountPage,
  openPage,
  partTab,
  pickFrom,
  pickNames,
  pressCancel,
  telegramLine,
  telegramServer,
  telegramTile,
  watchForTile,
} from "./environment-connectors-telegram-test-support";
import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { describe, expect, it } from "vitest";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import {
  STAMP,
  telegramConnected,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  openBotSettings,
  setBotSettingsAside,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { requestBotChoice } from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

import {
  defaultSlackDisconnectedService,
  sentryServiceRow,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  connectorsNamed,
  isTile,
  listedConnectors,
} from "./connector-list-test-support";

describe("Telegram in the list of connectors", () => {
  it("opens a Telegram-labeled task chooser when there are no editable bots", async () => {
    const server = telegramServer();
    server.editableBots = [];
    await openPage(server, "editor");

    await setupConnectorUser().click(telegramTile());

    const chooser = await screen.findByRole("dialog", {
      name: "New bot for Telegram",
    });
    expect(within(chooser).getByText("Choose a task")).toBeTruthy();
  });

  it("is a tile that asks which bot, and only then reads the bots", async () => {
    const server = telegramServer();
    await openPage(server, "editor");
    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("bots.list")).toEqual([]);

    await setupConnectorUser().click(telegramTile());

    const dialog = screen.getByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    expect(
      await within(dialog).findByRole("button", { name: /Release bot/u }),
    ).toBeTruthy();
    expect(pickNames(dialog)).toEqual([
      "New bot",
      "Build botCheckout",
      "Release botReleases",
      "Docs botHandbook",
    ]);
    expect(server.sent("bots.list")).toHaveLength(1);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("takes a picked bot from its code to the count without becoming a tile", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    const search = screen.getByRole<HTMLInputElement>("searchbox");
    fireEvent.change(search, { target: { value: "telegram" } });

    await pickFrom(telegramTile(), /Build bot/u);

    expect(search.value).toBe("");
    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");
    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
    const tileDrawn = watchForTile();

    // Create was pressed in Telegram, and the list is slow to count the bot.
    const gate = Promise.withResolvers<undefined>();
    server.listGate = gate.promise;
    server.states.set(BUILD.botChatId, telegramConnected({}));
    const listReads = server.sent("bots.telegram").length;
    await page.reread("telegram");
    await waitFor(() =>
      expect(server.sent("bots.telegram").length).toBeGreaterThan(listReads),
    );
    await waitFor(() => expect(screen.queryByText(SCAN)).toBeNull());
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(telegramLine()).toBe("Connected"));
    expect(await addButton("1 bot")).toBeTruthy();
    expect(tileDrawn()).toBe(false);
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });

  it("waits for Telegram's count before it opens on the connectors there are", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    const gate = Promise.withResolvers<undefined>();
    server.listGate = gate.promise;
    const { harness } = mountPage(server, "editor");
    await waitFor(() => {
      expect(connectorsNamed("Slack")).toHaveLength(1);
      expect(server.sent("bots.telegram")).toHaveLength(1);
      expect(harness.queryClient.isFetching()).toBe(1);
    });

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await settled(harness);

    expect(await screen.findByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(partTab(YOURS, true)).toBeTruthy();
  });

  it("opens the connectors there are for a picked bot, and goes back to Telegram's tile on Cancel", async () => {
    const server = telegramServer();
    server.services = [
      defaultSlackDisconnectedService(),
      sentryServiceRow({
        status: "connected",
        statusReason: null,
        approval: null,
        tools: null,
      }),
    ];
    const page = await openPage(server, "editor");
    await setupConnectorUser().click(partTab(ADD, false));

    await pickFrom(telegramTile(), /Build bot/u);

    await codeDrawn();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Close Telegram" }),
    );
    expect(partTab(YOURS, true)).toBeTruthy();
    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");

    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await settled(page.harness);

    await waitFor(() => expect(partTab(ADD, true)).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(telegramTile()));
  });

  it("keeps the bot's row after Cancel until a link still being made has ended", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Copy link" }),
    );

    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await waitFor(() => {
      // The link, and the wait for it to end.
      expect(page.harness.queryClient.isMutating()).toBe(2);
      expect(page.harness.queryClient.isFetching()).toBe(0);
    });
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(2));
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));
  });

  it("asks for a picked bot's code only once a link cancelled in its own window has ended", async () => {
    const server = telegramServer();
    const { harness } = await openPage(server, "editor");
    const Router = withRouter(harness);
    const ownWindow = renderHook(
      () =>
        useBotTelegram({
          bot: keyOf(BUILD),
          offered: true,
          canEdit: true,
          listedLook: undefined,
        }),
      {
        wrapper: ({ children }) => (
          <Router>
            <BotConnectorSettingsClientContext value={server.client}>
              {children}
            </BotConnectorSettingsClientContext>
          </Router>
        ),
      },
    );
    await waitFor(() => expect(ownWindow.result.current.canEdit).toBe(true));
    await act(async () => {
      await ownWindow.result.current.openCode();
    });
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;
    act(() => {
      ownWindow.result.current.plainLink().catch(() => undefined);
    });
    act(() => ownWindow.result.current.cancel());
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    ownWindow.unmount();

    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(server.sent("telegram.claim")).toHaveLength(2);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(3);
    expect(server.sent("telegram.cancel")).toHaveLength(2);
  });

  it("asks for no code while a search hides a setup that waits, nor once the search is cleared", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Close Telegram" }),
    );
    expect(screen.queryByText(SCAN)).toBeNull();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "slack" },
    });
    await settled(page.harness);

    expect(listedConnectors()).toEqual({ rows: [], tiles: ["Slack"] });
    expect(screen.queryByText(SCAN)).toBeNull();

    await userEvent.clear(screen.getByRole("searchbox"));
    await settled(page.harness);

    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");
    expect(server.sent("telegram.claim")).toHaveLength(1);
    expect(screen.queryByText(SCAN)).toBeNull();
  });

  it("sends the listed look's picture of a picked bot, whose task isn't open, before it asks for the code", async () => {
    const appearance = {
      ...savedChatAppearance(BUILD.botChatId, null),
      color: "#123456",
    };
    const server = telegramServer();
    server.editableBots = [{ ...BUILD, appearance }];
    await openPage(server, "editor");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await codeDrawn()).toBeTruthy();
    expect(
      server.requests
        .map((request) => request.op)
        .filter((op) => op.startsWith("picture.") || op === "telegram.claim"),
    ).toEqual([
      "picture.get",
      "picture.stage",
      "picture.update",
      "telegram.claim",
    ]);
    expect(server.sent("picture.stage")).toMatchObject([
      {
        upload: {
          ...keyOf(BUILD),
          source: await botPictureSourceOf(appearance),
        },
      },
    ]);
  });

  it("lists its bots by name, and opens one on its Channels", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.states.set(RELEASE.botChatId, telegramConnected({}));
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    expect(telegramLine()).toBe("Connected");
    expect(server.sent("bots.list")).toEqual([]);

    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "2 bots" }),
    );

    await within(row).findByText("Build bot");
    expect(within(row).getByText("Release bot")).toBeTruthy();
    expect(within(row).queryByText("Docs bot")).toBeNull();
    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "Edit Release bot" }),
    );
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: RELEASE.taskId,
      botChatId: RELEASE.botChatId,
      initialTab: "channels",
    });
  });

  it("says when each was last active and filters by it", async () => {
    const server = telegramServer();
    for (const bot of BOTS)
      server.states.set(bot.botChatId, telegramConnected({}));
    server.activity.set(BUILD.botChatId, { lastAt: STAMP, addedAt: null });
    server.activity.set(RELEASE.botChatId, {
      lastAt: null,
      addedAt: new Date().toISOString(),
    });
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    await addButton("3 bots");

    await within(row).findByText(/^Active .+ ago$/u);
    expect(within(row).getAllByText("Never active")).toHaveLength(1);
    expect(within(row).getByText("Docs bot")).toBeTruthy();
    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "Filter" }),
    );
    await setupConnectorUser().click(screen.getByText("Over 2 days ago"));
    expect(within(row).getByText("Build bot")).toBeTruthy();
    expect(within(row).queryByText("Release bot")).toBeNull();
    expect(within(row).queryByText("Docs bot")).toBeNull();
  });

  it("reads the times again when a bot comes back, not when one leaves or the list is read", async () => {
    const server = telegramServer();
    for (const bot of [BUILD, RELEASE]) {
      server.states.set(bot.botChatId, telegramConnected({}));
      server.activity.set(bot.botChatId, { lastAt: null, addedAt: null });
    }
    const page = await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    const reads = () =>
      server.requests.filter(
        (request) => request.op === "bots.telegram" && request.activity,
      ).length;
    await addButton("2 bots");
    await waitFor(() =>
      expect(within(row).getAllByText("Never active")).toHaveLength(2),
    );
    await page.reread("telegram-bots");
    expect(reads()).toBe(1);

    server.states.delete(BUILD.botChatId);
    await page.reread("telegram-bots");
    await waitFor(() =>
      expect(within(row).getAllByText("Never active")).toHaveLength(1),
    );
    expect(reads()).toBe(1);
    server.activity.set(BUILD.botChatId, { lastAt: STAMP, addedAt: null });
    server.states.set(BUILD.botChatId, telegramConnected({}));
    await page.reread("telegram-bots");

    await within(row).findByText(/^Active .+ ago$/u);
    expect(within(row).getAllByText("Never active")).toHaveLength(1);
    expect(reads()).toBe(2);
  });

  it("doesn't take the times of a read from before the row was closed", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.activity.set(BUILD.botChatId, { lastAt: null, addedAt: null });
    const before = Promise.withResolvers<void>();
    server.activityGate = before.promise;
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    const timedReads = () =>
      server.requests.filter(
        (request) => request.op === "bots.telegram" && request.activity,
      );
    await addButton("1 bot");
    await waitFor(() => expect(timedReads()).toHaveLength(1));
    await addButton("1 bot");

    server.activityGate = null;
    server.activity.set(BUILD.botChatId, { lastAt: STAMP, addedAt: null });
    await addButton("1 bot");
    await within(row).findByText(/^Active .+ ago$/u);
    await act(async () => {
      before.resolve();
      await before.promise;
    });

    expect(within(row).queryByText("Never active")).toBeNull();
    expect(timedReads()).toHaveLength(2);
  });

  it("drops the times when they can't be read again", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.activity.set(BUILD.botChatId, { lastAt: null, addedAt: null });
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    await addButton("1 bot");
    await within(row).findByText("Never active");

    server.activityFails = true;
    fireEvent.focus(window);

    await waitFor(() =>
      expect(within(row).queryByText("Never active")).toBeNull(),
    );
    expect(within(row).getByText("Build bot")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Filter" })).toBeNull();
  });

  it("shows no times and no filter with a server that doesn't know them", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    await addButton("1 bot");

    await within(row).findByText("Build bot");
    await waitFor(() =>
      expect(server.sent("bots.telegram")).toContainEqual(
        expect.objectContaining({ activity: true }),
      ),
    );
    expect(within(row).queryByText(/active/iu)).toBeNull();
    expect(within(row).queryByRole("button", { name: "Filter" })).toBeNull();
  });

  it("offers only the bots that aren't there, and counts the ones this person can't edit", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.states.set(RELEASE.botChatId, telegramConnected({}));
    server.editableBots = [BUILD, DOCS];
    await openPage(server, "editor");

    const add = await addButton("2 bots");
    const row = connectorNamed("Telegram");
    expect(await within(row).findByText("1 bot you can't edit")).toBeTruthy();
    await setupConnectorUser().click(add);

    const dialog = screen.getByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    await within(dialog).findByRole("button", { name: /Docs bot/u });
    expect(pickNames(dialog)).toEqual(["New bot", "Docs botHandbook"]);
  });

  it("asks a new bot to add itself where every bot is there already", async () => {
    const server = telegramServer();
    for (const bot of BOTS)
      server.states.set(bot.botChatId, telegramConnected({}));
    await openPage(server, "editor");
    await setupConnectorUser().click(await addButton("3 bots"));
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Ship the release" }),
    );

    expect(
      (
        await screen.findByRole<HTMLTextAreaElement>("textbox", {
          name: "First message",
        })
      ).value,
    ).toBe("Add yourself to Telegram.");
  });

  it("opens the choice of a bot by itself where a link asks for it, also while a bot's window is aside", async () => {
    await openPage(telegramServer(), "editor");

    act(() => {
      openBotSettings(RELEASE.taskId, RELEASE.botChatId, null, null);
      const { target } = useBotSettingsDialogStore.getState();
      if (target === null) throw new Error("No bot's window is open");
      setBotSettingsAside(target.opening, true);
      requestBotChoice({
        environmentId: "env-a",
        catalogueId: "telegram",
        addToBot: true,
        act: useSettingsEnvironmentPickStore.getState().acts,
      });
    });

    const dialog = await screen.findByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    expect(
      await within(dialog).findByRole("button", { name: /Build bot/u }),
    ).toBeTruthy();
  });
});
