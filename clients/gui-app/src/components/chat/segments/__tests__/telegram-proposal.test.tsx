import "../../../../../__tests__/test-browser-apis";
// Evaluates the group card before the shared live support stubs useOpenLink for team pages.
import "@/components/chat/segments/telegram-group-proposal";
import type { ReactNode } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import type {
  TelegramChannelResponse,
  TelegramState,
} from "@traycer/protocol/environment/connector-telegram";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { proposalFindText } from "@/components/chat/segments/proposal-card-text";
import {
  ProposalRequestShell,
  type RenderProposalRequest,
} from "@/components/chat/segments/request-shell";
import {
  BOT,
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_SETUP_ID,
  createTelegramServer,
  opsOf,
  telegramConnected,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { setMobileApp } from "@/lib/mobile-app";
import { useFullscreenPinnedRowKeys } from "@/lib/sandbox/overlay-owner";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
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
  setMobileApp(false);
  vi.restoreAllMocks();
});

interface CardOptions {
  readonly bot: typeof BOT | undefined;
  readonly canEdit: boolean;
  readonly dismissed: boolean;
  readonly focused: boolean;
  readonly installed: boolean;
  readonly place: ConnectorProposalStamp["place"];
}

const BOTS_OWN: CardOptions = {
  bot: BOT,
  canEdit: true,
  dismissed: false,
  focused: false,
  installed: false,
  place: undefined,
};

interface CardView {
  readonly queryClient: QueryClient;
  readonly runnerHost: MockRunnerHost;
  setPlace(place: ConnectorProposalStamp["place"]): void;
}

const dismissals: ChatConnectorProposalRequest[] = [];

/** The rows the transcript list is told to keep drawn. */
function HeldRows(): ReactNode {
  return (
    <span data-testid="held-rows">{useFullscreenPinnedRowKeys().join()}</span>
  );
}

function heldRows(): string | null {
  return screen.getByTestId("held-rows").textContent;
}

function mountCard(server: Server, options: CardOptions): CardView {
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
  vi.spyOn(runnerHost, "getRegisteredUrlSchemes").mockResolvedValue(
    options.installed ? ["tg"] : [],
  );
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    ...harness.runtime.binding,
    hostClient: host.spine,
    hostId: HOST_ID,
  };
  const liveProps: {
    readonly catalogueId: string;
    readonly environmentResolver: undefined;
    readonly connect: undefined;
    readonly dismiss: undefined;
    readonly binding: HostRuntimeBinding<HostRpcRegistry>;
    readonly bot: typeof BOT | undefined;
    readonly canEdit: boolean;
    readonly dismissed: boolean;
    place: ConnectorProposalStamp["place"];
    readonly renderRequest: RenderProposalRequest | undefined;
    readonly around: (tree: ReactNode) => ReactNode;
  } = {
    catalogueId: "telegram",
    environmentResolver: undefined,
    connect: undefined,
    dismiss: undefined,
    binding,
    bot: options.bot,
    canEdit: options.canEdit,
    dismissed: options.dismissed,
    place: options.place,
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
          <div data-message-id="message-1" data-row-key="row-1">
            {tree}
          </div>
          <HeldRows />
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    ),
  };
  const view = renderLive(liveProps);
  return {
    queryClient: view.queryClient,
    runnerHost,
    setPlace(place: ConnectorProposalStamp["place"]): void {
      liveProps.place = place;
      view.rebind(binding);
    },
  };
}

function renderCard(server: Server, options: CardOptions): QueryClient {
  return mountCard(server, options).queryClient;
}

async function settled(queryClient: QueryClient): Promise<void> {
  await waitFor(() =>
    expect(queryClient.isFetching() + queryClient.isMutating()).toBe(0),
  );
}

const DISMISSAL: ChatConnectorProposalRequest = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  blockId: "block-1",
  action: "dismiss",
};

function serverWith(telegram: TelegramChannelResponse): Server {
  return createTelegramServer({ telegram });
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
    const server = createTelegramServer({});
    renderCard(server, BOTS_OWN);

    const add = await addButton();
    expect(card().textContent).toContain("Add Triage Bot to Telegram");
    expect(buttonNames()).toEqual(["Not now", "Add to Telegram"]);

    fireEvent.click(add);

    expect(await screen.findByText("Waiting for Telegram")).toBeTruthy();
    expect(
      await screen.findByText("Scan to create your Telegram bot"),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Having trouble?" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add to Telegram" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    await waitFor(() =>
      expect(
        opsOf(server, "telegram.claim").map((claim) => claim.write),
      ).toEqual([{ ...BOT, kind: "person", overLimit: false }]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await addButton()).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.queryByText("Waiting for Telegram")).toBeNull();
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);
    expect(dismissals).toEqual([]);
  });

  it("keeps Add's place while the row is read", async () => {
    const read = Promise.withResolvers<void>();
    renderCard(
      createTelegramServer({ telegramReadGate: read.promise }),
      BOTS_OWN,
    );
    expect(buttonNames()).toEqual(["Not now", "Add to Telegram"]);
    const add = screen.getByRole("button", { name: "Add to Telegram" });
    expect(add.hasAttribute("disabled")).toBe(true);

    read.resolve();

    expect(await addButton()).toBe(add);
  });

  it("disables Add to Telegram while Cancel is in flight and enables it once settled", async () => {
    const cancelGate = Promise.withResolvers<void>();
    const server = createTelegramServer({
      telegramWriteGate: cancelGate.promise,
    });
    const queryClient = renderCard(server, BOTS_OWN);

    fireEvent.click(await addButton());
    await screen.findByText("Scan to create your Telegram bot");
    await settled(queryClient);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    const add = await screen.findByRole("button", { name: "Add to Telegram" });
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toHaveLength(1),
    );
    expect(add.hasAttribute("disabled")).toBe(true);

    fireEvent.click(add);

    await act(async () => {
      cancelGate.resolve();
      await cancelGate.promise;
    });
    await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
    await settled(queryClient);
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);
  });

  it("keeps its transcript row drawn only while the code is open", async () => {
    renderCard(createTelegramServer({}), BOTS_OWN);
    const add = await addButton();
    expect(heldRows()).toBe("");

    fireEvent.click(add);

    await screen.findByText("Scan to create your Telegram bot");
    await waitFor(() => expect(heldRows()).toBe("row-1"));

    fireEvent.click(screen.getByRole("button", { name: "Close Telegram" }));

    await waitFor(() => expect(heldRows()).toBe(""));
    expect(screen.getByText("Waiting for Telegram")).toBeTruthy();
  });

  it("says Telegram isn't on the phone, and Cancel leaves the request open", async () => {
    setMobileApp(true);
    const server = createTelegramServer({});
    const queryClient = renderCard(server, BOTS_OWN);
    const add = await addButton();
    await settled(queryClient);

    fireEvent.click(add);

    expect(
      await screen.findByText("Telegram isn’t on this phone"),
    ).toBeTruthy();
    expect(buttonNames()).toEqual(["Get", "Cancel"]);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await addButton()).toBeTruthy();
    await settled(queryClient);
    expect(dismissals).toEqual([]);
  });

  it.each([
    ["the server is unavailable", "unavailable", 3],
    ["the server answers 404", "not_found", 1],
  ] as const)("offers only Not now when %s", async (_name, kind, reads) => {
    const server = createTelegramServer({ telegramReadFailure: { kind } });
    const queryClient = renderCard(server, BOTS_OWN);

    await waitFor(() =>
      expect(opsOf(server, "telegram.get")).toHaveLength(reads),
    );
    await settled(queryClient);
    expect(card().textContent).toContain("Add Triage Bot to Telegram");
    expect(buttonNames()).toEqual(["Not now"]);
    // Its place stays, so Not now has not moved.
    expect(
      screen
        .getByRole("button", { name: "Not now" })
        .nextElementSibling?.classList.contains("invisible"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
  });

  it.each<
    [
      string,
      TelegramState,
      string,
      { readonly setupId: string } | { readonly installKey: string },
    ]
  >([
    [
      "the code ran out",
      { kind: "ran_out", setupId: TELEGRAM_SETUP_ID },
      "The code ran out.",
      { setupId: TELEGRAM_SETUP_ID },
    ],
    [
      "the bot was not connected",
      {
        kind: "unfinished",
        setupId: TELEGRAM_SETUP_ID,
        username: "triage_bot",
      },
      "Created in Telegram, not connected.",
      { setupId: TELEGRAM_SETUP_ID },
    ],
    [
      "the bot was deleted in Telegram",
      {
        kind: "gone",
        installKey: TELEGRAM_INSTALL_KEY,
        username: "triage_bot",
      },
      "Deleted in Telegram",
      { installKey: TELEGRAM_INSTALL_KEY },
    ],
  ])(
    "ends the setup and the request on one Dismiss when %s",
    async (_name, state, says, names) => {
      const server = serverWith(telegramRead(state));
      const queryClient = renderCard(server, BOTS_OWN);
      await screen.findByText(says);

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      await waitFor(() => {
        expect(dismissals).toHaveLength(1);
        expect(opsOf(server, "telegram.dismiss")).toHaveLength(1);
      });
      await settled(queryClient);
      expect(dismissals).toEqual([DISMISSAL]);
      expect(
        opsOf(server, "telegram.dismiss").map((dismiss) => dismiss.write),
      ).toEqual([{ ...BOT, ...names }]);
    },
  );

  it("keeps the request open when dismissing a server setup fails", async () => {
    const server = createTelegramServer({
      telegram: telegramRead({ kind: "ran_out", setupId: TELEGRAM_SETUP_ID }),
      telegramWriteFailure: { kind: "unavailable" },
    });
    const queryClient = renderCard(server, BOTS_OWN);
    await screen.findByText("The code ran out.");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() =>
      expect(opsOf(server, "telegram.dismiss")).toHaveLength(1),
    );
    await settled(queryClient);
    expect(await screen.findByText("The code ran out.")).toBeTruthy();
    expect(dismissals).toEqual([]);
  });

  it.each([
    [
      "Telegram allows no more bots",
      { kind: "telegram_limit", count: 20 },
      "You have 20 Telegram bots. Delete one in Telegram first.",
    ],
    ["no code could be made", { kind: "unavailable" }, "Couldn’t make a code."],
  ] as const)(
    "ends the request alone on one Dismiss when %s",
    async (_name, failure, says) => {
      const server = createTelegramServer({ telegramClaimFailure: failure });
      const queryClient = renderCard(server, BOTS_OWN);
      fireEvent.click(await addButton());
      await screen.findByText(says);

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      await waitFor(() => expect(dismissals).toHaveLength(1));
      await settled(queryClient);
      expect(dismissals).toEqual([DISMISSAL]);
      expect(opsOf(server, "telegram.dismiss")).toEqual([]);
    },
  );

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
    renderCard(createTelegramServer({}), BOTS_OWN);
    await addButton();

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
  });

  it("keeps one line of a dismissed request in a bot's conversation", () => {
    const server = createTelegramServer({});
    renderCard(server, { ...BOTS_OWN, dismissed: true, focused: true });

    expect(card().textContent).toBe("Telegram");
    expect(screen.getByText("Dismissed")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add to Telegram" }),
    ).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it("draws nothing for a dismissed request outside a bot's conversation", () => {
    const server = createTelegramServer({});
    renderCard(server, { ...BOTS_OWN, dismissed: true });

    expect(screen.queryByTestId("connector-proposal")).toBeNull();
    expect(document.body.textContent).toBe("");
    expect(server.requests).toEqual([]);
  });

  it.each([
    ["in a bot's conversation", true],
    ["outside one", false],
  ])(
    "shows only the service for an open request in a chat without a bot, %s",
    (_name, focused) => {
      const server = createTelegramServer({});
      renderCard(server, { ...BOTS_OWN, bot: undefined, focused });

      expect(card().textContent).toBe("Telegram");
      expect(buttonNames()).toEqual([]);
      expect(server.requests).toEqual([]);
    },
  );
});

const ASKED = { name: "Launch team", state: "asked" } as const;
const ADDED = { name: "Launch team", state: "added" } as const;
const GROUP_OWN: CardOptions = { ...BOTS_OWN, place: ASKED };
const GROUP_LINK = "https://t.me/triage_bot?startgroup=true";
const GROUP_SCAN = "Scan to open it on your phone";
const QR_QUIET_ZONE = 5;
const QR_FINDER = 7;

function connectedServer(): Server {
  return serverWith(telegramRead(telegramConnected({})));
}

async function chooseGroupButton(
  queryClient: QueryClient,
): Promise<HTMLElement> {
  const choose = await screen.findByRole("button", {
    name: "Choose the group",
  });
  await waitFor(() => expect(choose.hasAttribute("disabled")).toBe(false));
  await settled(queryClient);
  return choose;
}

function qrModulesOf(url: string): Set<string> {
  const qr = QRCode.create(url, { errorCorrectionLevel: "H" });
  const size = qr.modules.size;
  const dark = new Set<string>();
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const nearTop = row < QR_FINDER;
      const nearBottom = row >= size - QR_FINDER;
      const nearLeft = col < QR_FINDER;
      const nearRight = col >= size - QR_FINDER;
      const finder =
        (nearTop && nearLeft) ||
        (nearTop && nearRight) ||
        (nearBottom && nearLeft);
      if (qr.modules.get(row, col) === 1 && !finder) {
        dark.add(`${row}-${col}`);
      }
    }
  }
  return dark;
}

function drawnQrModules(): Set<string> {
  const drawn = new Set<string>();
  for (const rect of screen
    .getByTestId("link-phone-qr-modules")
    .querySelectorAll("rect")) {
    const col = Math.round(Number(rect.getAttribute("x")) - QR_QUIET_ZONE);
    const row = Math.round(Number(rect.getAttribute("y")) - QR_QUIET_ZONE);
    drawn.add(`${row}-${col}`);
  }
  return drawn;
}

describe("a bot's request to be added to a Telegram group", () => {
  it("shows the group link's code on a computer without Telegram, and holds its row until closed", async () => {
    const { queryClient, runnerHost } = mountCard(connectedServer(), GROUP_OWN);
    const choose = await chooseGroupButton(queryClient);

    expect(card().textContent).toContain("Add Triage Bot to Launch team");
    expect(buttonNames()).toEqual(["Not now", "Choose the group"]);
    expect(heldRows()).toBe("");

    fireEvent.click(choose);

    expect(await screen.findByText(GROUP_SCAN)).toBeTruthy();
    expect(screen.getByRole("img", { name: GROUP_SCAN })).toBeTruthy();
    expect(drawnQrModules()).toEqual(qrModulesOf(GROUP_LINK));
    await waitFor(() => expect(heldRows()).toBe("row-1"));
    expect(runnerHost.openedExternalLinks).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Close Telegram" }));

    await waitFor(() => expect(heldRows()).toBe(""));
    expect(screen.queryByText(GROUP_SCAN)).toBeNull();
  });

  it.each([
    ["where Telegram is installed on the computer", true, false],
    ["on a phone", false, true],
  ])(
    "opens the group link directly %s without opening the scan panel",
    async (_name, installed, mobile) => {
      if (mobile) setMobileApp(true);
      const { queryClient, runnerHost } = mountCard(connectedServer(), {
        ...GROUP_OWN,
        installed,
      });
      const choose = await chooseGroupButton(queryClient);

      fireEvent.click(choose);

      await waitFor(() =>
        expect(runnerHost.openedExternalLinks).toEqual([GROUP_LINK]),
      );
      await settled(queryClient);
      expect(screen.queryByText(GROUP_SCAN)).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(heldRows()).toBe("");
    },
  );

  it.each<[string, () => Server, number]>([
    [
      "the server is unavailable",
      () =>
        createTelegramServer({ telegramReadFailure: { kind: "unavailable" } }),
      3,
    ],
    [
      "the server answers 404",
      () =>
        createTelegramServer({ telegramReadFailure: { kind: "not_found" } }),
      1,
    ],
    [
      "the bot is not connected to Telegram",
      () => serverWith(telegramRead({ kind: "none" })),
      1,
    ],
    [
      "the bot is switched off in Telegram",
      () => serverWith(telegramRead(telegramConnected({ enabled: false }))),
      1,
    ],
  ])("offers only Not now when %s", async (_name, buildServer, reads) => {
    const server = buildServer();
    const queryClient = renderCard(server, GROUP_OWN);

    await waitFor(() =>
      expect(opsOf(server, "telegram.get")).toHaveLength(reads),
    );
    await settled(queryClient);
    expect(card().textContent).toContain("Add Triage Bot to Launch team");
    expect(buttonNames()).toEqual(["Not now"]);

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    await waitFor(() => expect(dismissals).toEqual([DISMISSAL]));
  });

  it.each([
    [
      "in a bot's conversation",
      true,
      "Add Triage Bot to Launch team",
      ["AddedLaunch team"],
    ],
    ["outside one", false, "Add Triage Bot to Launch teamAdded", []],
  ] as const)(
    "shows Added with no buttons or server reads once added, %s",
    (_name, focused, text, buttons) => {
      const server = connectedServer();
      renderCard(server, { ...GROUP_OWN, place: ADDED, focused });

      expect(card().textContent).toBe(text);
      expect(screen.getByRole("status").textContent).toBe("Added");
      expect(buttonNames()).toEqual(buttons);
      expect(server.requests).toEqual([]);
    },
  );

  it("is headed by the service in a bot's conversation", async () => {
    const queryClient = renderCard(connectedServer(), {
      ...GROUP_OWN,
      focused: true,
    });
    await settled(queryClient);

    const request = screen.getByRole("region", { name: "Telegram request" });
    expect(request.textContent).toContain("Telegram");
    expect(request.textContent).not.toContain("Connector");
  });

  it("closes an open scan panel and releases its row when the group becomes added", async () => {
    const view = mountCard(connectedServer(), GROUP_OWN);
    fireEvent.click(await chooseGroupButton(view.queryClient));
    await screen.findByText(GROUP_SCAN);
    await waitFor(() => expect(heldRows()).toBe("row-1"));

    view.setPlace(ADDED);

    await waitFor(() => expect(heldRows()).toBe(""));
    expect(screen.queryByText(GROUP_SCAN)).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Added");
    expect(buttonNames()).toEqual([]);
  });

  it("shows only the group's name when the chat is read-only for them", async () => {
    const server = connectedServer();
    const queryClient = renderCard(server, { ...GROUP_OWN, canEdit: false });

    await settled(queryClient);
    expect(card().textContent).toBe("Launch team");
    expect(buttonNames()).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it("shows only the group's name when the server says they may not", async () => {
    const server = serverWith({
      ...telegramRead(telegramConnected({})),
      canEdit: false,
    });
    const queryClient = renderCard(server, GROUP_OWN);

    await waitFor(() => expect(opsOf(server, "telegram.get")).toHaveLength(1));
    await settled(queryClient);
    expect(card().textContent).toBe("Launch team");
    expect(buttonNames()).toEqual([]);
  });

  it("keeps one line of a dismissed group request in a bot's conversation", () => {
    const server = connectedServer();
    renderCard(server, { ...GROUP_OWN, dismissed: true, focused: true });

    expect(card().textContent).toBe("Launch team");
    expect(screen.getByText("Dismissed")).toBeTruthy();
    expect(buttonNames()).toEqual(["DismissedLaunch team"]);
    expect(server.requests).toEqual([]);
  });

  it("draws nothing for a dismissed group request outside a bot's conversation", () => {
    const server = connectedServer();
    renderCard(server, { ...GROUP_OWN, dismissed: true });

    expect(screen.queryByTestId("connector-proposal")).toBeNull();
    expect(document.body.textContent).toBe("");
    expect(server.requests).toEqual([]);
  });

  it.each([
    ["in a bot's conversation", true],
    ["outside one", false],
  ])(
    "shows only the group's name for an open request in a chat without a bot, %s",
    (_name, focused) => {
      const server = connectedServer();
      renderCard(server, { ...GROUP_OWN, bot: undefined, focused });

      expect(card().textContent).toBe("Launch team");
      expect(buttonNames()).toEqual([]);
      expect(server.requests).toEqual([]);
    },
  );

  it.each([
    ["in a bot's conversation", true, "Launch team", ["AddedLaunch team"]],
    ["outside one", false, "Launch teamAdded", []],
  ] as const)(
    "shows Added and the group's name in a chat without a bot, %s",
    (_name, focused, text, buttons) => {
      const server = connectedServer();
      renderCard(server, {
        ...GROUP_OWN,
        bot: undefined,
        place: ADDED,
        focused,
      });

      expect(card().textContent).toBe(text);
      expect(screen.getByRole("status").textContent).toBe("Added");
      expect(buttonNames()).toEqual(buttons);
      expect(server.requests).toEqual([]);
    },
  );

  it.each([
    {
      name: "an open request",
      place: ASKED,
      dismissed: false,
      isBotConversation: false,
      expected: "Launch team",
    },
    {
      name: "an added request",
      place: ADDED,
      dismissed: false,
      isBotConversation: false,
      expected: "Launch team",
    },
    {
      name: "dismissed in a bot's conversation",
      place: ASKED,
      dismissed: true,
      isBotConversation: true,
      expected: "Launch team",
    },
    {
      name: "dismissed outside one",
      place: ASKED,
      dismissed: true,
      isBotConversation: false,
      expected: null,
    },
  ])(
    "indexes for find: $name",
    ({ place, dismissed, isBotConversation, expected }) => {
      expect(
        proposalFindText(
          {
            connectorProposal: {
              catalogueId: "telegram",
              reason: "Post release notes.",
              dismissed,
              place,
            },
          },
          isBotConversation,
          () => null,
        ),
      ).toBe(expected);
    },
  );
});
