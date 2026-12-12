import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  ENABLED_SLACK,
  binding,
  checkboxes,
  createPublisher,
  createServer,
  nth,
  opsOf,
  signIn,
  signOut,
  isChecked,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BotAvatarPublisher } from "@/hooks/bot-connectors/bot-avatar-sync";
import { BotAvatarPublisherProvider } from "@/hooks/bot-connectors/bot-avatar-publisher-provider";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  MASCOT_DEFAULT_COLORS,
  chatMascot,
  chatMascotColor,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

// The host layer is not under test here: the dialog's own fields reach a host
// client, a support probe or a host mutation, none of which this suite can
// stand up without a host runtime. Each stub below answers "nothing to do" for
// the field it feeds, so only Name and the Channels section are live.
//
// - Support probe: reads the process-wide RPC tier plan, which only a booted
//   app sets. Answering false keeps Mascot, Memory and Runs on read-only and
//   adds no write to Save.
//   A test names the methods its host has in `host.methods`.
const host = vi.hoisted(() => ({
  methods: new Set<string>(),
  appearanceUpdated: true,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: (
    _hostId: string | null,
    method: string | { readonly method: string },
  ) => host.methods.has(typeof method === "string" ? method : method.method),
}));
// - Host client and directory row: both resolve through a mounted host runtime.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
// - Run settings and Memory reads: host queries; idle keeps the model picker
//   (and its toolbar store) unmounted and Memory locked.
vi.mock(
  "@/hooks/chats/use-chat-run-settings-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-chat-run-settings-query")
    >()),
    useChatRunSettings: () => ({
      data: undefined,
      isSuccess: false,
      isError: false,
      fetchStatus: "idle",
    }),
  }),
);
vi.mock("@/hooks/epic/use-epic-chat-memory-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-memory-query")
  >()),
  useEpicChatMemory: () => ({
    data: undefined,
    isSuccess: false,
    isError: false,
    isFetching: false,
    refetch: () => Promise.resolve(undefined),
  }),
}));
// - Host mutations and the rename commit: Save adds none of these writes here,
//   so they only have to exist.
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicUpdateChatRunSettings: () => ({
    mutateAsync: () => Promise.resolve({ updated: true }),
  }),
}));
vi.mock(
  "@/hooks/epic/use-epic-set-chat-appearance-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-chat-appearance-mutation")
    >()),
    useEpicSetChatAppearance: () => ({
      mutateAsync: () => Promise.resolve({ updated: host.appearanceUpdated }),
    }),
  }),
);
vi.mock(
  "@/hooks/epic/use-epic-set-chat-memory-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-chat-memory-mutation")
    >()),
    useEpicSetChatMemory: () => ({
      mutateAsync: () => Promise.resolve({ updated: true }),
    }),
  }),
);
vi.mock("@/components/epic-canvas/canvas/use-rename-canvas-tab", () => ({
  useRenameCanvasTabCommit: () => () => Promise.resolve(true),
}));
// - Archive's route: reads the record-write routing snapshot of a booted app.
vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-record-mutation-client")
    >()),
    useRecordWriteServingHostId: (hostId: string | null) => hostId,
  }),
);
// - The viewport query: jsdom has no media-query layout; the dialog form is
//   the one under test, not the phone sheet.
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => false,
}));

const EPIC_ID = "task-dialog-channels";
const HOST_ID = "host-dialog-channels";
const OWNER_ID = "owner-dialog-channels";
const BOT_ID = "bot-dialog-channels";
const VIEW_TAB_ID = "view-tab-dialog-channels";
const KEY = {
  taskId: EPIC_ID,
  botOwnerKey: OWNER_ID,
  botChatId: BOT_ID,
} as const;

/** A stored row of this bot: the fixture's own key names another bot. */
const STORED: ConnectorBindingWrite = {
  ...binding("b1", "channel:C1", [
    { kind: "thread_reply", parameters: {} },
    { kind: "mention", parameters: {} },
  ]),
  ...KEY,
};

let queryClient: QueryClient;

function warmTask(ownerId: string | null): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Triage Bot",
      userId: ownerId,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true, permissionRole: "owner" });
}

function Providers(props: {
  readonly server: Server;
  readonly publisher: BotAvatarPublisher | null;
  readonly children: ReactNode;
}): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <BotConnectorSettingsClientContext value={props.server.client}>
          <BotAvatarPublisherProvider publisher={props.publisher}>
            <EpicSessionContext.Provider value={handle}>
              <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
                {props.children}
              </EpicViewTabContext.Provider>
            </EpicSessionContext.Provider>
          </BotAvatarPublisherProvider>
        </BotConnectorSettingsClientContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** Opens the bot's settings in a task whose bot is owned by `ownerId`. */
function openDialog(
  server: Server,
  ownerId: string | null,
  publisher: BotAvatarPublisher | null,
): void {
  warmTask(ownerId);
  act(() => {
    openBotSettings(EPIC_ID, BOT_ID);
  });
  render(<BotSettingsDialogMount epicId={EPIC_ID} />, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <Providers server={server} publisher={publisher}>
        {props.children}
      </Providers>
    ),
  });
}

function saveButton(): HTMLButtonElement {
  const button = screen.getByRole("button", { name: /^Save/ });
  if (!(button instanceof HTMLButtonElement)) throw new Error("Save");
  return button;
}

/** The bindings read fails from now on, and the app reads it again. */
async function takeBindingsDown(server: Server): Promise<void> {
  server.state.bindingsFailure = { kind: "unavailable" };
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "bindings"],
    });
  });
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  closeBotSettings();
  coolAllEpics();
  queryClient.clear();
  host.methods.clear();
  host.appearanceUpdated = true;
  signOut();
});

describe("the bot settings dialog's Channels section", () => {
  it("draws the section for the bot's full key, and Save sends the edited channel and closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, null);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    expect(
      within(dialog).getByRole("region", { name: "Channels" }),
    ).not.toBeNull();
    expect(opsOf(server, "channels.list")).toEqual([
      { op: "channels.list", bot: KEY },
    ]);
    expect(saveButton().disabled).toBe(false);
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...STORED,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("holds Save and the dialog open through a bindings outage, then sends the kept edit on Retry and closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, null);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(saveButton().disabled).toBe(false);
    await takeBindingsDown(server);

    await within(dialog).findByText("Couldn't load Channels.");
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toEqual({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    server.state.bindingsFailure = null;
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    await within(dialog).findByText("general");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...STORED,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("keeps the dialog open and the edit when a channel write fails, and says which field", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      bindingUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, null);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(saveButton());

    await within(dialog).findByText(
      "Couldn't save Channels. Save again to retry.",
    );
    expect(useBotSettingsDialogStore.getState().target).toEqual({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("draws no Channels and asks the server for nothing when the bot's record names no owner, and Name still edits", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, null, null);

    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    if (!(name instanceof HTMLInputElement)) throw new Error("Name");
    expect(name.value).toBe("Triage Bot");
    await user.type(name, " Two");

    expect(name.value).toBe("Triage Bot Two");
    expect(
      within(dialog).queryByRole("region", { name: "Channels" }),
    ).toBeNull();
    expect(saveButton().disabled).toBe(false);
    expect(server.requests).toEqual([]);
  });

  it.each([
    ["a bot with an owner", OWNER_ID],
    ["a bot whose record names no owner", null],
  ])("shows no Slack interest control for %s", async (_name, ownerId) => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    openDialog(server, ownerId, null);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("textbox", { name: "Name" });

    expect(within(dialog).queryByText("I want this")).toBeNull();
    expect(within(dialog).queryByText("Not available yet")).toBeNull();
  });
});

describe("the mascot saved from the bot settings dialog", () => {
  /** A swatch of the dialog's quick row other than the colour the bot has. */
  function otherSwatch(): { readonly name: string; readonly hex: string } {
    const own = chatMascotColor(BOT_ID, null);
    const other = MASCOT_DEFAULT_COLORS.find((color) => color.hex !== own);
    if (other === undefined) throw new Error("no other swatch");
    return other;
  }

  it("publishes the saved look once the Mascot write landed", async () => {
    host.methods.add("epic.setChatAppearance");
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const avatar = createPublisher();
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, avatar.publisher);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    const swatch = otherSwatch();
    await user.click(
      within(dialog).getByRole("button", { name: `Mascot: ${swatch.name}` }),
    );
    await user.click(saveButton());

    await waitFor(() => {
      expect(avatar.stages).toHaveLength(1);
    });
    expect(avatar.stages[0].bot).toEqual(KEY);
    expect(avatar.stages[0].png).toEqual(
      mascotPng(
        chatMascot(BOT_ID, {
          ...savedChatAppearance(BOT_ID, null),
          color: swatch.hex,
        }),
      ),
    );
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
  });

  it("publishes nothing when the Mascot write is not saved", async () => {
    host.methods.add("epic.setChatAppearance");
    host.appearanceUpdated = false;
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const avatar = createPublisher();
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, avatar.publisher);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(
      within(dialog).getByRole("button", {
        name: `Mascot: ${otherSwatch().name}`,
      }),
    );
    await user.click(saveButton());

    await within(dialog).findByText(
      "Couldn't save Mascot. Save again to retry.",
    );
    expect(avatar.stages).toEqual([]);
    expect(avatar.commits).toEqual([]);
    expect(useBotSettingsDialogStore.getState().target).toEqual({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
  });
});

describe("a Save that lost to another writer in another workspace", () => {
  it("reads everything again, shows the workspace the server now answers for, and sends nothing about the rows it no longer lists", async () => {
    const other: ConnectorBindingWrite = {
      ...binding("b2", "channel:C3", [
        { kind: "thread_reply", parameters: {} },
        { kind: "mention", parameters: {} },
      ]),
      ...KEY,
      installKey: "T2",
    };
    const server: Server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED, other],
      listedInstall: "T1",
      options: [
        { key: "channel:C1", label: "general" },
        { key: "channel:C2", label: "random" },
        { key: "channel:C3", label: "third" },
      ],
      bindingUpdateFailure: { kind: "stale" },
      onBindingUpdateFailure: () => {
        server.state.channels = [{ ...ENABLED_SLACK, installKey: "T2" }];
        server.state.listedInstall = "T2";
      },
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, null);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(
      within(dialog).getByRole("button", { name: "Add channel" }),
    );
    await user.click(await screen.findByRole("option", { name: /random/ }));
    const before = {
      channels: opsOf(server, "channels.list").length,
      bindings: opsOf(server, "bindings.list").length,
      audience: opsOf(server, "audience.get").length,
    };
    await user.click(saveButton());

    await within(dialog).findByText(
      "Couldn't save Channels. Save again to retry.",
    );
    expect(opsOf(server, "channels.list").length).toBeGreaterThan(
      before.channels,
    );
    expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
      before.bindings,
    );
    expect(opsOf(server, "audience.get").length).toBeGreaterThan(
      before.audience,
    );
    await within(dialog).findByText("third");
    expect(within(dialog).queryByText("general")).toBeNull();
    const sentBefore = server.requests.length;
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(
      server.requests
        .slice(sentBefore)
        .filter(
          (request) =>
            request.op.startsWith("bindings.") && !request.op.endsWith(".list"),
        ),
    ).toEqual([]);
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toHaveLength(1);
    expect(
      server.state.bindings.filter((row) => row.scopeKey === "channel:C2"),
    ).toHaveLength(1);
    expect(server.state.bindings.find((row) => row.id === "b1")).toEqual(
      STORED,
    );
  });
});
