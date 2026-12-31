import type {
  ConnectorPress,
  ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import type { GithubChoice } from "@/components/settings/environment/connector-selection";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { useSyncExternalStore } from "react";
import type { ConnectorServicesFencedRead } from "@/hooks/environment/use-connector-services";

export type ConnectorForBot = Required<
  Pick<ConnectorPress, "bot" | "approvedInstall">
>;

/** What Connect receives. A vendor URL or a credential is never part of it. */
export interface UnifiedConnectorConnectInput {
  readonly environmentId: string;
  readonly catalogueId: string;
  /** False once the press's access, its sign-in, or the transcript computer moved. */
  readonly current: () => boolean;
  /**
   * The card is still on screen for the same person and proposal. A token
   * refresh or a reread list ends `current`, never this: once it is false the
   * press ends without a word.
   */
  readonly lifetime: () => boolean;
  /** The rendered services row. Connect retires this query and does not look one up. */
  readonly captured: ConnectorServicesFencedRead;
  /** The combined-list row on screen. Create is fenced to this snapshot. */
  readonly row: EnvironmentConnectorSummary;
  /** Connects a connected service again, for more than it may do now. */
  readonly again?: boolean | undefined;
  readonly githubConnected?: (choice: GithubChoice) => void;
  /** The bot it was pressed for, told which install the return verified. */
  readonly forBot: ConnectorForBot | null;
  /** Why the press did not connect. `failed` is the attempt's own view, when it left one. */
  readonly refused: (code: string, failed: ReturnView | null) => void;
}

export type UnifiedConnectorConnect = (
  input: UnifiedConnectorConnectInput,
) => Promise<void> | void;

let registered: UnifiedConnectorConnect | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readRegistered(): UnifiedConnectorConnect | null {
  return registered;
}

/**
 * Registers the Connect the service row already runs. The returned
 * function removes that registration when it is still the current one.
 * Until a function is registered, the proposal card leaves Connect disabled
 * and sends nothing.
 */
export function registerUnifiedConnectorConnect(
  connect: UnifiedConnectorConnect,
): () => void {
  registered = connect;
  emit();
  return () => {
    if (registered !== connect) return;
    registered = null;
    emit();
  };
}

export function useUnifiedConnectorConnect(): UnifiedConnectorConnect | null {
  return useSyncExternalStore(subscribe, readRegistered, readRegistered);
}
