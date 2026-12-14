import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  binding,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotPictureRoutesContext } from "@/hooks/bot-connectors/bot-picture-upload";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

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
};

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

export const dialogState: {
  queryClient: QueryClient;
  /** The appearance the bot's record holds when the dialog opens; null: none saved. */
  storedAppearance: ChatAppearance | null;
  /** Whether the task holds a second bot, so this one may be archived. */
  secondBot: boolean;
} = {
  queryClient: new QueryClient(),
  storedAppearance: null,
  secondBot: false,
};

function warmTask(ownerId: string | null): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Triage Bot",
      userId: ownerId,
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
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true, permissionRole: "owner" });
}

function withProviders(
  server: Server,
  pictureRoutes: boolean,
  children: ReactNode,
): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={dialogState.queryClient}>
      <TooltipProvider>
        <BotConnectorSettingsClientContext value={server.client}>
          <BotPictureRoutesContext value={pictureRoutes}>
            <EpicSessionContext.Provider value={handle}>
              <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
                {children}
              </EpicViewTabContext.Provider>
            </EpicSessionContext.Provider>
          </BotPictureRoutesContext>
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
  warmTask(ownerId);
  act(() => {
    openBotSettings(EPIC_ID, BOT_ID, null, null);
  });
  render(<BotSettingsDialogMount epicId={EPIC_ID} />, {
    wrapper: (props: { readonly children: ReactNode }) =>
      withProviders(server, pictureRoutes, props.children),
  });
}

export function saveButton(): HTMLButtonElement {
  const button = screen.getByRole("button", { name: /^Save/ });
  if (!(button instanceof HTMLButtonElement)) throw new Error("Save");
  return button;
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
    dialogState.secondBot = false;
    host.archived = [];
    host.archiveGate = null;
    host.onAppearanceWrite = () => undefined;
    vi.useRealTimers();
    signOut();
  });
}
