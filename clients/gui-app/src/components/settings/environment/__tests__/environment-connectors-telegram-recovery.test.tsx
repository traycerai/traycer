import {
  ADD,
  BUILD,
  OTHER,
  RELEASE,
  SCAN,
  UNFINISHED,
  addButton,
  codeDrawn,
  mountPage,
  openPage,
  pickFrom,
  pressCancel,
  telegramLine,
  telegramServer,
  telegramTile,
} from "./environment-connectors-telegram-test-support";

import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, screen, waitFor, within } from "@testing-library/react";

import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";

import { telegramConnected } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import {
  defaultSlackDisconnectedService,
  searchDrawn,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  connectorsNamed,
  isTile,
  listedConnectors,
} from "./connector-list-test-support";

describe("Telegram in the list of connectors", () => {
  it.each([
    { others: "no other bot is there", connected: [], line: null },
    {
      others: "another bot is there",
      connected: [RELEASE],
      line: "Connected",
    },
  ])(
    "ends a cancelled setup for good where $others",
    async ({ connected, line }) => {
      const server = telegramServer();
      for (const bot of connected)
        server.states.set(bot.botChatId, telegramConnected({}));
      const page = await openPage(server, "editor");
      await pickFrom(
        line === null ? telegramTile() : await addButton("1 bot"),
        /Build bot/u,
      );
      await codeDrawn();
      await page.reread("telegram-bots");
      const expectEnded = (): void => {
        if (line === null)
          expect(isTile(connectorNamed("Telegram"))).toBe(true);
        else expect(telegramLine()).toBe(line);
      };

      await pressCancel();

      await waitFor(() => {
        expectEnded();
        expect(server.sent("telegram.cancel")).toHaveLength(1);
      });
      server.staleWaiting = [BUILD];
      await page.reread("telegram-bots");
      await settled(page.harness);
      expectEnded();
      expect(server.sent("telegram.claim")).toHaveLength(1);
    },
  );

  it("ignores setups started elsewhere and keeps its count and Add a bot", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, OTHER);
    const page = await openPage(server, "editor");

    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("telegram.get")).toEqual([]);

    server.states.set(RELEASE.botChatId, telegramConnected({}));
    await page.reread("telegram-bots");
    await settled(page.harness);

    expect(telegramLine()).toBe("Connected");
    expect(await addButton("1 bot")).toBeTruthy();
    expect(server.sent("telegram.get")).toEqual([]);
  });

  it("waits for a fresh read after this window cached none, instead of acting on the remembered answer", async () => {
    const server = telegramServer();
    server.lockedChats.add(BUILD.botChatId);
    const page = await openPage(server, "editor");

    // First pick reads none with canEdit: false, dropping the row and caching none for 5 minutes.
    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);

    // The bot becomes editable and unfinished elsewhere; picking it must not drop the row or claim.
    server.lockedChats.clear();
    server.states.set(BUILD.botChatId, UNFINISHED);
    await pickFrom(telegramTile(), /Build bot/u);
    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);

    // Dismissing returns to none in cache; if it becomes unfinished again elsewhere, picking still shows Finish.
    await setupConnectorUser().click(
      within(connectorNamed("Telegram")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await waitFor(() => {
      expect(isTile(connectorNamed("Telegram"))).toBe(true);
      expect(server.sent("telegram.dismiss")).toHaveLength(1);
    });
    await settled(page.harness);
    server.states.set(BUILD.botChatId, UNFINISHED);
    await pickFrom(telegramTile(), /Build bot/u);
    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("opens a code when a bot removed elsewhere is picked again", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    await page.reread("telegram");
    await waitFor(() => expect(telegramLine()).toBe("Connected"));

    server.states.delete(BUILD.botChatId);
    await page.reread("telegram-bots");
    await settled(page.harness);
    const claims = server.sent("telegram.claim").length;

    await pickFrom(telegramTile(), /Build bot/u);
    expect(await codeDrawn()).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toHaveLength(claims + 1);
  });

  it("keeps the row to try again when Cancel fails, and waits until Cancel settles", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();

    server.cancelFails = true;
    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await settled(page.harness);
    await page.reread("telegram-bots");
    await settled(page.harness);

    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");

    const gate = Promise.withResolvers<undefined>();
    server.cancelFails = false;
    server.cancelGate = gate.promise;
    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(2));
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));
  });

  it("holds the row until a cancelled claim ends its setup, so the next pick keeps its new code", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;

    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(server.sent("telegram.claim")).toHaveLength(1));
    await pressCancel();
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    server.claimGate = null;
    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));

    await pickFrom(telegramTile(), /Build bot/u);
    expect(await codeDrawn()).toBeTruthy();
    await page.reread("telegram");
    await settled(page.harness);
    expect(screen.queryByRole("img", { name: SCAN })).not.toBeNull();
  });

  it("says a Cancel pressed before the code failed, and keeps the row to try again", async () => {
    const server = telegramServer();
    await openPage(server, "editor");
    const failed = vi.spyOn(toast, "error");
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;
    server.cancelFails = true;

    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(server.sent("telegram.claim")).toHaveLength(1));
    await pressCancel();
    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith("Couldn’t cancel. Try again."),
    );
    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");

    server.cancelFails = false;
    await pressCancel();
    await waitFor(() => {
      expect(isTile(connectorNamed("Telegram"))).toBe(true);
      expect(server.sent("telegram.cancel")).toHaveLength(2);
    });
    failed.mockRestore();
  });

  it("reads the Telegram list again when the person comes back to the window", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    const initialReads = server.sent("bots.telegram").length;
    server.states.set(BUILD.botChatId, telegramConnected({}));

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await settled(page.harness);

    expect(server.sent("bots.telegram").length).toBeGreaterThan(initialReads);
    expect(telegramLine()).toBe("Connected");
  });

  it("ignores a press while the list is held, without opening the picker once released", async () => {
    const server = telegramServer();
    const page = mountPage(server, "editor");
    page.harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          defaultSlackDisconnectedService(),
          {
            catalogueId: "hugging-face",
            tools: { status: "disconnected", serverId: null },
            events: null,
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    await searchDrawn(page.harness);
    await settled(page.harness);

    const hold = Promise.withResolvers<undefined>();
    const reached = Promise.withResolvers<undefined>();
    page.harness.cloudResponses.set(`POST ${MCP_SERVERS_PATH}`, async () => {
      reached.resolve(undefined);
      await hold.promise;
      return { status: 503, text: "{}" };
    });

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Connect Hugging Face" }),
    );
    await reached.promise;
    // Adding Hugging Face opened the other part.
    await setupConnectorUser().click(
      await screen.findByRole("tab", { name: ADD }),
    );
    await waitFor(() =>
      expect(telegramTile().getAttribute("aria-disabled")).toBe("true"),
    );

    await setupConnectorUser().click(telegramTile());
    expect(
      screen.queryByRole("dialog", {
        name: "Which bot should be in Telegram?",
      }),
    ).toBeNull();

    await act(async () => {
      hold.resolve(undefined);
      await hold.promise;
    });
    await waitFor(() =>
      expect(telegramTile().getAttribute("aria-disabled")).toBeNull(),
    );
    await settled(page.harness);
    expect(
      screen.queryByRole("dialog", {
        name: "Which bot should be in Telegram?",
      }),
    ).toBeNull();
    expect(server.sent("bots.list")).toEqual([]);
  });

  it("opens a sheet on a phone to pick a bot", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 390,
    });
    const server = telegramServer();
    await openPage(server, "editor");

    await setupConnectorUser().click(telegramTile());
    const sheet = await screen.findByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    await setupConnectorUser().click(
      await within(sheet).findByRole("button", { name: /Build bot/u }),
    );

    expect(await codeDrawn()).toBeTruthy();
  });

  async function pickUnreadable() {
    const server = telegramServer();
    server.unreadableChats.add(BUILD.botChatId);
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(telegramLine()).toBe("Couldn't load Telegram."));
    return { server, page };
  }

  it("goes on to the code when a bot that couldn't be read is tried again", async () => {
    const { server } = await pickUnreadable();
    expect(
      within(connectorNamed("Telegram")).getByRole("button", {
        name: "Cancel",
      }),
    ).toBeTruthy();
    expect(server.sent("telegram.claim")).toEqual([]);

    server.unreadableChats.clear();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Try again" }),
    );

    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });

  it("gives up on a bot that couldn't be read on Cancel", async () => {
    const { server } = await pickUnreadable();

    await pressCancel();

    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("asks to finish a bot that was made already, claims nothing, and keeps the row if Dismiss fails", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, UNFINISHED);
    const page = await openPage(server, "editor");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);
    expect(screen.queryByText(SCAN)).toBeNull();

    server.dismissFails = true;
    await setupConnectorUser().click(
      within(connectorNamed("Telegram")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await settled(page.harness);
    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
  });

  it("is left out on a server that has no Telegram for bots", async () => {
    const server = telegramServer();
    server.listFailure = "not_found";
    await openPage(server, "editor");

    expect(server.sent("bots.telegram")).toHaveLength(1);
    expect(connectorsNamed("Telegram")).toEqual([]);
    const { rows, tiles } = listedConnectors();
    expect(rows).toEqual([]);
    expect(tiles).toContain("Slack");
  });

  it("stays a tile where its bots can't be counted, and asks again on Retry", async () => {
    const server = telegramServer();
    server.listFailure = "unavailable";
    await openPage(server, "editor");

    await setupConnectorUser().click(telegramTile());

    expect(await screen.findByText("Couldn't load bots.")).toBeTruthy();
    const asked = server.sent("bots.telegram").length;
    server.listFailure = null;
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Retry" }),
    );

    expect(
      await screen.findByRole("button", { name: /Release bot/u }),
    ).toBeTruthy();
    expect(server.sent("bots.telegram")).toHaveLength(asked + 1);
  });

  it("lets a person who may not change connectors add their bot", async () => {
    const server = telegramServer();
    await openPage(server, "viewer");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });
});
