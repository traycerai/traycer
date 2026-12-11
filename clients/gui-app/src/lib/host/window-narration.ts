import type { PreviousAccountHeld } from "@traycer-clients/shared/host-client/previous-account-words";
import {
  HOST_DOOR_STATE_POLICY,
  type HostDoorState,
} from "@traycer-clients/shared/host-transport/host-door-state";
import type {
  HostLeaseSnapshot,
  NoPeerPresentation,
  SelectionIncompatibility,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { ClientCompatibilityRequirement } from "@traycer/protocol/framework/index";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  describeVersionSkew,
  HOST_UPDATE_SKEW_COPY,
  type VersionSkewCopy,
} from "@/lib/host/version-skew-copy";

/**
 * WHAT THE WINDOW NARRATOR SAYS, as a pure function of the authority's
 * projection (status narration).
 *
 * Exactly one narrator per scope: this module owns the WINDOW scope, and the
 * window scope owns exactly two facts - "nothing can serve this window" and
 * "nothing has served it yet". Everything else (a single host dying while
 * others work, a switch, a probe) is narrated at the surface or tile that owns
 * it and must never reach here.
 *
 * Deliberately hook-free and store-free. The whole verdict is a function of
 * four authority values plus one per-window latch, so it is decided here and
 * tested here; `use-window-narration.ts` only supplies the inputs. Keeping the
 * derivation out of React is what lets the variant precedence below be pinned
 * directly rather than through a rendered surface.
 */

/**
 * Which of the two window-scope facts is being narrated.
 *
 * - `no-usable-host` - the authority's ∅ verdict: it derived no effective host
 *   at all. Reachable at any point in a window's life, including long after
 *   the app has been working.
 * - `cold-start` - an effective host exists but has never served this window.
 *   This arm exists because ∅ ALONE CANNOT DRIVE COLD START:
 *   `isUsableForSelection` counts `connecting` as usable, and the engine
 *   deliberately keeps an ensure-in-flight host usable so ∅ never shows for a
 *   host it is booting FOR the user. So during a first launch the authority
 *   names a host, ∅ is false, and a strictly-∅ modal would be invisible for
 *   exactly the state this surface is supposed to own.
 * - `door-state` - the host this window would use is in a door state with a
 *   cover of its own: that state's words and buttons. It is not a failure of
 *   this app, so it offers no issue report and no diagnostics of this
 *   machine's host.
 */
export type WindowNarrationCause =
  | "no-usable-host"
  | "cold-start"
  | "local-record-stalled"
  | "door-state";

type DoorCoverKind =
  | "token-unavailable"
  | "keys-unavailable"
  | "clock-skew"
  | "token-expired"
  | "enrolment-broken"
  | "membership-removed"
  | "nobody-signed-in";

type DoorCoverVariant = {
  readonly kind: DoorCoverKind;
  readonly hostId: string;
};

const DOOR_COVER_KINDS: ReadonlySet<string> = new Set<DoorCoverKind>([
  "token-unavailable",
  "keys-unavailable",
  "clock-skew",
  "token-expired",
  "enrolment-broken",
  "membership-removed",
  "nobody-signed-in",
]);

function isDoorCoverVariant(
  variant: WindowNarrationVariant,
): variant is DoorCoverVariant {
  return DOOR_COVER_KINDS.has(variant.kind);
}

export function isDoorStateCoverVariant(
  variant: WindowNarrationVariant,
): variant is DoorStateCoverVariant {
  return (
    isDoorCoverVariant(variant) ||
    variant.kind === "team-membership-required" ||
    variant.kind === "not-admitted" ||
    variant.kind === "host-claimed"
  );
}

const DOOR_COVERS_WITH_RETRY: ReadonlySet<string> = new Set<DoorCoverKind>([
  "keys-unavailable",
  "clock-skew",
  "token-expired",
]);

export function offersDoorRetry(
  variant: WindowNarrationVariant,
): variant is DoorCoverVariant {
  return DOOR_COVERS_WITH_RETRY.has(variant.kind);
}

export interface HostClaimFacts {
  readonly claimantName: string;
  readonly teamName: string;
}

export type DoorStateCoverVariant =
  | { readonly kind: "team-membership-required" }
  | { readonly kind: "not-admitted" }
  | ({ readonly kind: "host-claimed" } & HostClaimFacts)
  | DoorCoverVariant;

/**
 * The cover one host's door state draws with its own words, or `null` when it
 * draws none. A state the app does not get out of by itself (the policy's
 * `retry` is `none`) covers outright: only a person or an Admin clears it. A
 * state it retries on its own covers only while the host is not already
 * serving. A claimed computer covers once `claim` names who claimed it, and
 * until then keeps the cover it had before the claim was read. An older host
 * and an unrecognised reason have no cover of their own.
 */
export function ownDoorCover(
  state: HostDoorState | null,
  alreadyServing: boolean,
  claim: HostClaimFacts | null,
): DoorStateCoverVariant | null {
  if (state === null) return null;
  switch (state.kind) {
    case "not-a-member":
      return { kind: "team-membership-required" };
    case "not-admitted":
      return { kind: "not-admitted" };
    case "membership-removed":
    case "nobody-signed-in":
      return { kind: state.kind, hostId: state.hostId };
    case "host-claimed":
      return claim === null ? null : { kind: "host-claimed", ...claim };
    case "token-unavailable":
    case "keys-unavailable":
    case "clock-skew":
    case "token-expired":
    case "enrolment-broken":
      return alreadyServing ? null : { kind: state.kind, hostId: state.hostId };
    default:
      return null;
  }
}

/**
 * The three variants, and the actions each may offer.
 *
 * `update-host` carries the lease's own structured detail rather than a
 * message string: it is the SAME `SelectionIncompatibility` the compat probe
 * reported, travelling from the authority to this surface intact, so the card
 * can name versions instead of restating a reason sentence.
 */
export type WindowNarrationVariant =
  | { readonly kind: "offline" }
  | {
      readonly kind: "previous-account";
      readonly hostId: string;
      readonly held: PreviousAccountHeld;
    }
  | DoorStateCoverVariant
  /** A newer host, never an older one; its own kind only so the card can show the code. */
  | { readonly kind: "unrecognised-refusal"; readonly code: string }
  /**
   * ∅ because this account's host list could not be READ - the registry read
   * failed, or the fleet it should have reached the selection authority with
   * did not - rather than because its hosts were read and none can serve.
   * `offline` would tell this reader their machines are down; nothing has
   * said so. Retry re-reads the registry, and so does the 60 s poll.
   */
  | { readonly kind: "host-list-unavailable" }
  | {
      readonly kind: "update-host";
      readonly hostId: string;
      /**
       * Whether `hostId` is the host this window was TARGETING, or merely
       * another incompatible one the fallback arm found.
       *
       * Required, never defaulted: the two arms below produce an identical
       * shape while meaning different things, and a consumer that inherits
       * that meaning silently is exactly how the local "Update host" action
       * ended up bound to a remote machine. The compiler now refuses to let a
       * new arm skip the question.
       *
       * `false` does NOT mean "remote" - it means "not the machine whose
       * lifecycle this window can act on", which is the only distinction an
       * action-side guard can safely make here.
       */
      readonly isTargetHost: boolean;
      readonly detail: SelectionIncompatibility;
    }
  | {
      /**
       * THIS APP is the outdated leg, and the host said so in structured
       * terms: it refused the connection at its client-compatibility EPOCH
       * gate.
       *
       * A separate variant from `update-host` rather than a flag on it,
       * because every action question has the opposite answer. `update-host`
       * offers to re-install the host; here the host is the NEWER leg by
       * construction, so that action can only fail. The remedy is the app
       * updater, and nothing about the host is worth showing.
       *
       * It is also distinct from the generic `client-outdated` skew
       * `hostUpdateSkew` can infer from version strings. That inference is a
       * guess from two SemVers with no shared ordering; this is the host
       * NAMING what it needs and what to install, which is why it takes
       * precedence over the inference wherever both could apply.
       */
      readonly kind: "update-client";
      readonly hostId: string;
      readonly isTargetHost: boolean;
      readonly requirement: ClientCompatibilityRequirement;
    }
  /**
   * THIS APP is the outdated leg, and Traycer cloud said so: its handshake
   * refused this app's version and named the app as the side to update.
   *
   * Not `update-client`: the pool states no compatibility generation, so there
   * is no requirement to print, and it is not a host this window may choose.
   */
  | { readonly kind: "update-client-for-pool" };

export type WindowNarrationState =
  | { readonly kind: "silent" }
  | {
      readonly kind: "narrating";
      readonly cause: WindowNarrationCause;
      readonly variant: WindowNarrationVariant;
      readonly keepConnectingCard?: true;
    };

export interface WindowNarrationInput {
  /** The effective host, else the target. */
  readonly doorState?: HostDoorState | null;
  readonly previousAccount?: PreviousAccountHeld | null;
  readonly hostClaim?: HostClaimFacts | null;
  /**
   * Whether the authority's serving peer is the server pool. The pool serving
   * the window is service: nothing below narrates over it, a refused or
   * unreachable computer included. Absent in a build with no pool address.
   */
  readonly servedByPool?: boolean;
  /**
   * The authority's card for a window of a pool build that neither a
   * computer nor the pool can serve (see `NoPeerPresentation`): today's
   * connecting card, then today's offline card once its budget has run out.
   * Absent or `null` outside that state, where the arms below narrate as they
   * always have.
   */
  readonly noPeerPresentation?: NoPeerPresentation | null;
  /**
   * Whether Traycer cloud refused this app's version at its handshake and has
   * not admitted it since (`PoolSessionPresence.refusesAppVersion`). Read only
   * once the no-peer wait has run out. Absent in a build with no pool address.
   */
  readonly poolRefusesThisApp?: boolean;
  /**
   * Whether this window's selection kernel has published a snapshot.
   *
   * The gate on every arm below. A null effective host means two unrelated
   * things and only this tells them apart: `false` is the store's DETACHED
   * default (nobody has answered yet - bootstrap), `true` with a null host is
   * the real ∅. Narrating a failure on the first is the flash that was fixed
   * one layer down; this surface is app-wide, so the same mistake here would
   * flash a full modal on every cold open.
   */
  readonly attached: boolean;
  readonly effectiveHostId: string | null;
  /** Preferred, or the local host when preferred is null (M5), or null. */
  readonly targetHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
  /**
   * Whether a lease has served this window at least once (see
   * {@link isServingLease}). Per-window runtime state, exactly like the
   * readiness gate's `hasBeenReady` latch: a reload re-arms the cold-start
   * arm, and a brand-new window that cannot yet be served correctly shows the
   * narrator.
   *
   * It is what stops the window narrator from re-opening on every later
   * not-ready blip. After the app has worked once, a host that goes quiet is
   * the tile's story (bounded loading) - not a modal over the whole
   * window - unless the fleet empties out into ∅.
   */
  readonly hasBeenServed: boolean;
  /**
   * Whether this shell can boot a local host at all (`runnerHost.hasLocalHost`
   * on desktop; false on web/mobile). Gates the pre-serve ∅ grace below: on a
   * shell with no local lifecycle, an empty concluded fleet really is "no host
   * is available", and softening it to "starting" would promise a boot that
   * cannot happen.
   */
  readonly localHostExpected: boolean;
  /**
   * Whether an attempt to read the host registry has concluded for the current
   * identity - a listing delivered (empty or not) or a fetch that failed.
   * `false` until then, and again after a `signed-out` outcome withdraws it.
   *
   * The authority derives its leases from the fleet it has been given, so
   * before any attempt concludes, an unanswered fleet and an account with no
   * hosts are the same value: an empty lease list, and therefore ∅. This is
   * the only input that tells them apart, and it is what the pre-discovery arm
   * below reads.
   *
   * CONCLUDED rather than delivered, and not a latch. A registry that cannot be
   * reached never delivers, so waiting for a listing would wait for the whole
   * outage; and the flag is withdrawn wherever the observation is, which is the
   * same edge that wipes the authority's fleet, so the wait re-arms rather than
   * being spent once per process.
   */
  readonly discoveryConcluded: boolean;
  /**
   * Whether that conclusion was a FAILURE to read the host list (see
   * `HostDirectoryService.hasFailedDiscovery`). Turns an `offline` ∅ verdict
   * into `host-list-unavailable`; never read before discovery concludes, and
   * never over a variant the fleet scan made actionable.
   */
  readonly discoveryFailed: boolean;
  /**
   * THIS MACHINE's host id, or null when there is none.
   *
   * Carried separately from {@link localHostExpected} because they answer
   * different questions and one cannot stand in for the other:
   * `localHostExpected` is "can this shell boot SOME local host", a property
   * of the shell, and stays true on a desktop whose target is a remote
   * machine. Only this field can settle whether the host the restarting-target
   * arm is waiting on is the one this app can actually start.
   */
  readonly localHostId: string | null;
}

/**
 * Whether the window narrator is holding its tongue because NO DISCOVERY
 * ATTEMPT HAS CONCLUDED - the ∅ that is a vacuum rather than a verdict.
 *
 * ONE definition, two readers, in the image of `gateCardReadiness`: the
 * narrator returns `silent` on it, and the gate's attach-pending cover keeps
 * the boot surface up for exactly the same window. A second derivation of "is
 * the narrator able to speak" is how a frame ends up with two cards, or with
 * none.
 *
 * Five conjuncts, each of which is load-bearing:
 *
 *  - `attached`: while the kernel has not attached the narrator is silent
 *    anyway, and the gate's cover already owns that window. Answering `true`
 *    here would only make two arms claim one state.
 *  - `effectiveHostId === null`: this is a statement about ∅ ALONE. A window
 *    that has been given a host is not waiting for discovery, whatever the
 *    directory has or has not delivered.
 *  - `!localHostExpected`: a shell that can boot a local host narrates its
 *    launch through the `cold-start` arm, which is a truer sentence than
 *    silence - something really is starting. This arm is for the shells where
 *    nothing is: the phone, and a browser window. Desktop stays on cold-start
 *    whether its target is local or remote, because `hasLocalHost` is a
 *    property of the SHELL.
 *  - `!discoveryConcluded`: the actual wait. Once an attempt has concluded -
 *    delivered or failed - ∅ is a verdict and the narration below is
 *    unchanged.
 *  - the fleet scan answers `offline`: the difference between SOFTENING a
 *    verdict and SUPPRESSING one, and the same gate the pre-serve grace below
 *    states for itself. A wait hides whatever it covers for as long as it
 *    lasts, and `offline` is the one variant with nothing to hide - the boot
 *    surface carries the same story, and no action is being withheld.
 *    `update-host` is the opposite: a version fix the user could walk NOW,
 *    derived from leases the authority has already concluded are dead. The
 *    lease list and the directory's answer come from two independent reads, so
 *    a fleet CAN be known while discovery is still pending - that is exactly
 *    when suppressing it would bite.
 *
 * Asking `deriveNoHostVariant` rather than enumerating dead reasons is the same
 * decision the grace below documents: a new variant becomes actionable by
 * default, which is the safe direction to be wrong in.
 */
export function windowNarrationAwaitsDiscovery(input: {
  readonly attached: boolean;
  readonly effectiveHostId: string | null;
  readonly localHostExpected: boolean;
  readonly discoveryConcluded: boolean;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly targetHostId: string | null;
}): boolean {
  if (!input.attached) return false;
  if (input.effectiveHostId !== null) return false;
  if (input.localHostExpected) return false;
  if (input.discoveryConcluded) return false;
  return (
    deriveNoHostVariant(input.leases, input.targetHostId).kind === "offline"
  );
}

/**
 * Whether this lease is currently serving the window.
 *
 * `degraded` counts, and that is not an oversight. A degraded lease is a host
 * that ANSWERED - the engine keeps it usable and the window genuinely works on
 * it - so treating it as unserved would hold the cold-start modal over a
 * working app until the probe cleared, which is the lockout class this whole
 * surface exists to prevent. `connecting` and `restarting-expected` are holds,
 * not service: the first has no proof of life yet, the second is a host mid-
 * cycle. `dead` is never service.
 */
export function isServingLease(lease: HostLeaseSnapshot | null): boolean {
  if (lease === null) return false;
  return lease.status === "ready" || lease.status === "degraded";
}

export function findLease(
  leases: readonly HostLeaseSnapshot[],
  hostId: string | null,
): HostLeaseSnapshot | null {
  if (hostId === null) return null;
  return leases.find((lease) => lease.hostId === hostId) ?? null;
}

/**
 * The variant precedence.
 *
 * Ordered, total, and deterministic:
 *
 *  1. The TARGET host is dead because it is incompatible -> `update-host` on
 *     it. Target-first so the card names the machine the user was actually
 *     trying to use, rather than whichever incompatible row sorts first.
 *  2. Some OTHER lease is dead because it is incompatible -> `update-host` on
 *     it. Reached when the target is fine-but-unusable for another reason
 *     while an incompatible host is the recoverable one.
 *  3. Otherwise -> `offline`, the retryable arm. An empty lease list lands
 *     here too.
 */
export function deriveNoHostVariant(
  leases: readonly HostLeaseSnapshot[],
  targetHostId: string | null,
): WindowNarrationVariant {
  const target = findLease(leases, targetHostId);
  if (target !== null && target.dead?.reason === "incompatible") {
    return incompatibleVariant(target.hostId, target.dead.detail, true);
  }
  for (const lease of leases) {
    if (lease.dead?.reason === "incompatible") {
      // Arm 2: the target is unusable for some other reason and THIS is
      // merely the recoverable incompatible one. A different machine from
      // the one this window's lifecycle affordances act on.
      return incompatibleVariant(lease.hostId, lease.dead.detail, false);
    }
  }
  return { kind: "offline" };
}

/**
 * Which of the two incompatibility variants a dead lease is.
 *
 * The structured epoch requirement WINS whenever the host supplied one, and
 * the precedence is not a preference: it is the difference between the host
 * saying "your app is too old, install X" and this app guessing which leg is
 * behind by comparing two version strings that have no shared ordering. The
 * guess is what the generic arm still does, correctly, for every
 * incompatibility a host cannot describe - a method-manifest disagreement, or
 * any host predating the epoch gate.
 */
function incompatibleVariant(
  hostId: string,
  detail: SelectionIncompatibility,
  isTargetHost: boolean,
): WindowNarrationVariant {
  if (detail.clientCompatibility !== null) {
    return {
      kind: "update-client",
      hostId,
      isTargetHost,
      requirement: detail.clientCompatibility,
    };
  }
  return { kind: "update-host", hostId, isTargetHost, detail };
}

/**
 * Which leg the version disagreement says is behind, for a lease-carried
 * incompatibility.
 *
 * Lives here, next to the variant that carries the detail, and takes the
 * client version as an ARGUMENT rather than reading the app manifest - that
 * keeps this module a pure function of its inputs, and keeps the answer out of
 * the component file (where exporting a non-component breaks fast refresh).
 *
 * It delegates to `describeVersionSkew` rather than re-deciding: the compat
 * card asks the same question, and two spellings of "who is behind" is exactly
 * how a card ends up offering an action that cannot help.
 */
export function hostUpdateSkew(
  detail: SelectionIncompatibility,
  clientAppVersion: string | null,
): VersionSkewCopy {
  if (detail.code === "older-host") return HOST_UPDATE_SKEW_COPY;
  return describeVersionSkew({
    hostAppVersion: detail.hostVersion,
    clientAppVersion,
    guidance: null,
  });
}

/** Shared by the version preflight and an older host's untyped refusal. */
export function olderHostUpdateVariant(
  hostId: string,
  isTargetHost: boolean,
  hostVersion: string | null,
): Extract<WindowNarrationVariant, { readonly kind: "update-host" }> {
  return {
    kind: "update-host",
    hostId,
    isTargetHost,
    detail: {
      code: "older-host",
      hostVersion,
      minSupportedVersion: MINIMUM_HOST_VERSION,
      clientCompatibility: null,
    },
  };
}

/**
 * Whether "Update host" is a real answer. Updating the host can never fix an
 * app that is itself the outdated leg, so the action is withheld there rather
 * than offered and failed.
 */
export function hostUpdateActionApplies(
  detail: SelectionIncompatibility,
  clientAppVersion: string | null,
): boolean {
  return (
    hostUpdateSkew(detail, clientAppVersion).direction !== "client-outdated"
  );
}

type DoorNarration = Pick<
  Extract<WindowNarrationState, { kind: "narrating" }>,
  "cause" | "variant"
>;

function heldClearingCover(input: WindowNarrationInput): DoorNarration | null {
  const hostId = input.effectiveHostId ?? input.targetHostId;
  const state = input.doorState;
  if (state?.kind === "local-record-stalled" && state.hostId === hostId)
    return input.hasBeenServed
      ? null
      : { cause: "local-record-stalled", variant: { kind: "offline" } };
  const held = input.previousAccount ?? null;
  return hostId === null || held === null
    ? null
    : {
        cause: "door-state",
        variant: { kind: "previous-account", hostId, held },
      };
}

function doorStateCover(input: WindowNarrationInput): DoorNarration | null {
  const clearing = heldClearingCover(input);
  if (clearing !== null) return clearing;
  const state = input.doorState ?? null;
  if (
    state === null ||
    state.kind === "local-record-stalled" ||
    !HOST_DOOR_STATE_POLICY[state.kind].blocks
  )
    return null;
  const alreadyServing =
    input.hasBeenServed &&
    isServingLease(findLease(input.leases, input.effectiveHostId));
  const own = ownDoorCover(state, alreadyServing, input.hostClaim ?? null);
  if (own !== null) return { cause: "door-state", variant: own };
  if (alreadyServing) return null;
  if (state.kind === "older-host") {
    return {
      cause: "no-usable-host",
      variant: olderHostUpdateVariant(
        state.hostId,
        state.hostId === input.targetHostId,
        null,
      ),
    };
  }
  if (state.kind === "unrecognised-refusal" && state.detail !== null) {
    return {
      cause: "no-usable-host",
      variant: { kind: "unrecognised-refusal", code: state.detail.code },
    };
  }
  return { cause: "no-usable-host", variant: { kind: "offline" } };
}

/** The toast stays silent only about a refusal whose cover is on screen. */
export function doorCoverHostOf(input: WindowNarrationInput): string | null {
  if (!input.attached || doorStateCover(input) === null) return null;
  return input.effectiveHostId ?? input.targetHostId;
}

/**
 * The ∅ verdict's variant: the fleet scan's answer, except that an `offline`
 * reached because the host list could not be read says so. An actionable
 * variant (a version fix) is never replaced.
 */
function verdictVariant(
  scanned: WindowNarrationVariant,
  discoveryFailed: boolean,
): WindowNarrationVariant {
  return scanned.kind === "offline" && discoveryFailed
    ? { kind: "host-list-unavailable" }
    : scanned;
}

/**
 * What a pool build's serving peer says before the arms below, or `null` to
 * leave the window to them: the pool serving the window is service, ahead of
 * every cover, and a window neither peer can serve wears the authority's card
 * once a door cover (which keeps its precedence) has had its say.
 */
function poolBuildNarration(
  input: WindowNarrationInput,
  hasDoorCover: boolean,
): WindowNarrationState | null {
  if (input.servedByPool === true) return { kind: "silent" };
  const noPeer = input.noPeerPresentation ?? null;
  if (noPeer === null || hasDoorCover) return null;
  return noPeerNarration(input, noPeer);
}

/**
 * A pool build's window that neither peer can serve. A version fix the fleet
 * scan names keeps today's precedence; otherwise the existing connecting card,
 * then at the authority's deadline the app update Traycer cloud asked for, or
 * the existing offline card, while both peers keep retrying behind it.
 */
function noPeerNarration(
  input: WindowNarrationInput,
  noPeer: NoPeerPresentation,
): WindowNarrationState {
  const scanned = deriveNoHostVariant(input.leases, input.targetHostId);
  if (scanned.kind !== "offline") {
    return { kind: "narrating", cause: "no-usable-host", variant: scanned };
  }
  return noPeer === "connecting"
    ? {
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
        keepConnectingCard: true,
      }
    : {
        kind: "narrating",
        cause: "no-usable-host",
        variant:
          input.poolRefusesThisApp === true
            ? { kind: "update-client-for-pool" }
            : verdictVariant(scanned, input.discoveryFailed),
      };
}

/**
 * The whole window-narrator verdict.
 *
 * Note there is no dismissal input, and that is the design: visibility is
 * DERIVED, so a recovery closes this surface by re-derivation and there is no
 * manual-retry path that could leave a stale modal over a working app. Nothing
 * in the tree may hold this open.
 */
export function deriveWindowNarration(
  input: WindowNarrationInput,
): WindowNarrationState {
  if (!input.attached) return { kind: "silent" };
  const doorCover = doorStateCover(input);
  const pooled = poolBuildNarration(input, doorCover !== null);
  if (pooled !== null) return pooled;
  if (doorCover !== null) return { kind: "narrating", ...doorCover };
  // NOBODY HAS ASKED YET, so nothing may report a verdict. An ∅ derived from a
  // fleet no attempt has concluded for is indistinguishable from an ∅ derived
  // from an account that owns no hosts - both are an empty lease list - and on
  // a shell with no local host the pre-serve grace below does not soften it, so
  // the second reading would be narrated as fact.
  //
  // The frame is not left empty: the gate's attach-pending cover holds the
  // shared boot surface over exactly this window, gated on the same predicate
  // (see `windowNarrationAwaitsDiscovery`).
  //
  // OUTSIDE the pre-serve grace below, and not gated on `hasBeenServed`: the
  // wait is a statement about the answer, not about this window's history, and
  // the flag it reads is withdrawn on the identity edge that also wipes the
  // authority's fleet. A launch-only latch would narrate the same vacuum on the
  // way back from a re-attach.
  if (windowNarrationAwaitsDiscovery(input)) return { kind: "silent" };
  if (input.effectiveHostId === null) {
    // THE PRE-SERVE GRACE: before this window has ever been served, an ∅
    // whose fleet has not CONCLUDED anything is a start in progress, not a
    // verdict. Two launch shapes land here and both used to flash "No host
    // is available" with Retry and Report issue at every boot:
    //
    //  - the attach snapshot arriving before the fleet's first publish
    //    (empty lease list), and
    //  - the launch reconcile cycling the local host (`restarting-expected`
    //    is unusable, and at cold start there is no incumbent to hold).
    //
    // A DEAD lease is a conclusion, so any dead lease disqualifies the grace
    // and the ∅ scan below runs - which is also what keeps `update-host`
    // reachable at first launch: it derives from dead
    // leases. After the window has served once, ∅ is always the verdict arm;
    // the grace is strictly a launch statement.
    //
    // UNLESS THE LOCAL TARGET ITSELF IS RESTARTING, which is a start in
    // progress stated by the authority's own lease rather than inferred from
    // the absence of conclusions. The authority holds ∅ for a bounded window
    // while a never-proven local target cycles (its cold-start hold),
    // deliberately declining a usable fallback so the app does not hop and hop
    // back - so during that hold ∅ does NOT mean "nothing can serve this
    // window", and the scan below would say so anyway the moment the account
    // contains one dead machine (a retired laptop). That is the same reasoning
    // the non-∅ cold-start arm already applies further down: whatever else is
    // wrong out there belongs to the surface chip or the tile, not to the
    // window's launch story.
    //
    // ⚠ THE TARGET MUST BE THIS MACHINE, and `localHostExpected` cannot
    // establish that - it says the SHELL can boot some local host, which stays
    // true on a desktop whose target is a remote. Without the identity check,
    // a preferred REMOTE cycling while the rest of the fleet is offline read
    // as a launch: the authority skips its (local-only) hold and derives a
    // real ∅, while this arm relabelled that verdict `cold-start` and put the
    // local provisioning card - Retry, install progress, the bootstrap log -
    // in front of a machine this app cannot start, withholding the offline
    // recovery until the remote's restart episode expired. The narrator's
    // grace and the authority's hold have to be gated on the SAME premise, or
    // one of them is narrating a state the other never entered.
    //
    // ⚠ ONLY WHERE THE SCAN WOULD HAVE SAID `offline` ANYWAY, and that gate is
    // the difference between softening a verdict and SUPPRESSING one. This arm
    // has no clock: it reads a lease status the outage signal can hold for
    // `LOCAL_EXPECTED_OUTAGE_CEILING_MS` (15 minutes), far past the authority's
    // 20-second hold, so anything it hides it can hide for the whole outage. On
    // `offline` there is nothing to hide - the startup card carries the same
    // recovery, promoting to Retry + Open settings at
    // `LOCAL_HOST_SLOW_START_THRESHOLD_MS` and adding Report issue once the
    // install settles in failure - and "Starting Traycer…" is the truer
    // sentence while the boot is genuinely running. `update-host` is the
    // opposite: a version fix the user could walk NOW (arm 2 of the scan - an
    // incompatible OTHER host while the target cycles), and a local restart is
    // not a reason to withhold it for a quarter of an hour.
    //
    // Asking `deriveNoHostVariant` rather than enumerating dead reasons is
    // deliberate: an enumeration written against what is reachable now would
    // be a rule that quietly stops matching when that precedence moves.
    // Deferring to the scan itself makes a new variant actionable by default,
    // which is the safe direction to be wrong in.
    const targetLease = findLease(input.leases, input.targetHostId);
    const noHostVariant = deriveNoHostVariant(input.leases, input.targetHostId);
    const localTargetRestarting =
      input.targetHostId !== null &&
      input.targetHostId === input.localHostId &&
      targetLease?.status === "restarting-expected";
    if (
      !input.hasBeenServed &&
      input.localHostExpected &&
      noHostVariant.kind === "offline" &&
      (localTargetRestarting ||
        input.leases.every((lease) => lease.status !== "dead"))
    ) {
      return {
        kind: "narrating",
        cause: "cold-start",
        variant: { kind: "offline" },
      };
    }
    return {
      kind: "narrating",
      cause: "no-usable-host",
      variant: verdictVariant(noHostVariant, input.discoveryFailed),
    };
  }
  if (input.hasBeenServed) return { kind: "silent" };
  if (isServingLease(findLease(input.leases, input.effectiveHostId))) {
    return { kind: "silent" };
  }
  // COLD START IS ALWAYS THE `offline` VARIANT, never the fleet scan.
  //
  // The scan answers "why can nothing serve this window", which is a question
  // only ∅ is asking. Here a host CAN serve it - it just has not finished
  // coming up - so running the precedence would let an unrelated fleet member
  // hijack the story: an account with one incompatible machine would greet
  // every first launch with "Host update needed" while its local host was
  // installing perfectly normally, and a dead PREFERRED host would do the same
  // while derivation was already bringing up local instead. Whatever else is
  // wrong out there is the surface chip's or the tile's to say; the window's
  // story at cold start is the host that is starting.
  return {
    kind: "narrating",
    cause: "cold-start",
    variant: { kind: "offline" },
  };
}
