import type { AuthService } from "@/lib/auth/auth-service";
import type { QueryClient } from "@tanstack/react-query";
import type { EnvironmentCloudSend } from "@/lib/environment/environment-cloud-calls";
import type { EnvironmentCloudAnswers } from "@/hooks/environment/use-environment-cloud";

export interface DetailsSubject {
  readonly environmentId: string;
  /** Built-ins: secret, member, plan, host_settings, move and sandbox.
   * Open to additional providers without changing the drawer contract.
   */
  readonly kind: string;
  readonly key: string;
  /**
   * The role the surface that opened the drawer knows its subject holds,
   * where a read cannot answer it: a member's role is committed inside the
   * item's value, and `environment.history` ships no values. Absent for every
   * other kind.
   */
  readonly roleLabel?: string | null;
}

export type DetailsReaderScope = "full" | "own" | "status_only";

export interface DetailsRecovery {
  readonly kind: "repair" | "install" | "retry" | "overview";
  readonly hostId: string;
}

/** Metadata only: never add values, tokens, credentials or arbitrary payloads.
 * Host names and actor labels must already be authorized by the provider.
 */
export interface DetailsHostStatus {
  readonly hostId: string;
  readonly name: string;
  readonly item: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly at: number | null;
  readonly lastReportedAt: number | null;
  readonly recovery: DetailsRecovery | null;
}

export interface DetailsItemStatus {
  readonly subject: DetailsSubject;
  readonly title: string;
  readonly summary: string;
  /** Left out of the row when `null`: a time the app doesn't have. */
  readonly at: number | null;
  /** The item has an unfinished step Retry repeats (a secret's removal). */
  readonly retryable: boolean;
}

/** Value-free current evidence, already filtered to the reader's authority. */
export interface DetailsStatus {
  readonly summary: string;
  readonly currentVersion: string | null;
  readonly changedBy: string | null;
  readonly changedAt: number | null;
  readonly reason: string | null;
  readonly hosts: readonly DetailsHostStatus[];
  /** The subject has an unfinished secret removal Retry can resume. */
  readonly retryable?: boolean;
  /** Page-level entries, including retained removed-secret metadata. */
  readonly items?: readonly DetailsItemStatus[];
}

export interface DetailsHistoryEntry {
  readonly at: number;
  readonly actor: {
    readonly label: string;
    readonly tombstoned: boolean;
  } | null;
  readonly operation: string;
  readonly outcome: string;
  readonly hosts: readonly DetailsHostStatus[];
}

/**
 * The `outcome` authn writes for a cleanup confirmed on a host that no longer
 * exists, and the one entry whose `actor` is a HOST rather than a person.
 * `outcome` is an open string, so nothing here type-checks against the
 * producer: it is `authn-v3/src/service/environments/history.ts`, which
 * derives the destroyed host's name once and uses it for both this outcome
 * and that actor. A rename there lands on this constant, and nowhere else.
 */
export const HOST_DESTROYED_OUTCOME = "host_destroyed";

/** Value-free history: server readerScope governs both display and export. */
export interface DetailsHistory {
  readonly readerScope: DetailsReaderScope;
  readonly entries: readonly DetailsHistoryEntry[];
}

/** A typed, value-free export. No unstructured diagnostic payload is allowed. */
export interface DetailsExport {
  readonly subject: DetailsSubject;
  readonly title: string;
  readonly exportedAt: number;
  readonly status: DetailsStatus;
  readonly history: DetailsHistory;
}

/** All three results contain metadata only, never a setting or secret value.
 * Providers recheck authorization on retrieval and filter names themselves;
 * the drawer must not infer authorization from local membership or host data.
 */
export interface DetailsEntry {
  readonly subject: DetailsSubject;
  readonly title: string;
  readonly status: () => DetailsStatus;
  readonly history: () => DetailsHistory;
  readonly exportDiagnostics: () => Promise<DetailsExport>;
}

export interface DetailsProviderContext {
  readonly auth: AuthService | null;
  /** Every read it makes goes on the sign-in current when this provider began. */
  readonly environmentCloud: EnvironmentCloudSend;
  /** The history, on the same sign-in, read only through its `shown`. */
  readonly environmentAnswers: EnvironmentCloudAnswers;
  readonly queryClient: QueryClient;
  /**
   * This app's own computer as the drawer was opened for it; null where the
   * app runs on none. Its entry is keyed by it, so the drawer reads again
   * once it is known or moves.
   */
  readonly ownHostId: string | null;
}

export type DetailsProvider = (
  subject: DetailsSubject,
  context: DetailsProviderContext,
) => Promise<DetailsEntry>;

const providers = new Map<string, DetailsProvider>();

/** Register a provider of authorized, value-free evidence for one kind. */
export function registerDetailsProvider(
  kind: string,
  provider: DetailsProvider,
): () => void {
  providers.set(kind, provider);
  return () => {
    if (providers.get(kind) === provider) providers.delete(kind);
  };
}

export function getDetailsProvider(kind: string): DetailsProvider | null {
  return providers.get(kind) ?? null;
}
