import "../../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import type { TelegramChannelResponse } from "@traycer/protocol/environment/connector-telegram";
import { ProposalRequestShell } from "@/components/chat/segments/request-shell";
import {
  BOT,
  TELEGRAM_SETUP_ID,
  createServer,
  opsOf,
  telegramConnected,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  CHAT_ID,
  EPIC_ID,
  HOST_ID,
  harness,
  installLiveHarness,
  renderLive,
} from "./connector-proposal-live-test-support";

// The card reads only the bot's title from the task's store.
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useChatById: (id: string | null) =>
    id === "chat-1" ? { title: "Triage Bot" } : null,
}));

installLiveHarness();

afterEach(() => {
  vi.restoreAllMocks();
});

interface CardOptions {
  readonly bot: typeof BOT | undefined;
  readonly canEdit: boolean;
  readonly dismissed: boolean;
  readonly focused: boolean;
}

const BOTS_OWN: CardOptions = {
  bot: BOT,
  canEdit: true,
  dismissed: false,
  focused: false,
};

const dismissals: ChatConnectorProposalRequest[] = [];

function renderCard(server: Server, options: CardOptions): void {
  if (harness.runtime === null) throw new Error("auth runtime was not started");
  dismissals.length = 0;
  const host = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "chat.connectorProposal": (request) => {
        dismissals.push(request);
        return { kind: "error", code: "not-allowed" };
      },
    },
  });
  recordNegotiatedHostMethods(HOST_ID, ["chat.connectorProposal"]);
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  renderLive({
    catalogueId: "telegram",
    environmentResolver: undefined,
    connect: undefined,
    dismiss: undefined,
    binding: {
      ...harness.runtime.binding,
      hostClient: host.spine,
      hostId: HOST_ID,
    },
    bot: options.bot,
    canEdit: options.canEdit,
    dismissed: options.dismissed,
    renderRequest: options.focused
      ? (request) => (
          <ProposalRequestShell
            blockId="block-1"
            request={request}
            askedAt={null}
          />
        )
      : undefined,
    around: (tree: ReactNode) => (
      <RunnerHostContext value={runnerHost}>
        <BotConnectorSettingsClientContext value={server.client}>
          {tree}
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    ),
  });
}

function serverWith(telegram: TelegramChannelResponse): Server {
  return createServer({ telegram });
}

function card(): HTMLElement {
  return screen.getByTestId("connector-proposal");
}

function buttonNames(): (string | null)[] {
  return screen
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);
}

async function addButton(): Promise<HTMLElement> {
  const add = await screen.findByRole("button", { name: "Add to Telegram" });
  await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
  return add;
}

describe("a bot's request to be added to Telegram", () => {
  it("asks for one code on Add, waits, and offers Add again after Cancel", async () => {
    const server = createServer({});
    renderCard(server, BOTS_OWN);

    const add = await addButton();
    expect(card().textContent).toContain("Add Triage Bot to Telegram");
    expect(buttonNames()).toEqual(["Add to Telegram", "Dismiss"]);

    fireEvent.click(add);

    expect(await screen.findByText("Waiting for Telegram")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Having trouble?" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add to Telegram" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    await waitFor(() =>
      expect(
        opsOf(server, "telegram.claim").map((claim) => claim.write),
      ).toEqual([{ ...BOT, kind: "person", overLimit: false }]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await addButton()).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByText("Waiting for Telegram")).toBeNull();
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);
  });

  it("shows a code that ran out with its own button in place of Add", async () => {
    renderCard(
      serverWith(telegramRead({ kind: "ran_out", setupId: TELEGRAM_SETUP_ID })),
      BOTS_OWN,
    );

    expect(await screen.findByText("The code ran out.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New code" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add to Telegram" }),
    ).toBeNull();
  });

  it("shows a connected bot's name there and offers nothing", async () => {
    renderCard(serverWith(telegramRead(telegramConnected({}))), BOTS_OWN);

    await waitFor(() =>
      expect(card().textContent).toContain("Connected · @triage_bot"),
    );
    expect(buttonNames()).toEqual([]);
  });

  it.each([
    ["the chat is read-only for them", false, true],
    ["the server says they may not", true, false],
  ])(
    "shows only the service when %s",
    async (_name, chatEditable, serverEditable) => {
      const server = serverWith({
        ...telegramRead({ kind: "none" }),
        canEdit: serverEditable,
      });
      renderCard(server, { ...BOTS_OWN, canEdit: chatEditable });

      await waitFor(() => {
        expect(opsOf(server, "telegram.get")).not.toHaveLength(0);
        expect(card().textContent).toBe("Telegram");
        expect(buttonNames()).toEqual([]);
      });
    },
  );

  it("sends the dismissal of this block to the chat's computer", async () => {
    renderCard(createServer({}), BOTS_OWN);
    await addButton();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() =>
      expect(dismissals).toEqual([
        {
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: "block-1",
          action: "dismiss",
        },
      ]),
    );
  });

  it("keeps one line of a dismissed request in a bot's conversation", () => {
    const server = createServer({});
    renderCard(server, { ...BOTS_OWN, dismissed: true, focused: true });

    expect(card().textContent).toBe("Telegram");
    expect(screen.getByText("Dismissed")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add to Telegram" }),
    ).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it.each([
    ["a dismissed request outside a bot's conversation", BOT, true],
    ["a chat that is no bot's", undefined, false],
  ])("draws nothing for %s", (_name, bot, dismissed) => {
    const server = createServer({});
    renderCard(server, { ...BOTS_OWN, bot, dismissed });

    expect(document.body.textContent).toBe("");
    expect(server.requests).toEqual([]);
  });
});
