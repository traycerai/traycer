import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  STAMP,
  binding,
  storedPicture,
  checkboxes,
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
import { BotPictureRoutesContext } from "@/hooks/bot-connectors/bot-picture-upload";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { BotTriggerDescriptorsRouteContext } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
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
  /** Holds each appearance write's answer until it settles. */
  appearanceGate: ((): Promise<void> | null => null)(),
  /** The host applies the look, then its answer is lost. */
  appearanceAnswerLost: false,
  /** How many appearance writes the host was asked for. */
  appearanceWrites: 0,
  /** Runs as an appearance write is asked for, with the look it names. */
  onAppearanceWrite: (_appearance: ChatAppearance): void => undefined,
  archived: ((): string[] => [])(),
  archiveGate: ((): Promise<void> | null => null)(),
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
  useEpicArchiveChats: () => ({
    mutateAsync: async (input: {
      readonly chats: ReadonlyArray<{ readonly chatId: string }>;
    }) => {
      host.archived.push(...input.chats.map((chat) => chat.chatId));
      if (host.archiveGate !== null) await host.archiveGate;
      return input.chats.map(() => ({
        status: "fulfilled",
        value: { updated: true },
      }));
    },
  }),
}));
vi.mock(
  "@/hooks/epic/use-epic-set-chat-appearance-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-chat-appearance-mutation")
    >()),
    useEpicSetChatAppearance: () => ({
      mutateAsync: async (input: { readonly appearance: ChatAppearance }) => {
        host.appearanceWrites += 1;
        host.onAppearanceWrite(input.appearance);
        if (host.appearanceGate !== null) await host.appearanceGate;
        if (host.appearanceAnswerLost) {
          throw new Error("the host connection dropped");
        }
        return { updated: host.appearanceUpdated };
      },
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

/** The appearance the bot's record holds when the dialog opens; null: none saved. */
let storedAppearance: ChatAppearance | null = null;

/** Whether the task holds a second bot, so this one may be archived. */
let secondBot = false;

function warmTask(ownerId: string | null): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Triage Bot",
      userId: ownerId,
      hostId: HOST_ID,
      chatKind: "bot",
      appearance: storedAppearance ?? undefined,
    }),
    ...(secondBot
      ? [
          chatProjection("bot-dialog-other", {
            title: "Other Bot",
            userId: ownerId,
            hostId: HOST_ID,
            chatKind: "bot",
          }),
        ]
      : []),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true, permissionRole: "owner" });
}

function Providers(props: {
  readonly server: Server;
  readonly pictureRoutes: boolean;
  readonly descriptorsRoute: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <BotConnectorSettingsClientContext value={props.server.client}>
          <BotPictureRoutesContext value={props.pictureRoutes}>
            <BotTriggerDescriptorsRouteContext value={props.descriptorsRoute}>
              <EpicSessionContext.Provider value={handle}>
                <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
                  {props.children}
                </EpicViewTabContext.Provider>
              </EpicSessionContext.Provider>
            </BotTriggerDescriptorsRouteContext>
          </BotPictureRoutesContext>
        </BotConnectorSettingsClientContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** Opens the bot's settings in a task whose bot is owned by `ownerId`. */
function openDialog(
  server: Server,
  ownerId: string | null,
  pictureRoutes: boolean,
  descriptorsRoute: boolean,
): void {
  warmTask(ownerId);
  act(() => {
    openBotSettings(EPIC_ID, BOT_ID);
  });
  render(<BotSettingsDialogMount epicId={EPIC_ID} />, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <Providers
        server={server}
        pictureRoutes={pictureRoutes}
        descriptorsRoute={descriptorsRoute}
      >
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
  host.appearanceWrites = 0;
  host.appearanceAnswerLost = false;
  host.appearanceGate = null;
  storedAppearance = null;
  secondBot = false;
  host.archived = [];
  host.archiveGate = null;
  host.onAppearanceWrite = () => undefined;
  vi.useRealTimers();
  signOut();
});

describe("the bot settings dialog's Channels section", () => {
  it("draws the section for the bot's full key, and Save sends the edited channel and closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, false);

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
    openDialog(server, OWNER_ID, false, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(saveButton().disabled).toBe(false);
    await takeBindingsDown(server);

    await within(dialog).findByText("Couldn't load Channels.");
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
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
    openDialog(server, OWNER_ID, false, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(saveButton());

    await within(dialog).findByText(
      "Couldn't save Channels. Save again to retry.",
    );
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("does not let a held Channels Save close a reopened dialog or erase its edit", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      bindingUpdateGate: gate.promise,
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, false);
    const firstDialog = await screen.findByRole("dialog");
    await within(firstDialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(saveButton());
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => openBotSettings(EPIC_ID, BOT_ID));
    const reopened = await screen.findByRole("dialog");
    await within(reopened).findByText("general");
    const mention = nth(checkboxes("Mention"), 0);
    await user.click(mention);
    expect(isChecked(mention)).toBe(false);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    expect(isChecked(nth(checkboxes("Mention"), 0))).toBe(false);
  });
  it("does not let a Telegram claim outlive a closed and reopened bot dialog", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [{ provider: "telegram", state: "not_connected" }],
      claimGate: gate.promise,
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, false);
    const firstDialog = await screen.findByRole("dialog");
    const channels = within(firstDialog).getByRole("region", {
      name: "Channels",
    });
    await user.click(
      await within(channels).findByRole("button", { name: "Connect" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => openBotSettings(EPIC_ID, BOT_ID));
    const reopened = await screen.findByRole("dialog");
    await within(reopened).findByRole("region", { name: "Channels" });
    const readsBeforeClaimAnswer = opsOf(server, "channels.list").length;

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(opsOf(server, "channels.list")).toHaveLength(readsBeforeClaimAnswer);
    expect(within(reopened).getByText("Not connected")).not.toBeNull();
  });
  it("draws no Channels and asks the server for nothing when the bot's record names no owner, and Name still edits", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, null, false, false);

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
    openDialog(server, ownerId, false, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("textbox", { name: "Name" });

    expect(within(dialog).queryByText("I want this")).toBeNull();
    expect(within(dialog).queryByText("Not available yet")).toBeNull();
  });
});

describe("the picture a Save of a changed look sends", () => {
  const MASCOT_FAILED = "Couldn't save Mascot. Save again to retry.";
  const MOVED = "2026-12-12T11:00:00.000Z";

  /** What the server had been sent when the host was asked to save the look. */
  let sentAtAppearance: ReadonlyArray<string> = [];

  beforeEach(() => {
    sentAtAppearance = [];
  });

  /** The host applies a look it is asked to save: the bot's saved appearance becomes it. */
  function hostSavesTheLook(server: Server): void {
    host.onAppearanceWrite = (appearance) => {
      sentAtAppearance = server.requests.map((request) => request.op);
      if (!host.appearanceUpdated) return;
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      act(() => {
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [BOT_ID]: { ...state.chats.byId[BOT_ID], appearance },
            },
          },
        }));
      });
    };
  }

  /** A swatch of the dialog's quick row other than the colour the bot has. */
  function otherSwatch(): { readonly name: string; readonly hex: string } {
    const own = chatMascotColor(BOT_ID, null);
    const other = MASCOT_DEFAULT_COLORS.find((color) => color.hex !== own);
    if (other === undefined) throw new Error("no other swatch");
    return other;
  }

  /** The appearance the dialog saves once `otherSwatch` is picked. */
  function pickedAppearance(): ChatAppearance {
    return { ...savedChatAppearance(BOT_ID, null), color: otherSwatch().hex };
  }

  /** The upload the dialog sends for the picked look, against `expectedUpdatedAt`. */
  async function pickedUpload(expectedUpdatedAt: string): Promise<{
    readonly op: "picture.stage";
    readonly upload: {
      readonly taskId: string;
      readonly botOwnerKey: string;
      readonly botChatId: string;
      readonly pngBase64: string;
      readonly expectedUpdatedAt: string;
      readonly source: string;
    };
  }> {
    const appearance = pickedAppearance();
    return {
      op: "picture.stage",
      upload: {
        ...KEY,
        pngBase64: encodeBase64(mascotPng(chatMascot(BOT_ID, appearance))),
        expectedUpdatedAt,
        source: await botPictureSourceOf(appearance),
      },
    };
  }

  /** The dialog with its reads answered, the picture read included when the routes are on. */
  async function openReady(
    server: Server,
    pictureRoutes: boolean,
  ): Promise<HTMLElement> {
    host.methods.add("epic.setChatAppearance");
    hostSavesTheLook(server);
    openDialog(server, OWNER_ID, pictureRoutes, false);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("region", { name: "Channels" });
    if (server.state.bindings.length > 0) {
      await within(dialog).findByText("general");
    }
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      if (pictureRoutes) {
        expect(opsOf(server, "picture.get").length).toBeGreaterThan(0);
      }
    });
    return dialog;
  }

  async function pickOtherMascot(
    user: UserEvent,
    dialog: HTMLElement,
  ): Promise<void> {
    await user.click(
      within(dialog).getByRole("button", {
        name: `Mascot: ${otherSwatch().name}`,
      }),
    );
  }

  function newServer(init: Partial<Server["state"]>): Server {
    return createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      ...init,
    });
  }

  function newUser(): UserEvent {
    return userEvent.setup({
      advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
    });
  }

  /** Every picture write the server was sent, in order; the reads are not counted. */
  function pictureWrites(server: Server): string[] {
    return server.requests
      .map((request) => request.op)
      .filter((op) => op === "picture.stage" || op === "picture.update");
  }

  async function closed(): Promise<void> {
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
  }

  it("writes the appearance first, then stages the new look with its source against the picture read's version and names it under that version, and closes", async () => {
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(
      sentAtAppearance.filter(
        (op) => op !== "picture.get" && op.startsWith("picture."),
      ),
    ).toEqual([]);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toEqual([
      {
        op: "picture.update",
        write: { ...KEY, pictureId: "picture-1", expectedUpdatedAt: STAMP },
      },
    ]);
  });

  it("sends no picture request, and fails the Save on Mascot, when the host does not save the look", async () => {
    host.appearanceUpdated = false;
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
  });

  it("publishes on the next Save, without writing the look again, when the host applied it and its answer was lost", async () => {
    host.appearanceAnswerLost = true;
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  it("sends no picture when the stored one was drawn from the saved look, and closes", async () => {
    storedAppearance = savedChatAppearance(BOT_ID, null);
    const server = newServer({
      picture: storedPicture(await botPictureSourceOf(storedAppearance)),
    });
    const user = userEvent.setup();
    await openReady(server, true);

    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(0);
    expect(pictureWrites(server)).toEqual([]);
  });

  it("publishes the saved look, without writing it again, when the stored picture has no source", async () => {
    storedAppearance = savedChatAppearance(BOT_ID, null);
    const server = newServer({ picture: storedPicture(null) });
    const user = userEvent.setup();
    await openReady(server, true);

    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(0);
    expect(pictureWrites(server)).toEqual(["picture.stage", "picture.update"]);
    expect(opsOf(server, "picture.stage")[0]).toMatchObject({
      upload: { source: await botPictureSourceOf(storedAppearance) },
    });
  });

  it("writes the changed look and leaves the stored picture alone while Slack is off", async () => {
    const stored = storedPicture("an-earlier-look");
    const server = newServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      picture: stored,
    });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    expect(server.state.picture).toEqual(stored);
  });

  it("fails the Save on Mascot, with no stage, while the picture read has failed; once it recovers, Save again publishes without writing the look again", async () => {
    const server = newServer({ pictureFailure: { kind: "unavailable" } });
    host.methods.add("epic.setChatAppearance");
    hostSavesTheLook(server);
    openDialog(server, OWNER_ID, true, false);
    const user = userEvent.setup();
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await waitFor(() => {
      expect(opsOf(server, "picture.get").length).toBeGreaterThan(0);
      expect(queryClient.isFetching()).toBe(0);
    });

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    server.state.pictureFailure = null;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "picture"],
      });
    });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  /** What the channels read holds now: its status and the answer it keeps. */
  function channelsRead(): Array<{ status: string; data: unknown }> {
    return queryClient
      .getQueryCache()
      .findAll({ queryKey: ["bot-connector-settings", "channels"] })
      .map((query) => ({ status: query.state.status, data: query.state.data }));
  }

  async function readChannelsAgain(): Promise<void> {
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
  }

  /** Slack was shown enabled, its picture is another look's, and the host write is held. */
  async function saveWithHeldHostWrite(server: Server): Promise<{
    readonly dialog: HTMLElement;
    readonly release: () => void;
  }> {
    const gate = Promise.withResolvers<void>();
    host.appearanceGate = gate.promise;
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    await pickOtherMascot(user, dialog);
    await user.click(saveButton());
    await waitFor(() => {
      expect(host.appearanceWrites).toBe(1);
    });
    return { dialog, release: gate.resolve };
  }

  it("fails the Save on Mascot, with no stage, while the last channels read failed though Slack was shown enabled; once it recovers, Save again publishes without writing the look again", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    server.state.channelsFailure = { kind: "unavailable" };
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["error"]);
    });

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    server.state.channelsFailure = null;
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["success"]);
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  it("fails the Save on Mascot, with no stage, when the channels read fails while the host write is held; Save again then publishes without writing the look again", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { dialog, release } = await saveWithHeldHostWrite(server);
    server.state.channelsFailure = { kind: "unavailable" };
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["error"]);
    });

    release();

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    server.state.channelsFailure = null;
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["success"]);
      expect(saveButton().disabled).toBe(false);
    });
    await userEvent.setup().click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  it("closes the Save, with no picture sent, when Slack is turned off while the host write is held", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { release } = await saveWithHeldHostWrite(server);
    server.state.channels = [DISABLED_SLACK];
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.data)).toEqual([
        [DISABLED_SLACK],
      ]);
    });

    release();

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
  });

  /** Slack was shown enabled, its picture is another look's, and the stage's answer is held. */
  async function saveWithHeldStage(server: Server): Promise<{
    readonly dialog: HTMLElement;
    readonly release: () => void;
  }> {
    const gate = Promise.withResolvers<void>();
    server.state.pictureStageGate = gate.promise;
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    await pickOtherMascot(user, dialog);
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });
    return { dialog, release: gate.resolve };
  }

  it("closes the Save, with no picture sent, when Slack turns off while the host write is held, though the picture read had failed", async () => {
    const server = newServer({
      picture: storedPicture("an-earlier-look"),
      pictureFailure: { kind: "unavailable" },
    });
    const { release } = await saveWithHeldHostWrite(server);
    server.state.channels = [DISABLED_SLACK];
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.data)).toEqual([
        [DISABLED_SLACK],
      ]);
    });

    release();

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
  });

  it("closes the Save, with the staged picture left unnamed, when Slack turns off while the stage's answer is held", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { release } = await saveWithHeldStage(server);
    server.state.channels = [DISABLED_SLACK];
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.data)).toEqual([
        [DISABLED_SLACK],
      ]);
    });

    release();

    await closed();
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "picture.update")).toEqual([]);
  });

  it("fails the Save on Mascot, without naming the staged picture, when the channels read fails while the stage's answer is held; Save again stages anew and names it without writing the look again", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { dialog, release } = await saveWithHeldStage(server);
    server.state.channelsFailure = { kind: "unavailable" };
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["error"]);
    });

    release();

    await within(dialog).findByText(MASCOT_FAILED);
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "picture.update")).toEqual([]);
    server.state.channelsFailure = null;
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["success"]);
      expect(saveButton().disabled).toBe(false);
    });
    await userEvent.setup().click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toHaveLength(2);
    expect(opsOf(server, "picture.stage")[1]).toEqual(
      await pickedUpload(STAMP),
    );
    expect(opsOf(server, "picture.update")).toEqual([
      {
        op: "picture.update",
        write: { ...KEY, pictureId: "picture-2", expectedUpdatedAt: STAMP },
      },
    ]);
  });

  it("keeps the dialog open when the upload fails after the host saved the look; Save again sends the picture without writing the look again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = newServer({ pictureStageFailure: { kind: "unavailable" } });
    const user = newUser();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual(["picture.stage"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(pictureWrites(server)).toEqual(["picture.stage"]);
    server.state.pictureStageFailure = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([
      "picture.stage",
      "picture.stage",
      "picture.update",
    ]);
    expect(opsOf(server, "picture.stage")[1]).toEqual(
      await pickedUpload(STAMP),
    );
  });

  it("sends the naming once, never again, when it lost to newer settings; Save again stages against the fresh version without writing the look again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = newServer({});
    server.state.onPictureStaged = () => {
      // Another writer moves the settings after the stage answered.
      server.state.onPictureStaged = null;
      server.state.picture = { ...server.state.picture, updatedAt: MOVED };
    };
    const user = newUser();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    await waitFor(() => {
      expect(opsOf(server, "picture.get")).toHaveLength(2);
      expect(queryClient.isFetching()).toBe(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual(["picture.stage", "picture.update"]);
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")[1]).toEqual(
      await pickedUpload(MOVED),
    );
    expect(opsOf(server, "picture.update")[1]).toEqual({
      op: "picture.update",
      write: { ...KEY, pictureId: "picture-2", expectedUpdatedAt: MOVED },
    });
  });

  it("counts a naming whose answer was lost as landed when the settings now name the picture, with one update", async () => {
    const server = newServer({ pictureUpdateLost: true });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(opsOf(server, "picture.update")).toHaveLength(1);
    expect(server.state.picture.pictureId).toBe("picture-1");
    expect(host.appearanceWrites).toBe(1);
  });

  it("sends no picture request when the server does not serve the picture routes", async () => {
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, false);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(
      server.requests.filter((request) => request.op.startsWith("picture.")),
    ).toEqual([]);
    expect(host.appearanceWrites).toBe(1);
  });

  it("sends no naming, and fails the Save, when the sign-in moved to another account after the host saved the look", async () => {
    const server = newServer({});
    server.state.onPictureStaged = () => {
      server.moveClientIdentity("user-2");
    };
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "picture.update")).toEqual([]);
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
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
    openDialog(server, OWNER_ID, false, false);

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

const LINEAR_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: {
    scopeKinds: ["repo"],
    triggers: [
      {
        kind: "push",
        label: "Push",
        sender: "either",
        requiresExistingConversation: false,
        addressesBot: false,
        parameters: [{ key: "branch", type: "string", required: true }],
      },
    ],
  },
  installs: [{ installKey: "L1", accountDisplayName: null }],
};

const LINEAR_ROW: ConnectorBindingWrite = {
  ...binding("lt1", "repo:1", [
    { kind: "push", parameters: { branch: "main" } },
  ]),
  provider: "linear",
  installKey: "L1",
  ...KEY,
};

const JIRA_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: LINEAR_DESCRIPTOR.bindingSchema,
  installs: [{ installKey: "J1", accountDisplayName: null }],
};

const JIRA_ROW: ConnectorBindingWrite = {
  ...binding("jt1", "repo:9", [
    { kind: "push", parameters: { branch: "main" } },
  ]),
  provider: "jira",
  installKey: "J1",
  ...KEY,
};

function triggerInput(testId: string): HTMLInputElement {
  const element = screen.getByTestId(testId);
  if (!(element instanceof HTMLInputElement)) throw new Error(testId);
  return element;
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("the bot settings dialog's Triggers section", () => {
  it("offers no trigger cards while the descriptor route is off, and Save writes none", async () => {
    const server = createServer({ channels: [DISABLED_SLACK], bindings: [] });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, false);

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(within(dialog).queryByTestId("bot-triggers")).toBeNull();
    expect(
      within(dialog).queryByRole("heading", { name: "Triggers" }),
    ).toBeNull();
    expect(opsOf(server, "descriptors.list")).toHaveLength(0);
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("sends a trigger edit on the dialog Save and closes", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [LINEAR_DESCRIPTOR],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, true);

    const dialog = await screen.findByRole("dialog");
    const branch = await within(dialog).findByRole("textbox", {
      name: "branch",
    });
    fireEvent.change(branch, { target: { value: "release" } });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...LINEAR_ROW,
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("draws a stored row when the provider is listed with no installs, and does not draw GitHub", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [
        {
          provider: "github",
          bindingSchema: LINEAR_DESCRIPTOR.bindingSchema,
          installs: [{ installKey: "G1", accountDisplayName: "octocat" }],
        },
        { ...LINEAR_DESCRIPTOR, installs: [] },
      ],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, true);

    const dialog = await screen.findByRole("dialog");
    const branch = await within(dialog).findByRole("textbox", {
      name: "branch",
    });
    expect(branch).toBeTruthy();
    expect(
      within(dialog).getByTestId("bot-trigger-connectors-linear"),
    ).toBeTruthy();
    expect(within(dialog).queryByText("GitHub")).toBeNull();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("does not offer a provider the descriptor omits, and does not delete its row", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, true);

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
    });
    expect(within(dialog).queryByTestId("bot-triggers")).toBeNull();
    expect(within(dialog).queryByText("Linear")).toBeNull();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("shows the load failure when the descriptor read is unavailable, and writes nothing", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptorsFailure: { kind: "unavailable" },
    });
    openDialog(server, OWNER_ID, false, true);

    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("Couldn't load Triggers."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("textbox", { name: "branch" }),
    ).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("keeps a closed provider's edit when another provider's save lands", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW, JIRA_ROW],
      descriptors: [LINEAR_DESCRIPTOR, JIRA_DESCRIPTOR],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, true);

    const dialog = await screen.findByRole("dialog");
    const linear = await within(dialog).findByTestId(
      "bot-trigger-param-lt1-push-branch",
    );
    const jira = await within(dialog).findByTestId(
      "bot-trigger-param-jt1-push-branch",
    );
    fireEvent.change(linear, { target: { value: "release" } });
    fireEvent.change(jira, { target: { value: "held" } });
    server.state.optionsClosed = ["jira"];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });

    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-jt1-push-branch").disabled).toBe(
        true,
      );
    });
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
      "release",
    );
    await user.click(saveButton());

    expect(
      await screen.findByText("Couldn't save Triggers. Save again to retry."),
    ).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...LINEAR_ROW,
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);

    server.state.optionsClosed = [];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });
    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-jt1-push-branch").disabled).toBe(
        false,
      );
      expect(saveButton().disabled).toBe(false);
    });
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.update")).toHaveLength(2);
    expect(opsOf(server, "bindings.update")[0]).toMatchObject({
      op: "bindings.update",
      binding: { id: "lt1", installKey: "L1" },
    });
    expect(opsOf(server, "bindings.update")[1]).toMatchObject({
      op: "bindings.update",
      binding: {
        id: "jt1",
        installKey: "J1",
        triggers: [{ kind: "push", parameters: { branch: "held" } }],
      },
    });
  });

  it("draws no trigger cards from a warm descriptor cache when the route is off", async () => {
    let served = true;
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [LINEAR_DESCRIPTOR],
    });
    const user = userEvent.setup();
    warmTask(OWNER_ID);
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID);
    });
    const view = render(<BotSettingsDialogMount epicId={EPIC_ID} />, {
      wrapper: (props: { readonly children: ReactNode }) => (
        <Providers
          server={server}
          pictureRoutes={false}
          descriptorsRoute={served}
        >
          {props.children}
        </Providers>
      ),
    });

    expect(
      await screen.findByTestId("bot-trigger-service-linear"),
    ).toBeTruthy();
    const listed = opsOf(server, "descriptors.list").length;
    expect(listed).toBeGreaterThan(0);

    served = false;
    view.rerender(<BotSettingsDialogMount epicId={EPIC_ID} />);
    await waitFor(() => {
      expect(screen.queryByTestId("bot-trigger-service-linear")).toBeNull();
    });
    expect(screen.queryByTestId("bot-triggers")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "branch" })).toBeNull();

    cleanup();
    render(<BotSettingsDialogMount epicId={EPIC_ID} />, {
      wrapper: (props: { readonly children: ReactNode }) => (
        <Providers
          server={server}
          pictureRoutes={false}
          descriptorsRoute={false}
        >
          {props.children}
        </Providers>
      ),
    });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByTestId("bot-triggers")).toBeNull();
    expect(within(dialog).queryByText("Linear")).toBeNull();
    expect(
      within(dialog).queryByRole("textbox", { name: "branch" }),
    ).toBeNull();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "descriptors.list")).toHaveLength(listed);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
  });

  it("does not close a reopened dialog when an older save answers", async () => {
    const { server, held } = await saveWithHeldAnswer(null);

    act(() => {
      closeBotSettings();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    act(() => {
      openBotSettings(EPIC_ID, BOT_ID);
    });
    const reopened = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
        "old",
      );
    });
    fireEvent.change(
      within(reopened).getByTestId("bot-trigger-param-lt1-push-branch"),
      { target: { value: "fresh" } },
    );

    server.state.bindingUpdateGate = null;
    held.resolve();
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
      "fresh",
    );
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("gives a dialog opened again over a pending save its own form, which the old save's failure does not reach", async () => {
    const { server, held } = await saveWithHeldAnswer({ kind: "unavailable" });
    const pressedOn = useBotSettingsDialogStore.getState().target;

    act(() => {
      openBotSettings(EPIC_ID, BOT_ID);
    });
    const opening = useBotSettingsDialogStore.getState().target;
    expect(opening?.opening).not.toBe(pressedOn?.opening);
    const dialog = screen.getByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    expect(name).toHaveProperty("disabled", false);

    server.state.bindingUpdateGate = null;
    held.resolve();
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).toBe(opening);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.queryByText(/^Couldn't save/)).toBeNull();
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("drops an Archive confirm when the same bot is opened again, so it cannot archive", async () => {
    secondBot = true;
    host.methods.add("epic.setChatArchived");
    const server = createServer({ channels: [DISABLED_SLACK], bindings: [] });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, false);

    await openArchiveConfirm(user);
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID);
    });

    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(host.archived).toEqual([]);
  });

  it("keeps a dialog opened again open when an Archive confirmed on the earlier opening finishes", async () => {
    secondBot = true;
    host.methods.add("epic.setChatArchived");
    const gate = deferred();
    host.archiveGate = gate.promise;
    const server = createServer({ channels: [DISABLED_SLACK], bindings: [] });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false, false);

    await user.click(await openArchiveConfirm(user));
    await waitFor(() => {
      expect(host.archived).toEqual([BOT_ID]);
    });
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID);
    });
    const opening = useBotSettingsDialogStore.getState().target;

    gate.resolve();
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).toBe(opening);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

/**
 * Opens the dialog, edits the Linear branch, and presses Save; the server
 * answers the update with `failure` (null: stores it) and holds that answer.
 */
async function saveWithHeldAnswer(
  failure: Server["state"]["bindingUpdateFailure"],
): Promise<{
  readonly server: Server;
  readonly held: Deferred;
}> {
  const held = deferred();
  const server = createServer({
    channels: [DISABLED_SLACK],
    bindings: [LINEAR_ROW],
    descriptors: [LINEAR_DESCRIPTOR],
    bindingUpdateFailure: failure,
    bindingUpdateGate: held.promise,
  });
  const user = userEvent.setup();
  openDialog(server, OWNER_ID, false, true);

  const dialog = await screen.findByRole("dialog");
  const branch = await within(dialog).findByRole("textbox", {
    name: "branch",
  });
  fireEvent.change(branch, { target: { value: "old" } });
  await waitFor(() => {
    expect(saveButton().disabled).toBe(false);
  });
  await user.click(saveButton());
  await waitFor(() => {
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });
  return { server, held };
}

/** Presses Archive bot; answers the confirm's action button. */
async function openArchiveConfirm(user: UserEvent): Promise<HTMLElement> {
  const archiveBot = await screen.findByRole("button", { name: "Archive bot" });
  await waitFor(() => {
    expect(archiveBot).toHaveProperty("disabled", false);
  });
  await user.click(archiveBot);
  return screen.findByRole("button", { name: "Archive" });
}
