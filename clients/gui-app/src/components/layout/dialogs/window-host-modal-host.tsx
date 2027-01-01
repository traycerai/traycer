import { useQueryClient } from "@tanstack/react-query";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useHostBinding } from "@/lib/host/runtime";
import { useEffect, useState, type ReactNode } from "react";
import {
  WindowHostModal,
  WindowHostStartupCard,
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
import {
  useRegisteringComputer,
  useHostDoorState,
} from "@/stores/host/host-door-state-store";
import { useWindowNarration } from "@/hooks/host/use-window-narration";
import { useRunnerHost } from "@/providers/use-runner-host";
import { retryHostDoor } from "@/lib/host/host-door-retry";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  useMarkDrawnDoorCover,
  useMarkLocalUpdateCard,
} from "@/stores/host/drawn-door-cover-store";
import { useHoldNobodySignedInSession } from "@/hooks/host/use-hold-nobody-signed-in-session";
import { useOffersSignInAgain } from "@/hooks/host/use-offers-sign-in-again";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { getClientAppVersion } from "@/lib/app-version";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { useLeaveNoHostAnswersToPage } from "@/stores/host/no-host-answers-store";
import { appLogger } from "@/lib/logger";
import {
  hostUpdateActionApplies,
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
 * Share the readiness lifecycle instead of mounting another
 * `HostProvisioningController` here for three reasons.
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
 * A background download alone never opens a card.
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
  /**
   * Whether the page in front is the start page or a task. On the website each
   * says itself, in its own place, that no computer answers.
   */
  readonly taskOrStartPage: boolean;
}): ReactNode {
  const { narration, doorCoverHostId } = useWindowNarration();
  const inWhatsNew = useWhatsNewStore((state) => state.drawn);

  const selected = useSelectionAuthorityStore(
    (state) => state.effectiveHostId ?? state.targetHostId,
  );
  const pending = useRegisteringComputer((id) => (id === selected ? id : null));
  const eligible = useOffersSignInAgain(pending, "not-admitted");
  const door = useHostDoorState(pending);
  if (props.bypassed || inWhatsNew) return null;
  // A mint can still see the old registration while the host has yet
  // to read the sign-in. A different owner or a specific refusal wins.
  if (
    pending !== null &&
    eligible &&
    (door === null || (door.kind === "not-admitted" && door.detail === null))
  ) {
    return (
      <NarratingWindowHostModal
        narration={{
          kind: "narrating",
          cause: "door-state",
          variant: { kind: "not-admitted" },
        }}
        doorCoverHostId={pending}
        taskOrStartPage={props.taskOrStartPage}
        registeringComputer
      />
    );
  }
  if (narration.kind === "silent") return null;
  return (
    <NarratingWindowHostModal
      narration={narration}
      doorCoverHostId={doorCoverHostId}
      taskOrStartPage={props.taskOrStartPage}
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

type Narration = Extract<WindowNarrationState, { readonly kind: "narrating" }>;

// The same variant also covers an outdated app. Only a card that offers
// the host update itself can replace the local banner or carry its progress.
function offersLocalHostUpdate(
  variant: WindowNarrationVariant,
  localHostId: string | null,
): boolean {
  return (
    variant.kind === "update-host" &&
    variant.hostId === localHostId &&
    hostUpdateActionApplies(variant.detail, getClientAppVersion())
  );
}

// A missed final desktop event must not leave the update card up forever.
// Recheck a quiet operation, using the same cache and the same cancellation
// on a newer push as HostControllerStatusListener. If even that read stalls,
// stop trusting the old observation. A settled lane needs no timer.
function useLocalUpdateRunning(watching: boolean): boolean {
  const { data, dataUpdatedAt, isError, refetch } =
    useRunnerHostControllerStatusQuery();
  const kind = data?.mutation?.kind;
  const running =
    watching &&
    !isError &&
    (kind === "apply" ||
      kind === "activate" ||
      kind === "install" ||
      kind === "respawn" ||
      kind === "freePortAndRestart");
  const quiet = useDeadlineReached(running ? dataUpdatedAt + 5_000 : null);
  const expired = useDeadlineReached(running ? dataUpdatedAt + 15_000 : null);
  useEffect(() => {
    if (quiet) void refetch({ cancelRefetch: false });
  }, [quiet, refetch]);
  return running && !expired;
}

// The old process stops before the new one publishes its version. Only an
// offline verdict can interrupt an update we have actually been showing.
// As soon as the operation ends, use the live verdict without any grace.
function useUpdatingHostCard(
  current: Narration,
  localHostId: string | null,
): Narration {
  const selected = useSelectionAuthorityStore(
    (state) => state.effectiveHostId ?? state.targetHostId,
  );
  const [previous, setPrevious] = useState<Narration | null>(null);
  const local = offersLocalHostUpdate(current.variant, localHostId);
  const gap =
    current.variant.kind === "offline" &&
    (selected === null || selected === localHostId) &&
    previous !== null &&
    offersLocalHostUpdate(previous.variant, localHostId);
  const running = useLocalUpdateRunning(local || gap);
  const shown = gap && running ? previous : current;
  const next = local || (gap && running) ? shown : null;
  if (previous !== next) setPrevious(next);
  return shown;
}

function useSwitchAccount(): WindowHostModalProps["onSwitchAccount"] {
  const hostBinding = useHostBinding();
  const queryClient = useQueryClient();
  return hostBinding === null
    ? undefined
    : () => {
        void useSignOutConfirmStore
          .getState()
          .signOut(queryClient, hostBinding.auth.prepareSignOut());
      };
}

/**
 * Everything the modal needs to DRAW, read only once it is actually drawing.
 *
 * Read the controller lane here so a silent narrator can mount at the app
 * root without requiring `RunnerHostProvider`.
 */
function NarratingWindowHostModal(props: {
  readonly registeringComputer?: boolean;
  readonly narration: Extract<
    WindowNarrationState,
    { readonly kind: "narrating" }
  >;
  readonly doorCoverHostId: string | null;
  readonly taskOrStartPage: boolean;
}): ReactNode {
  const localHostId = useReactiveLocalHostId();
  const narration = useUpdatingHostCard(props.narration, localHostId);
  const localUpdate = offersLocalHostUpdate(narration.variant, localHostId);
  const onSwitchAccount = useSwitchAccount();
  const signOutQuestionOpen = useSignOutConfirmStore((state) => state.open);
  const controller = useHostReadinessController();
  const shellAdmission = useShellLocalPlaneAdmission();
  const { hostTokens } = useRunnerHost();
  const presentation = controller.defaultHostPresentation;
  const localLifecycle = presentsLocalHostLifecycle(presentation);
  const failed = hasSettledFailure(narration, presentation);
  const retry = resolveRetry({
    variant: narration.variant,
    hostTokens,
    presentation,
    localLifecycle,
    failed,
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
  // Check whether the gate draws a card, including a cover over an app
  // opened before its host. After the gate latches, the readiness kind
  // alone cannot tell us that. Suppressing the modal when no gate card
  // is visible could leave a failure unreported.
  // Share `gateCardReadiness` so suppression cannot drift from the gate.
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
    openedBeforeHost: predicateInput.openedBeforeHost,
    failed,
    narration,
  });
  // `gateCardReadiness` rather than the boolean wrapper: the log's whole value
  // is naming WHICH card won, and re-deriving that from the readiness here
  // would be the second copy this suppression exists to avoid.
  useSuppressionLog(gateDrawn?.kind ?? null, narration);
  const leftToPage = saidByPage({
    taskOrStartPage: props.taskOrStartPage,
    appOpen: gateDrawn === null && !gateBlocksApp(predicateInput),
    narration,
  });
  useLeaveNoHostAnswersToPage(leftToPage === "no-host-answers");
  // A cold start with nothing to answer draws nothing: before the app opens
  // the gate shows the launch mark, and after it the app's own surfaces say
  // what is still connecting.
  const drawn =
    gateDrawn === null &&
    leftToPage === null &&
    !signOutQuestionOpen &&
    (showStartupCard || narration.cause !== "cold-start");
  useMarkLocalUpdateCard(drawn && localUpdate);
  const coverHostId = localUpdate ? localHostId : props.doorCoverHostId;
  const drawnDoorCoverHostId = drawn ? coverHostId : null;
  useMarkDrawnDoorCover(drawnDoorCoverHostId);
  // The window holds the computer it draws, which can be the target after
  // that computer lost effectiveness, where the app-wide stream no longer is.
  useHoldNobodySignedInSession(drawnDoorCoverHostId);
  const offersSignInAgain = useOffersSignInAgain(
    props.doorCoverHostId,
    narration.variant.kind,
  );
  if (!drawn) return null;
  const narrationProps: WindowHostModalProps = {
    onSwitchAccount,
    offersSignInAgain,
    registeringComputer: props.registeringComputer === true,
    cause: narration.cause,
    variant: narration.variant,
    failureBody: buildFailureBody({
      variant: narration.variant,
      presentation,
      localLifecycle,
      settledFailure: failed,
    }),
    onRetry: retry.onRetry,
    retryPending: retry.pending,
    onOpenSettings: presentation.openSettings,
    // Report issue is offered only once something has actually failed. It is
    // the affordance that converts a false impression of breakage into
    // support load, and on a healthy first launch there is no failure for a
    // report to be about. And only on the states in `REPORTED_VARIANTS`.
    showReportIssue: failed && REPORTED_VARIANTS.has(narration.variant.kind),
    // Quiet link while nothing has failed, button once something has. It is
    // never removed: it is the escape hatch for a host that cannot start.
    settingsEmphasis: failed ? "button" : "link",
  };
  if (showStartupCard) {
    return <WindowHostStartupCard {...narrationProps} />;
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
 * What the start page and a task say themselves on the website, or `null`. A
 * card in the middle of the window would lie over their words, and over a
 * message box that still takes text. They know a computer is too old from the
 * version it lists, so one that only refused a connection keeps the card.
 */
function saidByPage(args: {
  readonly taskOrStartPage: boolean;
  readonly appOpen: boolean;
  readonly narration: Extract<
    WindowNarrationState,
    { readonly kind: "narrating" }
  >;
}): "no-host-answers" | "older-host" | null {
  if (!isWebApp() || !args.taskOrStartPage || !args.appOpen) return null;
  const { cause, variant } = args.narration;
  if (variant.kind === "update-host") {
    const { code, hostVersion } = variant.detail;
    return code === "older-host" && hostVersion !== null ? "older-host" : null;
  }
  return cause === "no-usable-host" && variant.kind === "offline"
    ? "no-host-answers"
    : null;
}

/**
 * Whether the narration is drawn as the startup card rather than the dialog.
 *
 * A start still running (`cold-start` in the `offline` variant) never has it,
 * however slow. One that failed does: on a first install the authority has no
 * host to give a verdict about, so nothing else would report it.
 *
 * The card, never the dialog, is what a window that has not had a ready host
 * yet gets for a cover that needs an answer: a dialog would take focus from the
 * composer.
 */
function showsStartupCard(args: {
  readonly gateBlocks: boolean;
  readonly openedBeforeHost: boolean;
  readonly failed: boolean;
  readonly narration: Extract<
    WindowNarrationState,
    { readonly kind: "narrating" }
  >;
}): boolean {
  const { cause, variant } = args.narration;
  if (cause === "cold-start" && variant.kind === "offline") return args.failed;
  return (
    args.gateBlocks ||
    args.openedBeforeHost ||
    cause === "local-record-stalled" ||
    cause === "no-usable-host"
  );
}

/**
 * Whether the narration reports a failure a recovery action could be about,
 * rather than a start in progress or a door's answer.
 *
 * `provisioningError` outlives the attempt that produced it, so it is read only
 * under `cold-start`, where nothing has served this window yet. The authority's
 * no-peer wait has its own deadline and verdict, so a failed local start does
 * not end it.
 */
function hasSettledFailure(
  narration: Extract<WindowNarrationState, { readonly kind: "narrating" }>,
  presentation: DefaultHostReadinessPresentation,
): boolean {
  if (
    narration.cause === "no-usable-host" ||
    narration.cause === "local-record-stalled"
  ) {
    return true;
  }
  return (
    narration.cause === "cold-start" &&
    narration.noPeerWait !== true &&
    (presentation.provisioningError !== null ||
      presentation.ensureFailure !== null)
  );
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
  readonly failed: boolean;
}): ResolvedRetry {
  const { variant, hostTokens, presentation, localLifecycle, failed } = args;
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
  // A start in progress has nothing to retry.
  if (!failed) return { onRetry: null, pending: false };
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
