import {
  removeWebConnectorAttempts,
  webConnectorAttemptsKey,
} from "@traycer-clients/shared/auth/web-session/connector-attempts";
import {
  connectorAttemptRecordSchema,
  type ConnectorAttemptRecord,
  type ConnectorAttemptScope,
  type ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";

/** The server's cap on one attempt, every approval included (authn `totalMs`,
 * `service/connector-returns/ledger.ts`). */
const ATTEMPT_LIFETIME_MS = 1_800_000;

/**
 * The website's connector attempts, kept in this tab: a reload finds a running
 * one, and closing the tab ends them. A duplicated tab starts with a copy of
 * them; other tabs never see them. A record holds that attempt's private
 * verifier, so it goes nowhere else.
 */
export class WebConnectorReturnStore implements ConnectorReturnStore {
  /** What the browser would not keep for this tab. */
  private readonly memory = new Map<string, string>();

  async save(
    scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void> {
    const others = this.read(scope).filter(
      (held) => held.attemptId !== record.attemptId,
    );
    this.write(scope, [...others, record]);
  }

  async remove(scope: ConnectorAttemptScope, attemptId: string): Promise<void> {
    this.write(
      scope,
      this.read(scope).filter((held) => held.attemptId !== attemptId),
    );
  }

  async restore(
    scope: ConnectorAttemptScope,
  ): Promise<readonly ConnectorAttemptRecord[]> {
    // The app restores at each signed-in start, so what an earlier sign-in
    // left in this tab goes here.
    removeWebConnectorAttempts(storageKey(scope));
    const held = this.read(scope);
    // A second approval moves the deadline on the server, so a saved one that
    // has passed does not end the attempt. No record says when it began: a
    // whole lifetime past its saved deadline is over for certain.
    const live = held.filter(
      (record) => record.expiresAtMs + ATTEMPT_LIFETIME_MS > Date.now(),
    );
    if (live.length !== held.length) this.write(scope, live);
    return live;
  }

  /** A value an older or newer build wrote, or a broken one, reads as none. */
  private read(scope: ConnectorAttemptScope): ConnectorAttemptRecord[] {
    const key = storageKey(scope);
    try {
      const raw = this.memory.get(key) ?? sessionStorage.getItem(key);
      return raw === null
        ? []
        : connectorAttemptRecordSchema.array().parse(JSON.parse(raw));
    } catch {
      // The diagnostics would quote the record, verifier and all.
      return [];
    }
  }

  private write(
    scope: ConnectorAttemptScope,
    records: readonly ConnectorAttemptRecord[],
  ): void {
    const key = storageKey(scope);
    const serialized = JSON.stringify(records);
    try {
      if (records.length === 0) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, serialized);
      this.memory.delete(key);
    } catch {
      this.memory.set(key, serialized);
    }
  }
}

function storageKey(scope: ConnectorAttemptScope): string {
  return webConnectorAttemptsKey(scope.userId, scope.familyId);
}
