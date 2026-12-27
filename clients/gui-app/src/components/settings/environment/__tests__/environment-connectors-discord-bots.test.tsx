import {
  ACME,
  ADMIN_MESSAGE,
  client,
  discord,
  finishPage,
  mountPage,
  newTask,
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
import type { DiscordBot } from "@traycer/protocol/environment/connector-discord-bots";
import { ConnectorListDiscord } from "@/__tests__/browser/connector-list-discord";
import {
  createServer,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { discordPage } from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import { chatMascot, savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import {
  choose,
  connectorsNamed,
  offeredBy,
  rowButton,
} from "./connector-list-test-support";

const WAITING = "Checkout Reviewer · Waiting for a server admin";

function isTinted(row: HTMLElement): boolean {
  return row.classList.contains("connector-row-connected");
}

describe("the bots to add to Discord", () => {
  it.each([null, ACME])(
    "opens a fresh Discord wish from New bot for server %s",
    async (serverName) => {
      if (serverName !== null) discord.join(serverName, 0, {});
      await mountPage("editor");

      if (serverName === null) {
        choose(connectorsNamed("Discord")[0], "Connect");
      } else {
        choose(await rowSaying(`Connected · ${serverName}`), "Add a bot");
      }
      const dialog = await opened("Which bot should be in Discord?");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "New bot" }),
      );

      expect(newTask.start).toHaveBeenCalledExactlyOnceWith({
        replace: false,
        text:
          serverName === null
            ? "Add yourself to Discord."
            : `Add yourself to Discord, in ${serverName}.`,
      });
      expect(client.writes).toEqual([]);
    },
  );

  it("can be read again where that failed, from the question itself", async () => {
    discord.fail("bots.list");
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    const dialog = await opened("Which bot should be in Discord?");
    await within(dialog).findByText("Couldn't load bots.");
    discord.fail(null);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Retry" }),
    );

    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
  });

  const ONE = "Connected · Acme HQ · 1 bot";

  /** Presses `answer` in the question that the row's "⋯" asks. */
  async function answerFromMenu(answer: string): Promise<void> {
    await mountPage("editor");
    choose(await rowSaying(ONE), "Add a bot");
    const dialog = await opened("Which bot should be in Discord?");
    await userEvent.click(
      await within(dialog).findByRole("button", {
        name: new RegExp("^" + answer, "u"),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  it.each([
    ["Cancel", "Cancel", null, ONE],
    ["a bot", "Release Notes", null, "Connected · Acme HQ · 2 bots"],
    [
      "a bot whose name is taken",
      "Release Notes",
      "name_taken" as const,
      "Acme HQ already has @Release Notes",
    ],
  ])("give focus back to Add a bot after %s", async (_, answer, no, line) => {
    discord.join(ACME, 1, {});
    discord.refusal = no;
    await answerFromMenu(answer);

    const row = await rowSaying(line);
    const addBot = within(row).getByRole("button", { name: "Add a bot" });
    await waitFor(() => expect(document.activeElement).toBe(addBot));
  });

  it("returns to Add a bot when Discord refuses the name after the picker closes", async () => {
    discord.join(ACME, 1, {});
    discord.join("Pixel Club", 1, {});
    discord.refusal = "name_taken";
    const user = userEvent.setup();
    const client = await mountPage("editor");
    const release = client.hold("discord.add");
    const row = await rowSaying(ONE);
    const other = await rowSaying("Connected · Pixel Club · 1 bot");
    const addBot = (server: HTMLElement): HTMLElement =>
      within(server).getByRole("button", { name: "Add a bot" });
    addBot(row).focus();
    await user.keyboard("{Enter}");
    const dialog = await opened("Which bot should be in Discord?");
    const bot = await within(dialog).findByRole("button", {
      name: /^Release Notes/u,
    });
    bot.focus();

    // The dialog leaves the DOM before it gives focus back to the row.
    const returned = Promise.withResolvers<void>();
    row.addEventListener("focusin", () => returned.resolve(), { once: true });
    await user.keyboard("{Enter}");
    await returned.promise;
    expect(addBot(row).getAttribute("aria-busy")).toBe("true");
    expect(addBot(other).getAttribute("aria-busy")).toBeNull();

    // A second Enter while Discord is answering cannot reopen the picker.
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    release();

    const refused = await rowSaying("Acme HQ already has @Release Notes");
    expect(addBot(refused).getAttribute("aria-busy")).toBeNull();
    expect(document.activeElement).toBe(addBot(refused));
  });

  it("leave focus in the row when the add fails", async () => {
    discord.join(ACME, 1, {});
    discord.fail("discord.add");
    await answerFromMenu("Release Notes");

    const row = await rowSaying("Couldn't add it. Try again.");
    await waitFor(() =>
      expect(row.contains(document.activeElement)).toBe(true),
    );
  });
});

describe("the green of a server's row", () => {
  it.each([
    ["shows a bot that went in", null, "Connected · Acme HQ · 2 bots", true],
    [
      "is left out for a bot that Discord refused",
      "refused",
      "Acme HQ already has @Release Notes",
      false,
    ],
    [
      "is left out for an add that failed",
      "failed",
      "Couldn't add it. Try again.",
      false,
    ],
  ])("%s", async (_, end, line, tinted) => {
    discord.join(ACME, 1, {});
    if (end === "refused") discord.refusal = "name_taken";
    if (end === "failed") discord.fail("discord.add");
    await mountPage("editor");
    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    await pickBot("Release Notes");

    expect(isTinted(await rowSaying(line))).toBe(tinted);
  });
});

describe("a server that Traycer was removed from", () => {
  it("gets every bot back that it had, after one trip to its own page", async () => {
    discord.join(ACME, 3, {});
    discord.lose(ACME);
    const client = await mountPage("editor");

    choose(await rowSaying("Removed from Acme HQ"), "Add again");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    expect(discordPage.starts[0].server).toMatchObject({
      state: "removed",
      install: { installKey: "66666666-0000-4000-8000-000000000001" },
    });
    await finishPage(ACME);

    await rowSaying("Connected · Acme HQ · 3 bots");
    expect(discordPage.starts).toHaveLength(1);
    expect(
      client.writes.map(({ write }) =>
        "botChatId" in write ? write.botChatId : null,
      ),
    ).toEqual(["chat-0", "chat-0", "chat-1", "chat-2"]);
  });

  it("stores each bot's picture before its add, for bots whose tasks are not open", async () => {
    const lost = ["#123456", "#654321"].map((color, index): DiscordBot => {
      const bot = discord.bots[index];
      return {
        ...bot,
        id: `77777777-0000-4000-8000-00000000000${String(index + 1)}`,
        canEdit: true,
        state: "live",
        name: bot.title,
        refusal: null,
        appearance: { ...savedChatAppearance(bot.botChatId, null), color },
      };
    });
    discord.join(ACME, 2, { bots: lost });
    discord.lose(ACME);
    const uploads = await Promise.all(
      lost.map(async ({ taskId, botOwnerKey, botChatId, appearance }) => ({
        upload: {
          taskId,
          botOwnerKey,
          botChatId,
          pngBase64: encodeBase64(
            mascotPng(chatMascot(botChatId, appearance ?? null)),
          ),
          source: await botPictureSourceOf(appearance ?? null),
        },
      })),
    );
    const pictures = createServer({});
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    pictures.state.pictureUpdateGate = first.promise;
    const client = await mountPage("editor");
    client.pictures = pictures;
    const added = () =>
      client.writes.map(({ write }) =>
        "botChatId" in write ? write.botChatId : null,
      );

    choose(await rowSaying("Removed from Acme HQ"), "Add again");

    await waitFor(() =>
      expect(opsOf(pictures, "picture.update")).toHaveLength(1),
    );
    expect(opsOf(pictures, "picture.stage")).toMatchObject([uploads[0]]);
    expect(added()).toEqual([]);
    pictures.state.pictureUpdateGate = second.promise;
    act(() => first.resolve());
    await finishPage(ACME);

    await waitFor(() =>
      expect(opsOf(pictures, "picture.update")).toHaveLength(2),
    );
    expect(opsOf(pictures, "picture.stage")).toMatchObject(uploads);
    expect(added()).toEqual(["chat-0", "chat-0"]);
    act(() => second.resolve());

    await rowSaying("Connected · Acme HQ · 2 bots");
    expect(added()).toEqual(["chat-0", "chat-0", "chat-1"]);
  });
});

describe("a server that goes while its bot is being picked", () => {
  it("takes the question with it, and adds no bot to another", async () => {
    discord.join(ACME, 1, {});
    const sent = await mountPage("editor");
    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    const dialog = await opened("Which bot should be in Discord?");

    discord.forget(ACME);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(sent.writes).toEqual([]);
  });
});

describe("the browser fixture's Discord", () => {
  const listed = {
    op: "bots.list",
    query: { environmentId: "env-a" },
  } as const;

  it("takes a removed bot out of its server, which the row then counts", async () => {
    discord.join(ACME, 2, {});
    await mountPage("editor");
    await rowSaying("Connected · Acme HQ · 2 bots");
    const { taskId, botOwnerKey, botChatId } = discord.bots[0];

    discord.answer(
      {
        op: "discord.remove",
        write: {
          taskId,
          botOwnerKey,
          botChatId,
          id: "77777777-0000-4000-8000-000000000001",
        },
      },
      "env-a",
    );
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    const row = await rowSaying("Connected · Acme HQ · 1 bot");
    choose(row, "Add a bot");
    await pickBot(discord.bots[0].title);
  });

  it("leaves the list of bots to a server without Discord's", () => {
    const without = new ConnectorListDiscord();

    expect(without.answer(listed, "env-a")).toBeNull();
    expect(discord.answer(listed, "env-a")).toMatchObject({ kind: "ok" });
  });
});

describe("a bot that waits for a server's admin", () => {
  it("has the message for the admin to copy", async () => {
    const user = userEvent.setup();
    discord.waitForAdmin();
    await mountPage("editor");

    const row = await rowSaying(WAITING);
    await waitFor(() =>
      expect(offeredBy(row)).toEqual(["Copy message", "Cancel"]),
    );
    await waitFor(() =>
      expect(rowButton(row, "Copy message")?.hasAttribute("disabled")).toBe(
        false,
      ),
    );
    await user.click(within(row).getByRole("button", { name: "Copy message" }));

    expect(await navigator.clipboard.readText()).toBe(ADMIN_MESSAGE);
  });

  it("leaves the list on ✕", async () => {
    discord.waitForAdmin();
    const client = await mountPage("editor");

    choose(await rowSaying(WAITING), "Cancel");

    await waitFor(() => expect(standings()).toEqual([]));
    expect(client.writes.map(({ op }) => op)).toEqual(["discord.remove"]);
  });

  it("names its bot, which tells two of them apart, also where ✕ failed", async () => {
    discord.waitForAdmin();
    discord.waitForAdmin();
    await mountPage("editor");

    const row = await rowSaying(WAITING);
    expect(standings()).toContain("Release Notes · Waiting for a server admin");
    discord.fail("discord.remove");
    choose(row, "Cancel");

    await rowSaying("Checkout Reviewer · Couldn't cancel. Try again.");
  });
});
