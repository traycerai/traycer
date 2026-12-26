import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  TelegramChoice,
  TelegramTicketResponse,
} from "@traycer/protocol/environment/connector-telegram";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  TELEGRAM_ATTACH_LINK,
  createServer,
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { TelegramTicketDialog } from "@/components/task-bots/bot-channels/telegram-ticket-dialog";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";

const TICKET = "ticket_0123456789-abcdef";
const TITLE = "Connect @my_triage_bot";
const EXPIRED = "Telegram request expired";

const REVIEWER: TelegramChoice = {
  bot: { taskId: "task-1", botOwnerKey: "owner-1", botChatId: "chat-1" },
  botName: "Reviewer",
  taskName: "Checkout",
};
const TRIAGE: TelegramChoice = {
  bot: { taskId: "task-2", botOwnerKey: "owner-1", botChatId: "chat-2" },
  botName: "Triage Bot",
  taskName: "",
};
const OFFER: TelegramTicketResponse = {
  username: "my_triage_bot",
  choices: [REVIEWER, TRIAGE],
  chosen: TRIAGE.bot,
};

beforeEach(() => signIn("user-1"));

afterEach(() => {
  cleanup();
  coolAllEpics();
  signOut();
  vi.restoreAllMocks();
});

function DialogHarness(props: { readonly onClose: () => void }): ReactNode {
  const [open, setOpen] = useState(true);
  return open ? (
    <TelegramTicketDialog
      ticket={TICKET}
      onClose={() => {
        setOpen(false);
        props.onClose();
      }}
    />
  ) : null;
}

function mountDialog(server: Server) {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  const queryClient = createAppQueryClient();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runnerHost}>
        <BotConnectorSettingsClientContext value={server.client}>
          <DialogHarness onClose={onClose} />
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    </QueryClientProvider>,
  );
  return { runnerHost, queryClient, onClose };
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function picker(): HTMLElement {
  return screen.getByRole("combobox", { name: "Traycer bot" });
}

function attaches(server: Server) {
  return opsOf(server, "telegram.attach").map((attach) => attach.write);
}

/** Waits for the offer and presses Connect. */
async function pressConnect(user: UserEvent) {
  await screen.findByRole("dialog", { name: TITLE });
  await user.click(button("Connect"));
}

describe("choosing the bot a Telegram bot is for", () => {
  it("has the bot the server suggests chosen", async () => {
    const server = createServer({ telegramTicket: OFFER });
    mountDialog(server);

    await screen.findByRole("dialog", { name: TITLE });

    expect(picker().textContent).toContain("Triage Bot");
    expect(button("Connect").disabled).toBe(false);
    expect(opsOf(server, "telegram.ticket").map((r) => r.ticket)).toEqual([
      TICKET,
    ]);
  });

  it("asks for a bot, and connects only once one is chosen", async () => {
    const server = createServer({
      telegramTicket: { ...OFFER, chosen: null },
    });
    const user = userEvent.setup();
    mountDialog(server);
    await screen.findByRole("dialog", { name: TITLE });

    expect(picker().textContent).toContain("Choose a Traycer bot");
    expect(button("Connect").disabled).toBe(true);

    await user.click(picker());
    await user.click(screen.getByRole("option", { name: /Reviewer/ }));
    await user.click(button("Connect"));

    await waitFor(() =>
      expect(attaches(server)).toEqual([{ ...REVIEWER.bot, ticket: TICKET }]),
    );
  });

  it("says there are no bots available and cannot connect", async () => {
    mountDialog(createServer({}));
    await screen.findByRole("dialog", { name: TITLE });

    expect(picker().textContent).toContain("No bots available");
    expect(button("Connect").disabled).toBe(true);
  });

  it("ignores a late attach answer after Cancel closes the dialog", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      telegramTicket: OFFER,
      telegramWriteGate: gate.promise,
    });
    const user = userEvent.setup();
    const { runnerHost, queryClient, onClose } = mountDialog(server);

    await pressConnect(user);
    await waitFor(() => expect(attaches(server)).toHaveLength(1));
    await user.click(button("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(runnerHost.openedExternalLinks).toEqual([]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends the chosen bot once for two presses in one frame, opens the link and closes", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      telegramTicket: OFFER,
      telegramWriteGate: gate.promise,
    });
    const { runnerHost, onClose } = mountDialog(server);
    await screen.findByRole("dialog", { name: TITLE });

    const connect = button("Connect");
    act(() => {
      connect.click();
      connect.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(runnerHost.openedExternalLinks).toEqual([TELEGRAM_ATTACH_LINK]);
    expect(attaches(server)).toEqual([{ ...TRIAGE.bot, ticket: TICKET }]);
  });

  it("stores the chosen bot's picture before it attaches", async () => {
    warmEpic(TRIAGE.bot.taskId, [chatProjection(TRIAGE.bot.botChatId, {})]);
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      telegramTicket: OFFER,
      pictureUpdateGate: gate.promise,
    });
    const user = userEvent.setup();
    const { onClose } = mountDialog(server);

    await pressConnect(user);
    await waitFor(() =>
      expect(opsOf(server, "picture.update")).toMatchObject([
        { write: TRIAGE.bot },
      ]),
    );
    expect(attaches(server)).toEqual([]);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(attaches(server)).toHaveLength(1);
  });

  it.each([
    [
      "a bot that is in Telegram already",
      { kind: "telegram_connected" },
      "This bot is in Telegram already. Choose another.",
    ],
    [
      "any other refusal",
      { kind: "forbidden" },
      "Couldn’t connect. Try again.",
    ],
  ] as const)("stays open and says so for %s", async (_name, failure, text) => {
    const server = createServer({
      telegramTicket: OFFER,
      telegramWriteFailure: failure,
    });
    const user = userEvent.setup();
    const { runnerHost, onClose } = mountDialog(server);

    await pressConnect(user);

    expect((await screen.findByRole("alert")).textContent).toBe(text);
    expect(screen.getByRole("dialog", { name: TITLE })).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(runnerHost.openedExternalLinks).toEqual([]);
  });

  it("refetches the ticket on telegram_connected and clears the refusal when another bot is chosen", async () => {
    const server = createServer({
      telegramTicket: OFFER,
      telegramWriteFailure: { kind: "telegram_connected" },
    });
    const user = userEvent.setup();
    mountDialog(server);

    await pressConnect(user);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "This bot is in Telegram already. Choose another.",
    );
    await waitFor(() =>
      expect(opsOf(server, "telegram.ticket")).toHaveLength(2),
    );

    await user.click(picker());
    await user.click(screen.getByRole("option", { name: /Reviewer/ }));

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the request expired when the ticket ended before the read", async () => {
    const user = userEvent.setup();
    const { onClose } = mountDialog(
      createServer({ telegramReadFailure: { kind: "not_found" } }),
    );
    await screen.findByRole("dialog", { name: EXPIRED });

    await user.click(button("Close"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says the request expired when the ticket ended before Connect", async () => {
    const server = createServer({
      telegramTicket: OFFER,
      telegramWriteFailure: { kind: "not_found" },
    });
    const user = userEvent.setup();
    const { onClose } = mountDialog(server);

    await pressConnect(user);
    await screen.findByRole("dialog", { name: EXPIRED });
    await user.click(button("Close"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("offers Retry when the bots could not be read", async () => {
    const server = createServer({
      telegramTicket: OFFER,
      telegramReadFailure: { kind: "forbidden" },
    });
    const user = userEvent.setup();
    mountDialog(server);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t load your bots.",
    );

    server.state.telegramReadFailure = null;
    await user.click(button("Retry"));

    expect(await screen.findByRole("dialog", { name: TITLE })).not.toBeNull();
    expect(picker().textContent).toContain("Triage Bot");
  });

  it("closes on Cancel", async () => {
    const user = userEvent.setup();
    const { onClose } = mountDialog(createServer({ telegramTicket: OFFER }));
    await screen.findByRole("dialog", { name: TITLE });

    await user.click(button("Cancel"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
