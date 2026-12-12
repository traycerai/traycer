import type { Query, QueryClient } from "@tanstack/react-query";
import type { ConnectorServiceActionSnapshot } from "@traycer/protocol/environment/connector-installs";
import { useSyncExternalStore } from "react";
import type {
  ConnectorServicesAnswerScope,
  ConnectorServicesAuth,
} from "@/hooks/environment/use-connector-services";

/** The rendered services row. Connect retires this query and does not look one up. */
export interface UnifiedConnectorConnectCapture {
  readonly client: QueryClient;
  readonly auth: ConnectorServicesAuth;
  readonly answer: ConnectorServicesAnswerScope;
  readonly query: Query;
}

/** What Connect receives. A vendor URL or a credential is never part of it. */
export interface UnifiedConnectorConnectInput {
  readonly environmentId: string;
  readonly catalogueId: string;
  /** False once the rendered answer, its sign-in, or the transcript computer moved. */
  readonly current: () => boolean;
  /**
   * The press's sign-in and view, without its rendered answer. A write's own
   * refresh ends `current`, so only this decides what may follow that write:
   * the hand-off, the page it opens, and the step still owed after it.
   */
  readonly lifetime: () => boolean;
  readonly captured: UnifiedConnectorConnectCapture;
  /** The combined-list row on screen. Create is fenced to this snapshot. */
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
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
