import { QueryClientProvider } from "@tanstack/react-query";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  createContext,
  use,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  useBotChannelsForm,
  type BotChannelsForm,
  type BotSettingsFieldWrite,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import {
  useBotMentions,
  type BotMentionsForm,
} from "@/components/task-bots/bot-channels/use-bot-mentions";
import {
  CONNECT_FAILED,
  connectRefusalLine,
} from "@/components/settings/environment/connector-refusal";
import {
  useBotTriggers,
  type BotTriggersController,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { HostRuntimeContext } from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import { chatMascot } from "@/lib/task-bots/mascot-mark";
import { RunnerHostContext } from "@/providers/runner-host-context";
import type { ComputerClient } from "../../../../client";
import { createPlane, type Readable } from "../../../../live/directory/plane";
import { useReadable } from "../../../../live/directory/use-readable";
import { runnerHost } from "../../../auth/session";
import { useAppFocus } from "../../../settings/agents/runtime/pick";
import { connectConnector } from "../../../settings/agents/signin";
import { fleetOf } from "../../../settings/machine/fleet";
import { useNavigator } from "../../../shell/navigator";
import { toast } from "../../../shell/toast";
import { signInBinding } from "../../../tools/skills/sign-in";
import { failureText, onOwner, Refusal } from "../../writes";

/** What Channels and Triggers hold until the settings' Save sends it. */
export interface ConnectorForms {
  readonly mentions: BotMentionsForm;
  readonly channels: BotChannelsForm;
  readonly triggers: BotTriggersController;
  /** The bot's sandbox is gone for good: only removals still work. */
  readonly sandboxRemoved: boolean;
}

export interface ConnectorView extends ConnectorForms {
  /** Save is running, which locks every field. */
  readonly saving: boolean;
  /** The bot's name as typed, and whether it is not the saved one. */
  readonly name: string;
  readonly renamed: boolean;
}

/** What the shared connector hooks read. Every pushed page needs its own. */
export function ConnectorScope({ children }: { children: ReactNode }) {
  return (
    <RunnerHostContext value={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeContext value={signInBinding}>
          {children}
        </HostRuntimeContext>
      </QueryClientProvider>
    </RunnerHostContext>
  );
}

/** One set per open settings sheet. It needs a `ConnectorScope` above it. */
export function useConnectorForms({
  bot,
  botName,
  look,
  teamBot,
  canEdit,
  sandboxRemoved,
}: {
  bot: ConnectorBotKey;
  botName: string;
  /** The look a Save would leave; null while the bot has none saved. */
  look: ChatAppearance | null;
  teamBot: boolean;
  canEdit: boolean;
  sandboxRemoved: boolean;
}): ConnectorForms {
  useAppFocus();
  const mentions = useBotMentions(bot, canEdit, sandboxRemoved);
  const channels = useBotChannelsForm({
    mentionRows: mentions.installed.length > 0,
    mentionOpen: mentions.active !== null,
    bot,
    botName,
    teamBot,
    saved: { appearance: look, look: chatMascot(bot.botChatId, look) },
    canEdit,
    removalsOnly: sandboxRemoved,
  });
  const triggers = useBotTriggers({
    bot,
    services: [],
    now: () => new Date().toISOString(),
    newId: () => crypto.randomUUID(),
    canEdit,
    removalsOnly: sandboxRemoved,
  });
  return { mentions, channels, triggers, sandboxRemoved };
}

export function connectorWrites(
  forms: ConnectorForms | null,
): readonly BotSettingsFieldWrite[] {
  if (forms === null) return [];
  return [
    ...forms.channels.writes,
    ...forms.mentions.writes,
    ...forms.triggers.writes.map((write) => ({
      ...write,
      phase: "trigger" as const,
    })),
  ];
}

export function connectorsBlockSave(forms: ConnectorForms | null): boolean {
  return (
    forms !== null &&
    (forms.channels.saveBlocked ||
      forms.mentions.saveBlocked ||
      forms.triggers.saveBlocked)
  );
}

export type Service = ConnectorProviderId;

export interface ConnectorPages {
  readonly computer: ComputerClient;
  /** The computer that keeps the bot. */
  readonly hostId: string;
  readonly view: Readable<ConnectorView>;
  /** Signs in to a service for the bot's environment, over the sheet. */
  readonly connect: (
    provider: Service,
    visit: {
      /** Opens the service's own page even where it is already connected. */
      readonly reconnect: boolean;
      readonly onConnected: () => void;
      readonly onCancelled: () => void;
    },
  ) => void;
  readonly push: (title: string, body: ReactNode, onClose: () => void) => void;
}

const PagesContext = createContext<ConnectorPages | null>(null);
export const ConnectorPagesProvider = PagesContext.Provider;

export function useConnectorPages(): ConnectorPages {
  const pages = use(PagesContext);
  if (pages === null)
    throw new Error("useConnectorPages needs a ConnectorPagesProvider");
  return pages;
}

/** The forms as they stand, for a page pushed over the settings. */
export function useConnectorView(): ConnectorView {
  return useReadable(useConnectorPages().view);
}

/** What this render holds, for the pages pushed from it. */
export function useShared<T>(value: T): Readable<T> {
  const [plane] = useState(() => createPlane<T>(value, () => () => undefined));
  useLayoutEffect(() => plane.set(value), [plane, value]);
  return plane;
}

export function useConnectorPagesFor(
  computer: ComputerClient,
  hostId: string,
  view: ConnectorView,
): ConnectorPages {
  const go = useNavigator();
  const plane = useShared(view);
  return useMemo(() => {
    const pages: ConnectorPages = {
      computer,
      hostId,
      view: plane,
      connect: (provider, { reconnect, onConnected, onCancelled }) =>
        void signInTo(provider, reconnect).then(
          (connected) => (connected ? onConnected() : onCancelled()),
          (error: unknown) => {
            onCancelled();
            toast({
              tone: "error",
              message: failureText(error, CONNECT_FAILED),
            });
          },
        ),
      push: (title, body, onClose) =>
        go.push({
          title,
          onClose,
          render: () => (
            <ConnectorScope>
              <PagesContext value={pages}>{body}</PagesContext>
            </ConnectorScope>
          ),
        }),
    };
    function signInTo(provider: Service, reconnect: boolean): Promise<boolean> {
      return onOwner(computer, hostId, async (owner) => {
        const { status, environmentId } = await fleetOf(owner).own.value();
        if (status.principal === null)
          throw new Refusal(connectRefusalLine("environment_not_found"));
        const connected = await connectConnector({
          computer: owner,
          navigator: go,
          environmentId,
          catalogueId: connectorCatalogueIdForProvider(provider) ?? provider,
          reconnect,
        });
        return connected !== null;
      });
    }
    return pages;
  }, [computer, go, hostId, plane]);
}
