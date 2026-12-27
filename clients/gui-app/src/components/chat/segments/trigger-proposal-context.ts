import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import { ChatViewerContext } from "../chat-status-capabilities";
import { createContext, useContext } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { BotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { WaitingTriggers } from "@/stores/chats/waiting-triggers";

export interface ConnectRequest {
  readonly blockId: string;
  readonly provider: ConnectorProviderId;
  readonly environmentId: string;
  readonly viewer: BotConnectorViewer;
}

export interface ProposalConfirmation {
  /** Null when the account was no longer offered on return. */
  readonly installKey: string | null;
  readonly github: GithubChoice | null;
  readonly environmentId: string;
}

/** The bot that a thread belongs to. */
export interface ThreadBot {
  readonly key: ConnectorBotKey;
  /** Its computer, which can differ from the thread's; null while unknown. */
  readonly hostId: string | null;
}

export interface TriggerProposalSession {
  /** The chat itself, as a bot's key. */
  readonly bot: ConnectorBotKey;
  /** Set in a thread, whose triggers and webhooks belong to its bot. */
  readonly threadBot?: ThreadBot | null;
  readonly hostId: string;
  /** The task tab that draws the chat. */
  readonly tabId?: string | undefined;
  readonly waitingTriggers?: WaitingTriggers | undefined;
  readonly canEdit: boolean;
  /**
   * Whether the chat is drawn from the last copy its computer published, which
   * that computer takes no answer through. `ProposalEditContext` stays false
   * there, and only what a server answers can be done.
   */
  readonly publishedCopy: boolean;
  readonly connecting: boolean;
  readonly connect: (request: ConnectRequest) => void;
  readonly confirmation: (
    request: ConnectRequest,
  ) => ProposalConfirmation | null;
}

export const TriggerProposalContext =
  createContext<TriggerProposalSession | null>(null);

/** Trigger settings belong to the bot even when the line is in a thread. */
export function useTriggerBot(): ConnectorBotKey | null {
  const session = useContext(TriggerProposalContext);
  return session?.threadBot?.key ?? session?.bot ?? null;
}

/** Connectors can be proposed in a worker chat, without a bot key. */
export const ProposalEditContext = createContext(false);

export function useCanEditProposals(): boolean {
  const editable = useContext(ProposalEditContext);
  const viewer = useContext(ChatViewerContext);
  return editable && !viewer;
}

/** False unless the chat's own page says that messages can be written in it. */
export const ProposalWriteContext = createContext(false);

/**
 * Whether the person may write in the chat. In a team bot's chat every member
 * of its environment may, whose other cards may still be somebody else's.
 */
export function useCanWriteBesideProposals(): boolean {
  const writable = useContext(ProposalWriteContext);
  const viewer = useContext(ChatViewerContext);
  return writable && !viewer;
}

/** Whether "Not now" on a Connect card is this person's to press. */
export const ProposalDismissConnectContext = createContext(false);

export function useCanDismissConnect(): boolean {
  const dismisses = useContext(ProposalDismissConnectContext);
  const viewer = useContext(ChatViewerContext);
  return dismisses && !viewer;
}
