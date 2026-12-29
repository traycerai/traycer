/**
 * Mobile push lifecycle: permission, APNs/FCM token registration against
 * authn-v3, and tap-to-open relay into the GUI's notification activation path.
 *
 * Everything here is BEST-EFFORT around the login session: a denied
 * permission or a failed HTTP call costs pushes, not notifications (the
 * in-app feed and its poll are unaffected). Accordingly the lifecycle paths
 * below never throw into a caller; registration failures update Settings and
 * report a fixed failure category through the existing mobile Sentry channel.
 *
 * The permission methods behind `IRunnerHost.pushPermission` propagate plugin
 * failures, and `setMutedSeverities()` propagates storage failures. A muted-set
 * read falls back to `[]` for unreadable or malformed storage. These methods
 * answer a person looking at Settings, where the GUI renders a rejection (the
 * query shows an error row, the mutation raises a toast). Wrapping a rejection in
 * this file's `logPushFailure` would fabricate a state and silently delete the
 * designed error surface. Their registration side effects stay swallowed, as
 * above.
 *
 * One asymmetry is worth knowing. EXPLICIT revocation (sessions panel,
 * revoke-all) cascades the token row away server-side - but plain sign-out is
 * LOCAL-ONLY (it deletes the stored credential without revoking the session
 * family), so the sign-out `remove` call below is the primary cleanup for
 * that path. If it fails, the row stays deliverable until the family is
 * revoked, the token rebinds, or authn's reaper collects it once the
 * family's sessions expire.
 *
 * Tap handling deliberately re-enters the GUI through the SAME sink native
 * desktop notifications use - `IRunnerHost.notifications.onClick` - so the
 * focus bridge, activation guards and read-acknowledgment all apply unchanged.
 * Taps that arrive before the GUI subscribes (a cold start, where Capacitor
 * retains the launching tap until a JS listener attaches) are buffered here
 * and replayed on subscribe.
 */
import type { PluginListenerHandle } from "@capacitor/core";
import { captureMessage, withScope } from "@sentry/browser";
import { hostNotificationSeveritySchema } from "@traycer/protocol/host/notifications/host-notifications";
import type {
  PushPermissionState,
  PushRegistrationState,
  PushSeverity,
  StoredCredentials,
  SystemResumeEvent,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import {
  readAccessTokenExpiryMs,
  readAccessTokenFamilyId,
} from "@traycer-clients/shared/auth/jwt-exp";
import type {
  DevicePushEnvironment,
  DevicePushPlatform,
  PushTokenFetchResult,
  RegisterDevicePushTokenFn,
  RemoveDevicePushTokenFn,
} from "@traycer-clients/shared/auth/push-token-fetcher";
import type {
  CredentialCommit,
  PushBindingPluginSlice,
  NativeRegisterResult,
} from "./push-binding";
import { pushRecipient } from "./delivered-notifications";
import { approvedBuildAndPhoneDetails } from "./sentry";

/**
 * How long a scheduled re-registration waits for the next reason to send
 * before it goes: a muted-set change, or a want that moved while a request
 * was on the wire. A person flipping switches back and forth sends only the
 * state they land on, not the ones in between.
 */
const SCHEDULED_REGISTRATION_DELAY_MS = 1_000;
const PROVIDER_REGISTRATION_TIMEOUT_MS = 20_000;
/**
 * How long an expired-looking bearer is held back for the refresh that is
 * about to replace it before it is sent anyway and authn decides.
 */
const EXPIRED_BEARER_GRACE_MS = 15_000;
// At most four routine refreshes an hour per device. A refresh that brings back
// an address this account already holds costs no registration budget; a
// rotated address is charged like any new one. The first resume always
// refreshes.
const RESUME_REVALIDATION_INTERVAL_MS = 15 * 60_000;

/** Capacitor's PermissionState, spelled out (no type dep on the plugin). */
export type CapacitorPushPermissionState =
  | "prompt"
  | "prompt-with-rationale"
  | "granted"
  | "denied";

/**
 * Capacitor's four states down to the three the shared contract speaks
 * (`IRunnerHost.pushPermission`). `prompt-with-rationale` is Android's "denied
 * once, the OS will still allow one more ask" - from the GUI's side that is
 * indistinguishable from a first ask, so it collapses to `prompt` and the row
 * keeps offering Enable. This file stays the only place that knows the
 * plugin's vocabulary.
 */
export function toPushPermissionState(
  state: CapacitorPushPermissionState,
): PushPermissionState {
  if (state === "granted") return "granted";
  if (state === "denied") return "denied";
  return "prompt";
}

export interface PushRegistrationToken {
  readonly value: string;
}

export interface PushRegistrationError {
  readonly error: string;
}

export interface PushNotificationAction {
  readonly actionId: string;
  readonly notification: {
    readonly data: unknown;
  };
}

/**
 * The slice of `@capacitor/push-notifications` this module drives. Tests fake
 * this boundary; `main.tsx` passes the real plugin, which satisfies it
 * structurally.
 */
export interface PushNotificationsPluginSlice {
  checkPermissions(): Promise<{
    readonly receive: CapacitorPushPermissionState;
  }>;
  requestPermissions(): Promise<{
    readonly receive: CapacitorPushPermissionState;
  }>;
  register(): Promise<void>;
  addListener(
    eventName: "registration",
    listener: (token: PushRegistrationToken) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "registrationError",
    listener: (error: PushRegistrationError) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "pushNotificationActionPerformed",
    listener: (action: PushNotificationAction) => void,
  ): Promise<PluginListenerHandle>;
}

/**
 * What registration actually needs from `ITokenStore` (which satisfies this
 * structurally): the stored credential and its change feed. The mobile store
 * also reports each committed state in commit order and lets push stage a
 * login's sign-out cleanup before a destructive change; without those the
 * native push binding stays unused and registration works as released.
 */
export interface PushTokenSource {
  get(): Promise<StoredCredentials | null>;
  subscribe(listener: (change: TokenStoreChange) => void): Disposable;
  subscribeCommits?(listener: (commit: CredentialCommit) => void): Disposable;
  announceCurrent?(): Promise<void>;
  setBeforeDestructiveChange?(
    hook: ((current: StoredCredentials) => Promise<void>) | null,
  ): void;
}

/** Foreground resume rechecks permission and periodically repairs registration. */
export interface SystemResumeSource {
  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable;
}

export interface PushRegistrationTarget {
  readonly platform: DevicePushPlatform;
  readonly environment: DevicePushEnvironment;
}

/**
 * How a Capacitor platform name becomes the `(platform, environment)` pair
 * authn is told about, or `null` where OS push does not exist at all (the dev
 * `web` entry).
 *
 * The two providers differ in exactly one way here. APNs really does have two
 * gateways, and which one a token is valid on is fixed by the build's
 * `aps-environment` entitlement: debug signing means `development`, so a
 * dev-served bundle must say `sandbox` or the sender addresses the wrong
 * gateway and the push silently vanishes. FCM has no such split - one project,
 * one token namespace - so Android is always `production`, and authn actively
 * rejects `android` + `sandbox` as a caller bug rather than accepting a value
 * it cannot honour.
 */
export function pushRegistrationTarget(
  capacitorPlatform: string,
  isDevBuild: boolean,
): PushRegistrationTarget | null {
  if (capacitorPlatform === "ios") {
    return {
      platform: "ios",
      environment: isDevBuild ? "sandbox" : "production",
    };
  }
  if (capacitorPlatform === "android") {
    return { platform: "android", environment: "production" };
  }
  return null;
}

export interface MobilePushRegistrationOptions {
  readonly plugin: PushNotificationsPluginSlice;
  readonly authnBaseUrl: string;
  readonly platform: DevicePushPlatform;
  readonly environment: DevicePushEnvironment;
  readonly registerToken: RegisterDevicePushTokenFn;
  readonly removeToken: RemoveDevicePushTokenFn;
  /**
   * The native push-binding store (`push-binding.ts`). When present, every
   * register and the sign-out remove carry its signed stamp, switch edits are
   * recorded natively first, and native delivers the switch set and the
   * sign-out remove even after the WebView is frozen or the process dies.
   */
  readonly binding?: PushBindingPluginSlice | null;
}

interface ProviderHandoff {
  readonly token: string;
  readonly generation: Promise<number | null>;
  /** Terminal for this handoff while its credential and set stay unchanged. */
  terminalGeneration: number | null;
}

/** What can answer a scheduled send before it reaches the wire. */
type RegistrationReason = "strict" | "coalescible" | "native-ask" | "retry";

interface RegistrationProbe {
  readonly credential: number;
  readonly registration: number;
}

export class MobilePushRegistration {
  private started = false;
  private state: PushRegistrationState = "pending";
  private readonly registrationHandlers = new Set<() => void>();
  private providerRegistration: { timer: number; probe: number | null } | null =
    null;
  // A sign-out and a later sign-in may publish the same bearer again.
  private credentialRevision = 0;
  private registrationRevision = 0;
  private lastResumeRevalidationAt: number | null = null;
  /** Provider token from the plugin's `registration` event. */
  private deviceToken: string | null = null;
  // A refresh can fail before returning an address. Sign-out must still remove
  // the last address we registered: plain sign-out does not revoke its family.
  private cleanupToken: string | null = null;
  /**
   * Latest access token seen while signed in. Retained IN MEMORY ONLY so the
   * sign-out unregister has a bearer to send - the token-store change event
   * fires after the credential is already deleted, and plain sign-out does
   * not revoke the session family, so this bearer is normally still accepted
   * by authn for exactly the remove call it is retained for.
   */
  private bearerToken: string | null = null;
  /** The expired-looking bearer held back, and when its grace ends (see `registerCurrentToken`). */
  private expiredBearerHold: {
    readonly bearer: string;
    readonly graceEndsAt: number;
  } | null = null;
  /**
   * `userId:deviceToken:<sorted muted set>` last accepted by the server (see
   * `registrationKey`), or `null` when that is not known. A routine bearer
   * rotation (which also fires the token-store change event) leaves all
   * three unchanged, so it re-sends nothing; a provider-token rotation or a
   * muted-set change is a mismatch, and every path that compares the key
   * sends again. Resume periodically bypasses this key because the server can
   * prune a row without notifying the app. Cleared while a request is on the wire and set only on an
   * accepted response, so a failed or lost request stays a mismatch for the
   * next edge to retry (see `registerCurrentToken`).
   */
  private lastRegisteredKey: string | null = null;
  /** At most one registration request on the wire at a time. */
  private registrationInFlight: {
    readonly bearer: string;
    readonly token: string;
    readonly revision: number;
    dispatched: boolean;
    probe: boolean;
  } | null = null;
  /** A registration asked for while one was in flight; sent once it settles. */
  private registrationDeferred = false;
  /** Provider or credential notifications that a confirmed native write can satisfy. */
  private coalescibleRegistrationDeferred:
    | "ordinary"
    | RegistrationProbe
    | null = null;
  /**
   * Sends between their start and their request (the permission and
   * credential checks of a scheduled send, a resume, a Retry or a credential
   * change). Native's own request made meanwhile waits for them, as for a
   * request in flight.
   */
  private registrationsStarting = 0;
  /** Strict sends still owed after the timer fires, including permission waits. */
  private strictSendsStarting = 0;
  /**
   * Native's own request for a registration, made while one was starting or
   * in flight: decided once that one's answer is recorded, or once it ends
   * without a request (`askNativeRegistration`).
   */
  private nativeAskDeferred = false;
  private scheduledRegistration: {
    readonly timer: number;
    readonly reason: RegistrationReason;
    readonly probe: RegistrationProbe | null;
  } | null = null;
  /** Lets a send awaiting permission recognize a confirmation during that wait. */
  private nativeConfirmations = 0;
  private userId: string | null = null;
  private clickHandler: ((payload: unknown) => void) | null = null;
  private readonly pendingClicks: unknown[] = [];
  /**
   * The login session `start()` was given, retained so the register-once path
   * can also be driven by a caller that has no token source of its own - the
   * Settings row's `request()`. `null` until `start()` runs (tests that only
   * exercise the permission reads never start it).
   */
  private tokenSource: PushTokenSource | null = null;
  /** The native store's process boot, or `null` when it is unavailable. */
  private bindingBoot: Promise<string | null> | null = null;
  private bindingMode: "native" | "legacy-dev" | null = null;
  /**
   * Every committed credential state is applied to the native store on this
   * chain, in commit order; work that depends on the incarnation awaits it.
   */
  private commitsApplied: Promise<void> = Promise.resolve();
  /** The active incarnation native reported for the latest applied commit. */
  private incarnation: number | null = null;
  /**
   * Native's muted set per account, as last read or written: what a stamped
   * register carries. The localStorage cache follows it on a best-effort
   * basis, so registration keys are taken from here first.
   */
  private readonly nativeMuted = new Map<string, readonly PushSeverity[]>();
  /**
   * The login (account and session family) native holds `incarnation` for,
   * or `null` when no login is bound: every stamp and edit is fenced to it.
   */
  private bindingLogin: {
    readonly userId: string;
    readonly familyId: string;
  } | null = null;
  /** Startup reconciliation: the stored state announced as the first commit. */
  private bindingReady: Promise<void> = Promise.resolve();
  /**
   * Session families native opened an incarnation for in this process. Their
   * sign-out cleanup is native's alone (the journaled signed remove).
   */
  private readonly boundFamilies = new Set<string>();
  /**
   * A commit native could not record (a transient store failure). Until it
   * applies, or a newer commit does, nothing is sent for the login: neither a
   * stamp native cannot issue nor an unstamped write that could undo a close.
   */
  private failedCommit: CredentialCommit | null = null;
  private commitRetryTimer: number | null = null;
  private commitRetryAttempt = 0;
  /**
   * The episode of retries of a register native could not take or confirm
   * (see `retryNativeRegister`), named by native's own incarnation and
   * provider generation (`null` while the handoff fails): it holds no
   * credential or address. `terminal` while its last answer was final,
   * `reported` once its failure has been reported.
   */
  private nativeRetry: {
    readonly incarnation: number;
    readonly generation: number | null;
    readonly attempts: number;
    readonly terminal: boolean;
    readonly reported: boolean;
  } | null = null;
  /** The unstamped sign-out removes not yet answered; null with none. */
  private signOutRemoves: Promise<unknown> | null = null;
  /**
   * The provider address last handed to native, with the generation native
   * gave it (`null` when the handoff failed). One record, so a generation is
   * never read for another address.
   */
  private providerHandoff: ProviderHandoff | null = null;
  /** Only one register can be comparing its answer to a pending handoff. */
  private interruptGenerationCheck: (() => void) | null = null;

  constructor(private readonly options: MobilePushRegistrationOptions) {}

  /**
   * Attaches the plugin listeners and starts following the token store and
   * the shell's resume edge. Called once from bootstrap; listeners attach as
   * early as possible so a cold-start tap (retained by Capacitor until a
   * listener exists) is captured even though the GUI subscribes later.
   */
  start(tokenStore: PushTokenSource, systemResume: SystemResumeSource): void {
    if (this.started) return;
    this.started = true;
    this.tokenSource = tokenStore;
    const binding = this.options.binding ?? null;
    if (binding !== null) {
      void binding
        .addListener("registrationRequired", () => {
          this.lastRegisteredKey = null;
          if (this.registrationInFlight || this.registrationsStarting > 0) {
            this.nativeAskDeferred = true;
            return;
          }
          this.askNativeRegistration();
        })
        .catch(logPushFailure("attach binding listener"));
      this.startBinding(binding, tokenStore);
    }

    void this.options.plugin
      .addListener("registration", (token) => {
        // First: the platform's callback is the authority on the provider
        // address, and its generation fences any stamp built from an older one.
        if (binding !== null) {
          this.interruptGenerationCheck?.();
          this.providerHandoff = {
            token: token.value,
            terminalGeneration: null,
            generation:
              this.bindingBoot
                ?.then(async () =>
                  this.bindingMode === "native"
                    ? (await binding.providerToken({ token: token.value }))
                        .generation
                    : null,
                )
                .catch(() => null) ?? Promise.resolve(null),
          };
        }
        const probe =
          this.providerRegistration?.probe === this.credentialRevision;
        this.clearProviderRegistrationTimer();
        this.deviceToken = token.value;
        this.cleanupToken = token.value;
        void this.registerCurrentToken("coalescible", probe);
      })
      .catch(() => this.failProviderRegistration("listener-error"));
    void this.options.plugin
      .addListener("registrationError", () => {
        this.failProviderRegistration("provider-error");
      })
      .catch(() => this.failProviderRegistration("listener-error"));
    void this.options.plugin
      .addListener("pushNotificationActionPerformed", (action) => {
        void this.openTappedPush(action.notification.data);
      })
      .catch(logPushFailure("attach action listener"));

    tokenStore.subscribe((change) => {
      this.credentialRevision += 1;
      if (change.present) {
        void this.ensureRegistered(tokenStore, true);
      } else {
        this.unregisterAfterSignOut();
      }
    });
    // App start while already signed in: same path as a sign-in event.
    void this.ensureRegistered(tokenStore, false);
    systemResume.onSystemResumed(() => {
      if (binding !== null && this.failedCommit !== null) {
        this.commitRetryAttempt = 0;
        this.retryFailedCommit(binding, true);
      }
      void this.revalidateOnResume();
    });
  }

  /**
   * Wires the native store: the write-ahead cleanup before a destructive
   * credential change, the committed transitions in order, and startup
   * reconciliation (the stored state announced as the first commit).
   */
  private startBinding(
    binding: PushBindingPluginSlice,
    tokenStore: PushTokenSource,
  ): void {
    this.bindingBoot = binding
      .boot({
        origin: this.options.authnBaseUrl,
        platform: this.options.platform,
        environment: this.options.environment,
      })
      .then(
        (result) => {
          if (
            !isRecord(result) ||
            (result.mode !== "native" && result.mode !== "legacy-dev") ||
            typeof result.bootId !== "string" ||
            result.bootId.length === 0
          ) {
            return null;
          }
          this.bindingMode = result.mode;
          return result.bootId;
        },
        (error: unknown) => {
          logPushFailure("start the push binding")(error);
          return null;
        },
      );
    tokenStore.setBeforeDestructiveChange?.(async (current) => {
      await this.bindingBoot;
      if (this.bindingMode !== "native") return;
      const familyId = readAccessTokenFamilyId(current.token);
      if (familyId === null) return;
      await binding.stageCleanup({
        userId: current.user.id,
        familyId,
        bearer: current.token,
      });
    });
    tokenStore.subscribeCommits?.((commit) => {
      this.commitsApplied = this.commitsApplied.then(() =>
        this.applyCommit(binding, commit),
      );
    });
    if (tokenStore.announceCurrent !== undefined) {
      this.bindingReady = tokenStore
        .announceCurrent()
        .catch(logPushFailure("announce the stored credential"));
    }
  }

  /** Resolves once every commit so far, the startup one included, is applied natively. */
  private async bindingSettled(): Promise<void> {
    await this.bindingReady;
    await this.commitsApplied;
  }

  private async applyCommit(
    binding: PushBindingPluginSlice,
    commit: CredentialCommit,
  ): Promise<void> {
    const bootId = await this.bindingBoot;
    if (bootId === null || this.bindingMode !== "native") return;
    const credentials = commit.credentials;
    const familyId =
      credentials === null ? null : readAccessTokenFamilyId(credentials.token);
    // A bearer without a family claim cannot be stamped for: the login before
    // it closes as on sign-out, and this one registers on the released path.
    const bound =
      credentials !== null && familyId !== null ? credentials : null;
    let result: {
      readonly applied: boolean;
      readonly incarnation: number | null;
    };
    try {
      result = await binding.transition({
        bootId,
        commitSeq: commit.seq,
        present: bound !== null,
        userId: bound === null ? null : bound.user.id,
        familyId: bound === null ? null : familyId,
      });
    } catch (error) {
      logPushFailure("record the credential change")(error);
      this.incarnation = null;
      this.bindingLogin = null;
      if (this.failedCommit === null || this.failedCommit.seq <= commit.seq) {
        this.failedCommit = commit;
      }
      this.retryFailedCommit(binding, false);
      return;
    }
    // This commit, or a newer one, is recorded: an older failure is moot.
    const recovered =
      this.failedCommit !== null && this.failedCommit.seq <= commit.seq;
    if (recovered) {
      this.failedCommit = null;
      this.commitRetryAttempt = 0;
    }
    if (!result.applied) return;
    const previous = this.incarnation;
    this.incarnation = result.incarnation;
    this.bindingLogin =
      bound !== null && familyId !== null && result.incarnation !== null
        ? { userId: bound.user.id, familyId }
        : null;
    if (bound !== null && familyId !== null) {
      this.boundFamilies.add(familyId);
      // Before the change feed's registration, which awaits this commit.
      await this.adoptMutedSet(binding, bound.user.id);
    }
    // A new incarnation (another login, or the same user in a new session
    // family) is not registered, whatever key the last login had accepted;
    // nor is a bearer that takes the released path after a bound login. A
    // confirmed native write under the new incarnation registers it. A
    // recovered failure cleared the incarnation and held registrations back,
    // so it registers even when there is none before or after. Either way the
    // register is another one, with its own retry budget.
    if (result.incarnation !== previous || recovered) {
      this.lastRegisteredKey = null;
      this.clearNativeRetry();
      if (credentials !== null)
        this.scheduleRegistration(
          0,
          recovered ? "strict" : "coalescible",
          false,
        );
    }
  }

  /**
   * Return the handoff that produced the generation, even if native could
   * not take it (null generation). A superseded callback owes no retry.
   */
  private async providerGeneration(
    binding: PushBindingPluginSlice,
    token: string,
  ): Promise<{
    readonly handoff: ProviderHandoff;
    readonly generation: number | null;
  } | null> {
    const bearer = this.bearerToken;
    const revision = this.registrationRevision;
    const current = this.providerHandoff;
    if (current !== null) {
      if (current.token !== token) return null;
      const generation = await current.generation;
      if (this.providerHandoff !== current) return null;
      if (generation !== null) return { handoff: current, generation };
    }
    if (
      bearer === null ||
      this.bearerToken !== bearer ||
      this.registrationRevision !== revision ||
      this.deviceToken !== token ||
      this.signOutRemoves !== null
    )
      return null;
    const retried: ProviderHandoff = {
      token,
      terminalGeneration: null,
      generation: binding.providerToken({ token }).then(
        (result) => result.generation,
        () => null,
      ),
    };
    this.providerHandoff = retried;
    return { handoff: retried, generation: await retried.generation };
  }

  /**
   * Applies the failed commit again: now (`immediate`, e.g. a registration
   * that found it), or after a backoff from 30 s, doubling, at most eight
   * times per failure.
   */
  private retryFailedCommit(
    binding: PushBindingPluginSlice,
    immediate: boolean,
  ): void {
    if (this.failedCommit === null) return;
    if (immediate) {
      if (this.commitRetryTimer !== null) {
        window.clearTimeout(this.commitRetryTimer);
        this.commitRetryTimer = null;
      }
    } else if (
      this.commitRetryTimer !== null ||
      this.commitRetryAttempt >= COMMIT_RETRY_ATTEMPTS
    ) {
      return;
    }
    const delayMs = immediate
      ? 0
      : COMMIT_RETRY_FIRST_DELAY_MS * 2 ** this.commitRetryAttempt;
    if (!immediate) this.commitRetryAttempt += 1;
    this.commitRetryTimer = window.setTimeout(() => {
      this.commitRetryTimer = null;
      if (this.failedCommit === null) return;
      this.commitsApplied = this.commitsApplied.then(() => {
        // Read when its turn comes, not when queued: a newer commit may have
        // applied (nothing to retry) or failed (that one is retried) meanwhile.
        const failed = this.failedCommit;
        return failed === null ? undefined : this.applyCommit(binding, failed);
      });
    }, delayMs);
  }

  private clearNativeRetry(): void {
    this.nativeRetry = null;
    if (this.scheduledRegistration?.reason === "retry")
      this.cancelScheduledRegistration();
  }

  /**
   * Tries again a register native could not take or confirm: its provider
   * handoff or invocation failed, it stamped nothing, or authn's answer
   * did not confirm the item. These tries keep their own count, with the
   * failed-commit retry's limits: after 30 s, doubling, at most eight in an
   * episode. An episode is one incarnation and provider generation; a failed
   * handoff, which has no generation, stays in the current one. Every answer
   * that is not final charges the next try, whatever sends it. A final answer
   * is not tried again, and native's own request waits for the next answer
   * (`askNativeRegistration`). The episode's failure is
   * reported once: at a final answer, or when an answer finds its tries
   * spent. Sign-out, a new incarnation, a provider registration (a resume
   * repair, Retry, a granted permission) or a confirmed write ends the
   * episode; a credential change, a switch edit and every other edge still
   * send.
   */
  private retryNativeRegister(failed: {
    readonly incarnation: number;
    readonly generation: number | null;
    readonly answer: UnconfirmedAnswer | null;
  }): void {
    const current = this.nativeRetry;
    let episode =
      current !== null &&
      current.incarnation === failed.incarnation &&
      (current.generation === null ||
        failed.generation === null ||
        current.generation === failed.generation)
        ? { ...current, generation: current.generation ?? failed.generation }
        : {
            incarnation: failed.incarnation,
            generation: failed.generation,
            attempts: 0,
            terminal: false,
            reported: false,
          };
    const answer = failed.answer;
    const terminal = answer !== null && answer.terminal;
    const spent = episode.attempts >= COMMIT_RETRY_ATTEMPTS;
    if (answer !== null && (terminal || spent) && !episode.reported) {
      reportPushRegistrationFailure(answer.failure);
      episode = { ...episode, reported: true };
    }
    if (terminal || spent) {
      this.nativeRetry = { ...episode, terminal };
      // A direct send can finish while an earlier backoff is still armed.
      if (
        this.scheduledRegistration?.reason === "native-ask" ||
        this.scheduledRegistration?.reason === "retry"
      )
        this.cancelScheduledRegistration();
      // A rejected handoff stays pending while it can still recover on
      // its own. Once spent, Settings must offer Retry.
      if (spent && answer?.failure === "registration-error")
        this.setRegistrationState("failed");
      return;
    }
    this.nativeRetry = {
      ...episode,
      attempts: episode.attempts + 1,
      terminal: false,
    };
    // A queued foreground probe, edit, recovery or earlier backoff is
    // the try this charges. A probe keeps its own foreground timer.
    // A current-state request or native ask would repeat the send that
    // just settled, so the backoff replaces it.
    if (
      this.probeCurrent(this.scheduledRegistration?.probe) ||
      this.scheduledRegistration?.reason === "strict" ||
      this.scheduledRegistration?.reason === "retry"
    )
      return;
    this.scheduleRegistration(
      COMMIT_RETRY_FIRST_DELAY_MS * 2 ** episode.attempts,
      "retry",
      false,
    );
  }

  /**
   * Native's own request for a registration (`registrationRequired`). Native
   * asks at its own edges (each job run, each send it holds back) for as long
   * as its item is unconfirmed, and also while a register is out. So the
   * request is decided against the retry episode as recorded when it would
   * send: now, again when its scheduled send reaches the wire, and, for one
   * made while a register is out, once that register is answered.
   *
   *   - A send already scheduled answers it, whatever that send's reason and
   *     delay, the backoff included.
   *   - After a final answer or the episode's last try nothing automatic
   *     does: a credential change, a switch edit, a provider registration or
   *     a new incarnation sends for itself.
   *   - Otherwise it sends at once, and is charged as a try if it too goes
   *     unconfirmed.
   *
   * One made while a register was out sends again once that one settles, as
   * any other ask does, when no episode remains; inside one, the answer
   * decides it, and an answer that is not final leaves the backoff as its
   * next try.
   */
  private askNativeRegistration(): void {
    if (!this.nativeAskSends()) return;
    this.scheduleRegistration(0, "native-ask", false);
  }

  /**
   * Decides native's own request held for a send that ended without leaving
   * a request on the wire to answer it.
   */
  private settleHeldNativeAsk(): void {
    if (
      !this.nativeAskDeferred ||
      this.registrationInFlight ||
      this.registrationsStarting > 0
    )
      return;
    this.nativeAskDeferred = false;
    this.askNativeRegistration();
  }

  /** Whether native's own request for a registration sends now. */
  private nativeAskSends(): boolean {
    if (this.scheduledRegistration !== null) return false;
    const episode = this.nativeRetry;
    return (
      episode === null ||
      (!episode.terminal && episode.attempts < COMMIT_RETRY_ATTEMPTS)
    );
  }

  /**
   * Native is the authority for the muted set; localStorage is its cache.
   * A set chosen before native existed is adopted once (native keeps its own
   * if it has one), and the cache is then rewritten from native.
   */
  private async adoptMutedSet(
    binding: PushBindingPluginSlice,
    userId: string,
  ): Promise<readonly PushSeverity[]> {
    try {
      const held = await binding.mutedSet({ userId });
      if (held.set !== null) {
        const set = normalizeMutedSeverities(held.set);
        this.rememberMuted(userId, set);
        return set;
      }
      const cached = readMutedSeverities(userId);
      await binding.importMutedSet({ userId, set: cached });
      this.nativeMuted.set(userId, cached);
      return cached;
    } catch (error) {
      logPushFailure("read the muted set")(error);
      return readMutedSeverities(userId);
    }
  }

  /**
   * What the OS currently says, mapped to the shared three-state vocabulary.
   * A LOCAL read: `checkPermissions` never prompts, so the Settings row can
   * poll it as often as it likes.
   */
  async permissionState(): Promise<PushPermissionState> {
    const permission = await this.options.plugin.checkPermissions();
    return toPushPermissionState(permission.receive);
  }

  registrationState(): PushRegistrationState {
    if (
      this.state === "registered" &&
      this.wantedRegistrationKey() !== this.lastRegisteredKey
    ) {
      return "pending";
    }
    return this.state;
  }

  onRegistrationChange(handler: () => void): Disposable {
    this.registrationHandlers.add(handler);
    return { dispose: () => this.registrationHandlers.delete(handler) };
  }

  async retryRegistration(): Promise<void> {
    await this.registerIfGranted(false, "refresh", true);
  }

  private async revalidateOnResume(): Promise<void> {
    // A denied/signed-out resume must not spend the next late-grant repair.
    try {
      if (this.tokenSource === null || (await this.tokenSource.get()) === null)
        return;
      if ((await this.permissionState()) !== "granted") return;
    } catch {
      this.setRegistrationState("failed");
      reportPushRegistrationFailure("registration-error");
      return;
    }
    if (this.providerRegistration !== null) return;
    const now = Date.now();
    if (
      this.lastResumeRevalidationAt !== null &&
      now - this.lastResumeRevalidationAt < RESUME_REVALIDATION_INTERVAL_MS
    )
      return;
    this.lastResumeRevalidationAt = now;
    await this.registerIfGranted(true, "refresh", false);
  }

  private setRegistrationState(state: PushRegistrationState): void {
    if (this.state === state) return;
    this.state = state;
    for (const handler of this.registrationHandlers) handler();
  }

  private clearProviderRegistrationTimer(): void {
    if (this.providerRegistration === null) return;
    window.clearTimeout(this.providerRegistration.timer);
    this.providerRegistration = null;
  }

  private failProviderRegistration(reason: PushRegistrationFailure): void {
    this.clearProviderRegistrationTimer();
    this.registrationRevision += 1;
    this.deviceToken = null;
    this.lastRegisteredKey = null;
    this.setRegistrationState("failed");
    reportPushRegistrationFailure(reason);
  }

  private async registerWithProvider(probe: boolean): Promise<void> {
    // A credential change can join a pending request for this address.
    if (this.providerRegistration !== null) {
      if (probe) this.providerRegistration.probe = this.credentialRevision;
      return;
    }
    this.registrationRevision += 1;
    this.lastRegisteredKey = null;
    this.deviceToken = null;
    // A repair or a person's retry: native's register tries start over.
    this.clearNativeRetry();
    this.setRegistrationState("pending");
    const timer = window.setTimeout(() => {
      this.failProviderRegistration("provider-timeout");
    }, PROVIDER_REGISTRATION_TIMEOUT_MS);
    this.providerRegistration = {
      timer,
      probe: probe ? this.credentialRevision : null,
    };
    try {
      await this.options.plugin.register();
    } catch {
      this.failProviderRegistration("provider-error");
    }
  }

  /**
   * The Settings row's Enable button. Raises the OS prompt if the OS still
   * allows one - after a refusal `requestPermissions` resolves the remembered
   * answer without showing anything, which is why the row only offers this in
   * the `prompt` state - and, on a grant, registers the device token right
   * away through the SAME narrow path a late grant from OS Settings takes.
   * Registration stays best-effort as everywhere else in this file: a failed
   * token round trip is logged and swallowed, so a granted permission still
   * reports `"granted"`.
   */
  async requestPermission(): Promise<PushPermissionState> {
    const permission = await this.options.plugin.requestPermissions();
    const state = toPushPermissionState(permission.receive);
    if (state === "granted") {
      await this.registerIfGranted(true, "refresh", false);
    }
    return state;
  }

  /**
   * The muted set this phone stored for account `userId`; `[]` before
   * anything was turned off. A local read: the phone is the authority, and
   * the server row is only a copy of what it last sent.
   */
  getMutedSeverities(userId: string): Promise<readonly PushSeverity[]> {
    const binding = this.options.binding ?? null;
    // Native's set is this account's only while native holds its login; a
    // login on the released path keeps its own local set.
    if (binding === null || this.bindingLogin?.userId !== userId) {
      return Promise.resolve(readMutedSeverities(userId));
    }
    return this.adoptMutedSet(binding, userId);
  }

  /**
   * The Settings rows' switches. Stores the whole new set FIRST, so the
   * choice survives whatever the network does, then schedules one trailing
   * send. The send goes through the same narrow path as a late grant, so it
   * happens only while signed in with permission granted; otherwise the set
   * waits in storage and the next registration (a grant, a sign-in) carries
   * it. A failed send is logged and left as a key mismatch, which the next
   * foreground resume retries. A storage failure rejects instead: the person
   * at the row has to learn their choice was not kept.
   */
  async setMutedSeverities(
    userId: string,
    set: readonly PushSeverity[],
  ): Promise<void> {
    const normalized = normalizeMutedSeverities(set);
    const binding = this.options.binding ?? null;
    // Native first, before this task awaits anything: the edit is the phone's
    // record, and native delivers it from the background edge, so it must be
    // there if the app leaves right after the tap. It is fenced to the login
    // committed now: native refuses it unless that login still holds the
    // incarnation.
    let edited: Promise<void> | null = null;
    const login = this.bindingLogin;
    const incarnation = this.incarnation;
    if (
      binding !== null &&
      this.failedCommit === null &&
      login !== null &&
      incarnation !== null &&
      login.userId === userId
    ) {
      edited = binding.edit({ incarnation, userId, set: normalized });
    }
    if (edited === null && (await this.signedInUserId()) === null) {
      throw new Error("Sign in to choose what reaches this phone.");
    }
    if (edited === null && binding !== null && this.bindingBoot !== null) {
      // No login was bound at the tap (startup, or a change in flight):
      // native is asked once every commit so far is applied.
      await this.bindingSettled();
      if ((await this.signedInUserId()) !== userId) {
        throw new Error("Sign in to choose what reaches this phone.");
      }
      if (this.failedCommit !== null) {
        this.retryFailedCommit(binding, true);
        throw new Error("This phone couldn't save the setting. Try again.");
      }
      const settled = this.bindingLogin;
      const settledIncarnation = this.incarnation;
      if (settled !== null && settledIncarnation !== null) {
        if (settled.userId !== userId) {
          throw new Error("Sign in to choose what reaches this phone.");
        }
        edited = binding.edit({
          incarnation: settledIncarnation,
          userId,
          set: normalized,
        });
      }
    }
    if (edited === null) {
      // Released path: the cache is the record, and a storage failure rejects.
      window.localStorage.setItem(
        mutedSeveritiesStorageKey(userId),
        JSON.stringify(normalized),
      );
      this.nativeMuted.delete(userId);
    } else {
      try {
        await edited;
      } catch {
        // Native refused it: the login it was fenced to no longer holds the
        // incarnation, or the store could not save it.
        if ((await this.signedInUserId()) !== userId) {
          throw new Error("Sign in to choose what reaches this phone.");
        }
        throw new Error("This phone couldn't save the setting. Try again.");
      }
      // Native holds the edit durably; the cache only feeds sync reads.
      this.rememberMuted(userId, normalized);
    }
    this.scheduleRegistration(SCHEDULED_REGISTRATION_DELAY_MS, "strict", false);
  }

  /**
   * The GUI's native-notification click sink (`INotificationHost.onClick`).
   * Replays any tap that arrived before the subscription - the cold-start
   * case, where the tap IS the reason the app is running.
   */
  onClick(handler: (payload: unknown) => void): Disposable {
    this.clickHandler = handler;
    const pending = this.pendingClicks.splice(0);
    for (const payload of pending) {
      handler(payload);
    }
    return {
      dispose: () => {
        if (this.clickHandler === handler) {
          this.clickHandler = null;
        }
      },
    };
  }

  /**
   * Opens what a tapped push is about. One sent to another account that used
   * this phone is not in this person's list, so it only opens the list.
   */
  private async openTappedPush(data: unknown): Promise<void> {
    const recipient = isRecord(data) ? readString(data.recipient) : null;
    const isForAnother =
      recipient !== null &&
      (await this.isSignedInAsOther(recipient).catch(() => false));
    this.emitClick(isForAnother ? {} : activationPayloadFromPushData(data));
  }

  private async isSignedInAsOther(recipient: string): Promise<boolean> {
    const userId = await this.signedInUserId();
    return (
      userId !== null &&
      (await pushRecipient(userId, webCryptoSha256Hex)) !== recipient
    );
  }

  /** Hands the GUI a press, held until it subscribes: a tap or a chat link. */
  emitClick(payload: unknown): void {
    if (this.clickHandler !== null) {
      this.clickHandler(payload);
      return;
    }
    this.pendingClicks.push(payload);
  }

  private useCredentials(credentials: StoredCredentials): void {
    // Neither a confirmation nor a terminal answer applies to another login
    // or a refreshed bearer, which the registration key omits.
    if (
      this.bindingMode === "native" &&
      (this.bearerToken !== credentials.token ||
        this.userId !== credentials.user.id)
    ) {
      this.lastRegisteredKey = null;
      if (this.providerHandoff !== null)
        this.providerHandoff.terminalGeneration = null;
    }
    this.bearerToken = credentials.token;
    this.userId = credentials.user.id;
  }

  private async ensureRegistered(
    tokenStore: PushTokenSource,
    probe: boolean,
  ): Promise<void> {
    const revision = this.credentialRevision;
    this.registrationsStarting += 1;
    try {
      const credentials = await tokenStore.get();
      if (credentials === null || revision !== this.credentialRevision) return;
      this.useCredentials(credentials);

      let permission = await this.options.plugin.checkPermissions();
      if (
        permission.receive === "prompt" ||
        permission.receive === "prompt-with-rationale"
      ) {
        permission = await this.options.plugin.requestPermissions();
      }
      if (permission.receive !== "granted") {
        // Denial is remembered by the OS; `requestPermissions` on a denied
        // state resolves without prompting, so this never nags. Android 13+
        // behaves the same way through POST_NOTIFICATIONS (and below API 33
        // the plugin answers "granted" from `checkPermissions`, so the request
        // branch is never reached there at all).
        return;
      }
      // A sign-in, refreshed bearer or sign-out during the permission check
      // registers (or cleans up) for itself; this change would only repeat it.
      if (
        this.bearerToken !== credentials.token ||
        revision !== this.credentialRevision
      )
        return;
      // Idempotent with the OS; the provider token arrives (again) on the
      // `registration` event, which registers it below. This is also where an
      // Android build with no `google-services.json` gives up: Firebase never
      // initialized, so the call REJECTS rather than reporting through
      // `registrationError`, and the catch below logs it.
      if (this.deviceToken === null) {
        await this.registerWithProvider(probe);
      } else {
        await this.registerCurrentToken("coalescible", probe);
      }
    } catch {
      this.setRegistrationState("failed");
      reportPushRegistrationFailure("registration-error");
    } finally {
      this.registrationsStarting -= 1;
      this.settleHeldNativeAsk();
    }
  }

  /**
   * Resume refreshes bypass the local registration key: the server may have
   * pruned the row or its old family may no longer be live. The existing upsert
   * rebinds it to the credential we hold now; a revoked credential still fails
   * authorization and is shown as a failure, never as a repaired registration.
   * No resume or retry raises an OS permission prompt.
   */
  private async registerIfGranted(
    permissionKnownGranted: boolean,
    reason: RegistrationReason | "refresh",
    requestedProbe: boolean,
  ): Promise<void> {
    const wantedKey = this.wantedRegistrationKey();
    if (
      reason !== "refresh" &&
      this.bindingMode !== "native" &&
      wantedKey !== null &&
      wantedKey === this.lastRegisteredKey
    )
      return;
    const tokenStore = this.tokenSource;
    if (tokenStore === null) return;
    const revision = this.credentialRevision;
    const providerRevision = this.registrationRevision;
    const confirmations = this.nativeConfirmations;
    const retry = this.nativeRetry;
    this.registrationsStarting += 1;
    if (reason === "strict") this.strictSendsStarting += 1;
    try {
      const initial = await tokenStore.get();
      if (initial === null) return;
      if (!permissionKnownGranted) {
        const permission = await this.options.plugin.checkPermissions();
        if (permission.receive !== "granted") return;
      }
      // Read after the last wait: a sign-out during the check must not have
      // its login put back here.
      const credentials = await tokenStore.get();
      if (credentials === null) return;
      if (
        requestedProbe &&
        (revision !== this.credentialRevision ||
          credentials.user.id !== initial.user.id)
      )
        return;
      // A silent token refresh still needs the current address registered.
      // Only the credential that initiated this request can bypass the pause.
      const probe =
        requestedProbe &&
        credentials.token === initial.token &&
        providerRevision === this.registrationRevision;
      // The timer has already fired. A direct send may have answered it or
      // replaced its retry while we waited for permission and credentials.
      if (reason === "retry" && (retry === null || retry !== this.nativeRetry))
        return;
      this.useCredentials(credentials);
      // A waiter for B will send C if the address changed during permission.
      // Only a decision for the handoff it would use now can satisfy it.
      if (
        reason === "coalescible" &&
        !probe &&
        retry !== this.nativeRetry &&
        this.nativeRetry?.terminal &&
        this.nativeRetry.incarnation === this.incarnation &&
        this.nativeRetry.generation !== null &&
        this.providerHandoff !== null &&
        this.providerHandoff.token === this.deviceToken &&
        this.providerHandoff.terminalGeneration === this.nativeRetry.generation
      )
        return;
      if (
        reason === "coalescible" &&
        confirmations !== this.nativeConfirmations &&
        this.lastRegisteredKey !== null &&
        this.lastRegisteredKey === this.wantedRegistrationKey()
      )
        return;
      // A repair asks the provider again too: an address pruned after
      // BadDeviceToken may need replacing, not just uploading again.
      if (reason === "refresh" || this.deviceToken === null) {
        await this.registerWithProvider(probe);
      } else {
        await this.registerCurrentToken(reason, probe);
      }
    } catch {
      this.setRegistrationState("failed");
      reportPushRegistrationFailure("registration-error");
    } finally {
      if (reason === "strict") this.strictSendsStarting -= 1;
      this.registrationsStarting -= 1;
      this.settleHeldNativeAsk();
    }
  }

  /**
   * Sends what the phone wants now, unless the server is known to hold it.
   *
   * One request at a time: two on the wire could land out of order and leave
   * the older one standing, so a call that arrives while one is in flight
   * sends nothing itself; the in-flight one schedules it once it settles.
   * While a request is out, whatever the server held before is no longer
   * known, so the key is cleared when it starts. When it settles:
   *
   *   - accepted: the sent key is recorded (for the login that sent it), and
   *     if the phone now wants something else - a switch flipped back, a
   *     rotated token, a sign-in that arrived meanwhile - one more send is
   *     scheduled.
   *   - failed, rejected or lost: the key stays cleared, so the next resume
   *     sends whatever is wanted then. That holds even when the wanted set is
   *     one the server accepted earlier: a lost response may have changed it.
   *     A register native could not take or confirm is also tried again on
   *     its bounded budget (`retryNativeRegister`).
   *
   * `coalescible` marks a send that only asks for the current state
   * (a provider or credential notification, a new incarnation, a state that
   * moved under a request). A confirmation or terminal answer for exactly
   * the state wanted when it settles answers such a send, whether it arrived
   * during the request or still waits on the scheduled timer. A `strict`
   * send (an edit or recovery) always follows. A `retry` is decided by the
   * request already out.
   *
   * `native-ask` marks a send that carries only native's own request for
   * a registration, decided against the retry episode as recorded now, or,
   * when it arrives during a request, once that request's answer is recorded
   * (`askNativeRegistration`).
   */
  private async registerCurrentToken(
    reason: RegistrationReason,
    probe: boolean,
  ): Promise<void> {
    // An unstamped sign-out remove still out would delete the row this writes,
    // or close its binding, if it landed later. Its request has its own
    // timeout, and a failed one holds nothing back. Waited for before anything
    // is read, so nothing read here is from before the wait; a sign-out during
    // a later one drops this request.
    const credentialRevision = this.credentialRevision;
    const providerRevision = this.registrationRevision;
    while (this.signOutRemoves !== null) await this.signOutRemoves;
    if (
      probe &&
      (credentialRevision !== this.credentialRevision ||
        providerRevision !== this.registrationRevision) &&
      this.bindingMode === "native"
    )
      return;
    if (this.registrationInFlight) {
      if (reason === "native-ask") {
        this.nativeAskDeferred = true;
      } else if (
        (reason === "coalescible" || probe) &&
        this.bindingMode === "native"
      ) {
        if (reason === "strict") this.registrationDeferred = true;
        // A provider callback can already be waiting for this same login
        // to settle. A different login gets its own deferred attempt.
        const pending = this.registrationInFlight;
        if (
          probe &&
          ((pending.dispatched && !pending.probe) ||
            pending.bearer !== this.bearerToken ||
            pending.token !== this.deviceToken ||
            pending.revision !== this.registrationRevision)
        ) {
          this.coalescibleRegistrationDeferred = {
            credential: credentialRevision,
            registration: providerRevision,
          };
        } else {
          pending.probe ||= probe;
          this.coalescibleRegistrationDeferred ??= "ordinary";
        }
      } else if (reason !== "retry") {
        this.registrationDeferred = true;
      }
      return;
    }
    if (reason === "native-ask" && !this.nativeAskSends()) return;
    const token = this.deviceToken;
    const bearer = this.bearerToken;
    const userId = this.userId;
    if (token === null || bearer === null || userId === null) return;
    // A cold start or a resume after a long background reads the stored pair
    // before the auth service has refreshed it, and authn answers 401 to an
    // access token past its `exp`. The refresh writes the store, and that
    // change registers again with the new bearer, so a bearer that reads as
    // expired waits once for it. The read is the device clock's: a phone set
    // hours ahead sees every fresh token as expired, so after the grace the
    // same bearer is sent and authn's answer decides.
    const expiresAtMs = readAccessTokenExpiryMs(bearer);
    if (expiresAtMs !== null && expiresAtMs <= Date.now()) {
      const now = Date.now();
      if (this.expiredBearerHold?.bearer !== bearer) {
        this.expiredBearerHold = {
          bearer,
          graceEndsAt: now + EXPIRED_BEARER_GRACE_MS,
        };
      }
      // Whatever re-armed the timer (a muted-set change, a failed send), the
      // grace runs to its own end before this bearer goes out. A send that
      // carries only native's own request stays one.
      const remainingMs = this.expiredBearerHold.graceEndsAt - now;
      if (remainingMs > 0) {
        this.scheduleRegistration(remainingMs, reason, probe);
        return;
      }
    }
    let mutedSeverities = this.mutedFor(userId);
    let key = registrationKey(userId, token, mutedSeverities);
    if (this.bindingMode !== "native" && this.lastRegisteredKey === key) return;
    const revision = this.registrationRevision;
    this.lastRegisteredKey = null;
    this.setRegistrationState("pending");
    const attempt = { bearer, token, revision, probe, dispatched: false };
    let readPaused = false;
    this.registrationInFlight = attempt;
    const binding = this.options.binding ?? null;
    let nativeRegister: NativeRegisterResult | null = null;
    let nativeConfirmedApplied = false;
    // A register native could not take or confirm, tried again once this
    // request settles (`retryNativeRegister`).
    let nativeRetryFor: {
      readonly incarnation: number;
      readonly generation: number | null;
      readonly answer: UnconfirmedAnswer | null;
    } | null = null;
    let result: PushTokenFetchResult;
    try {
      if (binding !== null && this.bindingBoot !== null) {
        await this.bindingSettled();
        // The login this request began for moved meanwhile; its change
        // registers again with its own bearer.
        if (this.bearerToken !== bearer) return;
        // Native has not recorded this login yet: nothing goes out for it
        // until it has, and the applied commit registers again.
        if (this.failedCommit !== null) {
          this.retryFailedCommit(binding, true);
          return;
        }
        const familyId = readAccessTokenFamilyId(bearer);
        // Only a login that cannot be bound (native unavailable at boot, or a
        // bearer without a family claim) takes the released, unstamped path.
        // A bindable one is stamped or sends nothing.
        const bootId = await this.bindingBoot;
        if (bootId === null || this.bindingMode === null) return;
        if (this.bindingMode === "native" && familyId === null) return;
        if (this.bindingMode === "native" && familyId !== null) {
          const login = this.bindingLogin;
          const incarnation = this.incarnation;
          // The committed login must be this request's own; another login's
          // commit registers itself.
          if (
            login === null ||
            incarnation === null ||
            login.userId !== userId ||
            login.familyId !== familyId
          ) {
            return;
          }
          const provider = await this.providerGeneration(binding, token);
          const stillCurrent = () =>
            this.failedCommit === null &&
            this.bearerToken === bearer &&
            this.registrationRevision === revision &&
            this.signOutRemoves === null &&
            this.deviceToken === token &&
            this.bindingLogin?.userId === login.userId &&
            this.bindingLogin.familyId === login.familyId &&
            this.incarnation === incarnation;
          if (
            provider === null ||
            this.providerHandoff !== provider.handoff ||
            !stillCurrent()
          )
            return;
          const { generation, handoff } = provider;
          if (generation === null) {
            // An edit or recovery can still owe a send for this address.
            // Charge the try, but let that send decide the visible result.
            // A strict send is counted through its own await as well.
            const superseded =
              this.strictSendsStarting > (reason === "strict" ? 1 : 0) ||
              this.registrationDeferred ||
              this.scheduledRegistration?.reason === "strict" ||
              this.wantedRegistrationKey() !== key;
            nativeRetryFor = {
              incarnation,
              generation,
              answer: superseded
                ? null
                : { failure: "registration-error", terminal: false },
            };
            return;
          }
          const mutedBefore = this.nativeMuted.get(userId);
          try {
            attempt.dispatched = true;
            nativeRegister = await binding.register({
              incarnation,
              generation,
              bearer,
              ...(attempt.probe ? { probe: true } : {}),
            });
          } catch (error) {
            // Native can fail preparing the request or recording its answer.
            // Only this invocation belongs to the retry budget.
            if (stillCurrent() && this.providerHandoff === handoff) {
              readPaused =
                typeof error === "object" &&
                error !== null &&
                "code" in error &&
                error.code === "PUSH_ITEM_READ_PAUSED";
              nativeRetryFor = {
                incarnation,
                generation,
                answer: { failure: "upload-error", terminal: readPaused },
              };
              this.setRegistrationState("failed");
            }
            return;
          }
          if (nativeRegister.reopen && this.incarnation === incarnation) {
            this.incarnation = nativeRegister.incarnation;
            this.lastRegisteredKey = null;
            this.clearNativeRetry();
            this.scheduleRegistration(0, "strict", false);
            return;
          }
          if (!stillCurrent()) return;
          const sent = nativeRegister.request;
          if (
            sent === null ||
            sent.token !== token ||
            nativeRegister.result === null
          ) {
            // Even the same address can have a newer handoff. Only the
            // refused one needs replacing.
            if (this.providerHandoff === handoff) {
              this.providerHandoff = null;
              nativeRetryFor = { incarnation, generation, answer: null };
            }
            return;
          }
          // A repeated callback can keep the same generation, but rotating
          // away and back gives the same address a new generation.
          while (this.providerHandoff !== handoff) {
            const latest: ProviderHandoff | null = this.providerHandoff;
            if (latest === null || latest.token !== token) return;
            // A newer callback must be able to supersede even a handoff
            // whose native promise hasn't settled.
            const currentGeneration = await new Promise<number | null>(
              (resolve) => {
                this.interruptGenerationCheck = () => resolve(null);
                void latest.generation.then(resolve);
              },
            );
            this.interruptGenerationCheck = null;
            if (!stillCurrent()) return;
            if (this.providerHandoff !== latest) continue;
            if (currentGeneration !== generation) return;
            break;
          }
          mutedSeverities = normalizeMutedSeverities(sent.mutedSeverities);
          if (this.nativeMuted.get(userId) === mutedBefore) {
            this.rememberMuted(userId, mutedSeverities);
          }
          key = registrationKey(userId, sent.token, mutedSeverities);
          if (!nativeRegister.confirmed) {
            nativeRetryFor = {
              incarnation,
              generation,
              answer: unconfirmedAnswer(nativeRegister.result),
            };
          }
        }
      }
      if (nativeRegister === null) {
        // The released path, decided once the login settled: the bearer or
        // address it began with may have moved meanwhile, and what moved it
        // registers again. Its set and key are read now, not from a bound
        // login that was closing.
        if (
          this.bearerToken !== bearer ||
          this.signOutRemoves !== null ||
          this.deviceToken !== token
        ) {
          return;
        }
        mutedSeverities = this.mutedFor(userId);
        key = registrationKey(userId, token, mutedSeverities);
      }
      result =
        nativeRegister?.result ??
        (await this.options.registerToken(this.options.authnBaseUrl, bearer, {
          token,
          platform: this.options.platform,
          environment: this.options.environment,
          mutedSeverities,
        }));
      if (
        nativeRegister !== null &&
        nativeRegister.confirmed &&
        result.kind === "ok"
      ) {
        const outcome = result.answer?.outcome ?? "applied";
        nativeConfirmedApplied = outcome === "applied" || outcome === "replay";
        if (nativeConfirmedApplied) this.clearNativeRetry();
      }
    } catch {
      if (
        this.bearerToken === bearer &&
        revision === this.registrationRevision
      ) {
        this.setRegistrationState("failed");
      }
      reportPushRegistrationFailure("upload-error");
      return;
    } finally {
      this.registrationInFlight = null;
      const nativeAsk = this.nativeAskDeferred;
      this.nativeAskDeferred = false;
      // Native's own request made during this one follows as any other ask
      // when no retry episode remains; inside one, this answer decides it.
      const nativeAskFollows =
        nativeAsk && nativeRetryFor === null && this.nativeRetry === null;
      const strictDeferred = this.registrationDeferred;
      const deferred = strictDeferred || nativeAskFollows;
      this.registrationDeferred = false;
      const answered =
        nativeConfirmedApplied || nativeRetryFor?.answer?.terminal === true;
      const coalescible = this.coalescibleRegistrationDeferred;
      const deferredProbe =
        coalescible !== "ordinary" && this.probeCurrent(coalescible);
      // An ordinary request already on the wire cannot spend a later
      // credential probe. A paused answer still owes that one attempt.
      const retryCoalescible =
        (coalescible !== null && !answered) || (readPaused && deferredProbe);
      this.coalescibleRegistrationDeferred = null;
      const wantedKey = this.wantedRegistrationKey();
      const unmoved =
        wantedKey === key &&
        this.bearerToken === bearer &&
        revision === this.registrationRevision;
      if (
        unmoved &&
        nativeRetryFor?.answer?.terminal &&
        this.providerHandoff !== null
      ) {
        this.providerHandoff.terminalGeneration = nativeRetryFor.generation;
      }
      if (wantedKey !== null && (deferred || retryCoalescible || !unmoved)) {
        // A follow-up for native's own request alone stays one, so a later
        // answer still decides it.
        const nativeAskOnly =
          nativeAskFollows && !strictDeferred && !retryCoalescible && unmoved;
        this.scheduleRegistration(
          SCHEDULED_REGISTRATION_DELAY_MS,
          nativeAskOnly ? "native-ask" : deferred ? "strict" : "coalescible",
          deferredProbe,
        );
      } else if (
        answered &&
        unmoved &&
        this.scheduledRegistration?.reason === "coalescible" &&
        !(readPaused && this.probeCurrent(this.scheduledRegistration.probe))
      ) {
        this.cancelScheduledRegistration();
      }
      if (nativeRetryFor !== null) this.retryNativeRegister(nativeRetryFor);
      if (nativeAsk && !nativeAskFollows) this.askNativeRegistration();
    }
    // Only native can verify the echoed hash and durably confirm the item.
    if (nativeRegister !== null && !nativeRegister.confirmed) {
      if (
        this.bearerToken === bearer &&
        revision === this.registrationRevision
      ) {
        this.setRegistrationState("failed");
      }
      return;
    }
    if (result.kind !== "ok") {
      if (
        this.bearerToken === bearer &&
        revision === this.registrationRevision
      ) {
        this.setRegistrationState("failed");
      }
      reportPushRegistrationFailure(result.kind);
      return;
    }
    const outcome = result.answer?.outcome ?? "applied";
    if (
      outcome !== "applied" &&
      !(nativeRegister !== null && outcome === "replay")
    ) {
      // Only an applied write is what the server now holds. A replay or a
      // superseded stamp sends again from the current native state at the
      // next edge; anything else is a failure to show.
      if (outcome !== "replay" && outcome !== "superseded") {
        if (
          this.bearerToken === bearer &&
          revision === this.registrationRevision
        ) {
          this.setRegistrationState("failed");
        }
        reportPushRegistrationFailure("rejected");
      }
      return;
    }
    // Record the key only if this login is still the current one: a sign-out
    // that landed during the HTTP round trip already cleared the guard, and
    // restoring it here would make the NEXT sign-in of this same user skip
    // registering a row the sign-out just removed.
    if (this.bearerToken === bearer && revision === this.registrationRevision) {
      this.lastRegisteredKey = key;
      if (nativeConfirmedApplied) this.nativeConfirmations += 1;
      if (this.wantedRegistrationKey() === key)
        this.setRegistrationState("registered");
    }
    const wantedKey = this.wantedRegistrationKey();
    if (wantedKey !== null && wantedKey !== this.lastRegisteredKey) {
      this.scheduleRegistration(
        SCHEDULED_REGISTRATION_DELAY_MS,
        "coalescible",
        false,
      );
    }
  }

  /** The key a registration sent now would carry; `null` with nothing to send. */
  private wantedRegistrationKey(): string | null {
    if (this.userId === null || this.deviceToken === null) return null;
    return registrationKey(
      this.userId,
      this.deviceToken,
      this.mutedFor(this.userId),
    );
  }

  /**
   * The muted set a register for `userId` carries: native's while native
   * holds this account's login, else the local one.
   */
  private mutedFor(userId: string): readonly PushSeverity[] {
    const held =
      this.bindingLogin?.userId === userId
        ? this.nativeMuted.get(userId)
        : undefined;
    return held ?? readMutedSeverities(userId);
  }

  /** Records native's set for `userId`, and rewrites the cache from it. */
  private rememberMuted(userId: string, set: readonly PushSeverity[]): void {
    if (
      userId === this.userId &&
      this.providerHandoff !== null &&
      this.nativeMuted.get(userId)?.join(",") !== set.join(",")
    )
      this.providerHandoff.terminalGeneration = null;
    this.nativeMuted.set(userId, set);
    writeMutedSeveritiesCache(userId, set);
  }

  /** The signed-in account's user id, read from the login session itself. */
  private async signedInUserId(): Promise<string | null> {
    const tokenStore = this.tokenSource;
    if (tokenStore === null) return null;
    const credentials = await tokenStore.get();
    return credentials === null ? null : credentials.user.id;
  }

  /**
   * (Re)arms one trailing send through the late-grant path, which sends only
   * while signed in with permission granted. An edit or recovery always
   * survives merging. A native ask combined with an independent request
   * for the current state cannot be cancelled as either one alone.
   */
  private scheduleRegistration(
    delayMs: number,
    reason: RegistrationReason,
    probe: boolean,
  ): void {
    const pending = this.scheduledRegistration?.reason;
    const merged =
      pending === "strict" ||
      (pending === "native-ask" && reason === "coalescible") ||
      (pending === "coalescible" && reason === "native-ask")
        ? "strict"
        : reason;
    const pendingProbe = probe
      ? {
          credential: this.credentialRevision,
          registration: this.registrationRevision,
        }
      : (this.scheduledRegistration?.probe ?? null);
    this.cancelScheduledRegistration();
    const timer = window.setTimeout(() => {
      this.scheduledRegistration = null;
      void this.registerIfGranted(
        false,
        merged,
        this.probeCurrent(pendingProbe),
      );
    }, delayMs);
    this.scheduledRegistration = { timer, reason: merged, probe: pendingProbe };
  }

  private probeCurrent(probe: RegistrationProbe | null | undefined): boolean {
    return (
      probe?.credential === this.credentialRevision &&
      probe.registration === this.registrationRevision
    );
  }

  private cancelScheduledRegistration(): void {
    if (this.scheduledRegistration === null) return;
    window.clearTimeout(this.scheduledRegistration.timer);
    this.scheduledRegistration = null;
  }

  private unregisterAfterSignOut(): void {
    const bearer = this.bearerToken;
    const token = this.cleanupToken;
    this.registrationRevision += 1;
    this.coalescibleRegistrationDeferred = null;
    this.clearProviderRegistrationTimer();
    this.lastResumeRevalidationAt = null;
    this.setRegistrationState("pending");
    this.bearerToken = null;
    this.expiredBearerHold = null;
    this.userId = null;
    this.lastRegisteredKey = null;
    this.nativeRetry = null;
    // The stored set stays for this account's next sign-in, which sends it.
    this.cancelScheduledRegistration();
    // Set before anything is awaited: every later register waits for it.
    const removes = Promise.allSettled([
      this.signOutRemoves,
      this.removeAfterSignOut(bearer, token),
    ]);
    this.signOutRemoves = removes;
    void removes.then(() => {
      if (this.signOutRemoves === removes) this.signOutRemoves = null;
    });
  }

  private async removeAfterSignOut(
    bearer: string | null,
    token: string | null,
  ): Promise<void> {
    if (this.bindingBoot !== null && bearer !== null) {
      // A login native bound is cleaned up by native alone: the sign-out
      // commit closed its incarnation and journaled the signed remove, which
      // native sends with the staged bearer and bearerless. An unstamped
      // remove here could close a newer binding of the same user and address.
      await this.bindingSettled();
      if ((await this.bindingBoot) === null) return;
      const familyId = readAccessTokenFamilyId(bearer);
      if (familyId !== null && this.boundFamilies.has(familyId)) return;
    }
    if (bearer === null || token === null) return;
    try {
      // This remove is the PRIMARY cleanup, not a nicety: plain sign-out is
      // local-only (the credential is deleted, the session family is NOT
      // revoked), so the retained bearer is normally still valid - which is
      // exactly what lets this call succeed. If it fails, the row lingers
      // deliverable until the family is revoked from the sessions panel, the
      // token rebinds to another login, or authn's reaper collects it after
      // the family's sessions expire.
      const result = await this.options.removeToken(
        this.options.authnBaseUrl,
        bearer,
        token,
        null,
      );
      if (result.kind !== "ok") {
        console.warn(
          "[push] sign-out unregister failed; the token row lingers until session revocation/expiry",
          result.kind,
        );
      }
    } catch (error) {
      logPushFailure("unregister token")(error);
    }
  }
}

/**
 * The limits on retrying a credential commit native could not record, and a
 * register native could not take or confirm. Each keeps its own count; these
 * are the limits native puts on its own sends.
 */
const COMMIT_RETRY_ATTEMPTS = 8;
const COMMIT_RETRY_FIRST_DELAY_MS = 30_000;

export type PushRegistrationFailure =
  | "provider-error"
  | "provider-timeout"
  | "listener-error"
  | "registration-error"
  | "upload-error"
  | "unauthorized"
  | "rejected"
  | "network-error";

/** What an answer native did not confirm reports, and whether it is final. */
interface UnconfirmedAnswer {
  readonly failure: PushRegistrationFailure;
  /**
   * A 400 rejects the request shape. A 401 or 403 refuses the bearer,
   * key or signature. These and outcomes other than applied, replay or
   * superseded stop automatic retries. A new credential sends for itself.
   */
  readonly terminal: boolean;
}

function unconfirmedAnswer(result: PushTokenFetchResult): UnconfirmedAnswer {
  if (result.kind !== "ok") {
    return { failure: result.kind, terminal: result.kind !== "network-error" };
  }
  const outcome = result.answer?.outcome ?? "applied";
  return {
    failure: "rejected",
    terminal:
      outcome !== "applied" && outcome !== "replay" && outcome !== "superseded",
  };
}

function reportPushRegistrationFailure(reason: PushRegistrationFailure): void {
  // Native/HTTP errors can contain credentials or addresses. Only this closed
  // vocabulary leaves the process, without inherited user data or breadcrumbs,
  // plus which build and phone sent it - taken from the shell's own approved
  // copies, never from the processed event's tags or contexts.
  withScope((scope) => {
    scope.clear();
    scope.addEventProcessor((event) => {
      const details = approvedBuildAndPhoneDetails();
      return {
        event_id: event.event_id,
        timestamp: event.timestamp,
        platform: event.platform,
        release: event.release,
        environment: event.environment,
        level: "error",
        message: "Mobile push registration failed",
        contexts: details.contexts,
        tags: { ...details.tags, "push.failure": reason },
      };
    });
    captureMessage("Mobile push registration failed", "error");
  });
}

function logPushFailure(context: string): (error: unknown) => void {
  return (error) => {
    console.warn(`[push] ${context} failed`, error);
  };
}

/** `mutedSeverities` must already be normalized (sorted, deduplicated). */
function registrationKey(
  userId: string,
  deviceToken: string,
  mutedSeverities: readonly PushSeverity[],
): string {
  return `${userId}:${deviceToken}:${mutedSeverities.join(",")}`;
}

/**
 * Per account, so two accounts on one phone never share a choice; sign-out
 * leaves it, so signing back in gets the same phone back.
 */
function mutedSeveritiesStorageKey(userId: string): string {
  return `traycer.push.mutedSeverities:${userId}`;
}

/** Rewrites the cached set from native's record; a storage failure leaves the old cache. */
function writeMutedSeveritiesCache(
  userId: string,
  set: readonly PushSeverity[],
): void {
  try {
    window.localStorage.setItem(
      mutedSeveritiesStorageKey(userId),
      JSON.stringify(set),
    );
  } catch {
    // The cache only feeds the sync registration-state read; native holds the set.
  }
}

/**
 * The muted set stored for `userId`, normalized. Missing, unreadable or
 * malformed storage reads as `[]` - nothing muted, which is what a phone that
 * never changed anything sends.
 */
function readMutedSeverities(userId: string): readonly PushSeverity[] {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(mutedSeveritiesStorageKey(userId));
  } catch {
    return [];
  }
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  return isUnknownArray(parsed) ? normalizeMutedSeverities(parsed) : [];
}

/**
 * Known severities only, each once, sorted: the stored value, the key segment
 * and the wire value are then the same for the same choice whatever order
 * the switches were flipped in.
 */
function normalizeMutedSeverities(
  values: readonly unknown[],
): readonly PushSeverity[] {
  const muted = new Set<PushSeverity>();
  for (const value of values) {
    const severity = hostNotificationSeveritySchema.safeParse(value);
    if (severity.success) muted.add(severity.data);
  }
  return Array.from(muted).sort();
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Maps a tapped push's `data` (`{entryId, epicId, chatId}` from the server's
 * fan-out contract) onto the GUI's versioned notification-activation
 * envelope, so the focus bridge routes it exactly like a desktop native
 * notification click and acknowledges the correlated cloud feed row.
 *
 * The push data carries no route `kind`, so the mapping is by presence. A row
 * that names its exact target - a browser tab that needs the person, an
 * approval, an interview, a drafted feedback block or an agent's request, with
 * the host it came from - opens that target, as the same row does from the
 * notification center. Otherwise it is chat when both ids exist, epic when
 * only the epic does. A row about a sandbox setup opens that setup when it has
 * no chat, or one the person can no longer open, one about a connector opens
 * the Connectors page it names, and one about an approved connection opens
 * Connectors on that service. A row that names a message of its chat, a bot's
 * told answer, opens the chat there. A row about a comment opens the artifact
 * with that thread. Anything less returns `{}`, which the bridge parses as
 * `unknown` and answers by opening the notification center - the honest
 * fallback, never a dropped tap.
 */
export function activationPayloadFromPushData(data: unknown): unknown {
  const record = isRecord(data) ? data : {};
  const entryId = readString(record.entryId);
  const epicId = readString(record.epicId);
  const chatId = readString(record.chatId);
  const originHostId = readString(record.originHostId);
  const target =
    epicId !== null && originHostId !== null
      ? exactPushTarget(record, epicId, chatId)
      : connectorsPagePushTarget(record);
  const route =
    target ??
    connectorsPushTarget(record) ??
    commentPushTarget(record, epicId) ??
    coarsePushRoute(record, epicId, chatId);
  if (entryId === null || route === null) return {};
  return {
    kind: "notificationActivation",
    version: 1,
    route,
    feed: { source: "cloud", id: entryId },
    originHostId,
  };
}

/** Where a push that names no exact target goes, `null` when nowhere. */
function coarsePushRoute(
  record: Record<string, unknown>,
  epicId: string | null,
  chatId: string | null,
): Record<string, unknown> | null {
  const setup = setupPushTarget(record);
  if (epicId !== null && chatId !== null) {
    const messageId = readString(record.messageId);
    return {
      kind: "chat",
      epicId,
      chatId,
      ...(messageId === null ? {} : { messageId }),
      ...(setup === null ? {} : { ifGone: setup }),
    };
  }
  if (setup !== null) return setup;
  return epicId === null ? null : { kind: "epic", epicId };
}

/** The service a push says can be connected now, in its environment. */
function connectorsPushTarget(
  record: Record<string, unknown>,
): Record<string, string> | null {
  const environmentId = readString(record.connectorEnvironmentId);
  const catalogueId = readString(record.connectorCatalogueId);
  return environmentId === null || catalogueId === null
    ? null
    : { kind: "connectors", environmentId, catalogueId };
}

/** The comment thread a push is about, on its artifact in the task. */
function commentPushTarget(
  record: Record<string, unknown>,
  epicId: string | null,
): Record<string, string> | null {
  const artifactId = readString(record.commentArtifactId);
  const threadId = readString(record.commentThreadId);
  return epicId === null || artifactId === null || threadId === null
    ? null
    : { kind: "artifact", epicId, artifactId, threadId };
}

/** The sandbox setup a push is about, by its environment and system. */
function setupPushTarget(
  record: Record<string, unknown>,
): Record<string, string> | null {
  const environmentId = readString(record.setupEnvironmentId);
  const os = readString(record.setupOs);
  return environmentId === null || os === null
    ? null
    : { kind: "sandboxSetup", environmentId, os };
}

/** The Connectors page a push is about, by its configuration and service. */
function connectorsPagePushTarget(
  record: Record<string, unknown>,
): Record<string, string> | null {
  const configurationId = readString(record.connectorsConfigurationId);
  const service = readString(record.connectorService);
  return configurationId === null || service === null
    ? null
    : { kind: "connectorsPage", configurationId, service };
}

/** The route a push's exact-target fields name, or `null` when it names none. */
function exactPushTarget(
  record: Record<string, unknown>,
  epicId: string,
  chatId: string | null,
): Record<string, string> | null {
  const sessionId = readString(record.browserSessionId);
  const tabId = readString(record.browserTabId);
  if (sessionId !== null && tabId !== null) {
    return { kind: "browserSession", epicId, sessionId, tabId };
  }
  if (chatId === null) return null;
  const approvalId = readString(record.approvalId);
  if (approvalId !== null)
    return { kind: "approval", epicId, chatId, approvalId };
  const interviewBlockId = readString(record.interviewBlockId);
  if (interviewBlockId !== null) {
    return { kind: "interview", epicId, chatId, interviewBlockId };
  }
  const blockId = readString(record.feedbackBlockId);
  if (blockId !== null)
    return { kind: "feedbackDraft", epicId, chatId, blockId };
  const requestId = readString(record.requestId);
  if (requestId !== null) {
    const requestBlockId = readString(record.requestBlockId);
    return {
      kind: "chat",
      epicId,
      chatId,
      requestId,
      ...(requestBlockId === null ? {} : { requestBlockId }),
    };
  }
  return null;
}
