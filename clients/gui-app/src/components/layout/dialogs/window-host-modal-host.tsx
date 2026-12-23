import { useQueryClient } from "@tanstack/react-query";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useHostBinding } from "@/lib/host/runtime";
import { useEffect, type ReactNode } from "react";
import {
  WindowHostModal,
  WindowHostStartupCard,
  WindowHostStartupWait,
  type WindowHostModalProps,
} from "@/components/layout/dialogs/window-host-modal";
import {
  gateBlocksApp,
  gateCardReadiness,
  gateLatch,
  presentsLocalHostLifecycle,
  useHostReadinessController,
  type DefaultHostReadinessPresentation,
} from "@/components/layout/host-readiness-controller-context";
import { HostEnsureFailureMessage } from "@/components/host/host-ensure-failure-message";
import { LocalBootstrapAttempts } from "@/components/host/local-bootstrap-attempts";
import {
  BootstrapLogDisclosure,
  LocalHostBodyShell,
} from "@/components/local-host-loading";
import { useHostProvisioningProgress } from "@/hooks/host/use-host-provisioning-progress";
import { useWindowNarration } from "@/hooks/host/use-window-narration";
import { useRunnerHost } from "@/providers/use-runner-host";
import { retryHostDoor } from "@/lib/host/host-door-retry";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { useMarkDrawnDoorCover } from "@/stores/host/drawn-door-cover-store";
import { useHoldNobodySignedInSession } from "@/hooks/host/use-hold-nobody-signed-in-session";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { isMobileApp } from "@/lib/mobile-app";
import { appLogger } from "@/lib/logger";
import {
  offersDoorRetry,
  type WindowNarrationState,
  type WindowNarrationVariant,
} from "@/lib/host/window-narration";

/**
 * The window narrator's HOME: the one place that decides whether the modal is
 * on screen, and the mount point the local-host lifecycle re-parents into.
 *
 * Mounted once per window, OUTSIDE the readiness gate (the gate replaces its
 * children during cold start, so a modal mounted inside it could never narrate
 * the cold start it exists for) and inside the router, which is what lets the
 * `/settings` bypass below be a route question.
 *
 * WHY THE LIFECYCLE IS NOT MOUNTED HERE (ruled after measuring). An
 * earlier draft of this comment promised the opposite - that the redesign would wrap
 * this component's body in `HostProvisioningController` and read its lifecycle
 * in place of `presentation`, "since the fields are already exactly the shape
 * it hands back". That was wrong three ways, and the note survives so nobody
 * re-derives it:
 *
 *  1. Of the fields read below, only `retryProvisioning`/`forceProvisioning`/
 *     `provisioning` come from that controller. `configureShell`,
 *     `refreshDirectory` and `openSettings` are the readiness provider's own
 *     props; `canManageHost` and `presentsLocalHostLifecycle` need
 *     `targetKind` + `localBootIntent`, derived up there from the binding, the
 *     directory and the authority's effective host.
 *  2. The readiness projection CONSUMES that lifecycle while the controller's
 *     own `enabled`/`isReady` come from the projection's inputs. Mounting it
 *     below closes the loop.
 *  3. This component is CONDITIONAL - silent is its normal state. The
 *     busy-keep and removed latches live in that hook, and its per-`mutate`
 *     callbacks are dropped when their component unmounts, so hanging the
 *     lifecycle off a surface that comes and goes would lose the busy verdict
 *     and the "where the install died" stage precisely when a wait resolves.
 *
 * So the lifecycle stays mounted above the router and this stays its reader.
 * Progress does not come through the presentation at all: see
 * `useHostProvisioningProgress`, which reads the mutation lane so a first
 * launch driven by the desktop's own reconciler still narrates here.
 */
export function WindowHostModalHost(props: {
  /**
   * The caller's routing-aware answer to "is this a host-independent route".
   *
   * Injected rather than read from the router here, following the same rule
   * the readiness gate's `bypass` prop states: ONE routing-aware computation
   * drives the narrators instead of each layer re-deriving it. It also keeps
   * this component mountable in the trees that exercise host lifecycle
   * without a router.
   *
   * Settings is the escape hatch for a host that cannot start - its Shell page
   * edits the launch config through the CLI, with no running host involved -
   * so the narrator steps aside there. The modal's own "Open settings" action
   * is what sends a user there in the first place.
   */
  readonly bypassed: boolean;
}): ReactNode {
  const { narration, doorCoverHostId } = useWindowNarration();

  if (narration.kind === "silent") return null;
  if (props.bypassed) return null;
  return (
    <NarratingWindowHostModal
      narration={narration}
      doorCoverHostId={doorCoverHostId}
    />
  );
}

/**
 * Records that this modal stood down, and for which card.
 *
 * A suppression is invisible by construction - the surface renders nothing, so
 * the only evidence a user can give is a screenshot of the card that WON, which
 * looks identical whether the suppression fired or was never needed. Without
 * this, "the modal is missing" and "the modal correctly deferred" are the same
 * report, and the first triage step is unanswerable from logs.
 *
 * Both halves are needed and they answer different questions. `by` is the gate
 * kind now on screen; `suppressedCause`/`suppressedVariant` is what this surface
 * would have said instead - which is how a WRONG suppression shows up at all,
 * since a stand-down for a cause the gate's card does not describe is a
 * user-visible loss of narration, not a tidy-up.
 *
 * Edge-triggered on the (gate kind x narration) pair rather than logged per
 * render: this is a render path under a lane that ticks, and a per-render line
 * would bury the transition it exists to record in its own repetitions.
 */
function useSuppressionLog(
  gateKind: string | null,
  narration: Extract<WindowNarrationState, { readonly kind: "narrating" }>,
): void {
  const cause = narration.cause;
  const variant = narration.variant.kind;
  useEffect(() => {
    if (gateKind === null) return;
    appLogger.info("[window-narration] modal stood down for the gate's card", {
      by: gateKind,
      suppressedCause: cause,
      suppressedVariant: variant,
    });
  }, [gateKind, cause, variant]);
}

/**
 * Everything the modal needs to DRAW, read only once it is actually drawing.
 *
 * Split from the component above so that a silent narrator - which is every
 * window, almost all of the time - reads nothing but the authority projection.
 * That is not a micro-optimization: this mounts at the app root, and reading
 * the host controller's lane unconditionally there made the ROOT depend on
 * `RunnerHostProvider`, so two root-route suites that had never needed one
 * lost their whole tree to a throw. Narrowing the dependency to the narrating
 * case is the honest contract - the lane is only interesting when there is
 * something to say about it.
 */
function NarratingWindowHostModal(props: {
  readonly narration: Extract<
    WindowNarrationState,
    { readonly kind: "narrating" }
  >;
  readonly doorCoverHostId: string | null;
}): ReactNode {
  const { narration } = props;
  const hostBinding = useHostBinding();
  const queryClient = useQueryClient();
  const signOutQuestionOpen = useSignOutConfirmStore((state) => state.open);
  const progress = useHostProvisioningProgress();
  const controller = useHostReadinessController();
  const shellAdmission = useShellLocalPlaneAdmission();
  const { hostTokens } = useRunnerHost();
  const presentation = controller.defaultHostPresentation;
  const localLifecycle = presentsLocalHostLifecycle(presentation);
  const settled = hasSettledFailure(narration, presentation);
  const retry = resolveRetry({
    variant: narration.variant,
    hostTokens,
    presentation,
    localLifecycle,
    settled,
  });
  // ONE NARRATOR PER SCOPE, enforced from this side too.
  //
  // The gate draws its own full-screen card for the kinds the narrator does not
  // own - `provisioning-error` and `removed-host`, local lifecycle terminals
  // that were deliberately left with the machinery that owns them. This modal derives
  // from the authority's LEASES rather than from readiness, so on a single-host
  // account whose local provision threw, both conditions held at once and the
  // user got this modal at `z-[60]` behind its blur, floating over that card,
  // each with its own copy and its own recovery actions.
  //
  // The GATE CARD wins, and not arbitrarily: its Retry is unconditionally
  // `retryProvisioning`, where `resolveRetry` above degrades to
  // `refreshDirectory` when the shell cannot manage the host - refreshing a host
  // directory is not a recovery for a local install that just failed. It also
  // names the actual error, where this surface says "No host is available".
  //
  // GATED ON THE LATCH, NOT ON THE KIND. After the gate latches it stops
  // replacing the app and draws no card at all, and this modal is then the only
  // thing that can narrate. Standing down on the kind alone would go silent there
  // too - a failure nobody reports, which is strictly worse than two cards.
  // `gateCardReadiness` is the gate's own predicate, shared rather than restated:
  // a second copy of it here would be the very defect this suppression fixes,
  // planted by hand.
  //
  // Read HERE rather than in `WindowHostModalHost`, deliberately. That component
  // mounts at the app root and reading the controller there made the ROOT depend
  // on `RunnerHostProvider`, costing two root-route suites their whole tree. By
  // this point the narrator has already decided it is speaking.
  const predicateInput = {
    readiness: controller.readinessFor("default-host", null),
    ...gateLatch(controller),
    // Must track `HostReadyGate`'s own input exactly (SHELL admission, not
    // `signed-in` and not the status-only `admitsLocalPlane`): these two read
    // ONE shared predicate precisely so they can never disagree about whether
    // an app exists behind this surface, and feeding them different `signedIn`
    // values would recreate that disagreement in the inputs instead of the
    // predicate.
    signedIn: shellAdmission.admitted,
    // The `/settings` bypass is already handled: `WindowHostModalHost` returns
    // null on it before this component mounts, so the gate is not drawing
    // there either and there is nothing to stand down from.
    bypassed: false,
  };
  const gateDrawn = gateCardReadiness(predicateInput);
  // WHICH PRESENTATION: the same predicate the gate itself renders from, so
  // the two can never disagree about whether an app exists behind this
  // surface. The authority's no-usable-host verdict also uses the startup card
  // over a mounted app, without a pointer trap: a modal there takes the caret
  // from a document that is still editable, and the keys typed after it go
  // nowhere.
  const showStartupCard = showsStartupCard({
    gateBlocks: gateBlocksApp(predicateInput),
    startPageAwaitingHost: predicateInput.startPageAwaitingHost,
    narration,
  });
  // `gateCardReadiness` rather than the boolean wrapper: the log's whole value
  // is naming WHICH card won, and re-deriving that from the readiness here
  // would be the second copy this suppression exists to avoid.
  useSuppressionLog(gateDrawn?.kind ?? null, narration);
  const drawnDoorCoverHostId = drawsNarration(
    gateDrawn !== null,
    signOutQuestionOpen,
    showStartupCard,
    narration,
  )
    ? props.doorCoverHostId
    : null;
  useMarkDrawnDoorCover(drawnDoorCoverHostId);
  // The window holds the computer it draws, which can be the target after
  // that computer lost effectiveness, where the app-wide stream no longer is.
  useHoldNobodySignedInSession(drawnDoorCoverHostId);
  if (gateDrawn !== null || signOutQuestionOpen) {
    return null;
  }
  if (
    narration.cause === "cold-start" &&
    narration.variant.kind === "offline" &&
    !settled.failed
  ) {
    return showStartupCard ? (
      <WindowHostStartupWait
        onRetry={retry.onRetry}
        retryPending={retry.pending}
        onOpenSettings={presentation.openSettings}
      />
    ) : null;
  }
  const narrationProps: WindowHostModalProps = {
    onSwitchAccount:
      hostBinding === null
        ? undefined
        : () => {
            void useSignOutConfirmStore
              .getState()
              .signOut(queryClient, hostBinding.auth.prepareSignOut());
          },
    cause: narration.cause,
    variant: narration.variant,
    progress,
    failureBody: buildFailureBody({
      variant: narration.variant,
      presentation,
      localLifecycle,
      // The same bit the action row reads, so the body and the actions agree
      // about whether this attempt is over.
      settledFailure: settled.failed,
    }),
    onRetry: retry.onRetry,
    retryPending: retry.pending,
    onOpenSettings: presentation.openSettings,
    // Report issue is offered only once something has actually failed. It is
    // the affordance that converts a false impression of breakage into
    // support load, and on a healthy first launch there is no failure for a
    // report to be about. Not folded into `onRetry`'s gate: Retry is also
    // right on the slow arm, where nothing has failed yet but the wait has
    // outrun the healthy band, and a report there would still describe a
    // start that is merely taking its time. And only on the states in
    // `REPORTED_VARIANTS`.
    showReportIssue: showsReportIssue(narration.variant, settled),
    // Quiet link while nothing has failed, button once something has. It is
    // never removed: it is the escape hatch for a host that cannot start.
    settingsEmphasis: settled.failed || settled.slow ? "button" : "link",
  };
  if (showStartupCard) {
    return <WindowHostStartupCard {...narrationProps} />;
  }
  if (narration.cause === "cold-start") {
    // The app is mounted and interactive, and its own surfaces (tiles' bounded
    // loading, the chip) tell the connecting story.
    return null;
  }
  if (isMobileApp()) {
    // THE MOBILE APP NEVER GETS THE DIALOG OVER A MOUNTED SHELL, whatever the
    // cause, and this is a navigation rule rather than a styling one.
    //
    // The dialog is a modal layer, so the primitive raises the document pointer
    // barrier for as long as it is rendered. On this shell the barrier does not
    // merely dim the app: the edge-swipe recognizer reads it
    // (`modalLayerCoversApp`) and stands its touch RESERVATION down, so the web
    // view hands the edge drag to whatever scroller is underneath and the
    // gesture cannot come back for the rest of that contact. Back and forward
    // are the phone's only history affordance - there are no title-bar arrows
    // to fall back on - so a narration that flickers here (∅ is one frame away
    // on every resume, where the authority re-attaches with no effective host
    // while a remote host is still perfectly able to serve) costs the whole app
    // its navigation, with no modal left on screen to explain why.
    //
    // The same words are drawn as the startup card instead: a
    // `pointer-events-none` layer with only the card itself live, so the
    // narration is kept - a phone with no reachable host still gets Retry and
    // `Open settings` - while the shell underneath stays the user's to drive.
    // Standing down to `null` would be the cheaper fix and the wrong one: this
    // is the surface that says a fleet is unreachable.
    //
    // The PRODUCT gate, deliberately, and the same one the recognizer itself is
    // gated on: a narrow desktop browser renders the mobile layout without the
    // swipes, and its narration is the desktop's.
    return <WindowHostStartupCard {...narrationProps} />;
  }
  return <WindowHostModal {...narrationProps} />;
}

/**
 * Whether the narration is drawn as the startup card rather than the dialog.
 *
 * A start still running (`cold-start` in the `offline` variant) has the card
 * only while the gate blocks and there is no app behind it. Over a mounted app
 * it draws nothing, however slow: the app's own surfaces say what is still
 * connecting, and the authority's no-usable-host verdict speaks once no peer
 * can serve.
 *
 * The card, never the dialog, is also what a Start page or a restored chat
 * waiting for its host gets for a cover that needs an answer: a dialog would
 * take focus from the composer.
 *
 * The toast stays quiet for a door refusal only while its cover is drawn, so
 * this must match the branches of `NarratingWindowHostModal` that return one.
 */
function showsStartupCard(args: {
  readonly gateBlocks: boolean;
  readonly startPageAwaitingHost: boolean;
  readonly narration: Extract<
    WindowNarrationState,
    { readonly kind: "narrating" }
  >;
}): boolean {
  const { cause, variant } = args.narration;
  return (
    args.gateBlocks ||
    cause === "local-record-stalled" ||
    cause === "no-usable-host" ||
    (args.startPageAwaitingHost && variant.kind !== "offline")
  );
}

function drawsNarration(
  gateCardDrawn: boolean,
  signOutQuestionOpen: boolean,
  showStartupCard: boolean,
  narration: Extract<WindowNarrationState, { readonly kind: "narrating" }>,
): boolean {
  if (gateCardDrawn || signOutQuestionOpen) return false;
  return showStartupCard || narration.cause !== "cold-start";
}

/**
 * Whether this wait has produced anything a recovery action could be about.
 *
 * `failed` is a settled failure of the attempt being narrated; `slow` is the
 * 10-second promotion `LOCAL_HOST_SLOW_START_THRESHOLD_MS` already computes and
 * whose own doc promises a healthy bundled-host boot "never flashes the Retry
 * UI" - a promise that had no reader left on this surface.
 *
 * Only the cold-start cause gets the healthy grace period. `no-usable-host`
 * means nothing can serve this window right now, which IS the settled failure -
 * there is no in-progress start to protect there, and withholding recovery on
 * that arm would be the mirror defect. A door response and the authority's
 * no-peer wait do not use the local startup attempt's diagnostics.
 */
interface SettledFailure {
  readonly failed: boolean;
  readonly slow: boolean;
}

function hasSettledFailure(
  narration: Extract<WindowNarrationState, { readonly kind: "narrating" }>,
  presentation: DefaultHostReadinessPresentation,
): SettledFailure {
  if (
    narration.cause === "no-usable-host" ||
    narration.cause === "local-record-stalled"
  )
    return { failed: true, slow: false };
  if (narration.cause === "door-state" || narration.noPeerWait === true)
    return { failed: false, slow: false };
  return {
    // `provisioningError` is read ONLY under this cause. Its own contract warns
    // it outlives the attempt that produced it - a host that failed to install
    // and then came up by another route leaves it set - so it may not be
    // treated as ambient host state. Under `cold-start` the modal is on screen
    // precisely because nothing has served this window yet, which is the scope
    // that error still explains.
    //
    // `ensureFailure` settles it too, and has none of that staleness: it is
    // main's record of the last ensure, launch ones included, which main
    // clears on the next success - and it is withheld while one is in flight.
    // Without it a launch ensure that failed left this card on "Starting
    // Traycer…" with no failure to show and nothing to retry.
    failed:
      presentation.provisioningError !== null ||
      presentation.ensureFailure !== null,
    slow: presentation.stage === "slow",
  };
}

interface ResolvedRetry {
  readonly onRetry: (() => void) | null;
  readonly pending: boolean;
}

/**
 * Which recovery this state actually has, and whether it has one at all.
 *
 * `update-host` gets NO retry, deliberately: retrying a version disagreement
 * just re-reads the same versions, so a Retry there is a button that can only
 * ever fail while implying the failure is transient.
 *
 * For `offline` the answer depends on whose machine this is. When the app
 * manages this machine's host, re-running the install/start is a real recovery
 * (the user-initiated half of provisioning that survived the automatic
 * converge's retirement). When it does not - a fleet of remote machines this
 * app cannot start - the only honest retry is re-reading the registry.
 */
function resolveRetry(args: {
  readonly variant: WindowNarrationVariant;
  readonly hostTokens: HostTokenSource;
  readonly presentation: DefaultHostReadinessPresentation;
  readonly localLifecycle: boolean;
  readonly settled: SettledFailure;
}): ResolvedRetry {
  const { variant, hostTokens, presentation, localLifecycle, settled } = args;
  // A failed read of the host list: re-reading it is the recovery, and it is
  // always a failure, so there is no healthy start to keep Retry off for.
  if (variant.kind === "host-list-unavailable") {
    return { onRetry: presentation.refreshDirectory, pending: false };
  }
  if (offersDoorRetry(variant)) {
    return {
      onRetry: () => {
        // The reconnect already ran; the cover stays up until an open is admitted.
        retryHostDoor(variant.hostId, hostTokens).catch(() => {
          appLogger.warn("[host-door] retry token refresh failed", {
            hostId: variant.hostId,
          });
        });
      },
      pending: false,
    };
  }
  // An unrecognised refusal is the `offline` cover with its code, and keeps its recovery.
  if (variant.kind !== "offline" && variant.kind !== "unrecognised-refusal") {
    return { onRetry: null, pending: false };
  }
  // A healthy start in progress has nothing to retry. Before this gate every
  // local boot rendered Retry from its first frame, with no failure of any kind - the
  // reported defect. Retry is live there too, so the impression of breakage
  // produced a real second converge.
  if (!settled.failed && !settled.slow) {
    return { onRetry: null, pending: false };
  }
  if (localLifecycle && presentation.canManageHost) {
    return {
      onRetry: presentation.retryProvisioning,
      pending: presentation.provisioning,
    };
  }
  return { onRetry: presentation.refreshDirectory, pending: false };
}

/** Every door cover and the host-update cover draw their own buttons without it. */
const REPORTED_VARIANTS: ReadonlySet<WindowNarrationVariant["kind"]> = new Set<
  WindowNarrationVariant["kind"]
>(["offline", "unrecognised-refusal", "update-client"]);

function showsReportIssue(
  variant: WindowNarrationVariant,
  settled: SettledFailure,
): boolean {
  return settled.failed && REPORTED_VARIANTS.has(variant.kind);
}

/**
 * The failed attempt's diagnostics, or null when this state has none.
 *
 * Only the `offline` variant gets them: a version mismatch is about a host that
 * is up and answering. And only when the failure is this machine's: under "No
 * host is available" on a fleet this machine is not part of, a crash report
 * about a local install blames the wrong computer.
 */
function buildFailureBody(args: {
  readonly variant: WindowNarrationVariant;
  readonly presentation: DefaultHostReadinessPresentation;
  readonly localLifecycle: boolean;
  readonly settledFailure: boolean;
}): ReactNode | null {
  if (
    args.variant.kind !== "offline" ||
    !args.settledFailure ||
    !args.localLifecycle
  ) {
    return null;
  }
  return (
    <LocalHostBodyShell>
      {/* The failed ensure's own words first: they say why, where the
          attempt panel says what was tried. */}
      {args.presentation.ensureFailure === null ? null : (
        <HostEnsureFailureMessage
          message={args.presentation.ensureFailure.message}
          code={args.presentation.ensureFailure.code}
        />
      )}
      <LocalBootstrapAttempts />
      <BootstrapLogDisclosure
        onConfigureShell={args.presentation.configureShell}
      />
    </LocalHostBodyShell>
  );
}
