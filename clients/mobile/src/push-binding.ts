/**
 * The native push-binding store (`PushBindingPlugin.swift`,
 * `PushBindingPlugin.java`): the phone's authority for what authn is told
 * about its push binding, and in which order.
 *
 * Every push-token write this app makes is a signed stamp the native store
 * issues from its own state, never a body assembled in JS: the installation id,
 * a P-256 key that never leaves the Secure Enclave / Android Keystore, one
 * monotonic sequence for the binding and the switch edits, the current login
 * incarnation, and each account's muted set. authn orders every write by
 * those revisions (traycerai/traycer-internal#10895), so a register that
 * stalls on the network can never undo a sign-out or put back an older set.
 *
 * Native also delivers what must survive the WebView being frozen or the
 * process dying: the switch set at the background edge, and the sign-out
 * remove, which it journals atomically with closing the incarnation and
 * retries with bounded backoff (an iOS force quit or Android force-stop can
 * still cancel a handed-off send, owner ruling D1).
 *
 * Nothing reusable crosses this bridge: a stamp is signed bytes that can only
 * be replayed as themselves.
 */
import { registerPlugin } from "@capacitor/core";
import type {
  BindingAnswer,
  BindingEnvelope,
} from "@traycer-clients/shared/auth/push-token-fetcher";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";

/**
 * A committed credential state, in commit order (`MobileTokenStore`): the
 * value the commit wrote, never a later read, so a delayed startup read can
 * never overwrite a newer sign-in or sign-out.
 */
export interface CredentialCommit {
  readonly seq: number;
  readonly credentials: StoredCredentials | null;
}

/** A register the native store stamped: the body's fields, and the id `ack` takes back. */
export interface StampedRegister {
  readonly requestId: string;
  readonly token: string;
  readonly mutedSeverities: readonly string[];
  readonly binding: BindingEnvelope;
}

/** The journaled sign-out remove, for the web layer's own bearer copy. */
export interface StampedRemove {
  readonly requestId: string;
  /** The provider address it removes, for an authn that predates stamps; `null` when the phone had none. */
  readonly token: string | null;
  readonly binding: BindingEnvelope;
}

export interface PushBindingPluginSlice {
  /**
   * Once per process, before anything else: ensures the installation (id and
   * key) exists and fixes the compiled authn origin every background send is
   * held to. `bootId` fences commits of an earlier process.
   */
  boot(options: {
    readonly origin: string;
    readonly platform: "ios" | "android";
    readonly environment: "sandbox" | "production";
  }): Promise<{ readonly bootId: string }>;
  /**
   * Write-ahead cleanup record, before a destructive credential change (a
   * delete, or a sign-in replacing another login): the bearer that can still
   * authorise the signing-out login's cleanup. Used only once the committed
   * state proves the close (`transition`), and only for that one remove.
   */
  stageCleanup(options: {
    readonly userId: string;
    readonly familyId: string;
    readonly bearer: string;
  }): Promise<void>;
  /**
   * The committed credential state, in commit order. Absent, or another login,
   * closes the active incarnation and journals its signed remove atomically;
   * a new login opens a fresh incarnation; the same login keeps its own.
   */
  transition(options: {
    readonly bootId: string;
    readonly commitSeq: number;
    readonly present: boolean;
    readonly userId: string | null;
    readonly familyId: string | null;
  }): Promise<{
    readonly applied: boolean;
    readonly incarnation: number | null;
  }>;
  /** The provider address from the platform's registration callback; bumps its generation. */
  providerToken(options: {
    readonly token: string;
  }): Promise<{ readonly generation: number }>;
  /** The muted set native holds for `userId`, or `null` before any. */
  mutedSet(options: {
    readonly userId: string;
  }): Promise<{ readonly set: readonly string[] | null }>;
  /** Adopts a pre-native set once, only when native holds none, and not as a pending edit. */
  importMutedSet(options: {
    readonly userId: string;
    readonly set: readonly string[];
  }): Promise<void>;
  /** A switch edit for the active incarnation's account; refused for any other. */
  edit(options: {
    readonly incarnation: number;
    readonly set: readonly string[];
  }): Promise<void>;
  /** A signed register, or `null` when `incarnation` or `generation` is no longer current. */
  stampRegister(options: {
    readonly incarnation: number;
    readonly generation: number;
  }): Promise<{ readonly request: StampedRegister | null }>;
  /** The newest journaled sign-out remove, or `null`. */
  pendingRemove(): Promise<{ readonly request: StampedRemove | null }>;
  /**
   * authn's answer to a request native stamped. A `closed: legacy` answer to
   * the active incarnation's register (an app downgraded then upgraded again)
   * closes it and opens a fresh one for the same login: `reopen` is then
   * true, `incarnation` is the new one, and the web layer registers again.
   */
  ack(options: {
    readonly requestId: string;
    readonly status: number;
    readonly answer: BindingAnswer | null;
  }): Promise<{
    readonly reopen: boolean;
    readonly incarnation: number | null;
  }>;
}

export const PushBinding =
  registerPlugin<PushBindingPluginSlice>("PushBinding");
