import { CLIENT_CAPABILITY_HOST_RECOVERY } from "@traycer/protocol/framework/host-registration";
import type { ClientHandshakeIdentity } from "@traycer/protocol/framework/client-identity";
import type {
  ConnectionManifest,
  FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import {
  NO_HOST_TOKEN_PROBE,
  readDoorReason,
  type HostDoorReasonReading,
} from "@traycer/protocol/framework/door-reason";
import type { HostCredentialState } from "@traycer/protocol/framework/stream-ws-protocol";
import type { LocalPreparedStreamOpen } from "@traycer/protocol/host-transport/remote/session";
import type {
  PoolSessionAuth,
  RemoteSessionAuthRecoveryOutcome,
} from "@traycer/protocol/host-transport/remote/auth";
import { isCredentialRefusal } from "@traycer/protocol/host-transport/door-refusal";
import {
  revalidateStream,
  type StreamAuthRevalidator,
} from "../../auth/bearer-revalidator";
import { hostSignInKey } from "../../auth/host-token-source";
import type { HostEndpointProvider } from "../ws-rpc-client";
import { extractBearerForOpenFrame } from "../ws-rpc-client";
import {
  toStreamDialUrl,
  type HostBearerSourceProvider,
} from "../ws-stream-client";
import {
  personalRecoveryRefusal,
  type StreamDoorObserver,
} from "../host-door-state";
import {
  isReleasedHostTokenRefusal,
  markReleasedSignInRefusal,
  processReleasedHosts,
  signInMayBeWritten,
  type HostInstance,
  type ReleasedHostMemory,
  type ReleasedSignOn,
  type SignInAuthority,
} from "../released-sign-on";

type LocalSignInPlan =
  | { readonly kind: "host-token" }
  | { readonly kind: "released"; readonly authority: SignInAuthority }
  | { readonly kind: "invited"; readonly authority: SignInAuthority };

interface LocalAttempt {
  readonly owner: HostInstance;
  readonly url: string;
  readonly plan: LocalSignInPlan;
  readonly probing: boolean;
  readonly presented: string;
  acknowledged: boolean;
  invitedPending: boolean;
  suppressRefusal: boolean;
}

export interface LocalStreamAdmissionOptions {
  readonly hostId: string;
  readonly userId: string;
  readonly endpoint: HostEndpointProvider;
  readonly bearer: HostBearerSourceProvider;
  readonly currentUserId: () => string | null;
  readonly released: ReleasedSignOn | null;
  readonly auth: StreamAuthRevalidator | null;
  /** Side-effecting owners do not recover an already-admitted carrier. */
  readonly allowAdmittedRecovery: boolean;
  readonly door: StreamDoorObserver | null;
  /** Includes cache-identity retirement and this session's own lifetime. */
  readonly isCurrent: () => boolean;
  readonly mayFinishLocalWork?: () => boolean;
}

const HOST_TOKEN_PLAN: LocalSignInPlan = { kind: "host-token" };
const NOTHING_ADMITTED = (): void => undefined;

/**
 * Local host-token, released-host and invited-owner admission for one carrier.
 * Each attempt keeps the host instance and endpoint that answered it; every
 * write asks again before sending either kind of credential.
 */
export class LocalStreamAdmission {
  readonly auth: PoolSessionAuth;
  private readonly options: LocalStreamAdmissionOptions;
  private readonly hosts: ReleasedHostMemory;
  private nextPlan: LocalSignInPlan = HOST_TOKEN_PLAN;
  private attempt: LocalAttempt | null = null;
  private refusedSignIn: LocalAttempt | null = null;

  constructor(options: LocalStreamAdmissionOptions) {
    this.options = options;
    this.hosts = options.released?.hosts ?? processReleasedHosts;
    this.auth = {
      missingOpenAuthCause: "missing-local-host-token",
      readOpenAuth: () => {
        const bearer = this.currentWireBearer();
        return bearer === null ? null : { bearer, fingerprint: bearer };
      },
      readCredentialUpdateBearer: () => this.currentWireBearer(),
      // The generic recovery accounting (session.ts) compares this against
      // the bearer a refused OPEN presented, to tell a rotated credential
      // from a no-op revalidation. `currentWireBearer`'s `planMayWrite` gate
      // decides whether to WRITE a credential, not whether its value moved -
      // an invitation answered mid-recovery flips that gate without the live
      // sign-in changing, which must not read as progress here.
      currentFingerprint: () => {
        const attempt = this.attempt;
        if (attempt === null || !this.attemptCurrent(attempt)) return null;
        return attempt.plan.kind === "host-token"
          ? this.readHostToken()
          : this.readSignIn();
      },
      revalidateForReconnect:
        options.auth === null && options.released?.recovery == null
          ? null
          : (details) => this.revalidate(details),
      door: {
        admitted: () => {
          const owner = this.attempt?.owner;
          return owner !== undefined && this.hosts.isCurrent(owner)
            ? (this.options.door?.admitted(owner) ?? NOTHING_ADMITTED)
            : NOTHING_ADMITTED;
        },
        refused: (details) => {
          const attempt = this.attempt;
          if (
            attempt !== null &&
            !attempt.suppressRefusal &&
            this.hosts.isCurrent(attempt.owner)
          )
            this.options.door?.refused(details, attempt.owner);
        },
      },
    };
  }

  prepareOpen(
    manifest: ConnectionManifest,
    identity: ClientHandshakeIdentity,
    cloudAuthorized: boolean | undefined,
    dialedUrl: string,
    stillCurrent: () => boolean,
  ): Promise<LocalPreparedStreamOpen | null> {
    const owner = this.hosts.currentInstance(this.options.hostId);
    const released = this.options.released;
    const registering =
      owner.registrationFor?.(this.options.userId)?.pending === true;
    const proposed = this.nextPlan;
    this.nextPlan = HOST_TOKEN_PLAN;
    const plan =
      !registering && this.planMayWrite(proposed, true)
        ? proposed
        : HOST_TOKEN_PLAN;
    const hostToken = registering ? null : this.readHostToken();
    const signIn = this.readSignIn();
    const probing =
      plan.kind === "host-token" &&
      signIn !== null &&
      released !== null &&
      (registering ||
        (hostToken === null &&
          !this.hosts.probeDeclined(this.options.userId, this.options.hostId) &&
          released.hostTokenUnobtainable(this.options.hostId)));
    const token =
      plan.kind === "host-token"
        ? probing
          ? NO_HOST_TOKEN_PROBE
          : hostToken
        : signIn;
    if (token === null) return Promise.resolve(null);

    const attempt: LocalAttempt = {
      owner,
      url: dialedUrl,
      plan,
      probing,
      presented: token,
      acknowledged: false,
      invitedPending: false,
      suppressRefusal: false,
    };
    this.attempt = attempt;
    const current = (): boolean =>
      stillCurrent() && this.attemptCurrent(attempt);
    const credentialAllowed = (bearer: string): boolean => {
      if (!current()) return false;
      const signInNow = this.readSignIn();
      if (signInNow !== null && bearer === signInNow)
        return plan.kind !== "host-token" && this.planMayWrite(plan, false);
      return bearer === this.readHostToken();
    };
    return Promise.resolve({
      frame: {
        kind: "open",
        capabilities: [CLIENT_CAPABILITY_HOST_RECOVERY],
        token,
        manifest,
        clientIdentity: identity,
        cloudAuthorized,
      },
      mayWrite: () =>
        current() &&
        (plan.kind === "host-token"
          ? probing || token === this.readHostToken()
          : token === this.readSignIn() && this.planMayWrite(plan, true)),
      mayContinue: current,
      mayDrainSentReplies: () => {
        if (
          !stillCurrent() ||
          !attempt.acknowledged ||
          this.attempt !== attempt ||
          !this.hosts.isCurrent(owner) ||
          !this.options.mayFinishLocalWork?.()
        )
          return false;
        // Supersession sticks even if the directory returns to the dialed
        // URL. The cache checks why this carrier retired and the session
        // checks the exact subscription sent on this physical connection.
        const endpoint = this.options.endpoint();
        return (
          this.options.currentUserId() === this.options.userId &&
          endpoint?.hostId === this.options.hostId &&
          endpoint.websocketUrl !== null
        );
      },
      mayWriteCredential: credentialAllowed,
      onWritten: () => {
        if (plan.kind === "invited") {
          attempt.invitedPending = true;
          this.hosts.invitedSignInWritten(owner);
        }
      },
      onAcknowledged: () => {
        this.answerInvitation(attempt);
        attempt.acknowledged = true;
        if (plan.kind === "host-token" && !probing)
          this.hosts.hostTokenAdmitted(owner);
        else owner.registrationSettled?.();
      },
      onEnded: () => this.answerInvitation(attempt),
      recoverFatal: (details) => this.recoverFatal(attempt, details),
    });
  }

  noteCredentialState(state: HostCredentialState): void {
    const attempt = this.attempt;
    if (attempt === null || !this.attemptCurrent(attempt)) return;
    this.options.released?.ownerInvitation?.onCredentialState(
      this.options.hostId,
      state,
      attempt.plan.kind === "invited" ? attempt.owner : null,
    );
  }

  private attemptCurrent(attempt: LocalAttempt): boolean {
    const endpoint = this.options.endpoint();
    return (
      this.options.isCurrent() &&
      this.hosts.isCurrent(attempt.owner) &&
      this.options.currentUserId() === this.options.userId &&
      endpoint?.hostId === this.options.hostId &&
      endpoint.websocketUrl !== null &&
      toStreamDialUrl(endpoint.websocketUrl) === attempt.url
    );
  }

  private readHostToken(): string | null {
    if (this.options.currentUserId() !== this.options.userId) return null;
    const owner = this.hosts.currentInstance(this.options.hostId);
    if (owner.registrationFor?.(this.options.userId)?.pending === true)
      return null;
    try {
      const source = this.options.bearer(
        this.options.hostId,
        this.options.isCurrent,
      );
      if (source?.identity.userId !== this.options.userId) return null;
      return extractBearerForOpenFrame(source);
    } catch {
      return null;
    }
  }

  private readSignIn(): string | null {
    const source = this.options.released?.signIn() ?? null;
    if (
      this.options.currentUserId() !== this.options.userId ||
      source?.identity.userId !== this.options.userId
    )
      return null;
    try {
      return extractBearerForOpenFrame(source);
    } catch {
      return null;
    }
  }

  private planMayWrite(plan: LocalSignInPlan, atOpen: boolean): boolean {
    const released = this.options.released;
    if (plan.kind === "host-token") return true;
    if (released === null) return false;
    return signInMayBeWritten(
      {
        hosts: this.hosts,
        rowAllows: released.mayPresentSignIn,
        ownerSignInEligible: released.ownerSignInEligible,
      },
      plan.authority,
      atOpen,
    );
  }

  private currentWireBearer(): string | null {
    const attempt = this.attempt;
    if (attempt === null || !this.attemptCurrent(attempt)) return null;
    if (
      attempt.plan.kind !== "host-token" &&
      this.planMayWrite(attempt.plan, false)
    )
      return this.readSignIn();
    return this.readHostToken();
  }

  private answerInvitation(attempt: LocalAttempt): void {
    if (!attempt.invitedPending) return;
    attempt.invitedPending = false;
    this.hosts.invitedSignInAnswered(attempt.owner);
  }

  private declineProbe(
    attempt: LocalAttempt,
    reason: HostDoorReasonReading,
  ): void {
    this.options.released?.forgetHeldRefusal(this.options.hostId);
    if (
      reason !== "absent" &&
      reason !== "owner_sign_in" &&
      reason !== "not_provisioned" &&
      this.readSignIn() !== null
    )
      this.hosts.declineProbe(this.options.userId, attempt.owner);
  }

  private recoverFatal(
    attempt: LocalAttempt,
    details: FatalErrorDetails,
  ): "none" | "immediate" | "backoff" {
    if (!this.attemptCurrent(attempt)) return "backoff";
    if (personalRecoveryRefusal(details)) {
      this.answerInvitation(attempt);
      this.options.door?.refused(details, attempt.owner);
      return "backoff";
    }
    const released = this.options.released;
    const reason = readDoorReason(details.doorReason);
    if (attempt.probing && !attempt.acknowledged) {
      attempt.owner.probeAnswered?.(
        this.options.userId,
        reason === "registering",
      );
      if (reason === "registering") return "backoff";
    }
    this.answerInvitation(attempt);
    const clearing =
      details.code === HOST_RESTARTING_FATAL_CODE &&
      details.restartIntent === undefined;
    const named = reason !== "absent" && !clearing;
    const releasedWay =
      released !== null &&
      released.ownerInvitation === undefined &&
      isReleasedHostTokenRefusal(details) &&
      (attempt.plan.kind === "released" ||
        (released.mayPresentSignIn() &&
          !this.hosts.namedReason(this.options.hostId) &&
          !attempt.acknowledged &&
          this.readSignIn() !== null));

    if (named)
      this.hosts.refusedNamingReason(attempt.owner, reason === "owner_sign_in");
    if (
      reason === "token_expired" &&
      attempt.plan.kind === "host-token" &&
      !attempt.probing &&
      released !== null &&
      released.mayPresentSignIn()
    )
      released.heldTokenRefused(attempt.owner, attempt.presented);

    if (attempt.probing && !releasedWay && named) {
      if (
        reason === "owner_sign_in" &&
        released !== null &&
        released.mayPresentSignIn() &&
        released.ownerSignInEligible(this.options.hostId)
      ) {
        this.nextPlan = {
          kind: "invited",
          authority: {
            kind: "invited",
            invitation: this.hosts.invitationHeard(attempt.owner),
          },
        };
        return "immediate";
      }
      this.declineProbe(attempt, reason);
      return "backoff";
    }
    if (
      attempt.plan.kind === "invited" &&
      details.retryable !== true &&
      (isCredentialRefusal(details) || named)
    ) {
      if (reason === "token_expired") {
        this.refusedSignIn = attempt;
        attempt.suppressRefusal = true;
        return "none";
      }
      this.declineProbe(attempt, reason);
      if (named) this.options.door?.refused(details, attempt.owner);
      return "backoff";
    }
    if (releasedWay && released !== null) {
      attempt.suppressRefusal = true;
      if (attempt.plan.kind === "released") {
        markReleasedSignInRefusal(details);
        this.refusedSignIn = attempt;
        this.nextPlan = attempt.plan;
        return "none";
      }
      this.nextPlan = {
        kind: "released",
        authority: { kind: "released", owner: attempt.owner },
      };
      return "immediate";
    }
    if (attempt.probing && !clearing) attempt.suppressRefusal = true;
    return "none";
  }

  private async revalidate(
    details: FatalErrorDetails,
  ): Promise<RemoteSessionAuthRecoveryOutcome> {
    if (
      !this.options.allowAdmittedRecovery &&
      this.attempt?.acknowledged === true
    )
      return "rejected";
    const signInAttempt = this.refusedSignIn;
    this.refusedSignIn = null;
    if (signInAttempt !== null) {
      const recovery = this.options.released?.recovery;
      if (recovery === null || recovery === undefined) return "rejected";
      const signIn = hostSignInKey(signInAttempt.presented);
      const outcome = await recovery.revalidateForReconnect(
        signInAttempt.owner,
        signIn === null ? null : { signIn, order: null },
        this.options.isCurrent,
      );
      if (outcome === "adopted") return "rotated";
      if (outcome === "process-replaced") return "network-error";
      return typeof outcome === "object" ? "rejected" : outcome;
    }
    if (this.options.auth === null) return "rejected";
    return revalidateStream(this.options.auth, details);
  }
}
