import { answerWholeConfirmationFromFixture } from "@/hooks/chats/__tests__/whole-list-confirmation-fixture";
import { withRouter } from "@/__tests__/connector-router";
import type { ReactElement, ReactNode } from "react";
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
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  binding,
  buttonOf,
  signIn,
  signOut,
  withoutPictureRoutes,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";

/** Jira with mentions that can be narrowed to a project. */
export const MENTIONED_JIRA: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["project"],
    mentionScope: {
      key: "all",
      label: "All connected projects",
      narrowKind: "project",
    },
  },
  installs: [{ installKey: "L1", accountDisplayName: "Acme" }],
};

export const host = {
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
  /** The name of each rename the host was asked for. */
  renames: ((): string[] => [])(),
  /** Runs as a rename is asked for, with the name it saves. */
  onRename: (_name: string): void => undefined,
  /** What the host answers a description write with. */
  descriptionUpdated: true,
  /** The description of each description write the host was asked for. */
  descriptions: ((): Array<string | null> => [])(),
  /** Runs as a description write is asked for, with the description it saves. */
  onDescriptionWrite: (_description: string | null): void => undefined,
};

// Each test opts in to host methods. Without a running host, the other
// fields stay read-only and Save only writes to the fake connector server.
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: (
    _hostId: string | null,
    method: string | { readonly method: string },
  ) => host.methods.has(typeof method === "string" ? method : method.method),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
vi.mock(
  "@/hooks/environment/use-window-host-is-team-computer",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-window-host-is-team-computer")
    >()),
    useWindowHostOwnership: () => "not-team",
  }),
);
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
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
vi.mock("@/components/epic-canvas/canvas/use-rename-canvas-tab", () => ({
  useRenameCanvasTabCommit: () => (_tile: unknown, name: string) => {
    host.renames.push(name);
    host.onRename(name);
    return Promise.resolve(true);
  },
}));
vi.mock(
  "@/hooks/epic/use-epic-set-chat-description-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-chat-description-mutation")
    >()),
    useEpicSetChatDescription: () => ({
      mutateAsync: (input: { readonly description: string | null }) => {
        host.descriptions.push(input.description);
        host.onDescriptionWrite(input.description);
        return Promise.resolve({ updated: host.descriptionUpdated });
      },
    }),
  }),
);
vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-record-mutation-client")
    >()),
    useRecordWriteServingHostId: (hostId: string | null) => hostId,
  }),
);
export const EPIC_ID = "task-dialog-channels";
export const HOST_ID = "host-dialog-channels";
export const OWNER_ID = "owner-dialog-channels";
export const BOT_ID = "bot-dialog-channels";
export const VIEW_TAB_ID = "view-tab-dialog-channels";
export const KEY = {
  taskId: EPIC_ID,
  botOwnerKey: OWNER_ID,
  botChatId: BOT_ID,
} as const;

/** A stored row of this bot: the fixture's own key names another bot. */
export const STORED: ConnectorBindingWrite = {
  ...binding("b1", "channel:C1", [
    { kind: "thread_reply", parameters: {} },
    { kind: "mention", parameters: {} },
  ]),
  ...KEY,
};

/** The server's Discord read for a bot that is live in one Discord server. */
export const DISCORD_ONLY: BotConnectorSettingsResult = {
  kind: "ok",
  answer: {
    op: "discord.servers",
    discord: {
      environmentId: "env-1",
      servers: [
        {
          serverId: "1",
          name: "Alpha",
          state: "connected",
          install: {
            installKey: "00000000-0000-4000-8000-000000000001",
            ownershipGeneration: "55555555-5555-4555-8555-555555555555",
            credentialRevision: 1,
          },
          openUrl: "https://discord.com/channels/1",
          reconnectingSince: null,
          answersAsTraycer: false,
          bots: [
            {
              ...KEY,
              id: "33333333-3333-4333-8333-333333333333",
              title: "Triage Bot",
              canEdit: true,
              state: "live",
              name: "Triage Bot",
              refusal: null,
            },
          ],
          botCount: 1,
        },
      ],
      waiting: [],
      readsAllMessages: true,
    },
  },
};

export const PUSH_SCHEMA: ConnectorBindingSchema = {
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
};

export function triggerInput(testId: string): HTMLInputElement {
  const element = screen.getByTestId(testId);
  if (!(element instanceof HTMLInputElement)) throw new Error(testId);
  return element;
}

export interface Deferred {
  readonly promise: Promise<void>;
  resolve: () => void;
}

export function deferred(): Deferred {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const dialogState: {
  queryClient: QueryClient;
  /** The appearance the bot's record holds when the dialog opens; null: none saved. */
  storedAppearance: ChatAppearance | null;
  /** Whether the bot is the person's own; its key names its owner either way. */
  ownedByViewer: boolean;
  /** Whether the task holds a second bot, so this one may be archived. */
  secondBot: boolean;
  /** The task's further chats, such as the bot's workers. */
  otherChats: ReadonlyArray<ChatProjection>;
  /** What the person may do in the task; null: only look. */
  role: "owner" | null;
} = {
  queryClient: new QueryClient(),
  storedAppearance: null,
  ownedByViewer: true,
  secondBot: false,
  otherChats: [],
  role: "owner",
};

function warmTask(ownerId: string | null): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Triage Bot",
      userId: ownerId,
      ownedByViewer: dialogState.ownedByViewer,
      hostId: HOST_ID,
      chatKind: "bot",
      appearance: dialogState.storedAppearance ?? undefined,
    }),
    ...(dialogState.secondBot
      ? [
          chatProjection("bot-dialog-other", {
            title: "Other Bot",
            userId: ownerId,
            hostId: HOST_ID,
            chatKind: "bot",
          }),
        ]
      : []),
    ...dialogState.otherChats,
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  answerWholeConfirmationFromFixture(handle);
  handle.store.setState({
    snapshotLoaded: true,
    permissionRole: dialogState.role,
  });
}

function withProviders(server: Server, children: ReactNode): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={dialogState.queryClient}>
      <TooltipProvider>
        <BotConnectorSettingsClientContext value={server.client}>
          <EpicSessionContext.Provider value={handle}>
            <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
              {children}
            </EpicViewTabContext.Provider>
          </EpicSessionContext.Provider>
        </BotConnectorSettingsClientContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** Opens the bot's settings in a task whose bot is owned by `ownerId`. */
export function openDialog(
  server: Server,
  ownerId: string | null,
  pictureRoutes: boolean,
): void {
  openDialogAtTab(server, ownerId, pictureRoutes, "channels");
}

export function openDialogAtTab(
  server: Server,
  ownerId: string | null,
  pictureRoutes: boolean,
  tab: "profile" | "channels" | "triggers",
): void {
  if (!pictureRoutes) withoutPictureRoutes(server);
  openWindow(server, ownerId);
  // A bot with no key has no tabs: its window is the Profile fields alone.
  if (screen.queryByRole("tablist") === null) return;
  pickTab(
    { profile: "Profile", channels: "Channels", triggers: "Triggers" }[tab],
  );
}

function pickTab(label: string): void {
  act(() => {
    fireEvent.mouseDown(
      screen.getByRole("tab", { name: new RegExp(`^${label}`) }),
      { button: 0, ctrlKey: false },
    );
  });
}

/** Opens the bot's settings on no tab in particular, and picks none. */
export function openWindow(server: Server, ownerId: string | null): void {
  openWindowWith(server, ownerId, () =>
    openBotSettings(EPIC_ID, BOT_ID, null, null),
  );
}

/** Opens settings directly or draws the control that opens them. */
export function openWindowWith(
  server: Server,
  ownerId: string | null,
  open: (() => void) | ReactElement,
): void {
  warmTask(ownerId);
  if (typeof open === "function") act(open);
  render(
    <>
      {typeof open === "function" ? null : open}
      <BotSettingsDialogMount epicId={EPIC_ID} />
    </>,
    {
      wrapper: withRouter({
        Wrapper: ({ children }) => withProviders(server, children),
      }),
    },
  );
}

/** Every write the window has sent has been answered. */
export async function writesSettled(): Promise<void> {
  await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));
}

export function saveButton(): HTMLButtonElement {
  const button = screen.getByRole("button", { name: /^Save/ });
  if (!(button instanceof HTMLButtonElement)) throw new Error("Save");
  return button;
}

/** A new trigger's "Add", in `scope`. */
export function addTriggerButton(scope: HTMLElement): HTMLButtonElement {
  return buttonOf(within(scope).getByRole("button", { name: "Add" }));
}

export function setupDialogChannelsHooks(): void {
  beforeEach(() => {
    dialogState.queryClient = new QueryClient({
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
    dialogState.queryClient.clear();
    host.methods.clear();
    host.appearanceUpdated = true;
    host.appearanceWrites = 0;
    host.appearanceAnswerLost = false;
    host.appearanceGate = null;
    dialogState.storedAppearance = null;
    dialogState.ownedByViewer = true;
    dialogState.secondBot = false;
    dialogState.otherChats = [];
    host.archived = [];
    host.renames = [];
    host.onRename = () => undefined;
    host.descriptions = [];
    host.onDescriptionWrite = () => undefined;
    host.descriptionUpdated = true;
    dialogState.role = "owner";
    host.archiveGate = null;
    host.onAppearanceWrite = () => undefined;
    vi.useRealTimers();
    signOut();
  });
}
