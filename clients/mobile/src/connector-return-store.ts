import { Capacitor, registerPlugin } from "@capacitor/core";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import {
  connectorAttemptRecordSchema,
  connectorAttemptScopeSchema,
  type ConnectorAttemptRecord,
  type ConnectorAttemptScope,
  type ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import { sha256Utf8Hex } from "@traycer/protocol/environment/canonical-sha256";
import { connectorReturnAttemptIdSchema } from "@traycer/protocol/environment/connector-returns";

interface PrivateStorage {
  read(input: {
    readonly partition: string;
  }): Promise<
    | { readonly available: true; readonly value: string | null }
    | { readonly available: false }
  >;
  write(input: {
    readonly partition: string;
    readonly value: string;
  }): Promise<void>;
  clear(): Promise<void>;
  readDeliveryHistory(): Promise<{ readonly history: string }>;
  writeDeliveryHistory(input: { readonly history: string }): Promise<void>;
}

const native = registerPlugin<PrivateStorage>("ConnectorReturnStorage");
const STATUS_RETENTION_MS = 24 * 60 * 60 * 1000;
const STORAGE_ERROR = "Connector return storage unavailable";

export function privateConnectorStorage(): PrivateStorage | null {
  return Capacitor.isNativePlatform() &&
    Capacitor.isPluginAvailable("ConnectorReturnStorage")
    ? native
    : null;
}

// Mobile has a single app WebView. Use the token store's own transaction
// queue so a logout cannot interleave a read/modify/write or a restore.
export class MobileConnectorReturnStore implements ConnectorReturnStore {
  private readonly storage = privateConnectorStorage();
  private memory: { readonly partition: string; value: string | null } | null =
    null;
  private cleanup: number | undefined;

  constructor(
    private readonly authnBaseUrl: string,
    private readonly withCredentials: <T>(
      run: (credentials: StoredCredentials | null) => Promise<T>,
    ) => Promise<T>,
  ) {}

  async save(
    scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void> {
    await this.access(scope, (records, cutoff) => {
      const next = connectorAttemptRecordSchema.parse(record);
      const previous = records.find((r) => r.attemptId === next.attemptId);
      if (
        next.expiresAtMs <= cutoff ||
        (previous !== undefined && previous.verifier !== next.verifier)
      ) {
        throw new Error(STORAGE_ERROR);
      }
      return [...records.filter((r) => r.attemptId !== next.attemptId), next];
    });
  }

  async remove(scope: ConnectorAttemptScope, attemptId: string): Promise<void> {
    await this.access(scope, (records) => {
      connectorReturnAttemptIdSchema.parse(attemptId);
      const next = records.filter((r) => r.attemptId !== attemptId);
      return next.length === records.length ? records : next;
    });
  }

  restore(
    scope: ConnectorAttemptScope,
  ): Promise<readonly ConnectorAttemptRecord[]> {
    return this.access(scope, null);
  }

  // Called on the credential queue itself. Losing access to private storage
  // cannot prevent logout. A future login gets a different partition.
  async endSession(): Promise<void> {
    window.clearTimeout(this.cleanup);
    this.memory = null;
    try {
      await this.storage?.clear();
    } catch {
      // Native errors must not reach sign-in diagnostics.
    }
  }

  private async access(
    expected: ConnectorAttemptScope,
    change:
      | ((
          records: readonly ConnectorAttemptRecord[],
          cutoff: number,
        ) => readonly ConnectorAttemptRecord[])
      | null,
  ): Promise<readonly ConnectorAttemptRecord[]> {
    try {
      const scope = connectorAttemptScopeSchema.parse(expected);
      return await this.withCredentials(async (credentials) => {
        if (
          credentials === null ||
          credentials.user.id !== scope.userId ||
          readAccessTokenFamilyId(credentials.token) !== scope.familyId
        ) {
          throw new Error(STORAGE_ERROR);
        }
        const partition = sha256Utf8Hex(
          JSON.stringify([
            new URL(this.authnBaseUrl).origin,
            scope.userId,
            scope.familyId,
          ]),
        );
        const raw = await this.read(partition);
        const stored =
          raw === null
            ? []
            : connectorAttemptRecordSchema.array().parse(JSON.parse(raw));
        const cutoff = Date.now() - STATUS_RETENTION_MS;
        const live = stored.filter((record) => record.expiresAtMs > cutoff);
        const next = change === null ? live : change(live, cutoff);
        if (next !== live || live.length !== stored.length) {
          const value = next.length === 0 ? null : JSON.stringify(next);
          if (this.memory !== null) this.memory.value = value;
          else if (value === null) await this.storage?.clear();
          else await this.storage?.write({ partition, value });
        }
        this.scheduleCleanup(scope, next);
        const now = Date.now();
        return next.filter((r) => r.expiresAtMs + STATUS_RETENTION_MS > now);
      });
    } catch {
      // Neither parser diagnostics nor a bridge rejection can escape here.
      throw new Error(STORAGE_ERROR);
    }
  }

  // Best-effort deletion while the phone stays awake. Reads enforce the
  // deadline independently, including after suspension or process death.
  private scheduleCleanup(
    scope: ConnectorAttemptScope,
    records: readonly ConnectorAttemptRecord[],
  ): void {
    window.clearTimeout(this.cleanup);
    if (records.length === 0) return;
    const first = records.reduce(
      (time, record) => Math.min(time, record.expiresAtMs),
      Infinity,
    );
    const delay = Math.max(1, first + STATUS_RETENTION_MS - Date.now());
    this.cleanup = window.setTimeout(
      () => {
        void this.access(scope, null).catch(() => {});
      },
      Math.min(delay, 2_147_483_647),
    );
  }

  private async read(partition: string): Promise<string | null> {
    if (this.memory?.partition === partition) return this.memory.value;
    this.memory = null;
    if (this.storage !== null) {
      const result = await this.storage.read({ partition });
      if (result.available) return result.value;
    }
    // No private backing for this login. Never use the web storage shim.
    this.memory = { partition, value: null };
    return null;
  }
}
